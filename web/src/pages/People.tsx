import { useMemo, useState } from 'react';
import { cached, clearCache, read, save, searchAll } from '../fhir';
import { useLoad } from '../useLoad';
import { href } from '../router';

type R = any;
interface Use { type: string; id: string }

// Where clinicians and practices are referred to. Big types are fetched without their document bodies.
const SOURCES: [string, Record<string, string>][] = [
  ['Encounter', {}], ['MedicationRequest', {}], ['MedicationStatement', {}], ['Observation', { _elements: 'performer' }],
  ['DiagnosticReport', { _elements: 'performer,resultsInterpreter' }], ['ServiceRequest', {}], ['Condition', {}],
  ['Procedure', {}], ['Immunization', {}], ['AllergyIntolerance', {}], ['CarePlan', {}],
  ['DocumentReference', { _elements: 'author,custodian,authenticator' }],
];
const KIND_LABEL: Record<string, string> = {
  Encounter: 'visits', MedicationRequest: 'scripts', MedicationStatement: 'medicines', Observation: 'results', DiagnosticReport: 'reports',
  ServiceRequest: 'referrals and requests', Condition: 'conditions', Procedure: 'procedures', Immunization: 'immunisations',
  AllergyIntolerance: 'allergies', CarePlan: 'care plans', DocumentReference: 'documents',
};

function walk(node: R, visit: (holder: R) => void) {
  if (Array.isArray(node)) node.forEach((n) => walk(n, visit));
  else if (node && typeof node === 'object') {
    if (typeof node.reference === 'string') visit(node);
    for (const v of Object.values(node)) walk(v, visit);
  }
}

function loadUses() {
  return cached('people-uses', async () => {
    const uses = new Map<string, Use[]>();
    for (const [type, params] of SOURCES) {
      for (const r of await searchAll<fhir4.Resource>(type, params)) {
        const seen = new Set<string>();
        walk(r, (h) => { if (/^(Practitioner|Organization)\//.test(h.reference)) seen.add(h.reference); });
        for (const ref of seen) uses.set(ref, [...(uses.get(ref) ?? []), { type, id: r.id! }]);
      }
    }
    return uses;
  });
}

const personName = (p: R) => p.name?.[0]?.text ?? [p.name?.[0]?.prefix?.join(' '), p.name?.[0]?.given?.join(' '), p.name?.[0]?.family].filter(Boolean).join(' ');
const nameOf = (r: R): string => (r.resourceType === 'Practitioner' ? personName(r) : r.name) ?? '';
const detailOf = (r: R): string => r.resourceType === 'Practitioner'
  ? (r.qualification ?? []).map((q: R) => q.code?.text).filter(Boolean).join(', ')
  : [r.type?.[0]?.text, r.address?.[0]?.text ?? [r.address?.[0]?.city, r.address?.[0]?.state].filter(Boolean).join(' ')].filter(Boolean).join(' · ');

function summary(list: Use[] | undefined): string {
  if (!list?.length) return 'Not used by any record';
  const by = new Map<string, number>();
  for (const u of list) by.set(u.type, (by.get(u.type) ?? 0) + 1);
  return [...by.entries()].sort((a, b) => b[1] - a[1]).map(([t, n]) => `${n} ${KIND_LABEL[t] ?? t}`).join(', ');
}

export function People({ initialQ }: { initialQ: string }) {
  const [nonce, setNonce] = useState(0);
  const data = useLoad(async () => ({
    practitioners: await cached('practitioners', () => searchAll<fhir4.Practitioner>('Practitioner')) as R[],
    organizations: await cached('organizations', () => searchAll<fhir4.Organization>('Organization')) as R[],
    uses: await loadUses(),
  }), [nonce]);
  const [q, setQ] = useState(initialQ);
  const [picked, setPicked] = useState<string[]>([]);
  const [keep, setKeep] = useState<string>('');
  const [progress, setProgress] = useState<string | null>(null);
  const [result, setResult] = useState<{ kind: 'ok' | 'err'; text: string } | null>(null);

  const all = useMemo(() => (data.data ? [...data.data.practitioners, ...data.data.organizations] : []), [data.data]);
  if (data.loading && !data.data) return <p className="muted">Loading people and places, and counting where each is used…</p>;
  if (data.error) return <p className="err">{data.error}</p>;
  const { practitioners, organizations, uses } = data.data!;

  const match = (r: R) => !q.trim() || `${nameOf(r)} ${detailOf(r)}`.toLowerCase().includes(q.trim().toLowerCase());
  const refOf = (r: R) => `${r.resourceType}/${r.id}`;
  const byRef = new Map(all.map((r) => [refOf(r), r]));
  const pickedRecords = picked.map((p) => byRef.get(p)).filter(Boolean) as R[];
  const sameKind = new Set(pickedRecords.map((r) => r.resourceType)).size <= 1;
  const count = (r: R) => uses.get(refOf(r))?.length ?? 0;

  function toggle(ref: string) {
    setResult(null);
    setPicked((p) => {
      const next = p.includes(ref) ? p.filter((x) => x !== ref) : [...p, ref];
      // Suggest keeping the one most records point to
      const best = [...next].sort((a, b) => (uses.get(b)?.length ?? 0) - (uses.get(a)?.length ?? 0))[0] ?? '';
      setKeep((k) => (next.includes(k) ? k : best));
      return next;
    });
  }

  async function merge() {
    const kept = byRef.get(keep)!;
    const others = pickedRecords.filter((r) => refOf(r) !== keep);
    const keptName = nameOf(kept);
    const reason = `Merged ${others.map((o) => `${nameOf(o)} (${refOf(o)})`).join(', ')} into ${keptName} (${keep})`;
    let moved = 0; const failed: string[] = [];
    try {
      const targets = new Map<string, Use>();
      for (const o of others) for (const u of uses.get(refOf(o)) ?? []) targets.set(`${u.type}/${u.id}`, u);
      const from = new Set(others.map(refOf));
      let i = 0;
      for (const u of targets.values()) {
        setProgress(`Moving record ${++i} of ${targets.size}…`);
        try {
          // Always read the whole record first: the counts above were made from partial copies
          const full: R = await read(u.type, u.id);
          let changed = false;
          walk(full, (h) => { if (from.has(h.reference)) { h.reference = keep; if (h.display) h.display = keptName; changed = true; } });
          if (changed) { await save(full, reason); moved++; }
        } catch (e: any) { failed.push(`${u.type}/${u.id}: ${e?.message ?? e}`); }
      }
      if (failed.length === 0) {
        for (const o of others) {
          setProgress(`Retiring ${nameOf(o)}…`);
          const full: R = await read(o.resourceType, o.id);
          full.active = false;
          await save(full, reason);
        }
      }
      clearCache();
      setResult(failed.length
        ? { kind: 'err', text: `Moved ${moved} records, but ${failed.length} could not be saved, so the duplicate was left in place. ${failed.slice(0, 3).join(' · ')}` }
        : { kind: 'ok', text: `Done. ${moved} records now point to ${keptName}. The duplicate ${others.length > 1 ? 'records are' : 'record is'} kept but marked inactive, and every change is in the history.` });
      setPicked([]); setKeep('');
      setNonce((n) => n + 1);
    } catch (e: any) {
      setResult({ kind: 'err', text: `Stopped: ${e?.message ?? e}. ${moved} records had already moved; nothing was lost, and you can run the merge again.` });
    } finally { setProgress(null); }
  }

  const table = (rows: R[], heading: string) => {
    const live = rows.filter((r) => r.active !== false && match(r)).sort((a, b) => count(b) - count(a) || nameOf(a).localeCompare(nameOf(b)));
    const retired = rows.filter((r) => r.active === false).length;
    return (
      <section className="card">
        <h2>{heading} <span className="muted small">{live.length}{retired ? ` · ${retired} merged away` : ''}</span></h2>
        <table className="list">
          <thead><tr><th></th><th>Name</th><th>Used by</th></tr></thead>
          <tbody>
            {live.map((r) => (
              <tr key={r.id}>
                <td style={{ width: 28 }}><input type="checkbox" aria-label={`Select ${nameOf(r)}`} checked={picked.includes(refOf(r))} onChange={() => toggle(refOf(r))} /></td>
                <td><a href={href('/timeline', { q: nameOf(r).replace(/^(Dr|Prof|A\/Prof|Mr|Mrs|Ms)\.?\s+/i, '') })}>{nameOf(r)}</a>{detailOf(r) && <div className="small muted">{detailOf(r)}</div>}</td>
                <td className="small">{summary(uses.get(refOf(r)))}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </section>
    );
  };

  return (
    <>
      <div className="toolbar">
        <h1>Doctors and clinics</h1>
        <input type="search" placeholder="Filter by name" value={q} onChange={(e) => setQ(e.target.value)} />
      </div>
      {result && <div className={result.kind === 'ok' ? 'notice ok' : 'notice bad'}>{result.text}</div>}

      {picked.length > 0 && (
        <section className="card merge">
          <h2>Merge duplicates</h2>
          {picked.length < 2 ? <p className="muted small">Tick a second record that is the same {pickedRecords[0]?.resourceType === 'Organization' ? 'practice' : 'person'} to merge them.</p>
            : !sameKind ? <p className="err small">Pick only clinicians or only practices.</p>
            : (
              <>
                <p className="small">Which record should stay? Everything that points to the others moves to it. The others are kept, marked inactive, and can be restored from their history.</p>
                {pickedRecords.map((r) => (
                  <label key={refOf(r)} className="radio">
                    <input type="radio" name="keep" checked={keep === refOf(r)} onChange={() => setKeep(refOf(r))} disabled={!!progress} />
                    <span><b>{nameOf(r)}</b> <span className="muted small">{detailOf(r)} · {summary(uses.get(refOf(r)))} · {refOf(r)}</span></span>
                  </label>
                ))}
                <p>
                  <button className="btn" disabled={!keep || !!progress} onClick={() => void merge()}>{progress ?? `Merge into ${nameOf(byRef.get(keep) ?? {})}`}</button>{' '}
                  <button className="btn ghost" disabled={!!progress} onClick={() => { setPicked([]); setKeep(''); }}>Cancel</button>
                </p>
              </>
            )}
        </section>
      )}

      {table(practitioners, 'Clinicians')}
      {table(organizations, 'Practices, labs and hospitals')}
    </>
  );
}
