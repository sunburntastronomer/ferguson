import { useRef, useState } from 'react';
import { cached, clearCache, reportQuality, searchAll, validate } from '../fhir';
import { fmtDate, isDraft, isEnteredInError, loadObservations, testKeyOf, effectiveDate } from '../data';
import { useLoad } from '../useLoad';
import { href } from '../router';
import { loadGenomics } from './Genomics';
import { LoincReview } from "./LoincReview";
import { CodeReview } from "./CodeReview";
import { loadAllergies } from './Allergies';

interface QualityItem { ref: string; kind: string; title: string; messages: string[]; when: string }
type R = any;

const norm = (s: string) => s.toLowerCase().replace(/\b(dr|prof|professor|a\/prof|mr|mrs|ms|assoc)\b\.?/g, '').replace(/[^a-z0-9]+/g, ' ').trim();
const nameOf = (r: R) => r.resourceType === 'Practitioner'
  ? r.name?.[0]?.text ?? [r.name?.[0]?.given?.join(' '), r.name?.[0]?.family].filter(Boolean).join(' ')
  : r.name ?? '';

function titleOf(r: R): string {
  return r.code?.text ?? r.medicationCodeableConcept?.text ?? r.vaccineCode?.text ?? r.code?.coding?.[0]?.display ?? `${r.resourceType}/${r.id}`;
}
const CHECKED = ['Condition', 'MedicationStatement', 'Immunization', 'Observation'];

export function Quality() {
  const [nonce, setNonce] = useState(0);
  const data = useLoad(async () => {
    const [obs, conditions, practitioners, organizations, list, docs, allergies] = await Promise.all([
      Promise.all([loadObservations(), loadGenomics()]).then(([o, g]) => ({ o, gx: [...g.genes, ...g.guidance] })),
      cached('conditions-all', () => searchAll<fhir4.Condition>('Condition')),
      cached('practitioners', () => searchAll<fhir4.Practitioner>('Practitioner')),
      cached('organizations', () => searchAll<fhir4.Organization>('Organization')),
      fetch('/api/quality').then((r) => r.json() as Promise<QualityItem[]>),
      cached('files-with-names', () => searchAll<fhir4.DocumentReference>('DocumentReference', { 'related:missing': 'false', _elements: 'status,context,description' })),
      loadAllergies(),
    ]);
    return { obs: obs.o, gx: obs.gx, conditions, practitioners, organizations, list, docs, allergies };
  }, [nonce]);
  const [progress, setProgress] = useState<{ done: number; total: number; found: number } | null>(null);
  const stop = useRef(false);

  if (data.loading && !data.data) return <p className="muted">Loading…</p>;
  if (data.error) return <p className="err">{data.error}</p>;
  const d = { ...data.data!, list: data.data!.list.filter((x) => x.kind !== "loinc-skip" && x.kind !== "code-skip") };

  const noStatus = d.conditions.filter((c) => !c.clinicalStatus && !c.verificationStatus?.coding?.some((x) => x.code === 'entered-in-error'))
    .sort((a, b) => (b.recordedDate ?? '').localeCompare(a.recordedDate ?? ''));

  const liveObs = d.obs.filter((o) => !isEnteredInError(o));
  const noLoinc = new Map<string, { name: string; key: string; count: number; last: string }>();
  for (const o of liveObs) {
    const k = testKeyOf(o);
    if (k.loinc) continue;
    const g = noLoinc.get(k.key) ?? { name: k.name, key: k.key, count: 0, last: '' };
    g.count++; const dt = effectiveDate(o) ?? ''; if (dt > g.last) g.last = dt;
    noLoinc.set(k.key, g);
  }
  const noLoincRows = [...noLoinc.values()].sort((a, b) => b.count - a.count);
  const noLoincTotal = noLoincRows.reduce((n, g) => n + g.count, 0);

  const noValue = liveObs.filter((o) => !effectiveDate(o) || (o.valueQuantity == null && o.valueString == null && o.valueCodeableConcept == null && !o.component?.length));
  const drafts = [...liveObs, ...d.gx, ...d.conditions, ...d.allergies].filter((r) => isDraft(r));
  // Drafts grouped by the stored document each was read from, newest document first
  const sourceOf = new Map<string, { id: string; name: string }>();
  for (const doc of d.docs) if (doc.status === 'current') for (const r of doc.context?.related ?? []) if (r.reference) sourceOf.set(r.reference, { id: doc.id!, name: doc.description ?? 'Stored document' });
  const draftGroups = new Map<string, { id?: string; name: string; items: R[] }>();
  for (const r of drafts as R[]) {
    const src = sourceOf.get(`${r.resourceType}/${r.id}`);
    const k = src?.id ?? '';
    const g = draftGroups.get(k) ?? { id: src?.id, name: src?.name ?? 'No stored document', items: [] };
    g.items.push(r); draftGroups.set(k, g);
  }
  const draftList = [...draftGroups.values()].sort((a, b) => (a.id ? 0 : 1) - (b.id ? 0 : 1) || b.name.localeCompare(a.name));
  const draftValue = (r: R) => r.valueQuantity ? `${r.valueQuantity.value} ${r.valueQuantity.unit ?? ''}` : r.valueString ?? r.valueCodeableConcept?.text ?? '';

  const dupes: { name: string; items: R[] }[] = [];
  for (const group of [d.practitioners as R[], d.organizations as R[]]) {
    const by = new Map<string, R[]>();
    for (const p of group) { if (p.active === false) continue; const k = norm(nameOf(p)); if (k) by.set(k, [...(by.get(k) ?? []), p]); }
    for (const items of by.values()) if (items.length > 1) dupes.push({ name: nameOf(items[0]), items });
  }

  // Conditions that look like the same thing recorded twice: they share a distinctive word
  const STOP = new Set(['chronic', 'severe', 'recurrent', 'controlled', 'well', 'with', 'without', 'previous', 'persistent', 'despite', 'acute', 'normal',
    'function', 'related', 'marked', 'possible', 'partial', 'left', 'right', 'most', 'recently', 'currently', 'only', 'frequent', 'disorder', 'injury', 'tissue', 'posterior', 'detachment', 'vitreous']);
  const SAME: Record<string, string> = { oesophagitis: 'barrett', oesophagus: 'barrett', barretts: 'barrett', apnoea: 'apnoea', osa: 'apnoea', cpap: 'apnoea', reflux: 'gord',
    depression: 'depression', anxiety: 'depression', rhinosinusitis: 'rhinitis', sinusitis: 'rhinitis', polyposis: 'polyps', dyslipidaemia: 'cholesterol', tga: 'amnesia' };
  const words = (c: fhir4.Condition) => new Set((c.code?.text ?? '').toLowerCase().replace(/[’']/g, '').split(/[^a-z]+/)
    .filter((w) => (w.length >= 5 || SAME[w]) && !STOP.has(w)).map((w) => SAME[w] ?? w));
  const liveConditions = d.conditions.filter((c) => !c.verificationStatus?.coding?.some((x) => x.code === 'entered-in-error'));
  const byWord = new Map<string, fhir4.Condition[]>();
  for (const c of liveConditions) for (const w of words(c)) byWord.set(w, [...(byWord.get(w) ?? []), c]);
  const repeatGroups: { word: string; items: fhir4.Condition[] }[] = [];
  const seenSets = new Set<string>();
  for (const [word, items] of [...byWord.entries()].sort((a, b) => b[1].length - a[1].length)) {
    if (items.length < 2) continue;
    const k = items.map((i) => i.id).sort().join();
    if (seenSets.has(k)) continue;
    seenSets.add(k);
    repeatGroups.push({ word, items });
  }

  async function checkAll() {
    stop.current = false;
    const all: R[] = [];
    for (const t of CHECKED) all.push(...(t === 'Observation' ? d.obs : await searchAll<fhir4.Resource>(t)));
    const todo = all.filter((r) => !isEnteredInError(r) && !r.verificationStatus?.coding?.some((x: R) => x.code === 'entered-in-error'));
    let found = 0;
    setProgress({ done: 0, total: todo.length, found });
    for (let i = 0; i < todo.length && !stop.current; i++) {
      const r = todo[i];
      try {
        const issues = await validate(r);
        if (issues.length) found++;
        // Only talk to the list when there is something to add, or something already on it to clear
        if (issues.length || d.list.some((x) => x.ref === `${r.resourceType}/${r.id}`)) {
          await reportQuality(`${r.resourceType}/${r.id}`, titleOf(r), issues.map((x) => x.text));
        }
      } catch { /* carry on with the rest */ }
      if (i % 5 === 4 || i === todo.length - 1) setProgress({ done: i + 1, total: todo.length, found });
    }
    setProgress(null);
    setNonce((n) => n + 1);
  }

  const questions = d.list.filter((x) => x.kind === 'question');
  const checks = d.list.filter((x) => x.kind !== 'question');
  const total = repeatGroups.length + noStatus.length +noLoincRows.length + d.list.length + dupes.length + noValue.length + drafts.length;

  return (
    <>
      <div className="toolbar"><h1>Data to check</h1><span className="muted small">{total} things to look at. None of them is urgent.</span></div>

      <details className="card fold">
        <summary><h2>Questions for you <span className="muted small">{questions.length}</span></h2></summary>
        <p className="muted small">Things found while loading documents that only you can settle. Tell Claude your answer, or open the record and change it yourself.</p>
        {questions.length === 0 ? <p className="muted small">None.</p> : (
          <table className="list"><tbody>
            {questions.map((q) => {
              const [t, id] = q.ref.split('/');
              return (
                <tr key={q.ref}><td>{q.title}<div className="muted small">{q.messages.map((m, i) => <div key={i}>{m}</div>)}</div></td>
                  <td className="small nowrap">{fmtDate(q.when)}</td>
                  <td className="small right">{['Condition', 'MedicationStatement', 'Immunization', 'Observation'].includes(t) && <a href={href('/edit', { t, id })}>Open</a>}</td></tr>
              );
            })}
          </tbody></table>
        )}
      </details>

      <details className="card fold">
        <summary><h2>Conditions with no status <span className="muted small">{noStatus.length}</span></h2></summary>
        <p className="muted small">These came from letters that listed a problem without saying whether it was current. Open one and set Current, Resolved or another status.</p>
          <table className="list"><tbody>
            {noStatus.map((c) => (
              <tr key={c.id}><td>{c.code?.text}</td><td className="small nowrap">{fmtDate(c.recordedDate)}</td><td className="small">{c.asserter?.display}</td>
                <td className="small right"><a href={href('/edit', { t: 'Condition', id: c.id! })}>Set status</a></td></tr>
            ))}
          </tbody></table>
      </details>

      <details className="card fold">
        <summary><h2>Conditions that may be the same thing twice <span className="muted small">{repeatGroups.length}</span></h2></summary>
        <p className="muted small">Each condition should be recorded once, under the clinician who first diagnosed it. These share a word in their names, so check whether a later letter was only repeating the history.</p>
        {repeatGroups.length === 0 ? <p className="muted small">None found.</p> : (
          <>
            {repeatGroups.map((g) => (
              <table className="list" key={g.word + g.items[0].id}><tbody>
                {g.items.map((c) => (
                  <tr key={c.id}><td>{c.code?.text}</td><td className="small nowrap">{fmtDate(c.recordedDate)}</td><td className="small">{c.asserter?.display}</td>
                    <td className="small right"><a href={href('/edit', { t: 'Condition', id: c.id! })}>Open</a></td></tr>
                ))}
              </tbody></table>
            ))}
          </>
        )}
      </details>

      <CodeReview onChanged={() => { clearCache(); setNonce((n) => n + 1); }} />

      <LoincReview onChanged={() => { clearCache(); setNonce((n) => n + 1); }} />

      <details className="card fold">
        <summary><h2>Possible duplicate people and places <span className="muted small">{dupes.length}</span></h2></summary>
        {dupes.length === 0 ? <p className="muted small">No two clinicians or practices share a name.</p> : (
          <table className="list"><tbody>
            {dupes.map((g) => (
              <tr key={g.items.map((i) => i.id).join()}><td>{g.name}</td><td className="small muted">{g.items.length} {g.items[0].resourceType === 'Practitioner' ? 'clinician' : 'practice'} records</td>
                <td className="small right"><a href={href('/people', { q: g.name })}>Review</a></td></tr>
            ))}
          </tbody></table>
        )}
      </details>

      <details className="card fold">
        <summary><h2>Profile check <span className="muted small">{checks.length}</span></h2></summary>
        <p className="muted small">
          Each record is checked against its AU Core profile when you open it for editing. You can also check every condition, medicine, immunisation and result in one go; it reads only, changes nothing, and takes a few minutes.
        </p>
        {progress
          ? <p>Checked {progress.done} of {progress.total}, {progress.found} with something to fix. <button className="btn ghost small" onClick={() => { stop.current = true; }}>Stop</button></p>
          : <p><button className="btn ghost" onClick={() => void checkAll()}>Check every record now</button></p>}
        {checks.length > 0 && (
          <table className="list">
            <thead><tr><th>Record</th><th>What the check said</th><th>Found</th><th></th></tr></thead>
            <tbody>
              {checks.map((q) => {
                const [t, id] = q.ref.split('/');
                return (
                  <tr key={q.ref}><td>{q.title}<div className="muted small">{q.ref}</div></td>
                    <td className="small">{q.messages.map((m, i) => <div key={i}>{m}</div>)}</td>
                    <td className="small nowrap">{fmtDate(q.when)}</td>
                    <td className="small right"><a href={href('/edit', { t, id })}>Open</a></td></tr>
                );
              })}
            </tbody>
          </table>
        )}
      </details>

      <details className="card fold">
        <summary><h2>Read from a document, still to check <span className="muted small">{drafts.length}</span></h2></summary>
        <p className="muted small">These were read from a document automatically. Compare each with its PDF, then open it and clear the "to check" mark, or correct it.</p>
        {drafts.length === 0 ? <p className="muted small">None.</p> : draftList.map((g) => (
          <details className="fold" key={g.id ?? 'none'}>
            <summary><b>{g.name}</b> <span className="muted small">{g.items.length}</span>{g.id && <> <a className="small" href={href('/file', { id: String(g.id) })}>PDF</a></>}</summary>
            <table className="list"><tbody>
              {g.items.map((r: R) => (
                <tr key={r.resourceType + r.id}><td>{titleOf(r)}</td><td className="small">{draftValue(r)}</td>
                  <td className="small nowrap">{fmtDate(r.resourceType === 'Observation' ? effectiveDate(r) : r.recordedDate)}</td>
                  <td className="small right"><a href={href('/edit', { t: r.resourceType, id: r.id })}>Open</a></td></tr>
              ))}
            </tbody></table>
          </details>
        ))}
      </details>

      {noValue.length > 0 && (
        <details className="card fold">
          <summary><h2>Results with no value or no date <span className="muted small">{noValue.length}</span></h2></summary>
          {noValue.length > 0 && <>
            <table className="list"><tbody>
              {noValue.slice(0, 50).map((o) => (
                <tr key={o.id}><td>{o.code?.text}</td><td className="small nowrap">{fmtDate(effectiveDate(o))}</td>
                  <td className="small right"><a href={href('/edit', { t: 'Observation', id: o.id! })}>Open</a></td></tr>
              ))}
            </tbody></table>
          </>}
        </details>
      )}
    </>
  );
}
