import { cached, searchAll } from './fhir';
import { DEVICE_TAGS, fmtDate } from './data';
import { useLoad } from './useLoad';

// Headline numbers from the wearable and home-device data, for the Home page.
type Obs = fhir4.Observation;
const MEASURE = 'urn:x-health-portal:measure';
const DAY = 864e5;
interface Row { t: number; v: number; v2?: number }
interface Metric {
  label: string; code: string; unit: string; dp: number; anchor?: string;
  pick?: (o: Obs) => number | undefined; pick2?: (o: Obs) => number | undefined;
}
const part = (o: Obs, re: RegExp) => o.component?.find((c) => c.code.coding?.some((x) => re.test(x.code ?? '')))?.valueQuantity?.value;
const METRICS: Metric[] = [
  { label: 'Weight', code: '29463-7', unit: 'kg', dp: 1 },
  { label: 'Blood pressure at home', code: '85354-9', unit: 'mmHg', dp: 0, pick: (o) => part(o, /^8480-6$/), pick2: (o) => part(o, /^8462-4$/) },
  { label: 'Resting heart rate', code: '40443-4', unit: 'beats/min', dp: 0 },
  { label: 'Heart rate variability', code: '80404-7', unit: 'ms', dp: 0 },
  { label: 'Sleep', code: '93832-4', unit: 'h a night', dp: 1 },
  { label: 'Steps', code: '41950-7', unit: 'a day', dp: 0 },
  { label: 'VO2 max', code: '60842-2', unit: 'mL/kg/min', dp: 1 },
  { label: 'Blood oxygen', code: '59408-5', unit: '%', dp: 1 },
  { label: 'CPAP use', code: `${MEASURE}|cpap-night`, unit: 'h a night', dp: 1, anchor: 'cpap' },
  { label: 'AHI on CPAP', code: `${MEASURE}|cpap-night`, unit: 'events/h', dp: 1, anchor: 'cpap', pick: (o) => part(o, /^ahi$/) },
];

function loadRecent(code: string): Promise<Obs[]> {
  // About 18 months back, so even for a source that stopped a few months ago the same 30 days a year earlier are there to compare with
  const since = new Date(Date.now() - 560 * DAY).toISOString().slice(0, 10);
  return cached(`home-metric:${code}`, () => searchAll<Obs>('Observation', {
    _tag: DEVICE_TAGS, code: code.includes('|') ? code : `http://loinc.org|${code}`, date: `ge${since}`, _sort: 'date',
    _elements: 'effectiveDateTime,effectivePeriod,valueQuantity,component,status',
  }));
}
const mean = (a: number[]) => a.reduce((x, y) => x + y, 0) / a.length;
const fmt = (v: number, dp: number) => (dp === 0 && Math.abs(v) >= 1000 ? Math.round(v).toLocaleString('en-AU') : v.toFixed(dp));

function Tile({ m }: { m: Metric }) {
  const data = useLoad(() => loadRecent(m.code), [m.code]);
  const rows: Row[] = (data.data ?? []).filter((o) => o.status !== 'entered-in-error').map((o) => ({
    t: Date.parse(o.effectiveDateTime ?? o.effectivePeriod?.start ?? ''), v: (m.pick ? m.pick(o) : o.valueQuantity?.value) as number, v2: m.pick2?.(o),
  })).filter((r) => Number.isFinite(r.t) && Number.isFinite(r.v));
  const body = () => {
    if (data.loading) return <div className="metric-value muted">…</div>;
    if (data.error) return <div className="err small">{data.error}</div>;
    if (!rows.length) return <div className="muted small">No readings in the last year.</div>;
    const last = rows[rows.length - 1];
    const win = (end: number, days: number) => rows.filter((r) => r.t > end - days * DAY && r.t <= end);
    const now = win(last.t, 30);
    // The same 30 days a year earlier; for things measured less often, look a little wider
    const then = [30, 60, 90].map((d) => win(last.t - 365 * DAY, d)).find((w) => w.length >= (rows.length > 150 ? 5 : 1)) ?? [];
    const cur = mean(now.map((r) => r.v)), cur2 = m.pick2 ? mean(now.map((r) => r.v2 ?? NaN).filter(Number.isFinite)) : undefined;
    const diff = then.length ? cur - mean(then.map((r) => r.v)) : undefined;
    const diff2 = then.length && cur2 != null ? cur2 - mean(then.map((r) => r.v2 ?? NaN).filter(Number.isFinite)) : undefined;
    const flat = diff != null && Math.abs(diff) < 0.5 * 10 ** -m.dp && (diff2 == null || Math.abs(diff2) < 0.5);
    const signed = (d: number) => `${d > 0 ? '+' : d < 0 ? '−' : ''}${fmt(Math.abs(d), m.dp)}`;
    const ageDays = Math.floor((Date.now() - last.t) / DAY);
    const stale = ageDays > 21;
    // Sparkline: fortnightly averages across the last 12 months up to today, so a source that stopped shows a gap
    const end = Date.now(), start = end - 365 * DAY, W = 132, H = 34;
    const buckets: { t: number; v: number }[] = [];
    for (let b = 0; b < 26; b++) {
      const lo = start + b * 14 * DAY, inB = rows.filter((r) => r.t >= lo && r.t < lo + 14 * DAY);
      if (inB.length) buckets.push({ t: lo + 7 * DAY, v: mean(inB.map((r) => r.v)) });
    }
    const vs = buckets.map((b) => b.v), v0 = Math.min(...vs), v1 = Math.max(...vs);
    const x = (t: number) => 2 + ((t - start) / (end - start)) * (W - 4);
    const y = (v: number) => H - 3 - ((v - v0) / (v1 - v0 || 1)) * (H - 6);
    const d = buckets.map((b, i) => `${i ? 'L' : 'M'}${x(b.t).toFixed(1)},${y(b.v).toFixed(1)}`).join('');
    return (
      <>
        <div className="metric-value">
          <b>{fmt(cur, m.dp)}{cur2 != null && Number.isFinite(cur2) ? `/${fmt(cur2, 0)}` : ''}</b> <span className="muted small">{m.unit}</span>
        </div>
        <div className="metric-row">
          <span className="small">
            {diff == null ? <span className="muted">no readings a year earlier</span>
              : flat ? <>no change <span className="muted">on a year earlier</span></>
              : <><b>{diff2 != null && Number.isFinite(diff2) ? `${signed(diff)}/${signed(diff2)}` : `${diff > 0 ? '▲' : '▼'} ${fmt(Math.abs(diff), m.dp)}`}</b> <span className="muted">on a year earlier</span></>}
          </span>
          {buckets.length > 1 && (
            <svg width={W} height={H} aria-hidden>
              <path d={d} fill="none" stroke="var(--accent)" strokeWidth={1.6} />
              <circle cx={x(buckets[buckets.length - 1].t)} cy={y(buckets[buckets.length - 1].v)} r={2.4} fill="var(--accent)" />
            </svg>
          )}
        </div>
        <div className={`small ${stale ? 'warn' : 'muted'}`}>
          {stale ? `No new readings since ${fmtDate(new Date(last.t - new Date().getTimezoneOffset() * 6e4).toISOString())}` : `30-day average · latest ${ageDays <= 0 ? 'today' : ageDays === 1 ? 'yesterday' : fmtDate(new Date(last.t - new Date().getTimezoneOffset() * 6e4).toISOString())}`}
        </div>
      </>
    );
  };
  return (
    <a className="metric" href={m.anchor === 'cpap' ? '#/devices?at=cpap' : `#/activity${m.anchor ? `?at=${m.anchor}` : ''}`}>
      <div className="metric-label">{m.label}</div>
      {body()}
    </a>
  );
}

export function HomeMetrics() {
  return (
    <section className="card">
      <h2>Activity and vitals <span className="muted small">average of the latest 30 days, against the same 30 days a year earlier, with the last 12 months drawn alongside</span></h2>
      <div className="metrics">{METRICS.map((m) => <Tile key={m.label} m={m} />)}</div>
      <p className="muted small">From Apple Health, your home monitors and SleepHQ. <a href="#/activity">Open the charts</a></p>
    </section>
  );
}
