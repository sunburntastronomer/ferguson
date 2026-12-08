import { useState } from 'react';
import { cached, clearCache, getConfig, read, save } from '../fhir';
import { fmtDate, fmtValue, latest, loadTests, type Test } from '../data';
import { useLoad } from '../useLoad';
import { href } from '../router';

type Option = [code: string, display: string, hint?: string];
interface Suggestion { name: string; recommend: string | null; confidence: 'high' | 'medium' | 'low'; reason: string; options: Option[] }
interface Skip { ref: string; kind: string }

const LOINC = 'http://loinc.org';
const slug = (t: Test) => 'Test/' + t.key.replace(/[^A-Za-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 60);
const RANK = { high: 0, medium: 1, low: 2 };

/** Tests with no LOINC code: a suggested code for each, applied only when accepted. */
export function LoincReview({ onChanged }: { onChanged: () => void }) {
  const [nonce, setNonce] = useState(0);
  const data = useLoad(async () => {
    const [tests, cfg, list] = await Promise.all([
      loadTests(),
      cached('loinc-suggestions', () => getConfig<{ suggestions: Suggestion[] }>('loinc-suggestions')).catch(() => ({ suggestions: [] as Suggestion[] })),
      fetch('/api/quality').then((r) => r.json() as Promise<Skip[]>),
    ]);
    return { tests: tests.filter((t) => !t.loinc), suggestions: cfg.suggestions, skipped: new Set(list.filter((x) => x.kind === 'loinc-skip').map((x) => x.ref)) };
  }, [nonce]);
  const [showSkipped, setShowSkipped] = useState(false);

  if (data.loading && !data.data) return <p className="muted">Loading…</p>;
  if (data.error) return <p className="err">{data.error}</p>;
  const d = data.data!;
  const rows = d.tests.map((t) => ({ t, s: d.suggestions.find((x) => x.name === t.name.trim().toLowerCase()) }))
    .sort((a, b) => (RANK[a.s?.confidence ?? 'low'] - RANK[b.s?.confidence ?? 'low']) || a.t.name.localeCompare(b.t.name));
  const open = rows.filter((r) => !d.skipped.has(slug(r.t)));
  const skipped = rows.filter((r) => d.skipped.has(slug(r.t)));
  const results = (list: typeof rows) => list.reduce((n, r) => n + new Set(r.t.points.map((p) => p.id)).size, 0);
  const refresh = () => { clearCache(); setNonce((n) => n + 1); onChanged(); };

  return (
    <details className="card fold">
      <summary><h2>Tests with no LOINC code <span className="muted small">{open.length} to decide, {results(open)} results{skipped.length ? ` · ${skipped.length} skipped` : ''}</span></h2></summary>
      <p className="muted small">Each test has a suggested code with the reason and how sure the match is. Nothing changes until you press Accept. Accepting adds the code to every result of that test and keeps the lab's own name. It can be undone from each result's history. Codes were checked against LOINC 2.83.</p>
      {open.length === 0 && <p className="muted small">Nothing left to decide.</p>}
      {open.map((r) => <Row key={r.t.key} t={r.t} s={r.s} skipped={false} onDone={refresh} />)}
      {skipped.length > 0 && (
        <p className="small"><button type="button" className="btn ghost small" onClick={() => setShowSkipped(!showSkipped)}>{showSkipped ? 'Hide' : 'Show'} {skipped.length} skipped</button></p>
      )}
      {showSkipped && skipped.map((r) => <Row key={r.t.key} t={r.t} s={r.s} skipped onDone={refresh} />)}
    </details>
  );
}

function Row({ t, s, skipped, onDone }: { t: Test; s?: Suggestion; skipped: boolean; onDone: () => void }) {
  const [pick, setPick] = useState<string>(s?.recommend ?? '');
  const [busy, setBusy] = useState('');
  const [error, setError] = useState('');
  const ids = [...new Set(t.points.map((p) => p.id))];
  const last = latest(t);
  const option = s?.options.find((o) => o[0] === pick);

  async function setSkip(on: boolean) {
    await fetch('/api/quality', { method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ ref: slug(t), kind: 'loinc-skip', title: t.name, messages: [], resolved: !on }) });
    onDone();
  }
  async function accept() {
    if (!option) return;
    setError('');
    try {
      let n = 0;
      for (const id of ids) {
        setBusy(`Saving ${++n} of ${ids.length}…`);
        const o = await read<fhir4.Observation>('Observation', id);
        if (o.code.coding?.some((c) => c.system === LOINC)) continue;
        o.code = { ...o.code, coding: [{ system: LOINC, code: option[0], display: option[1] }, ...(o.code.coding ?? [])] };
        await save(o, `Added LOINC ${option[0]}, accepted on the Data to check review`);
      }
      if (skipped) await setSkip(false); else onDone();
    } catch (e) {
      setError(`Stopped: ${(e as Error).message}. Results already saved keep their code; press Accept again to finish the rest.`);
    } finally { setBusy(''); }
  }

  return (
    <div className="loinc-row">
      <div className="loinc-head">
        <a href={href('/trend', { k: t.key })}><b>{t.name}</b></a>
        <span className="muted small"> {ids.length} result{ids.length === 1 ? '' : 's'} · latest {last.series ? '' : <b>{fmtValue(last)} {last.unit}</b>} {fmtDate(last.date)}{last.performer ? ` · ${last.performer}` : ''}</span>
        {s && <span className={`conf conf-${s.confidence}`}>{s.confidence === 'high' ? 'Sure' : s.confidence === 'medium' ? 'Fairly sure' : 'Unsure'}</span>}
      </div>
      {!s && <p className="muted small">No suggestion yet for this test.</p>}
      {s && <p className="small loinc-reason">{s.reason}</p>}
      {s?.options.map((o) => (
        <label key={o[0]} className="radio small">
          <input type="radio" name={`loinc-${t.key}`} checked={pick === o[0]} onChange={() => setPick(o[0])} disabled={!!busy} />
          <span><code>{o[0]}</code> {o[1]}{o[2] && <span className="muted"> ({o[2]})</span>}{o[0] === s.recommend && <span className="tag rec">recommended</span>}</span>
        </label>
      ))}
      <div className="actions">
        {s && s.options.length > 0 && <button type="button" className="btn small" disabled={!option || !!busy} onClick={accept}>{busy || (option ? `Accept ${option[0]}` : 'Choose a code to accept')}</button>}
        {skipped
          ? <button type="button" className="btn ghost small" disabled={!!busy} onClick={() => setSkip(false)}>Bring back</button>
          : <button type="button" className="btn ghost small" disabled={!!busy} onClick={() => setSkip(true)}>Skip</button>}
      </div>
      {error && <p className="err small">{error}</p>}
    </div>
  );
}
