import { useMemo } from 'react';
import { useSticky } from '../nav';
import { cached, searchAll } from '../fhir';
import { fmtDate, isEnteredInError } from '../data';
import { useLoad } from '../useLoad';
import { href } from '../router';

export interface Event {
  id: string; type: string; kind: string; date: string; title: string; who?: string; detail?: string; link?: string;
}

const KINDS: Record<string, string> = {
  Encounter: 'Visit', DocumentReference: 'Letter or document', DiagnosticReport: 'Report',
  ServiceRequest: 'Request or referral', Immunization: 'Immunisation', Procedure: 'Procedure',
};

function text(cc?: fhir4.CodeableConcept) { return cc?.text ?? cc?.coding?.[0]?.display ?? ''; }

export function loadEvents(): Promise<Event[]> {
  return cached('events', async () => {
    const [enc, docs, reps, reqs, imm, proc] = await Promise.all([
      searchAll<fhir4.Encounter>('Encounter'),
      searchAll<fhir4.DocumentReference>('DocumentReference', { _elements: 'type,date,description,author,status,context' }),
      searchAll<fhir4.DiagnosticReport>('DiagnosticReport', { _elements: 'code,effectiveDateTime,effectivePeriod,performer,conclusion,status,category' }),
      searchAll<fhir4.ServiceRequest>('ServiceRequest', { _elements: 'code,authoredOn,requester,status,performer' }),
      searchAll<fhir4.Immunization>('Immunization'),
      searchAll<fhir4.Procedure>('Procedure'),
    ]);
    const ev: Event[] = [];
    // The consultation note behind each visit, so the visit can open it
    const noteByEncounter = new Map<string, string>();
    for (const d of docs) for (const e of d.context?.encounter ?? []) if (e.reference) noteByEncounter.set(e.reference, d.id!);
    const push = (r: fhir4.Resource, date: string | undefined, title: string, who?: string, detail?: string) => {
      if (!date || isEnteredInError(r as { status?: string })) return;
      const note = r.resourceType === 'Encounter' ? noteByEncounter.get(`Encounter/${r.id}`) : undefined;
      const link = r.resourceType === 'DocumentReference' || r.resourceType === 'DiagnosticReport'
        ? href('/doc', { t: r.resourceType, id: r.id! })
        : note ? href('/doc', { t: 'DocumentReference', id: note }) : undefined;
      ev.push({ id: r.id!, type: r.resourceType, kind: KINDS[r.resourceType], date, title, who, detail, link });
    };
    for (const e of enc) push(e, e.period?.start, e.serviceType?.text ?? text(e.type?.[0]) ?? 'Visit',
      e.participant?.[0]?.individual?.display ?? e.serviceProvider?.display, e.reasonCode?.[0]?.text);
    // A consultation note is the source text of a visit already listed, so it isn't shown twice
    const encIds = new Set(enc.map((e) => `Encounter/${e.id}`));
    for (const d of docs) {
      if (d.context?.related?.length) continue; // a file attached to a result or report is shown there, not as an entry of its own
      if (d.context?.encounter?.some((r) => r.reference && encIds.has(r.reference))) continue;
      push(d, d.context?.period?.start ?? d.date, d.description ?? text(d.type), d.author?.[0]?.display, text(d.type));
    }
    for (const r of reps) push(r, r.effectiveDateTime ?? r.effectivePeriod?.start, text(r.code), r.performer?.[0]?.display, r.conclusion);
    for (const s of reqs) push(s, s.authoredOn, text(s.code), s.requester?.display, s.performer?.[0]?.display ? `To ${s.performer[0].display}` : undefined);
    for (const i of imm) push(i, i.occurrenceDateTime, text(i.vaccineCode), i.performer?.[0]?.actor?.display, i.note?.[0]?.text);
    for (const p of proc) push(p, p.performedDateTime ?? p.performedPeriod?.start ?? p.performedString, text(p.code),
      p.performer?.[0]?.actor?.display, p.note?.map((n) => n.text).join(' '));
    return ev.sort((a, b) => b.date.localeCompare(a.date));
  });
}

export function Timeline({ initialQ = '' }: { initialQ?: string }) {
  const data = useLoad(loadEvents);
  const [types, setTypes] = useSticky<string[]>('timeline:types', []);
  const [year, setYear] = useSticky('timeline:year', '');
  const [q, setQ] = useSticky(`timeline:q:${initialQ}`, initialQ);

  const years = useMemo(() => [...new Set((data.data ?? []).map((e) => e.date.slice(0, 4)))].sort().reverse(), [data.data]);
  const shown = useMemo(() => {
    const ql = q.trim().toLowerCase();
    return (data.data ?? []).filter((e) =>
      (!types.length || types.includes(e.type)) && (!year || e.date.startsWith(year)) &&
      (!ql || `${e.title} ${e.who ?? ''} ${e.detail ?? ''}`.toLowerCase().includes(ql)));
  }, [data.data, types, year, q]);

  const toggle = (t: string) => setTypes((x) => (x.includes(t) ? x.filter((y) => y !== t) : [...x, t]));

  let lastYear = '';
  return (
    <>
      <div className="toolbar">
        <h1>Timeline of visits</h1>
        <input type="search" placeholder="Search visits, letters, clinicians" value={q} onChange={(e) => setQ(e.target.value)} />
        <select value={year} onChange={(e) => setYear(e.target.value)}>
          <option value="">All years</option>
          {years.map((y) => <option key={y}>{y}</option>)}
        </select>
      </div>
      <div className="chips">
        {Object.entries(KINDS).map(([t, label]) => (
          <button key={t} className={`chip ${types.includes(t) ? 'on' : ''}`} onClick={() => toggle(t)}>
            {label} <span className="muted">{(data.data ?? []).filter((e) => e.type === t).length}</span>
          </button>
        ))}
      </div>
      {data.loading && <p className="muted">Loading…</p>}
      {data.error && <p className="err">{data.error}</p>}
      <section className="card">
        <p className="muted small">{shown.length} entries</p>
        <table className="list timeline">
          <tbody>
            {shown.slice(0, 400).map((e) => {
              const y = e.date.slice(0, 4);
              const head = y !== lastYear ? (lastYear = y, <tr key={`y${y}`} className="year"><td colSpan={3}>{y}</td></tr>) : null;
              return [head, (
                <tr key={`${e.type}/${e.id}`}>
                  <td className="nowrap small">{fmtDate(e.date)}</td>
                  <td><span className={`kind k-${e.type}`}>{e.kind}</span></td>
                  <td>{e.link ? <a href={e.link}>{e.title}</a> : e.title}{e.who && <span className="muted"> · {e.who}</span>}
                    {e.detail && <div className="muted small clamp">{e.detail}</div>}</td>
                </tr>
              )];
            })}
          </tbody>
        </table>
        {shown.length > 400 && <p className="muted small">Showing the first 400. Narrow by year or type to see the rest.</p>}
      </section>
    </>
  );
}
