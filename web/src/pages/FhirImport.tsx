import { useRef, useState } from 'react';
import { clearCache } from '../fhir';
import { fmtDate } from '../data';
import { useLoad } from '../useLoad';
import { href } from '../router';

// Import FHIR files (issue #1): a Bundle, a single resource or NDJSON from another system. The file is compared with
// the record first; nothing is added until you choose, and then everything chosen goes in together or not at all.
type Action = 'add' | 'duplicate' | 'skip' | 'you';
interface PlanItem { n: number; type?: string; date?: string; label?: string; action: Action; why?: string; match?: { ref: string; label: string; date: string }; twin?: number }
interface Person { recordName: string; recordBirthDate: string; fileName: string; fileBirthDate: string; match: 'same' | 'different' | 'not-named' }
interface Plan { id: string; name: string; kind: string; person: Person; counts: Partial<Record<Action, number>>; items: PlanItem[]; importedBefore?: string; status?: string; imported?: Imported }
interface Imported { when: string; created: string[]; checked: boolean; dropped: number; reason: string }
interface Past { id: string; name: string; size: number; received: string; kind?: string; counts?: Plan['counts']; status: 'new' | 'imported' | 'set-aside'; imported?: Imported }
interface Problem { text: string; record?: string; n?: number }

const NAMES: Record<string, string> = {
  Observation: 'Results and readings', Condition: 'Conditions', AllergyIntolerance: 'Allergies and intolerances', MedicationStatement: 'Medicines taken',
  MedicationRequest: 'Scripts', MedicationDispense: 'Pharmacy supplies', Medication: 'Medicines', Immunization: 'Immunisations', Procedure: 'Procedures',
  DiagnosticReport: 'Reports', DocumentReference: 'Documents', Encounter: 'Visits', Practitioner: 'Clinicians', PractitionerRole: 'Clinician roles',
  Organization: 'Clinics, labs and other places', FamilyMemberHistory: 'Family history', CarePlan: 'Care plans', ServiceRequest: 'Referrals and requests', Device: 'Devices',
};
const nameOf = (t?: string) => NAMES[t ?? ''] ?? t ?? 'Other';
const kb = (n: number) => (n > 1048576 ? `${(n / 1048576).toFixed(1)} MB` : `${Math.max(1, Math.round(n / 1024))} KB`);
const linkTo = (ref: string) => { const [t, id] = ref.split('/'); return t === 'DiagnosticReport' || t === 'DocumentReference' ? href('/doc', { t, id }) : href('/edit', { t, id }); };
const groupBy = <T,>(list: T[], key: (x: T) => string) => { const m = new Map<string, T[]>(); for (const x of list) m.set(key(x), [...(m.get(key(x)) ?? []), x]); return m; };

export function FhirImport() {
  const pick = useRef<HTMLInputElement>(null);
  const [nonce, setNonce] = useState(0);
  const past = useLoad(() => fetch('/api/import/fhir').then((r) => r.json() as Promise<Past[]>), [nonce]);
  const [plan, setPlan] = useState<Plan | null>(null);
  const [busy, setBusy] = useState('');
  const [error, setError] = useState('');

  async function upload(f?: File) {
    if (!f) return;
    setBusy(`Reading ${f.name} and comparing it with your record…`); setError(''); setPlan(null);
    const r = await fetch('/api/import/fhir', { method: 'POST', headers: { 'content-type': 'application/json', 'x-filename': encodeURIComponent(f.name) }, body: f }).catch(() => null);
    const body = await r?.json().catch(() => null);
    if (!r?.ok) setError(body?.error ?? 'The file could not be read.'); else setPlan(body);
    setBusy(''); if (pick.current) pick.current.value = '';
    setNonce((n) => n + 1);
  }
  async function open(id: string) {
    setBusy('Comparing the file with your record…'); setError(''); setPlan(null);
    const r = await fetch(`/api/import/fhir/${id}`);
    const body = await r.json().catch(() => null);
    if (!r.ok) setError(body?.error ?? 'The file could not be read.'); else setPlan(body);
    setBusy('');
  }

  return (
    <>
      <div className="toolbar">
        <h1>Import FHIR files</h1>
        <button type="button" className="btn" onClick={() => pick.current?.click()} disabled={!!busy}>Choose a FHIR file</button>
        <input ref={pick} type="file" accept=".json,.ndjson,.jsonl,application/json,application/fhir+json" hidden onChange={(e) => upload(e.target.files?.[0])} />
      </div>
      <p className="muted small">
        Add records from a FHIR file another system gave you: a Bundle (such as a patient summary, a document or an export), a single record, or NDJSON
        with one record per line. Ferguson first shows what is in the file and what is already in your record. Nothing is added until you choose, and then
        everything you chose goes in together, or nothing does if the FHIR server finds a problem. For PDFs and photos, use <a href="#/import">Documents to file</a>.
      </p>
      {busy && <p className="small">{busy}</p>}
      {error && <p className="err">{error}</p>}
      {plan && <PlanView key={plan.id} plan={plan} onDone={() => setNonce((n) => n + 1)} />}

      <section className="card">
        <h2>Files received <span className="muted small">{past.data?.length ?? ''}</span></h2>
        {past.loading && !past.data && <p className="muted small">Loading…</p>}
        {past.error && <p className="err">{past.error}</p>}
        {past.data && past.data.length === 0 && <p className="muted small">No FHIR files yet.</p>}
        {past.data && past.data.length > 0 && (
          <table className="list"><tbody>
            {past.data.map((x) => (
              <tr key={x.id}>
                <td><b>{x.name}</b><div className="small muted">{x.kind ?? 'FHIR file'} · {kb(x.size)} · received {fmtDate(x.received.slice(0, 10))}</div></td>
                <td className="small">{x.status === 'imported' ? `${x.imported?.created.length ?? 0} records added ${fmtDate(x.imported!.when.slice(0, 10))}${x.imported?.checked ? '' : ', marked to check'}` : x.status === 'set-aside' ? 'Set aside' : 'Not imported yet'}</td>
                <td className="right"><button type="button" className="btn ghost small" onClick={() => open(x.id)} disabled={!!busy}>{x.status === 'imported' ? 'Show records' : 'Review'}</button></td>
              </tr>
            ))}
          </tbody></table>
        )}
      </section>
    </>
  );
}

function PlanView({ plan, onDone }: { plan: Plan; onDone: () => void }) {
  const [chosen, setChosen] = useState<Set<number>>(() => new Set(plan.items.filter((i) => i.action === 'add').map((i) => i.n)));
  const [checked, setChecked] = useState(false);
  const [samePerson, setSamePerson] = useState(false);
  const [reason, setReason] = useState(`Imported from the FHIR file ${plan.name}`);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [problems, setProblems] = useState<Problem[]>([]);
  const [done, setDone] = useState<{ created: string[]; dropped: string[] } | null>(plan.status === 'imported' && plan.imported ? { created: plan.imported.created, dropped: [] } : null);

  const adds = plan.items.filter((i) => i.action === 'add');
  const dupes = plan.items.filter((i) => i.action === 'duplicate');
  const skips = plan.items.filter((i) => i.action === 'skip');
  const you = plan.items.find((i) => i.action === 'you');
  const p = plan.person;
  const blocked = p.match === 'different' && !samePerson;
  const toggle = (ns: number[], on: boolean) => setChosen((s) => { const x = new Set(s); for (const n of ns) { if (on) x.add(n); else x.delete(n); } return x; });

  async function commit() {
    setBusy(true); setError(''); setProblems([]);
    const r = await fetch(`/api/import/fhir/${plan.id}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ include: [...chosen], checked, samePerson, reason }) }).catch(() => null);
    const body = await r?.json().catch(() => null);
    setBusy(false);
    if (!r?.ok) { setError(body?.error ?? 'The import did not finish. Nothing was added.'); setProblems(body?.issues ?? []); return; }
    clearCache(); setDone(body); onDone();
  }
  async function setAside() {
    await fetch(`/api/import/fhir/${plan.id}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ status: 'set-aside' }) });
    onDone();
  }

  if (done) {
    const byType = groupBy(done.created, (r) => r.split('/')[0]);
    return (
      <section className="card">
        <h2>Added {done.created.length} records from {plan.name}</h2>
        <p className="small">{checked || plan.imported?.checked ? 'They were added as checked.' : 'Each one is marked "to check" until you open it and confirm it against the source. The patient summary leaves them out until then.'} A Provenance record notes the file and your reason.</p>
        {done.dropped.length > 0 && <p className="small muted">{done.dropped.length} links pointed at records that weren't in the file or your record, so only their names were kept.</p>}
        {[...byType].map(([t, refs]) => (
          <details key={t}><summary>{nameOf(t)} <span className="muted small">{refs.length}</span></summary>
            <ul className="small">{refs.slice(0, 200).map((ref) => <li key={ref}><a href={linkTo(ref)}>{ref}</a></li>)}{refs.length > 200 && <li className="muted">and {refs.length - 200} more</li>}</ul>
          </details>
        ))}
      </section>
    );
  }

  return (
    <section className="card">
      <h2>{plan.name} <span className="muted small">{plan.kind}</span></h2>
      {plan.importedBefore && <p className="small err">This same file was imported on {fmtDate(plan.importedBefore.slice(0, 10))}. What it added shows below as already in your record.</p>}
      {p.match === 'same' && <p className="small">This file is about <b>{p.fileName}</b>{p.fileBirthDate && <>, born {fmtDate(p.fileBirthDate)}</>}, the person this record is about.</p>}
      {p.match === 'not-named' && <p className="small muted">The file doesn't say who it is about. Its records will be added to {p.recordName}'s record.</p>}
      {p.match === 'different' && (
        <div className="small err">
          <p>This file is about <b>{p.fileName || 'someone not named'}</b>{p.fileBirthDate && <>, born {fmtDate(p.fileBirthDate)}</>}, but this record is about <b>{p.recordName}</b>{p.recordBirthDate && <>, born {fmtDate(p.recordBirthDate)}</>}.</p>
          <label><input type="checkbox" checked={samePerson} onChange={(e) => setSamePerson(e.target.checked)} /> I've checked: this file is about me</label>
        </div>
      )}
      {you && <p className="small muted">Links in the file to {you.label || 'the patient'} point at your record. No second patient is made.</p>}

      <h3>New to your record <span className="muted small">{adds.length}</span></h3>
      {adds.length === 0 && <p className="muted small">Nothing in this file is new.</p>}
      <Groups items={adds} chosen={chosen} toggle={toggle} open />

      {dupes.length > 0 && (
        <details>
          <summary>Already in your record <span className="muted small">{dupes.length}</span></summary>
          <p className="small muted">These match a record you have, so they are left out. Tick one to add it anyway.</p>
          <Groups items={dupes} chosen={chosen} toggle={toggle} />
        </details>
      )}
      {skips.length > 0 && (
        <details>
          <summary>Not imported <span className="muted small">{skips.length}</span></summary>
          <table className="list"><tbody>
            {skips.map((i) => <tr key={i.n}><td className="small">{nameOf(i.type)}{i.label ? `: ${i.label}` : ''}</td><td className="small muted">{i.why}</td></tr>)}
          </tbody></table>
        </details>
      )}

      <div className="form" style={{ marginTop: 12 }}>
        <label>Reason, kept with the records<input type="text" value={reason} onChange={(e) => setReason(e.target.value)} disabled={busy} /></label>
      </div>
      <p className="small"><label><input type="checkbox" checked={checked} onChange={(e) => setChecked(e.target.checked)} disabled={busy} /> I've already checked these records against the source, so don't mark them "to check"</label></p>
      {error && <p className="err">{error}</p>}
      {problems.length > 0 && <ul className="small err">{problems.map((x, i) => <li key={i}>{x.record ? <b>{x.record}: </b> : null}{x.text}{x.n != null && <> <button type="button" className="btn ghost small" onClick={() => toggle([x.n!], false)}>Leave this one out</button></>}</li>)}</ul>}
      <p>
        <button type="button" className="btn" onClick={commit} disabled={busy || chosen.size === 0 || blocked}>{busy ? 'Adding… (the FHIR server checks every record)' : `Add ${chosen.size} ${chosen.size === 1 ? 'record' : 'records'}`}</button>{' '}
        <button type="button" className="btn ghost" onClick={setAside} disabled={busy}>Set aside</button>
      </p>
    </section>
  );
}

function Groups({ items, chosen, toggle, open }: { items: PlanItem[]; chosen: Set<number>; toggle: (ns: number[], on: boolean) => void; open?: boolean }) {
  const groups = [...groupBy(items, (i) => i.type ?? '')].sort((a, b) => nameOf(a[0]).localeCompare(nameOf(b[0])));
  return (
    <>
      {groups.map(([type, list]) => {
        const all = list.every((i) => chosen.has(i.n));
        return (
          <details key={type} open={open && list.length <= 30}>
            <summary>{nameOf(type)} <span className="muted small">{list.filter((i) => chosen.has(i.n)).length} of {list.length} ticked</span></summary>
            {list.length > 1 && <p className="small"><label><input type="checkbox" checked={all} onChange={(e) => toggle(list.map((i) => i.n), e.target.checked)} /> All {list.length}</label></p>}
            <table className="list" style={{ tableLayout: 'fixed' }}>
              <colgroup><col style={{ width: 32 }} /><col style={{ width: '45%' }} /><col style={{ width: 110 }} /><col /></colgroup>
              <tbody>
              {list.slice(0, 500).map((i) => (
                <tr key={i.n}>
                  <td><input type="checkbox" aria-label={`Add ${i.label}`} checked={chosen.has(i.n)} onChange={(e) => toggle([i.n], e.target.checked)} /></td>
                  <td className="small">{i.label}</td>
                  <td className="small nowrap">{i.date ? fmtDate(i.date) : ''}</td>
                  <td className="small muted">{i.match ? <>Matches <a href={linkTo(i.match.ref)}>{i.match.label}{i.match.date ? `, ${fmtDate(i.match.date)}` : ''}</a></> : i.why}</td>
                </tr>
              ))}
              {list.length > 500 && <tr><td /><td className="small muted" colSpan={3}>and {list.length - 500} more, ticked or not with "All" above</td></tr>}
            </tbody></table>
          </details>
        );
      })}
    </>
  );
}
