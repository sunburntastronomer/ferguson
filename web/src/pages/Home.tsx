import { searchAll, cached } from '../fhir';
import { byYourOrder, fmtDate, fmtValue, latest, loadOptimal, loadTests, optimalFor, offTarget, refLabel, isEnteredInError } from '../data';
import { useLoad } from '../useLoad';
import { href } from '../router';
import { Sparkline } from '../Sparkline';
import { HomeMetrics } from '../Metrics';

const RECENT_MONTHS = 18;

export function loadMedRequests() {
  return cached('medrequests', () => searchAll<fhir4.MedicationRequest>('MedicationRequest', { _sort: '-authoredon' }));
}

export function medName(m: fhir4.MedicationRequest): string {
  return m.medicationReference?.display ?? m.medicationCodeableConcept?.text
    ?? m.medicationCodeableConcept?.coding?.[0]?.display ?? 'Unnamed medicine';
}

function monthsAgo(n: number): string {
  const d = new Date(); d.setMonth(d.getMonth() - n); return d.toISOString().slice(0, 10);
}

export function Home() {
  const meds = useLoad(loadMedRequests);
  const taking = useLoad(() => cached('medstatements', () => searchAll<fhir4.MedicationStatement>('MedicationStatement')));
  const current = (taking.data ?? []).filter((s) => s.status === 'active').sort(byYourOrder);
  const tests = useLoad(async () => ({ tests: await loadTests(), optimal: await loadOptimal() }));
  const enc = useLoad(() => cached('enc5', () =>
    fetch('/api/fhir/Encounter?_sort=-date&_count=6').then((r) => r.json())
      .then((b: fhir4.Bundle) => (b.entry ?? []).map((e) => e.resource as fhir4.Encounter))));

  // Recent medicines: grouped by medicine, last script within RECENT_MONTHS
  const since = monthsAgo(RECENT_MONTHS);
  const recent = new Map<string, { name: string; last: string; count: number; dose?: string }>();
  for (const m of meds.data ?? []) {
    if (isEnteredInError(m)) continue;
    const name = medName(m);
    const key = m.medicationReference?.reference ?? name;
    const r = recent.get(key);
    if (r) r.count++;
    else recent.set(key, { name, last: m.authoredOn ?? '', count: 1, dose: m.dosageInstruction?.[0]?.text });
  }
  const recentList = [...recent.values()].filter((r) => r.last >= since).sort((a, b) => b.last.localeCompare(a.last));

  // Latest results outside the lab range or the optimal band, tested in the last 3 years
  const attention = (tests.data?.tests ?? []).flatMap((t) => {
    const p = latest(t);
    if (p.series || p.value == null || p.date < monthsAgo(36)) return [];
    const off = offTarget(optimalFor(tests.data!.optimal, t), p.value);
    if (!p.flag && !off) return [];
    const why = [
      p.flag ? (p.flag === 'H' ? 'above lab range' : p.flag === 'L' ? 'below lab range' : 'abnormal') : '',
      off ? (off === 'gap' ? 'outside your target' : off.label) : '',
    ].filter(Boolean).join(' · ');
    return [{ t, p, why, bad: !!p.flag || (off !== 'gap' && (off?.kind === 'low' || off?.kind === 'excess')) }];
  }).sort((a, b) => b.p.date.localeCompare(a.p.date));

  const noLoinc = (tests.data?.tests ?? []).filter((t) => !t.loinc).reduce((n, t) => n + t.points.length, 0);

  return (
    <>
      <h1>Home</h1>
      <HomeMetrics />
      <div className="grid">
        <section className="card">
          <h2>Taking now</h2>
          <p className="muted small">As you recorded them, in your order. <a href="#/medications">All medicines</a> · <a href="#/care">Care plan</a></p>
          {taking.loading ? <p className="muted">Loading…</p> : taking.error ? <p className="err">{taking.error}</p> : (
            current.length ? (
              <table className="list">
                <tbody>
                  {current.map((s) => (
                    <tr key={s.id}><td>{s.medicationCodeableConcept?.text ?? s.medicationReference?.display}</td>
                      <td className="right small muted">{s.dosage?.[0]?.text}</td></tr>
                  ))}
                </tbody>
              </table>
            ) : <p className="muted">Nothing recorded as current yet.</p>
          )}
        </section>

        <section className="card">
          <h2>Recent scripts</h2>
          <p className="muted small">Prescribed in the last {RECENT_MONTHS} months.</p>
          {meds.loading ? <p className="muted">Loading…</p> : meds.error ? <p className="err">{meds.error}</p> : (
            recentList.length ? (
              <table className="list">
                <tbody>
                  {recentList.map((r) => (
                    <tr key={r.name}><td>{r.name}<div className="muted small">{r.dose}</div></td>
                      <td className="right nowrap">{fmtDate(r.last)}<div className="muted small">{r.count} script{r.count > 1 ? 's' : ''}</div></td></tr>
                  ))}
                </tbody>
              </table>
            ) : <p className="muted">No scripts in that period.</p>
          )}
        </section>

        <section className="card">
          <h2>Results to look at</h2>
          <p className="muted small">Latest result per test in the last 3 years, outside the lab range or your target zone.</p>
          {tests.loading ? <p className="muted">Loading…</p> : tests.error ? <p className="err">{tests.error}</p> : (
            <table className="list">
              <tbody>
                {attention.map(({ t, p, why, bad }) => (
                  <tr key={t.key} className="clickable" onClick={() => (location.hash = href('/trend', { k: t.key }))}>
                    <td><a href={href('/trend', { k: t.key })}>{t.name}</a>{t.full && <span className="muted small full-name"> {t.full}</span>}<div className="muted small">{why} · ref {refLabel(p) || 'none'}</div></td>
                    <td><Sparkline points={t.points} width={90} /></td>
                    <td className="right nowrap"><b className={bad ? 'bad' : 'warn'}>{fmtValue(p)}</b> {p.unit}<div className="muted small">{fmtDate(p.date)}</div></td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </section>

        <section className="card">
          <h2>Recent visits</h2>
          {enc.loading ? <p className="muted">Loading…</p> : enc.error ? <p className="err">{enc.error}</p> : (
            <table className="list">
              <tbody>
                {(enc.data ?? []).map((e) => (
                  <tr key={e.id}>
                    <td className="nowrap">{fmtDate(e.period?.start)}</td>
                    <td>{e.participant?.[0]?.individual?.display ?? e.serviceProvider?.display ?? e.serviceType?.text}
                      <div className="muted small clamp">{e.reasonCode?.[0]?.text}</div></td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </section>

        <section className="card">
          <h2>Waiting for you</h2>
          <table className="list">
            <tbody>
              <tr><td>Documents to file</td><td className="right muted">from phase 3</td></tr>
              <tr><td>Results without a LOINC code</td><td className="right">{tests.data ? noLoinc : '…'}</td></tr>
            </tbody>
          </table>
        </section>
      </div>
    </>
  );
}
