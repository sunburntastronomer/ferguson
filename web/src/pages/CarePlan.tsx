import { SITE } from '../site';
import { useState } from 'react';
import { cached, clearCache, read, save, searchAll } from '../fhir';
import { APPROACH_URL, APPROACHES, approachOf, byYourOrder, orderOf, fmtDate, isEnteredInError, stName } from '../data';
import { useLoad } from '../useLoad';
import { href } from '../router';

type St = fhir4.MedicationStatement;
const CURRENT = ['active', 'recurrence', 'relapse'];
const condName = (c: fhir4.Condition) => c.code?.text ?? c.code?.coding?.[0]?.display ?? 'Condition';
const condStatus = (c: fhir4.Condition) => c.clinicalStatus?.coding?.[0]?.code ?? 'unrecorded';
const clinician = (s: St) => /Clinician: ([^.]*(?:\.[A-Z][^.]*)?)\./.exec(s.note?.map((n) => n.text).join(' ') ?? '')?.[1]?.trim();
const ACT: Record<string, string> = { 'in-progress': 'under way', 'not-started': 'not started', scheduled: 'scheduled', 'on-hold': 'on hold', completed: 'done', cancelled: 'cancelled', stopped: 'stopped', unknown: '' };

/** Everything the care plan pages need: conditions, what you take, plans and open requests, joined up. */
export function loadCare() {
  return cached('care', async () => {
    const [conditions, statements, plans, requests, cpap] = await Promise.all([
      searchAll<fhir4.Condition>('Condition'),
      searchAll<St>('MedicationStatement'),
      searchAll<fhir4.CarePlan>('CarePlan'),
      searchAll<fhir4.ServiceRequest>('ServiceRequest', { status: 'active,on-hold,draft' }),
      fetch('/api/fhir/Observation?code=urn:x-health-portal:measure%7Ccpap-night&_sort=-date&_count=1&_elements=effectiveDateTime,component').then((r) => r.json()).then((b: fhir4.Bundle) => b.entry?.[0]?.resource as fhir4.Observation | undefined).catch(() => undefined),
    ]);
    const live = conditions.filter((c) => !c.verificationStatus?.coding?.some((x) => x.code === 'entered-in-error'));
    const st = statements.filter((s) => !isEnteredInError(s));
    const now = st.filter((s) => s.status === 'active').sort(byYourOrder);
    const planned = st.filter((s) => s.status === 'intended' || s.status === 'on-hold').sort(byYourOrder);
    const livePlans = plans.filter((p) => ['active', 'on-hold', 'draft'].includes(p.status));
    const reqById = new Map(requests.map((r) => [`ServiceRequest/${r.id}`, r]));
    const treats = (s: St, ref: string) => s.reasonReference?.some((r) => r.reference === ref) ?? false;
    const forCondition = (c: fhir4.Condition) => {
      const ref = `Condition/${c.id}`;
      return {
        now: now.filter((s) => treats(s, ref)), planned: planned.filter((s) => treats(s, ref)),
        plans: livePlans.filter((p) => p.addresses?.some((a) => a.reference === ref)),
        // CPAP is a treatment too: taken from the machine's own nightly data
        device: cpap && c.code?.coding?.some((x) => x.code === '78275009') ? `CPAP (${SITE.cpapDevice}) · ${cpap.component?.find((k) => k.code.coding?.some((x) => x.code === 'settings'))?.valueString?.split(',')[0] ?? ''} · last night on record ${fmtDate(cpap.effectiveDateTime)}` : undefined,
      };
    };
    return { conditions: live, now, planned, plans: livePlans, reqById, forCondition };
  });
}

function TreatmentLine({ s, planned }: { s: St; planned?: boolean }) {
  return (
    <li>
      <b>{stName(s)}</b>{s.dosage?.[0]?.text && s.dosage[0].text !== 'undefined' && <span className="muted"> · {s.dosage[0].text}</span>}
      {planned && <span className="tag">{s.status === 'on-hold' ? 'on hold' : 'planned'}</span>}
      {clinician(s) && <span className="muted small"> · {clinician(s)}</span>}
      <a className="small care-edit" href={href('/edit', { t: 'MedicationStatement', id: s.id! })}>Edit</a>
    </li>
  );
}

function PlanActivities({ p, reqById }: { p: fhir4.CarePlan; reqById: Map<string, fhir4.ServiceRequest> }) {
  return (
    <ul className="care-items">
      {(p.activity ?? []).map((a, i) => {
        const req = a.reference?.reference ? reqById.get(a.reference.reference) : undefined;
        const label = a.detail?.description ?? a.reference?.display ?? req?.code?.text ?? 'Activity';
        const state = a.detail?.status ? ACT[a.detail.status] ?? a.detail.status : req ? (req.status === 'on-hold' ? 'on hold' : 'requested') : a.reference ? 'requested' : '';
        return <li key={i}>{label}{state && <span className={`tag ${state === 'under way' ? 'rec' : ''}`}>{state}</span>}</li>;
      })}
    </ul>
  );
}

/** Say which condition a treatment is for. */
function LinkControl({ s, conditions, onDone }: { s: St; conditions: fhir4.Condition[]; onDone: () => void }) {
  const [pick, setPick] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  async function link() {
    const c = conditions.find((x) => x.id === pick);
    if (!c) return;
    setBusy(true); setError('');
    try {
      const fresh = await read<St>('MedicationStatement', s.id!);
      fresh.reasonReference = [...(fresh.reasonReference ?? []).filter((r) => r.reference !== `Condition/${c.id}`), { reference: `Condition/${c.id}`, display: condName(c) }];
      delete fresh.text;
      await save(fresh, `Linked to the condition it treats: ${condName(c)}`);
      onDone();
    } catch (e) { setError((e as Error).message); setBusy(false); }
  }
  return (
    <span className="care-link">
      <select value={pick} onChange={(e) => setPick(e.target.value)} disabled={busy} aria-label={`Condition that ${stName(s)} treats`}>
        <option value="">This is for…</option>
        {conditions.map((c) => <option key={c.id} value={c.id}>{condName(c)}</option>)}
      </select>
      <button type="button" className="btn small" disabled={!pick || busy} onClick={link}>{busy ? 'Saving…' : 'Link'}</button>
      {error && <span className="err small"> {error}</span>}
    </span>
  );
}

export function CarePlan() {
  const [nonce, setNonce] = useState(0);
  const data = useLoad(loadCare, [nonce]);
  if (data.loading && !data.data) return <p className="muted">Loading…</p>;
  if (data.error) return <p className="err">{data.error}</p>;
  const d = data.data!;
  const refresh = () => { clearCache(); setNonce((n) => n + 1); };
  const current = d.conditions.filter((c) => CURRENT.includes(condStatus(c))).sort((a, b) => orderOf(a) - orderOf(b) || condName(a).localeCompare(condName(b)));
  const rows = current.map((c) => ({ c, ...d.forCondition(c) }));
  const shownPlans = new Set<string>();
  const treated = rows.filter((r) => r.now.length || r.planned.length || r.plans.length || r.device)
    // Conditions holding the medicines you ranked highest come first
    .sort((a, b) => orderOf(a.c) - orderOf(b.c) || Math.min(...[...a.now, ...a.planned].map((s) => d.now.indexOf(s)).filter((i) => i >= 0), 999) - Math.min(...[...b.now, ...b.planned].map((s) => d.now.indexOf(s)).filter((i) => i >= 0), 999));
  const untreated = rows.filter((r) => !r.now.length && !r.planned.length && !r.plans.length && !r.device);
  const currentRefs = new Set(d.conditions.map((c) => `Condition/${c.id}`));
  const unlinked = [...d.now, ...d.planned].filter((s) => !s.reasonReference?.some((r) => r.reference && currentRefs.has(r.reference)));
  // Treatments linked to a condition that is no longer current
  const other = d.conditions.filter((c) => !CURRENT.includes(condStatus(c))).map((c) => ({ c, ...d.forCondition(c) })).filter((r) => r.now.length || r.planned.length);

  return (
    <>
      <div className="toolbar">
        <h1>Care plan</h1>
        <a className="btn ghost" href="#/medications">Medications</a>
        <a className="btn ghost" href="#/conditions">Conditions</a>
      </div>
      <p className="muted small">What you are doing now and what is planned, set against the condition each is for. It is put together from your "taking now" entries, the plans on record and open requests, so it changes as those do. {d.now.length} current treatments, {d.planned.length + d.plans.reduce((n, p) => n + (p.activity ?? []).filter((a) => a.detail?.status === 'not-started' || a.reference).length, 0)} planned or requested.</p>

      <section className="card">
        <h2>Conditions being treated <span className="muted small">{treated.length} of {current.length} current conditions</span></h2>
        {[...treated, ...other].map(({ c, now, planned, plans, device }) => (
          <div className="care" key={c.id}>
            <div className="care-head">
              <span className="cond-name">{condName(c)}</span>
              {!CURRENT.includes(condStatus(c)) && <span className="tag">{condStatus(c) === 'remission' ? 'in remission' : condStatus(c)}</span>}
              <span className="muted small">{c.onsetDateTime ? ` since ${fmtDate(c.onsetDateTime)}` : ''}</span>
            </div>
            {(now.length > 0 || planned.length > 0 || device) && (
              <ul className="care-items">
                {device && <li><b>{device.split(' · ')[0]}</b><span className="muted"> · {device.split(' · ').slice(1).join(' · ')}</span><a className="small care-edit" href="#/activity?at=cpap">Nightly data</a></li>}
                {now.map((s) => <TreatmentLine key={s.id} s={s} />)}
                {planned.map((s) => <TreatmentLine key={s.id} s={s} planned />)}
              </ul>
            )}
            {plans.map((p) => (
              <div key={p.id} className="care-plan">
                <div className="small"><span className="muted">Plan:</span> {p.title}{p.author?.display && <span className="muted"> · {p.author.display}</span>}
                  {(p.addresses?.length ?? 0) > 1 && <span className="muted"> · shared with {(p.addresses ?? []).filter((a) => a.reference !== `Condition/${c.id}`).map((a) => { const o = d.conditions.find((x) => `Condition/${x.id}` === a.reference); return o ? condName(o) : ''; }).filter(Boolean).join(', ')}</span>}</div>
                {shownPlans.has(p.id!) ? <p className="small muted">Steps are listed above.</p> : (shownPlans.add(p.id!), <PlanActivities p={p} reqById={d.reqById} />)}
              </div>
            ))}
          </div>
        ))}
      </section>

      {unlinked.length > 0 && (
        <section className="card">
          <h2>Treatments not linked to a condition <span className="muted small">{unlinked.length}</span></h2>
          <p className="muted small">Pick the condition each one is for and it moves into the list above.</p>
          <table className="list"><tbody>
            {unlinked.map((s) => (
              <tr key={s.id}><td><b>{stName(s)}</b><div className="small muted">{s.dosage?.[0]?.text}{s.note?.[0]?.text ? ` · ${s.note[0].text.replace(/^Patient summary 2026\.\s*/, '')}` : ''}</div></td>
                <td className="right"><LinkControl s={s} conditions={current} onDone={refresh} /></td></tr>
            ))}
          </tbody></table>
        </section>
      )}

      <section className="card">
        <h2>Current conditions with no treatment <span className="muted small">{untreated.length}</span></h2>
        <p className="muted small">Say what the plan is for each: keep an eye on it, or nothing further to do. A note is optional, for example who is watching it or when it is next checked.</p>
        {[['monitor', 'Monitor'], ['no-action', 'No further action'], ['', 'Not decided yet']].map(([code, label]) => {
          const group = untreated.filter(({ c }) => (approachOf(c)?.code ?? '') === code);
          if (!group.length) return null;
          return (
            <div key={code} className="care-group">
              <h3>{label} <span className="muted small">{group.length}</span></h3>
              {group.map(({ c }) => <ApproachRow key={c.id} c={c} onDone={refresh} />)}
            </div>
          );
        })}
      </section>
    </>
  );
}

/** Monitor, or no further action, for a condition with no treatment. */
function ApproachRow({ c, onDone }: { c: fhir4.Condition; onDone: () => void }) {
  const was = approachOf(c);
  const [code, setCode] = useState(was?.code ?? '');
  const [note, setNote] = useState(was?.note ?? '');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const changed = code !== (was?.code ?? '') || (code !== '' && note.trim() !== (was?.note ?? ''));
  async function store() {
    setBusy(true); setError('');
    try {
      const fresh = await read<fhir4.Condition>('Condition', c.id!);
      const rest = (fresh.extension ?? []).filter((e) => e.url !== APPROACH_URL);
      const mine: fhir4.Extension[] = code ? [{ url: APPROACH_URL, extension: [{ url: 'approach', valueCode: code }, ...(note.trim() ? [{ url: 'note', valueString: note.trim() }] : [])] }] : [];
      fresh.extension = [...rest, ...mine];
      if (!fresh.extension.length) delete fresh.extension;
      delete fresh.text;
      await save(fresh, code ? `Care plan: ${APPROACHES[code]}${note.trim() ? ` (${note.trim()})` : ''}` : 'Care plan: choice cleared');
      onDone();
    } catch (e) { setError(`Not saved: ${(e as Error).message}`); setBusy(false); }
  }
  return (
    <div className="approach">
      <a className="approach-name" href={href('/edit', { t: 'Condition', id: c.id! })}>{condName(c)}</a>
      <select value={code} onChange={(e) => setCode(e.target.value)} disabled={busy} aria-label={`Plan for ${condName(c)}`}>
        <option value="">Not decided</option>
        {Object.entries(APPROACHES).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
      </select>
      <input type="text" value={note} onChange={(e) => setNote(e.target.value)} disabled={busy || !code} placeholder="Note (optional)" aria-label={`Note for ${condName(c)}`} />
      <button type="button" className="btn small" disabled={!changed || busy} onClick={store}>{busy ? 'Saving…' : 'Save'}</button>
      {error && <span className="err small">{error}</span>}
    </div>
  );
}
