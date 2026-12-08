import { useState } from 'react';
import { cached, clearCache, getConfig, read, save } from '../fhir';
import { useLoad } from '../useLoad';
import { href } from '../router';

type Option = [code: string, display: string, hint?: string, level?: 'TP' | 'MP' | 'MPUU'];
interface Suggestion { ref: string; group: string; multi?: boolean; recommend: string | null; confidence: 'high' | 'medium' | 'low'; reason: string; options: Option[] }
interface Skip { ref: string; kind: string }
type Res = fhir4.Condition | fhir4.Medication | fhir4.MedicationStatement | fhir4.AllergyIntolerance;

const SCT = 'http://snomed.info/sct';
const LEVEL: Record<string, [string, string, string]> = {
  TP: ['BPD', 'Branded product with no strength or form', 'brand'],
  MP: ['UPD', 'Unbranded product with no strength or form', 'generic medicine'],
  MPUU: ['UPDSF', 'Unbranded product with strength and form', 'strength and form'],
};
const conceptOf = (r: Res): fhir4.CodeableConcept | undefined => (r.resourceType === 'MedicationStatement' ? r.medicationCodeableConcept : r.code);
const RANK = { high: 0, medium: 1, low: 2 };

/** SNOMED CT-AU and AMT codes that were not certain enough to apply: one decision each, nothing changes until Accept. */
export function CodeReview({ onChanged }: { onChanged: () => void }) {
  const [nonce, setNonce] = useState(0);
  const [showSkipped, setShowSkipped] = useState(false);
  const data = useLoad(async () => {
    const [cfg, list] = await Promise.all([
      cached('code-suggestions', () => getConfig<{ suggestions: Suggestion[] }>('code-suggestions')).catch(() => ({ suggestions: [] as Suggestion[] })),
      fetch('/api/quality').then((r) => r.json() as Promise<Skip[]>),
    ]);
    const rows = await Promise.all(cfg.suggestions.map(async (s) => {
      const [t, id] = s.ref.split('/');
      const res = await read<Res>(t, id).catch(() => undefined);
      return { s, res };
    }));
    return { rows: rows.filter((r) => r.res) as { s: Suggestion; res: Res }[], skipped: new Set(list.filter((x) => x.kind === 'code-skip').map((x) => x.ref)) };
  }, [nonce]);

  if (data.loading && !data.data) return <details className="card fold"><summary><h2>Codes to decide</h2></summary><p className="muted small">Loading…</p></details>;
  if (data.error) return <details className="card fold"><summary><h2>Codes to decide</h2></summary><p className="err">{data.error}</p></details>;
  const d = data.data!;
  const hasAny = (r: Res, s: Suggestion) => conceptOf(r)?.coding?.some((c) => c.system === SCT && s.options.some((o) => o[0] === c.code)) ?? false;
  // Where two options can both apply the row stays until you press Done
  const has = (r: Res, s: Suggestion) => !s.multi && hasAny(r, s);
  // Still to decide: nothing accepted yet and not skipped
  const open = d.rows.filter((r) => !d.skipped.has(r.s.ref) && !has(r.res, r.s)).sort((a, b) => RANK[a.s.confidence] - RANK[b.s.confidence]);
  const skipped = d.rows.filter((r) => d.skipped.has(r.s.ref));
  const done = d.rows.filter((r) => !d.skipped.has(r.s.ref) && has(r.res, r.s)).length;
  const refresh = () => { clearCache(); setNonce((n) => n + 1); onChanged(); };
  const groups = [...new Set(open.map((r) => r.s.group))];

  return (
    <details className="card fold">
      <summary><h2>Condition and medicine codes to decide <span className="muted small">{open.length} to decide{done ? ` · ${done} accepted` : ''}{skipped.length ? ` · ${skipped.length} skipped` : ''}</span></h2></summary>
      <p className="muted small">Conditions are coded with SNOMED CT-AU and medicines with AMT (the medicines part of SNOMED CT-AU). Certain matches are already applied. These are the ones that need your say. Accepting adds the code and keeps your own wording as the name; you can accept more than one option where two both apply. Skip leaves the record as it is.</p>
      {open.length === 0 && <p className="muted small">Nothing left to decide.</p>}
      {groups.map((g) => (
        <div key={g}>
          <h3>{g}</h3>
          {open.filter((r) => r.s.group === g).map((r) => <Row key={r.s.ref} s={r.s} res={r.res} skipped={false} onDone={refresh} />)}
        </div>
      ))}
      {skipped.length > 0 && <p className="small"><button type="button" className="btn ghost small" onClick={() => setShowSkipped(!showSkipped)}>{showSkipped ? 'Hide' : 'Show'} {skipped.length} skipped</button></p>}
      {showSkipped && skipped.map((r) => <Row key={r.s.ref} s={r.s} res={r.res} skipped onDone={refresh} />)}
    </details>
  );
}

function Row({ s, res, skipped, onDone }: { s: Suggestion; res: Res; skipped: boolean; onDone: () => void }) {
  const [pick, setPick] = useState<string>(s.recommend ?? '');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [t, id] = s.ref.split('/');
  const cc = conceptOf(res);
  const option = s.options.find((o) => o[0] === pick);
  const current = (cc?.coding ?? []).filter((c) => c.system === SCT);

  async function setSkip(on: boolean) {
    await fetch('/api/quality', { method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ ref: s.ref, kind: 'code-skip', title: cc?.text ?? s.ref, messages: [], resolved: !on }) });
    onDone();
  }
  async function accept() {
    if (!option) return;
    setBusy(true); setError('');
    try {
      const fresh = await read<Res>(t, id);
      const concept = conceptOf(fresh) ?? {};
      if (!concept.coding?.some((c) => c.system === SCT && c.code === option[0])) {
        const lv = option[3] ? LEVEL[option[3]] : undefined;
        const coding: fhir4.Coding = {
          ...(lv ? { extension: [{ url: 'http://hl7.org.au/fhir/StructureDefinition/medication-type', valueCoding: { system: 'http://terminology.hl7.org.au/CodeSystem/medication-type', code: lv[0], display: lv[1] } }] } : {}),
          system: SCT, code: option[0], display: option[1],
        };
        const next = { ...concept, coding: [...(concept.coding ?? []), coding] };
        if (fresh.resourceType === 'MedicationStatement') fresh.medicationCodeableConcept = next; else fresh.code = next;
        if (fresh.resourceType !== 'Medication') delete fresh.text; // a medicine's description holds its ingredients and class
        await save(fresh, `Added SNOMED CT-AU ${option[0]} (${option[1]}), accepted on the Data to check review`);
      }
      if (skipped) await setSkip(false); else onDone();
    } catch (e) { setError(`Not saved: ${(e as Error).message}`); } finally { setBusy(false); }
  }

  return (
    <div className="loinc-row">
      <div className="loinc-head">
        <a href={href('/edit', { t, id })}><b>{cc?.text ?? s.ref}</b></a>
        {current.length > 0 && <span className="muted small"> already coded: {current.map((c) => c.display ?? c.code).join(', ')}</span>}
        <span className={`conf conf-${s.confidence}`}>{s.options.length === 0 ? 'No code fits' : s.confidence === 'high' ? 'Sure' : s.confidence === 'medium' ? 'Fairly sure' : 'Unsure'}</span>
      </div>
      <p className="small loinc-reason">{s.reason}</p>
      {s.options.map((o) => (
        <label key={o[0]} className="radio small">
          <input type="radio" name={`code-${s.ref}`} checked={pick === o[0]} onChange={() => setPick(o[0])} disabled={busy} />
          <span><code>{o[0]}</code> {o[1]}{(o[2] || o[3]) && <span className="muted"> ({[o[3] && LEVEL[o[3]][2], o[2]].filter(Boolean).join('; ')})</span>}{o[0] === s.recommend && <span className="tag rec">recommended</span>}</span>
        </label>
      ))}
      <div className="actions">
        {s.options.length > 0 && <button type="button" className="btn small" disabled={!option || busy} onClick={accept}>{busy ? 'Saving…' : option ? `Accept ${option[1].length > 40 ? option[0] : option[1]}` : 'Choose a code to accept'}</button>}
        {skipped
          ? <button type="button" className="btn ghost small" disabled={busy} onClick={() => setSkip(false)}>Bring back</button>
          : <button type="button" className="btn ghost small" disabled={busy} onClick={() => setSkip(true)}>{s.options.length ? (s.multi && current.some((c) => s.options.some((o) => o[0] === c.code)) ? 'Done' : 'Skip') : 'Leave uncoded'}</button>}
      </div>
      {error && <p className="err small">{error}</p>}
    </div>
  );
}
