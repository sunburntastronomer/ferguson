import { useMemo, useState } from 'react';
import type { EChartsOption } from 'echarts';
import { cached, searchAll } from '../fhir';
import { fmtDate, fmtValue, loadOptimal, loadTests, optimalFor, refLabel, type OptimalRange, type Test } from '../data';
import { useLoad } from '../useLoad';
import { EChart } from '../EChart';
import { About } from "../About";
import { href } from '../router';

const RANGES: { label: string; years: number | null }[] = [
  { label: 'All', years: null }, { label: '10 years', years: 10 }, { label: '5 years', years: 5 }, { label: '2 years', years: 2 },
];

const ZONE_COLOURS: Record<string, string> = {
  target: 'rgba(22,163,74,0.16)', disputed: 'rgba(22,163,74,0.07)',
  borderline: 'rgba(245,158,11,0.22)', 'borderline-mild': 'rgba(245,158,11,0.10)',
  low: 'rgba(220,38,38,0.12)', excess: 'rgba(220,38,38,0.12)', upper: 'rgba(100,116,139,0.10)',
};

function loadReports() {
  return cached('reports-by-result', async () => {
    const reports = await searchAll<fhir4.DiagnosticReport>('DiagnosticReport', { _elements: 'code,result,effectiveDateTime,performer' });
    const map = new Map<string, fhir4.DiagnosticReport>();
    for (const r of reports) for (const ref of r.result ?? []) if (ref.reference) map.set(ref.reference, r);
    return map;
  });
}

/** The stored file (PDF) each result was read from, if any. */
export function loadFiles() {
  return cached('files-by-result', async () => {
    const docs = await searchAll<fhir4.DocumentReference>('DocumentReference', { 'related:missing': 'false', _elements: 'status,context,description' });
    const map = new Map<string, string>();
    for (const d of docs) if (d.status === 'current') for (const r of d.context?.related ?? []) if (r.reference) map.set(r.reference, d.id!);
    return map;
  });
}

export function Trend({ keys }: { keys: string[] }) {
  const data = useLoad(async () => ({ tests: await loadTests(), optimal: await loadOptimal(), reports: await loadReports(), files: await loadFiles() }));
  const [years, setYears] = useState<number | null>(null);

  const chosen = useMemo(() => (data.data?.tests ?? []).filter((t) => keys.includes(t.key) || t.also?.some((k) => keys.includes(k))), [data.data, keys]);
  // One fixed timeline for every chart on the page
  const span = useMemo(() => {
    const all = chosen.flatMap((t) => t.points.map((p) => Date.parse(p.date)));
    const end = Date.now();
    const start = years ? end - years * 365.25 * 864e5 : Math.min(...all, end);
    const pad = (end - start) * 0.02;
    return { min: start - pad, max: end + pad };
  }, [chosen, years]);

  if (data.loading) return <p className="muted">Loading…</p>;
  if (data.error) return <p className="err">{data.error}</p>;
  if (!chosen.length) return <p>No matching test. <a href="#/results">Back to Results</a></p>;

  return (
    <>
      <div className="toolbar">
        <h1>{chosen.map((t) => t.name).join(', ')}{chosen.length === 1 && chosen[0].full && <span className="muted full-name h1-full"> {chosen[0].full}</span>}</h1>
        <div className="seg">
          {RANGES.map((r) => (
            <button key={r.label} className={years === r.years ? 'on' : ''} onClick={() => setYears(r.years)}>{r.label}</button>
          ))}
        </div>
      </div>
      {chosen.map((t) => (
        <TestChart key={t.key} t={t} span={span} opt={optimalFor(data.data!.optimal, t)} reports={data.data!.reports} files={data.data!.files} />
      ))}
    </>
  );
}

function TestChart({ t, span, opt, reports, files }: {
  t: Test; span: { min: number; max: number }; opt?: OptimalRange; reports: Map<string, fhir4.DiagnosticReport>; files: Map<string, string>;
}) {
  // Results still marked "to check" are plotted too, as hollow diamonds, so a new result shows straight away
  const confirmed = t.points.filter((p) => p.value != null);
  const anyDraft = confirmed.some((p) => p.draft);
  const seriesNames = [...new Set(confirmed.map((p) => p.series ?? t.name))];
  const last = confirmed[confirmed.length - 1];
  // Lab range: the most recent one reported (ranges differ between labs and years; each point's own range is in the table)
  const refLow = [...confirmed].reverse().find((p) => p.refLow != null)?.refLow;
  const refHigh = [...confirmed].reverse().find((p) => p.refHigh != null)?.refHigh;
  const single = seriesNames.length === 1;
  const narrow = window.innerWidth < 760; // on a phone the zone labels go under the chart instead of beside it
  // Fit the y axis to the data plus the bands, but don't let a far-off lab limit squash the points
  const vals = confirmed.map((p) => p.value!);
  const dMin = Math.min(...vals), dMax = Math.max(...vals);
  const target = opt?.zones.find((z) => z.kind === 'target');
  const near = (v?: number) => (v != null && v <= dMax * 1.6 ? v : undefined);
  const lows = [dMin, opt ? undefined : refLow, target?.from].filter((v): v is number => v != null);
  const highs = [dMax, near(target?.to), opt ? undefined : near(refHigh)].filter((v): v is number => v != null);
  const yLo = Math.min(...lows), yHi = Math.max(...highs);
  const step = Math.pow(10, Math.floor(Math.log10((yHi - yLo) || 1))) / 2;
  const yMin = Math.max(0, Math.floor((yLo - step / 2) / step) * step);
  const yMax = Math.ceil((yHi + step / 2) / step) * step;

  const option: EChartsOption = {
    animation: false,
    grid: { left: narrow ? 44 : 56, right: opt && single && !narrow ? 290 : narrow ? 12 : 24, top: 36, bottom: 56 },
    legend: single ? undefined : { top: 0 },
    tooltip: {
      trigger: 'item',
      formatter: (p: any) => {
        const pt = p.data.pt;
        return `<b>${fmtDate(pt.date)}</b><br/>${pt.series ? pt.series + ': ' : ''}${fmtValue(pt)} ${pt.unit ?? ''}` +
          `${pt.refText || pt.refLow != null || pt.refHigh != null ? `<br/>Lab range ${refLabel(pt)}` : ''}` +
          `${pt.performer ? `<br/>${pt.performer}` : ''}` +
          `${pt.draft ? '<br/><i>To check against its PDF</i>' : ''}`;
      },
    },
    xAxis: { type: 'time', min: span.min, max: span.max },
    yAxis: { type: 'value', name: t.unit, min: single ? yMin : undefined, max: single ? yMax : undefined, scale: true, axisLabel: { showMaxLabel: false }, splitLine: { lineStyle: { color: '#eef2f7' } } },
    dataZoom: [{ type: 'inside' }, { type: 'slider', height: 18, bottom: 8 }],
    series: seriesNames.map((name, i) => ({
      name, type: 'line', symbolSize: 8, connectNulls: true,
      lineStyle: { width: 2 },
      itemStyle: { color: ['#2563eb', '#7c3aed', '#ea580c'][i % 3] },
      data: confirmed.filter((p) => (p.series ?? t.name) === name).map((p) => ({
        value: [Date.parse(p.date), p.value], pt: p,
        itemStyle: p.draft ? { color: '#fff', borderColor: p.flag ? '#dc2626' : '#d97706', borderWidth: 2 } : p.flag ? { color: '#dc2626' } : undefined,
        symbol: p.draft ? 'diamond' : undefined, symbolSize: p.draft ? 12 : undefined,
      })),
      markLine: i === 0 && single && (refLow != null || refHigh != null) ? {
        silent: true, symbol: 'none', label: { show: false },
        lineStyle: { color: '#64748b', type: 'dashed', width: 1 },
        data: [refLow, refHigh].filter((v) => v != null).map((v) => ({ yAxis: v })),
      } : undefined,
      markArea: i === 0 && single ? {
        silent: true,
        data: (opt
          // Your evidence-based zones, clipped to the visible axis, labelled to the right
          ? opt.zones.flatMap((z) => {
              const lo = Math.max(z.from ?? yMin, yMin), hi = Math.min(z.to ?? yMax, yMax);
              if (hi <= lo) return [];
              return [[
                { yAxis: lo, name: z.label, itemStyle: { color: ZONE_COLOURS[z.kind] },
                  label: { show: !narrow, position: 'right', distance: 10, color: '#475569', fontSize: 11 } },
                { yAxis: hi },
              ]];
            })
          // No zones: the lab range as a grey band
          : refLow != null || refHigh != null ? [[
              { yAxis: refLow ?? yMin, itemStyle: { color: 'rgba(100,116,139,0.13)' }, name: 'Lab range', label: { show: true, position: 'insideTopLeft', color: '#64748b', fontSize: 11 } },
              { yAxis: refHigh ?? yMax },
            ]] : []) as any,
      } : undefined,
    })),
  };

  return (
    <section className="card">
      <div className="chart-head">
        <h2>{t.name}{t.full && <span className="muted small full-name"> {t.full}</span>}</h2>
        <span className="muted small">
          {t.loinc ? `LOINC ${t.loinc}` : 'No LOINC code'} · {confirmed.length} results
          {last && <> · latest <b>{fmtValue(last)} {last.unit}</b> on {fmtDate(last.date)}</>}
        </span>
      </div>
      <p className="about-line"><About t={t} /></p>
      <EChart option={option} height={340} />
      <p className="muted small legend-note">
        {opt
          ? <>Coloured bands: your evidence-based zones. Dashed lines: lab range (most recent {refLow ?? '–'} to {refHigh ?? '–'}).</>
          : <><span className="swatch grey" /> Lab range (most recent: {refLow ?? '–'} to {refHigh ?? '–'}). No evidence-based zone set for this test.</>}
        &nbsp; <span className="swatch red" /> Outside the lab range{anyDraft && <> &nbsp; ◇ Read from a document, still to check</>}
      </p>
      {opt && narrow && (
        <p className="small">{opt.zones.map((z) => <span key={z.label} style={{ display: 'block' }}><span className="swatch" style={{ background: ZONE_COLOURS[z.kind] }} /> {z.label}</span>)}</p>
      )}
      {opt?.evidence && <p className="muted small">Evidence: {opt.evidence}</p>}
      <details>
        <summary>All {t.points.length} values</summary>
        <table className="list">
          <thead><tr><th>Date</th><th className="right">Value</th><th>Lab range</th><th>Lab</th><th>Report</th><th></th></tr></thead>
          <tbody>
            {[...t.points].reverse().map((p, i) => {
              const rep = reports.get(`Observation/${p.id}`);
              return (
                <tr key={i}>
                  <td className="nowrap">{fmtDate(p.date)}</td>
                  <td className="right nowrap">{p.series ? `${p.series}: ` : ''}<b className={p.flag ? 'bad' : ''}>{fmtValue(p)}</b> {p.unit}{p.draft && <span className="tag">draft</span>}</td>
                  <td className="muted">{refLabel(p)}</td>
                  <td className="muted">{p.performer}</td>
                  <td className="small">{rep ? <a href={href('/doc', { t: 'DiagnosticReport', id: rep.id! })}>{rep.code.text}</a> : ''}{files.get(`Observation/${p.id}`) && <> <a href={href('/file', { id: String(files.get(`Observation/${p.id}`)) })}>PDF</a></>}</td>
                  <td className="small right"><a href={href('/edit', { t: 'Observation', id: p.id })}>Edit</a></td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </details>
      <p className="small"><a href={href('/trend', { k: t.key })}>Open on its own</a>
        {t.points.length > 0 && <> · <a href={href('/new', { t: 'Observation', like: t.points[t.points.length - 1].id })}>Add a result</a></>}</p>
    </section>
  );
}
