import { useMemo } from 'react';
import { cached, searchAll } from '../fhir';
import { DEVICE_TAGS } from '../data';
import { fmtDate, fmtValue, latest, loadTests, isEnteredInError } from '../data';
import { useLoad } from '../useLoad';
import { href } from '../router';
import { loadEvents } from './Timeline';
import { loadMedRequests, medName } from './Home';
import { docHref } from './Document';
import { decodeBase64Utf8 } from '../Markdown';

interface DocText { type: string; id: string; title: string; date?: string; text: string }

/** Full text of every stored note and report, for searching. Held in memory for this session only. */
function loadDocTexts(): Promise<DocText[]> {
  return cached('doctexts', async () => {
    const [docs, reps] = await Promise.all([
      searchAll<fhir4.DocumentReference>('DocumentReference', { _count: '100', '_tag:not': DEVICE_TAGS }),
      searchAll<fhir4.DiagnosticReport>('DiagnosticReport', { _count: '100' }),
    ]);
    const out: DocText[] = [];
    const body = (atts: (fhir4.Attachment | undefined)[]) => atts.map((a) => {
      try { return a?.data && (a.contentType ?? '').startsWith('text/') ? decodeBase64Utf8(a.data) : ''; } catch { return ''; }
    }).join('\n');
    for (const d of docs) out.push({ type: 'DocumentReference', id: d.id!, title: d.description ?? d.type?.text ?? 'Document', date: d.context?.period?.start ?? d.date, text: body((d.content ?? []).map((c) => c.attachment)) });
    for (const r of reps) out.push({ type: 'DiagnosticReport', id: r.id!, title: r.code?.text ?? 'Report', date: r.effectiveDateTime, text: `${r.conclusion ?? ''}\n${body(r.presentedForm ?? [])}` });
    return out;
  });
}

function snippet(text: string, q: string): string {
  const i = text.toLowerCase().indexOf(q);
  if (i < 0) return '';
  const a = Math.max(0, i - 60), b = Math.min(text.length, i + q.length + 90);
  return (a ? '…' : '') + text.slice(a, b).replace(/\s+/g, ' ').replace(/[*|#>\[\]]/g, '') + (b < text.length ? '…' : '');
}

export function Search({ q }: { q: string }) {
  const ql = q.trim().toLowerCase();
  const data = useLoad(async () => ({
    tests: await loadTests(),
    events: await loadEvents(),
    reqs: await loadMedRequests(),
    statements: await cached('medstatements', () => searchAll<fhir4.MedicationStatement>('MedicationStatement')),
    conditions: await cached('conditions', () => searchAll<fhir4.Condition>('Condition')),
    people: await cached('people', async () => [
      ...(await searchAll<fhir4.Practitioner>('Practitioner')).map((p) => ({ id: p.id!, kind: 'Clinician', name: p.name?.[0]?.text ?? [p.name?.[0]?.prefix?.join(' '), p.name?.[0]?.given?.join(' '), p.name?.[0]?.family].filter(Boolean).join(' ') })),
      ...(await searchAll<fhir4.Organization>('Organization')).map((o) => ({ id: o.id!, kind: 'Practice', name: o.name ?? '' })),
    ]),
    docs: await loadDocTexts(),
  }));

  const r = useMemo(() => {
    if (!data.data || ql.length < 2) return null;
    const d = data.data;
    const has = (s?: string) => !!s && s.toLowerCase().includes(ql);
    const meds = new Map<string, { name: string; count: number; last: string }>();
    for (const m of d.reqs) {
      if (isEnteredInError(m) || !has(medName(m))) continue;
      const k = m.medicationReference?.reference ?? medName(m);
      const g = meds.get(k) ?? { name: medName(m), count: 0, last: '' };
      g.count++; if ((m.authoredOn ?? '') > g.last) g.last = m.authoredOn ?? '';
      meds.set(k, g);
    }
    const eventKeys = new Set<string>();
    const events = d.events.filter((e) => has(e.title) || has(e.who) || has(e.detail));
    events.forEach((e) => eventKeys.add(`${e.type}/${e.id}`));
    return {
      tests: d.tests.filter((t) => has(t.name) || (!!t.full && has(t.full)) || (t.loinc && t.loinc === ql)),
      statements: d.statements.filter((s) => has(s.medicationCodeableConcept?.text) || has(s.medicationReference?.display)),
      meds: [...meds.values()].sort((a, b) => b.last.localeCompare(a.last)),
      conditions: d.conditions.filter((c) => has(c.code?.text) || c.note?.some((n) => has(n.text))),
      people: d.people.filter((p) => has(p.name)),
      events,
      // Notes and reports whose text mentions it, beyond those already matched by title
      docs: d.docs.filter((x) => has(x.text) && !eventKeys.has(`${x.type}/${x.id}`)).sort((a, b) => (b.date ?? '').localeCompare(a.date ?? '')),
    };
  }, [data.data, ql]);

  if (ql.length < 2) return <><h1>Search</h1><p className="muted">Type at least two letters in the search box.</p></>;
  if (data.loading) return <><h1>Search</h1><p className="muted">Searching the whole record…</p></>;
  if (data.error) return <p className="err">{data.error}</p>;
  const total = r ? r.tests.length + r.statements.length + r.meds.length + r.conditions.length + r.people.length + r.events.length + r.docs.length : 0;

  return (
    <>
      <h1>Search: “{q}” <span className="muted small">{total} matches</span></h1>
      {r && total === 0 && <p className="muted">Nothing in the record mentions that.</p>}
      {r && r.tests.length > 0 && (
        <section className="card"><h2>Tests <span className="muted small">{r.tests.length}</span></h2>
          <table className="list"><tbody>{r.tests.map((t) => { const p = latest(t); return (
            <tr key={t.key}><td><a href={href('/trend', { k: t.key })}>{t.name}</a>{t.full && <span className="muted small full-name"> {t.full}</span>}</td><td className="muted small">{t.panel}</td>
              <td className="right nowrap"><b className={p.flag ? 'bad' : ''}>{fmtValue(p)}</b> {p.unit} <span className="muted small">{fmtDate(p.date)}</span></td></tr>); })}
          </tbody></table></section>
      )}
      {r && (r.statements.length > 0 || r.meds.length > 0) && (
        <section className="card"><h2>Medicines <span className="muted small">{r.statements.length + r.meds.length}</span></h2>
          <table className="list"><tbody>
            {r.statements.map((s) => <tr key={s.id}><td><a href="#/medications">{s.medicationCodeableConcept?.text ?? s.medicationReference?.display}</a></td><td className="small">{s.dosage?.[0]?.text}</td><td className="right small muted">{s.status === 'active' ? 'taking now' : s.status}</td></tr>)}
            {r.meds.map((m) => <tr key={m.name}><td><a href="#/medications">{m.name}</a></td><td className="small muted">{m.count} script{m.count > 1 ? 's' : ''}</td><td className="right small muted">last {fmtDate(m.last)}</td></tr>)}
          </tbody></table></section>
      )}
      {r && r.conditions.length > 0 && (
        <section className="card"><h2>Conditions <span className="muted small">{r.conditions.length}</span></h2>
          <table className="list"><tbody>{r.conditions.map((c) => (
            <tr key={c.id}><td><a href="#/conditions">{c.code?.text}</a></td><td className="small muted">{c.clinicalStatus?.coding?.[0]?.code}</td><td className="right small">{fmtDate(c.onsetDateTime)}</td></tr>))}
          </tbody></table></section>
      )}
      {r && r.people.length > 0 && (
        <section className="card"><h2>Clinicians and practices <span className="muted small">{r.people.length}</span></h2>
          <table className="list"><tbody>{r.people.map((p) => (
            <tr key={p.kind + p.id}><td><a href={href('/timeline', { q: p.name.replace(/^(Dr|Mr|Ms|Mrs|Prof|A\/Prof)\.?\s+/i, '') })}>{p.name}</a></td><td className="small muted">{p.kind}</td></tr>))}
          </tbody></table></section>
      )}
      {r && r.events.length > 0 && (
        <section className="card"><h2>Timeline <span className="muted small">{r.events.length}</span></h2>
          <table className="list timeline"><tbody>{r.events.slice(0, 100).map((e) => (
            <tr key={`${e.type}/${e.id}`}><td className="nowrap small">{fmtDate(e.date)}</td><td><span className={`kind k-${e.type}`}>{e.kind}</span></td>
              <td>{e.link ? <a href={e.link}>{e.title}</a> : e.title}{e.who && <span className="muted"> · {e.who}</span>}
                <div className="muted small clamp">{snippet(`${e.title} ${e.detail ?? ''}`, ql) || e.detail}</div></td></tr>))}
          </tbody></table>
          {r.events.length > 100 && <p className="muted small">Showing the first 100.</p>}</section>
      )}
      {r && r.docs.length > 0 && (
        <section className="card"><h2>Mentioned in notes and reports <span className="muted small">{r.docs.length}</span></h2>
          <table className="list"><tbody>{r.docs.slice(0, 100).map((x) => (
            <tr key={`${x.type}/${x.id}`}><td className="nowrap small">{fmtDate(x.date)}</td>
              <td><a href={docHref(x.type, x.id)}>{x.title}</a><div className="muted small">{snippet(x.text, ql)}</div></td></tr>))}
          </tbody></table>
          {r.docs.length > 100 && <p className="muted small">Showing the first 100.</p>}</section>
      )}
    </>
  );
}
