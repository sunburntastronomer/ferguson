import { useState } from 'react';
import { cached, clearCache, read, save, searchAll } from '../fhir';
import { fmtDate, isEnteredInError } from '../data';
import { useLoad } from '../useLoad';
import { href } from '../router';
import { loadCare } from './CarePlan';
import { loadFiles } from './Trend';
import { loadAllergies } from './Allergies';
import { categoryText, clinicalOf, reactionsOf, verificationOf } from '../allergy';
import { APPROACHES, approachOf, ORDER_URL, orderOf, stName } from '../data';

function text(cc?: fhir4.CodeableConcept) { return cc?.text ?? cc?.coding?.[0]?.display ?? ''; }
function status(c: fhir4.Condition) { return c.clinicalStatus?.coding?.[0]?.code ?? 'unrecorded'; }
function onset(c: fhir4.Condition) {
  return c.onsetDateTime ? fmtDate(c.onsetDateTime) : c.onsetString ?? (c.onsetAge ? `age ${c.onsetAge.value}` : c.onsetPeriod?.start ? fmtDate(c.onsetPeriod.start) : '');
}

const GROUPS: { label: string; statuses: string[] }[] = [
  { label: 'Current', statuses: ['active', 'recurrence', 'relapse'] },
  { label: 'In remission', statuses: ['remission'] },
  { label: 'Resolved', statuses: ['resolved', 'inactive'] },
  { label: 'Status not recorded', statuses: ['unrecorded'] },
];

export function Conditions() {
  const data = useLoad(() => cached('conditions-page', async () => ({
    conditions: (await searchAll<fhir4.Condition>('Condition')).filter((c) => !c.verificationStatus?.coding?.some((x) => x.code === 'entered-in-error')),
    allergies: await loadAllergies(),
    family: await searchAll<fhir4.FamilyMemberHistory>('FamilyMemberHistory'),
    imms: (await searchAll<fhir4.Immunization>('Immunization')).filter((i) => !isEnteredInError(i)),
    procs: (await searchAll<fhir4.Procedure>('Procedure')).filter((p) => !isEnteredInError(p)),
    care: await loadCare(),
    files: await loadFiles(),
  })));

  const [ids, setIds] = useState<string[] | null>(null); // your order while it is being changed
  const [ordering, setOrdering] = useState(false);
  const [orderMsg, setOrderMsg] = useState('');
  if (data.loading) return <p className="muted">Loading…</p>;
  if (data.error) return <p className="err">{data.error}</p>;
  const d = data.data!;
  // Your own order first; anything not yet placed follows, newest onset first
  const byOnset = (a: fhir4.Condition, b: fhir4.Condition) =>
    (b.onsetDateTime ?? b.recordedDate ?? '').localeCompare(a.onsetDateTime ?? a.recordedDate ?? '');
  const sortOnset = (a: fhir4.Condition, b: fhir4.Condition) =>
    ids ? ids.indexOf(a.id!) - ids.indexOf(b.id!) : orderOf(a) - orderOf(b) || byOnset(a, b);
  const groupRows = (statuses: string[]) => d.conditions.filter((c) => statuses.includes(status(c))).sort(sortOnset);
  const move = (statuses: string[], id: string, by: number) => {
    // Work on the whole list so every group keeps its place, moving only within the one group
    const all = GROUPS.flatMap((g) => groupRows(g.statuses).map((c) => c.id!));
    const grp = groupRows(statuses).map((c) => c.id!);
    const i = grp.indexOf(id), j = by === -99 ? 0 : i + by;
    if (i < 0 || j < 0 || j >= grp.length) return;
    grp.splice(i, 1); grp.splice(j, 0, id);
    let k = 0; setIds(all.map((x) => (grp.includes(x) ? grp[k++] : x))); setOrderMsg('');
  };
  async function saveOrder() {
    if (!ids) return;
    setOrderMsg('Saving…');
    try {
      for (const [i, id] of ids.entries()) {
        const c = d.conditions.find((x) => x.id === id);
        if (!c || orderOf(c) === i + 1) continue;
        const fresh = await read<fhir4.Condition>('Condition', id);
        fresh.extension = [...(fresh.extension ?? []).filter((e) => e.url !== ORDER_URL), { url: ORDER_URL, valueInteger: i + 1 }];
        await save(fresh, 'Set the order of conditions');
      }
      clearCache(); setOrderMsg('Order saved.'); setOrdering(false);
    } catch (e) { setOrderMsg(`Not saved: ${(e as Error).message}`); }
  }

  return (
    <>
      <div className="toolbar">
        <h1>Conditions and history</h1>
        <a className="btn ghost" href="#/care">Care plan</a>
        <a className="btn ghost" href={href('/new', { t: 'Condition' })}>Add condition</a>
      </div>

      <section className="card">
        <h2>Problem list <span className="muted small">{d.conditions.length} conditions</span></h2>
        <p className="small">
          {!ordering && <button type="button" className="btn ghost small" onClick={() => { setOrdering(true); setOrderMsg(''); }}>Change the order</button>}
          {ordering && <><button type="button" className="btn small" disabled={!ids || orderMsg === 'Saving…'} onClick={saveOrder}>Save this order</button> <button type="button" className="btn ghost small" onClick={() => { setIds(null); setOrdering(false); setOrderMsg(''); }}>Cancel</button> <span className="muted">Most important first, within each group.</span></>}
          {orderMsg && <span className="muted"> {orderMsg}</span>}
        </p>
        {GROUPS.map((g) => {
          const rows = groupRows(g.statuses);
          if (!rows.length) return null;
          return (
            <details key={g.label} open={g.label !== 'Status not recorded'}>
              <summary><b>{g.label}</b> <span className="muted small">{rows.length}</span>
                {g.label === 'Status not recorded' && <span className="muted small"> · mostly from letters; these go on the Data to check list</span>}</summary>
              <div className="cond-list">
                {rows.map((c, i) => {
                  const letters = (c.evidence ?? []).flatMap((e) => e.detail ?? []).filter((x) => x.reference?.startsWith('DocumentReference/'));
                  const notes = c.note?.map((n) => n.text).filter(Boolean) ?? [];
                  const who = c.asserter?.display ?? c.recorder?.display;
                  const care = d.care.forCondition(c);
                  const approach = approachOf(c);
                  const more = [notes.length ? 'Notes' : '', letters.length ? `${letters.length} letter${letters.length > 1 ? 's' : ''}` : ''].filter(Boolean).join(' and ');
                  return (
                    <div className="cond" key={c.id}>
                      <div className="cond-head">
                        {ordering && <span className="nowrap"><button type="button" className="order-btn" aria-label="Move up" disabled={i === 0} onClick={() => move(g.statuses, c.id!, -1)}>▲</button><button type="button" className="order-btn" aria-label="Move down" disabled={i === rows.length - 1} onClick={() => move(g.statuses, c.id!, 1)}>▼</button><button type="button" className="order-btn" aria-label="Move to top" disabled={i === 0} onClick={() => move(g.statuses, c.id!, -99)}>Top</button></span>}
                        <span className="cond-name">{text(c.code)}{status(c) === 'recurrence' && <span className="tag">recurring</span>}</span>
                        <a className="small" href={href('/edit', { t: 'Condition', id: c.id! })}>Edit</a>
                      </div>
                      <div className="small muted">{[onset(c) && `Since ${onset(c)}`, who].filter(Boolean).join(' · ')}</div>
                      {approach && !(care.now.length || care.planned.length || care.plans.length || care.device) && <div className="small cond-care"><span className="muted">Plan:</span> <a href="#/care">{APPROACHES[approach.code] ?? approach.code}</a>{approach.note && <span className="muted"> · {approach.note}</span>}</div>}
                      {(care.now.length > 0 || care.planned.length > 0 || care.plans.length > 0 || care.device) && (
                        <div className="small cond-care">
                          {(care.now.length > 0 || care.device) && <div><span className="muted">Treatment:</span> {[care.device?.split(' · ')[0], ...care.now.map(stName)].filter(Boolean).join(', ')}</div>}
                          {care.planned.length > 0 && <div><span className="muted">Planned:</span> {care.planned.map(stName).join(', ')}</div>}
                          {care.plans.map((p) => <div key={p.id}><span className="muted">Plan:</span> <a href="#/care">{p.title}</a></div>)}
                        </div>
                      )}
                      {more && (
                        <details>
                          <summary className="small">{more}</summary>
                          {notes.map((n, i) => <p className="small cond-note" key={i}>{n}</p>)}
                          {letters.length > 0 && (
                            <ul className="small cond-letters">
                              {letters.map((l) => <li key={l.reference}><a href={href('/doc', { t: 'DocumentReference', id: l.reference!.split('/')[1] })}>{l.display}</a></li>)}
                            </ul>
                          )}
                        </details>
                      )}
                    </div>
                  );
                })}
              </div>
            </details>
          );
        })}
      </section>

      <div className="grid">
        <section className="card">
          <h2>Allergies and intolerances <a className="small" href="#/allergies">All details</a></h2>
          {d.allergies.length === 0 && <p className="muted small">None recorded.</p>}
          <table className="list"><tbody>
            {d.allergies.filter((a) => clinicalOf(a) !== 'inactive' && clinicalOf(a) !== 'resolved' && verificationOf(a) !== 'refuted').map((a) => (
              <tr key={a.id}><td>{text(a.code)}{a.criticality === 'high' && <span className="tag bad-tag">high risk</span>}</td><td className="small muted">{[a.type, categoryText(a)].filter(Boolean).join(' · ')}</td>
                <td className="small">{reactionsOf(a).map((r) => r.what).filter(Boolean).join('; ')}</td></tr>
            ))}
          </tbody></table>
        </section>

        <section className="card">
          <h2>Family history</h2>
          <table className="list"><tbody>
            {d.family.map((f) => (
              <tr key={f.id}><td className="nowrap">{text(f.relationship)}{f.bornDate ? <span className="muted small"> b. {f.bornDate}</span> : ''}{f.deceasedDate || f.deceasedBoolean ? <span className="muted small"> (deceased{f.deceasedDate ? ` ${f.deceasedDate}` : ''})</span> : ''}</td>
                <td className="small">{f.condition?.map((c) => text(c.code)).join('; ')}</td></tr>
            ))}
          </tbody></table>
        </section>
      </div>

      <section className="card">
        <h2>Procedures <span className="muted small">{d.procs.length}</span></h2>
        <table className="list"><tbody>
          {d.procs.sort((a, b) => (b.performedDateTime ?? b.performedPeriod?.start ?? '').localeCompare(a.performedDateTime ?? a.performedPeriod?.start ?? '')).map((p) => (
            <tr key={p.id}><td className="nowrap small">{fmtDate(p.performedDateTime ?? p.performedPeriod?.start) || p.performedString}</td>
              <td>{text(p.code)}</td><td className="small">{p.performer?.[0]?.actor?.display}</td>
              <td className="small muted"><div className="clamp">{p.note?.map((n) => n.text).join(' ')}</div></td></tr>
          ))}
        </tbody></table>
      </section>

      <section className="card">
        <h2>Immunisations <span className="muted small">{d.imms.length}</span></h2>
        <table className="list"><tbody>
          {d.imms.sort((a, b) => (b.occurrenceDateTime ?? '').localeCompare(a.occurrenceDateTime ?? '')).map((i) => (
            <tr key={i.id}><td className="nowrap small">{fmtDate(i.occurrenceDateTime)}</td><td>{text(i.vaccineCode)}</td>
              <td className="small">{i.performer?.[0]?.actor?.display ?? i.reportOrigin?.text}</td>
              <td className="small">{d.files.get(`Immunization/${i.id}`) && <a href={href('/file', { id: String(d.files.get(`Immunization/${i.id}`)) })}>PDF</a>}</td>
              <td className="small right"><a href={href('/edit', { t: 'Immunization', id: i.id! })}>Edit</a></td></tr>
          ))}
        </tbody></table>
      </section>
    </>
  );
}
