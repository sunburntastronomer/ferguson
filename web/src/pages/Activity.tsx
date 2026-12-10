import { SITE } from '../site';
import { useEffect, useMemo, useState } from 'react';
import type { EChartsOption } from 'echarts';
import { cached, searchAll } from '../fhir';
import { DEVICE_TAGS, fmtDate } from '../data';
import { useLoad } from '../useLoad';
import { EChart } from '../EChart';
import { href } from '../router';
import { useSticky } from '../nav';

// Wearable and home-device data is kept apart from lab results and loaded here one measure at a time.

interface Pt { t: number; date: string; v: number; v2?: number; src?: string; label?: string; extra?: Record<string, number> }
type Obs = fhir4.Observation;

function loadCode(code: string, elements = 'code,effectiveDateTime,effectivePeriod,valueQuantity,component,device,status'): Promise<Obs[]> {
  return cached(`device:${code}`, () => searchAll<Obs>('Observation', {
    _tag: DEVICE_TAGS, code: code.includes('|') ? code : `http://loinc.org|${code}`, _sort: 'date', _elements: elements,
  }));
}
const when = (o: Obs) => o.effectiveDateTime ?? o.effectivePeriod?.start ?? '';
const comp = (o: Obs, re: RegExp) => o.component?.find((c) => re.test(c.code.text ?? '') || c.code.coding?.some((x) => re.test(x.code ?? '')))?.valueQuantity?.value;
function points(list: Obs[], second?: RegExp): Pt[] {
  return list.filter((o) => o.status !== 'entered-in-error' && o.valueQuantity?.value != null && when(o))
    .map((o) => ({ t: Date.parse(when(o)), date: when(o), v: o.valueQuantity!.value!, v2: second ? comp(o, second) : undefined, src: o.device?.display }));
}

export const RANGES: { label: string; days: number | null }[] = [
  { label: '3 months', days: 92 }, { label: '1 year', days: 366 }, { label: '3 years', days: 1096 }, { label: 'All', days: null },
];
const TEAL = '#2563eb', PURPLE = '#7c3aed', FAINT = 'rgba(37,99,235,0.28)';

/** Average over the days up to and including each point. */
function rolling(pts: Pt[], days: number, pick: (p: Pt) => number | undefined = (p) => p.v): [number, number][] {
  const out: [number, number][] = [];
  let lo = 0, sum = 0, n = 0;
  const vals = pts.map(pick);
  for (let i = 0; i < pts.length; i++) {
    if (vals[i] != null) { sum += vals[i]!; n++; }
    while (pts[i].t - pts[lo].t > days * 864e5) { if (vals[lo] != null) { sum -= vals[lo]!; n--; } lo++; }
    if (n) out.push([pts[i].t, Math.round((sum / n) * 100) / 100]);
  }
  return out;
}
const mean = (a: number[]) => (a.length ? a.reduce((x, y) => x + y, 0) / a.length : NaN);
const nice = (v: number, dp = 1) => (Number.isFinite(v) ? String(Math.round(v * 10 ** dp) / 10 ** dp) : '–');

interface Spec {
  title: string; code: string; unit: string; dp?: number; about: string;
  kind?: 'line' | 'bar'; second?: { re: RegExp; name: string }; firstName?: string; smooth?: number; zero?: boolean;
}
const SPECS: Spec[] = [
  { title: 'Resting heart rate', code: '40443-4', unit: 'beats/min', dp: 0, about: 'One value a day from the Apple Watch.' },
  { title: 'Heart rate variability', code: '80404-7', unit: 'ms', about: 'SDNN, the average of each day\'s Apple Watch readings.' },
  { title: 'Sleep', code: '93832-4', unit: 'hours', dp: 1, kind: 'bar', zero: true, about: 'Time asleep each night, from the Apple Watch (earlier years from the Sleep Cycle app).' },
  { title: 'Blood oxygen', code: '59408-5', unit: '%', firstName: 'Daily average', second: { re: /lowest/i, name: 'Lowest reading' }, about: 'Apple Watch readings: the average and the lowest reading of each day.' },
  { title: 'Breathing rate during sleep', code: '9279-1', unit: 'breaths/min', about: 'Average of each night\'s Apple Watch readings.' },
  { title: 'Steps', code: '41950-7', unit: 'steps', dp: 0, kind: 'bar', zero: true, about: 'Daily total, from the Watch when it was worn and otherwise the iPhone, so the two are never added together.' },
  { title: 'Weight', code: '29463-7', unit: 'kg', smooth: 0, about: 'Every reading from the Withings scale, with a few earlier manual entries.' },
  { title: 'Body fat', code: '41982-0', unit: '%', smooth: 0, about: 'Every reading from the Withings scale.' },
  { title: 'VO2 max', code: '60842-2', unit: 'mL/kg/min', smooth: 0, about: 'The Apple Watch estimate from outdoor walks. It is an estimate, not a lab test.' },
];

function MetricCard({ s, start }: { s: Spec; start: number }) {
  const data = useLoad(() => loadCode(s.code).then((l) => points(l, s.second?.re)), [s.code]);
  const all = data.data ?? [];
  const pts = useMemo(() => all.filter((p) => p.t >= start), [all, start]);
  const spanDays = pts.length ? (pts[pts.length - 1].t - pts[0].t) / 864e5 : 0;
  const win = s.smooth ?? (spanDays > 800 ? 30 : spanDays > 150 ? 14 : 7);
  const narrow = window.innerWidth < 760;
  const option = useMemo<EChartsOption>(() => {
    const raw = pts.map((p) => [p.t, p.v]);
    const base = { showSymbol: pts.length < 90, symbolSize: 5, sampling: 'lttb' as const };
    const series: any[] = s.kind === 'bar'
      ? [{ name: s.title, type: 'bar', data: raw, itemStyle: { color: FAINT }, barMaxWidth: 6, large: true }]
      : [{ name: s.firstName ?? s.title, type: 'line', data: raw, ...base, lineStyle: { width: win ? 1 : 2, color: win ? FAINT : TEAL }, itemStyle: { color: TEAL } }];
    if (win) series.push({ name: `${win}-day average`, type: 'line', data: rolling(pts, win), showSymbol: false, lineStyle: { width: 2.5, color: TEAL }, itemStyle: { color: TEAL } });
    if (s.second) series.push({ name: s.second.name, type: 'line', data: pts.filter((p) => p.v2 != null).map((p) => [p.t, p.v2]), ...base, lineStyle: { width: 1, color: PURPLE }, itemStyle: { color: PURPLE } });
    return {
      animation: false,
      grid: { left: narrow ? 44 : 56, right: narrow ? 12 : 24, top: 32, bottom: 52 },
      legend: series.length > 1 ? { top: 0, textStyle: { fontSize: 11 } } : undefined,
      tooltip: { trigger: 'axis', valueFormatter: (v: any) => (v == null ? '–' : `${nice(Number(v), s.dp ?? 1)} ${s.unit}`) },
      xAxis: { type: 'time' },
      yAxis: { type: 'value', scale: !s.zero, min: s.zero ? 0 : undefined, splitLine: { lineStyle: { color: '#eef2f7' } } },
      dataZoom: [{ type: 'inside' }, { type: 'slider', height: 16, bottom: 6 }],
      series,
    };
  }, [pts, s, win, narrow]);

  const last = all[all.length - 1];
  const avg = mean(pts.map((p) => p.v));
  return (
    <section className="card">
      <div className="chart-head">
        <h2>{s.title}</h2>
        <span className="muted small">
          {data.loading ? 'Loading…' : last ? <>latest <b>{nice(last.v, s.dp ?? 1)} {s.unit}</b> on {fmtDate(last.date)} · average here {nice(avg, s.dp ?? 1)}{s.second ? `, lowest ${nice(Math.min(...pts.map((p) => p.v2 ?? Infinity)), 0)}` : ''} · {pts.length} {pts.length === 1 ? 'entry' : 'entries'}</> : 'Nothing recorded'}
        </span>
      </div>
      {data.error && <p className="err">{data.error}</p>}
      {pts.length > 0 ? <EChart option={option} height={260} /> : !data.loading && all.length > 0 && <p className="muted small">Nothing in this period. The latest entry is {fmtDate(last.date)}.</p>}
      <p className="muted small">{s.about}</p>
    </section>
  );
}

function BloodPressure({ start }: { start: number }) {
  const data = useLoad(() => loadCode('85354-9'), []);
  const pts = useMemo(() => (data.data ?? []).filter((o) => o.status !== 'entered-in-error').map((o) => ({ t: Date.parse(when(o)), date: when(o), v: comp(o, /^8480-6$/) ?? NaN, v2: comp(o, /^8462-4$/) }))
    .filter((p) => Number.isFinite(p.v) && p.t >= start), [data.data, start]);
  const narrow = window.innerWidth < 760;
  const option = useMemo<EChartsOption>(() => ({
    animation: false,
    grid: { left: narrow ? 44 : 56, right: narrow ? 12 : 24, top: 32, bottom: 52 },
    legend: { top: 0, textStyle: { fontSize: 11 } },
    tooltip: { trigger: 'axis', valueFormatter: (v: any) => (v == null ? '–' : `${nice(Number(v), 0)} mmHg`) },
    xAxis: { type: 'time' }, yAxis: { type: 'value', scale: true, splitLine: { lineStyle: { color: '#eef2f7' } } },
    dataZoom: [{ type: 'inside' }, { type: 'slider', height: 16, bottom: 6 }],
    series: [
      { name: 'Systolic', type: 'scatter', symbolSize: 4, data: pts.map((p) => [p.t, p.v]), itemStyle: { color: 'rgba(37,99,235,0.35)' } },
      { name: 'Diastolic', type: 'scatter', symbolSize: 4, data: pts.map((p) => [p.t, p.v2]), itemStyle: { color: 'rgba(124,58,237,0.35)' } },
      { name: 'Systolic, 30-day average', type: 'line', showSymbol: false, data: rolling(pts, 30), lineStyle: { width: 2.5, color: TEAL }, itemStyle: { color: TEAL } },
      { name: 'Diastolic, 30-day average', type: 'line', showSymbol: false, data: rolling(pts, 30, (p) => p.v2), lineStyle: { width: 2.5, color: PURPLE }, itemStyle: { color: PURPLE } },
    ],
  }), [pts, narrow]);
  const last = pts[pts.length - 1];
  return (
    <section className="card">
      <div className="chart-head">
        <h2>Blood pressure at home</h2>
        <span className="muted small">{data.loading ? 'Loading…' : last ? <>latest <b>{last.v}/{last.v2} mmHg</b> on {fmtDate(last.date)} · average here {nice(mean(pts.map((p) => p.v)), 0)}/{nice(mean(pts.map((p) => p.v2 ?? NaN).filter(Number.isFinite)), 0)} · {pts.length} readings</> : 'Nothing in this period'}</span>
      </div>
      {data.error && <p className="err">{data.error}</p>}
      {pts.length > 0 && <EChart option={option} height={280} />}
      <p className="muted small">Readings from your home monitor, as saved in Apple Health. Readings taken at appointments are under <a href={href('/results')}>Results</a>.</p>
    </section>
  );
}

const WORKOUT_COLOURS = ['#2563eb', '#7c3aed', '#ea580c', '#0284c7', '#64748b'];
function Workouts({ start }: { start: number }) {
  const data = useLoad(() => loadCode('55411-3'), []);
  const [showAll, setShowAll] = useState(false);
  const list = useMemo(() => (data.data ?? []).filter((o) => o.status !== 'entered-in-error' && /^Workout/.test(o.code.text ?? '') && Date.parse(when(o)) >= start).map((o) => ({
    t: Date.parse(when(o)), date: when(o), type: (o.code.text ?? '').replace(/^Workout:\s*/, ''), min: o.valueQuantity?.value ?? 0,
    km: comp(o, /distance/i), kcal: comp(o, /^41981-2$/), hr: comp(o, /^8867-4$/),
  })), [data.data, start]);
  const types = useMemo(() => [...new Set(list.map((w) => w.type))], [list]);
  const narrow = window.innerWidth < 760;
  const option = useMemo<EChartsOption>(() => {
    // Minutes a week, by kind of workout
    const week = (t: number) => { const d = new Date(t); d.setHours(0, 0, 0, 0); d.setDate(d.getDate() - ((d.getDay() + 6) % 7)); return d.getTime(); };
    const by = new Map<string, Map<number, number>>();
    for (const w of list) { const m = by.get(w.type) ?? by.set(w.type, new Map()).get(w.type)!; m.set(week(w.t), (m.get(week(w.t)) ?? 0) + w.min); }
    return {
      animation: false,
      grid: { left: narrow ? 44 : 56, right: narrow ? 12 : 24, top: 32, bottom: 52 },
      legend: { top: 0, textStyle: { fontSize: 11 } },
      tooltip: { trigger: 'axis', valueFormatter: (v: any) => (v == null ? '–' : `${nice(Number(v), 0)} min`) },
      xAxis: { type: 'time' }, yAxis: { type: 'value', name: 'min a week', splitLine: { lineStyle: { color: '#eef2f7' } } },
      dataZoom: [{ type: 'inside' }, { type: 'slider', height: 16, bottom: 6 }],
      series: types.map((type, i) => ({ name: type, type: 'bar', stack: 'w', barMaxWidth: 10, itemStyle: { color: WORKOUT_COLOURS[i % WORKOUT_COLOURS.length] },
        data: [...(by.get(type) ?? [])].sort((a, b) => a[0] - b[0]).map(([t, v]) => [t, Math.round(v)]) })),
    };
  }, [list, types, narrow]);
  const recent = [...list].reverse().slice(0, showAll ? 500 : 10);
  return (
    <section className="card">
      <div className="chart-head">
        <h2>Workouts</h2>
        <span className="muted small">{data.loading ? 'Loading…' : `${list.length} in this period · ${nice(list.reduce((n, w) => n + w.min, 0) / 60, 0)} hours`}</span>
      </div>
      {data.error && <p className="err">{data.error}</p>}
      {list.length > 0 && <EChart option={option} height={260} />}
      {recent.length > 0 && (
        <table className="list">
          <thead><tr><th>Date</th><th>Workout</th><th className="right">Time</th><th className="right">Distance</th><th className="right">Energy</th><th className="right">Avg heart rate</th></tr></thead>
          <tbody>{recent.map((w, i) => (
            <tr key={i}><td className="nowrap">{fmtDate(w.date)}</td><td>{w.type}</td><td className="right nowrap">{nice(w.min, 0)} min</td>
              <td className="right nowrap">{w.km != null ? `${nice(w.km, 2)} km` : ''}</td><td className="right nowrap">{w.kcal != null ? `${w.kcal} kcal` : ''}</td><td className="right nowrap">{w.hr != null ? `${w.hr}` : ''}</td></tr>
          ))}</tbody>
        </table>
      )}
      {list.length > 10 && <p className="small"><button type="button" className="btn ghost small" onClick={() => setShowAll(!showAll)}>{showAll ? 'Show the latest 10' : `Show more (up to 500 of ${list.length})`}</button></p>}
    </section>
  );
}

function Ecgs() {
  const data = useLoad(() => cached('ecgs', () => searchAll<fhir4.DocumentReference>('DocumentReference', { _tag: DEVICE_TAGS, _elements: 'date,description,type,status' })), []);
  const list = [...(data.data ?? [])].filter((d) => /ECG/i.test(d.type?.text ?? '')).sort((a, b) => (b.date ?? '').localeCompare(a.date ?? ''));
  if (!list.length) return null;
  return (
    <section className="card">
      <h2>ECG recordings <span className="muted small">{list.length}</span></h2>
      <table className="list">
        <tbody>{list.map((d) => (
          <tr key={d.id}><td className="nowrap">{fmtDate(d.date)}</td><td><a href={href('/doc', { t: 'DocumentReference', id: d.id! })}>{(d.description ?? '').replace(/^Apple Watch ECG \S+:\s*/, '') || 'ECG'}</a></td></tr>
        ))}</tbody>
      </table>
      <p className="muted small">30-second Apple Watch recordings. Open one to see the trace and the Watch's own classification.</p>
    </section>
  );
}


// ---- CPAP and overnight oximetry (SleepHQ) ----
const MEASURE = 'urn:x-health-portal:measure';
const part = (o: Obs, code: string) => o.component?.find((c) => c.code.coding?.some((x) => x.system === MEASURE && x.code === code));
const pv = (o: Obs, code: string) => part(o, code)?.valueQuantity?.value;
type Line = { name: string; data: (number | undefined)[][]; color: string; width?: number; type?: 'line' | 'bar' | 'scatter'; step?: boolean; dashed?: boolean };

function SimpleChart({ lines, unit, dp = 1, marks = [], zero, height = 250 }: { lines: Line[]; unit: string; dp?: number; marks?: { t: number; label: string }[]; zero?: boolean; height?: number }) {
  const narrow = window.innerWidth < 760;
  const option = useMemo<EChartsOption>(() => ({
    animation: false,
    grid: { left: narrow ? 44 : 56, right: narrow ? 12 : 24, top: lines.length > 3 ? (narrow ? 84 : 58) : 32, bottom: 52 },
    legend: lines.length > 1 ? { top: 0, textStyle: { fontSize: 11 } } : undefined,
    tooltip: { trigger: 'axis', valueFormatter: (v: any) => (v == null ? '–' : `${nice(Number(v), dp)} ${unit}`) },
    xAxis: { type: 'time' },
    yAxis: { type: 'value', scale: !zero, min: zero ? 0 : undefined, splitLine: { lineStyle: { color: '#eef2f7' } } },
    dataZoom: [{ type: 'inside' }, { type: 'slider', height: 16, bottom: 6 }],
    series: lines.map((l, i) => ({
      name: l.name, type: l.type ?? 'line', data: l.data, showSymbol: false, symbolSize: 4, barMaxWidth: 5, large: true,
      step: l.step ? 'end' : undefined, connectNulls: false,
      lineStyle: { width: l.width ?? 1, color: l.color, type: l.dashed ? 'dashed' : 'solid' }, itemStyle: { color: l.color },
      markLine: i === 0 && marks.length ? {
        silent: true, symbol: 'none', lineStyle: { color: '#ea580c', type: 'dashed', width: 1 },
        label: { show: !narrow && marks.length <= 14, formatter: (p: any) => p.name, fontSize: 10, color: '#9a3412', rotate: 0 },
        data: marks.map((m) => ({ xAxis: m.t, name: m.label })),
      } : undefined,
    })) as any,
  }), [lines, unit, dp, marks, zero, narrow]);
  return <EChart option={option} height={height} />;
}

export function Cpap({ start }: { start: number }) {
  const data = useLoad(async () => {
    const [nights, changes] = await Promise.all([loadCode(`${MEASURE}|cpap-night`), loadCode(`${MEASURE}|cpap-settings-change`, 'code,effectiveDateTime,valueString,component,status')]);
    return { nights: nights.filter((o) => o.status !== 'entered-in-error'), changes: changes.filter((o) => o.status !== 'entered-in-error').sort((a, b) => when(a).localeCompare(when(b))) };
  }, []);
  const [allChanges, setAllChanges] = useState(false);
  const all = data.data?.nights ?? [];
  const nights = useMemo(() => all.map((o) => ({ o, t: Date.parse(when(o)), date: when(o), v: pv(o, 'ahi') ?? NaN })).filter((n) => n.t >= start), [all, start]);
  const changes = data.data?.changes ?? [];
  const isPressure = (o: Obs) => /pressure|first/.test(part(o, 'change-kind')?.valueString ?? '');
  const marks = useMemo(() => changes.filter((c) => isPressure(c) && Date.parse(when(c)) >= start && part(c, 'change-kind')?.valueString !== 'first')
    .map((c) => ({ t: Date.parse(when(c)), label: (part(c, 'settings')?.valueString ?? '').split(',')[0].replace(' cmH2O', '').replace(' to ', '–') })), [changes, start]);
  if (data.loading) return <section className="card"><h2>CPAP</h2><p className="muted small">Loading…</p></section>;
  if (data.error) return <section className="card"><h2>CPAP</h2><p className="err">{data.error}</p></section>;
  if (!all.length) return null;

  const withAhi = nights.filter((n) => Number.isFinite(n.v));
  const win = nights.length > 400 ? 30 : nights.length > 100 ? 14 : 7;
  const col = (code: string) => nights.map((n) => [n.t, pv(n.o, code)]);
  const hours = nights.map((n) => n.o.valueQuantity?.value ?? 0);
  const last = all[all.length - 1];
  // Each stretch on one pressure setting: how the nights went
  const pressureChanges = changes.filter(isPressure);
  const periods = pressureChanges.map((c, i) => {
    const from = when(c), to = pressureChanges[i + 1] ? when(pressureChanges[i + 1]) : '9999';
    const ns = all.filter((o) => when(o) >= from && when(o) < to);
    const ahis = ns.map((o) => pv(o, 'ahi')).filter((v): v is number => v != null);
    return { from, setting: (part(c, 'settings')?.valueString ?? '').split(',')[0], n: ns.length, ahi: mean(ahis), hours: mean(ns.map((o) => o.valueQuantity?.value ?? 0)), leak: mean(ns.map((o) => pv(o, 'leak-95')).filter((v): v is number => v != null)) };
  }).reverse();
  const other = changes.filter((c) => !isPressure(c)).reverse();
  return (
    <>
      <div className="toolbar"><h1 id="cpap">CPAP</h1></div>
      <p className="muted small">Nightly summaries from {SITE.cpapDevice}, through SleepHQ. Latest night on record: {fmtDate(when(last))}. Orange dashed lines mark each change of pressure.</p>
      <section className="card">
        <div className="chart-head"><h2>AHI</h2>
          <span className="muted small">events an hour · average here <b>{nice(mean(withAhi.map((n) => n.v)), 2)}</b> over {withAhi.length} nights</span></div>
        <SimpleChart unit="events/h" dp={2} zero marks={marks} lines={[
          { name: 'Each night', data: withAhi.map((n) => [n.t, n.v]), color: FAINT, type: 'bar' },
          { name: `${win}-night average`, data: rolling(withAhi, win), color: TEAL, width: 2.5 },
        ]} />
        <p className="muted small">Apnoeas and hypopnoeas per hour of use, as the machine counts them. Under 5 is the usual treatment target.</p>
      </section>
      <section className="card">
        <div className="chart-head"><h2>Pressure</h2><span className="muted small">cmH2O · set by the prescription, and what the machine delivered</span></div>
        <SimpleChart unit="cmH2O" marks={marks} lines={[
          { name: 'Set pressure (fixed)', data: col('set-pressure'), color: '#ea580c', width: 2, step: true },
          { name: 'Set minimum (auto)', data: col('set-pressure-min'), color: '#ea580c', width: 1.5, step: true, dashed: true },
          { name: 'Set maximum (auto)', data: col('set-pressure-max'), color: '#ea580c', width: 1.5, step: true, dashed: true },
          { name: 'Delivered, median', data: col('pressure-median'), color: TEAL, width: 1.5 },
          { name: 'Delivered, 95th percentile', data: col('pressure-95'), color: PURPLE, width: 1 },
        ]} />
      </section>
      <section className="card">
        <h2>Pressure changes <span className="muted small">{periods.length}</span></h2>
        <table className="list">
          <thead><tr><th>From</th><th>Setting</th><th className="right">Nights</th><th className="right">Avg AHI</th><th className="right">Avg hours</th><th className="right">Leak 95th</th></tr></thead>
          <tbody>{(allChanges ? periods : periods.slice(0, 8)).map((p) => (
            <tr key={p.from}><td className="nowrap">{fmtDate(p.from)}</td><td>{p.setting}</td><td className="right">{p.n}</td><td className="right"><b>{nice(p.ahi, 2)}</b></td><td className="right">{nice(p.hours, 1)}</td><td className="right nowrap">{nice(p.leak, 1)} L/min</td></tr>
          ))}</tbody>
        </table>
        {periods.length > 8 && <p className="small"><button type="button" className="btn ghost small" onClick={() => setAllChanges(!allChanges)}>{allChanges ? 'Show the latest 8' : `Show all ${periods.length}`}</button></p>}
        <p className="muted small">Each row is the stretch of nights on one setting, newest first, worked out from the machine settings SleepHQ stores for every night. Short stretches are too few nights to judge.</p>
        {other.length > 0 && (
          <details><summary>{other.length} other changes (EPR and mask)</summary>
            <table className="list"><tbody>{other.map((c) => <tr key={c.id}><td className="nowrap">{fmtDate(when(c))}</td><td>{c.valueString}</td></tr>)}</tbody></table>
          </details>
        )}
      </section>
      <section className="card">
        <div className="chart-head"><h2>Hours of use</h2><span className="muted small">average here <b>{nice(mean(hours), 1)} h</b> · {hours.filter((h) => h >= 4).length} of {hours.length} nights at 4 hours or more</span></div>
        <SimpleChart unit="h" zero lines={[
          { name: 'Each night', data: nights.map((n, i) => [n.t, hours[i]]), color: FAINT, type: 'bar' },
          { name: `${win}-night average`, data: rolling(nights.map((n, i) => ({ t: n.t, date: n.date, v: hours[i] })), win), color: TEAL, width: 2.5 },
        ]} />
      </section>
      <section className="card">
        <div className="chart-head"><h2>Mask leak</h2><span className="muted small">L/min</span></div>
        <SimpleChart unit="L/min" zero lines={[
          { name: 'Median', data: col('leak-median'), color: TEAL, width: 1.5 },
          { name: '95th percentile', data: col('leak-95'), color: PURPLE, width: 1 },
        ]} />
        <p className="muted small">ResMed counts a 95th percentile under 24 L/min as a good seal.</p>
      </section>
    </>
  );
}

export function O2Ring({ start }: { start: number }) {
  const data = useLoad(() => loadCode(`${MEASURE}|o2ring-night`), []);
  const nights = useMemo(() => (data.data ?? []).filter((o) => o.status !== 'entered-in-error' && Date.parse(when(o)) >= start && (pv(o, 'hours-worn') ?? 0) >= 1), [data.data, start]);
  if (!data.data?.length) return null;
  const col = (f: (o: Obs) => number | undefined) => nights.map((o) => [Date.parse(when(o)), f(o)]);
  const last = data.data[data.data.length - 1];
  const below = nights.map((o) => pv(o, 'minutes-below-90') ?? 0);
  return (
    <section className="card" id="o2ring">
      <div className="chart-head"><h2>Overnight oxygen</h2>
        <span className="muted small">{nights.length ? <>{nights.length} nights here · average {nice(mean(nights.map((o) => o.valueQuantity?.value ?? NaN)), 1)}% · ODI 4% average {nice(mean(nights.map((o) => pv(o, 'odi-4') ?? NaN).filter(Number.isFinite)), 1)} · {below.filter((m) => m >= 1).length} nights with a minute or more below 90%</> : `Nothing in this period. The latest night is ${fmtDate(when(last))}.`}</span></div>
      {nights.length > 0 && <>
        <SimpleChart unit="%" lines={[
          { name: 'Average SpO2', data: col((o) => o.valueQuantity?.value), color: TEAL, type: 'scatter' },
          { name: 'Lowest SpO2', data: col((o) => pv(o, 'spo2-lowest')), color: PURPLE, type: 'scatter' },
        ]} />
        <SimpleChart unit="" height={200} zero lines={[
          { name: 'ODI 3% (drops an hour)', data: col((o) => pv(o, 'odi-3')), color: TEAL, type: 'scatter' },
          { name: 'ODI 4% (drops an hour)', data: col((o) => pv(o, 'odi-4')), color: PURPLE, type: 'scatter' },
          { name: 'Minutes below 90%', data: col((o) => pv(o, 'minutes-below-90')), color: '#ea580c', type: 'scatter' },
        ]} />
      </>}
      <p className="muted small">Nights with {SITE.oximeterDevice} on, through SleepHQ. It was worn in stretches, so there are gaps. Nights worn for under an hour are left out.</p>
    </section>
  );
}

export function Activity({ at }: { at?: string }) {
  // CPAP and oximetry moved to Medical devices: old links still arrive here
  useEffect(() => { if (at === 'cpap' || at === 'o2ring') location.replace(`#/devices?at=${at}`); }, [at]);
  // Arriving from a Home tile: go to that part of the page once its charts have loaded
  useEffect(() => { if (!at) return; const t = setInterval(() => { const el = document.getElementById(at); if (el) { el.scrollIntoView(); clearInterval(t); } }, 300); const stop = setTimeout(() => clearInterval(t), 8000); return () => { clearInterval(t); clearTimeout(stop); }; }, [at]);
  const [days, setDays] = useSticky<number | null>('activity:days', 366);
  const start = useMemo(() => (days ? Date.now() - days * 864e5 : 0), [days]);
  return (
    <>
      <div className="toolbar">
        <h1>Activity, sleep and vitals</h1>
        <div className="seg">
          {RANGES.map((r) => <button key={r.label} className={days === r.days ? 'on' : ''} onClick={() => setDays(r.days)}>{r.label}</button>)}
        </div>
      </div>
      <p className="muted small">From your Apple Health export: daily summaries from the Apple Watch, plus every weight and blood pressure reading. The faint line or bars are the day-by-day values and the bold line is the running average.</p>
      {SPECS.slice(0, 5).map((s) => <MetricCard key={s.code} s={s} start={start} />)}
      <BloodPressure start={start} />
      {SPECS.slice(5).map((s) => <MetricCard key={s.code} s={s} start={start} />)}
      <Workouts start={start} />
      <section className="card">
        <h2>CPAP and overnight oxygen</h2>
        <p className="small">The nightly CPAP and oximeter data are on <a href="#/devices?at=cpap">Medical devices</a>, with the machines they came from.</p>
      </section>
      <Ecgs />
    </>
  );
}
