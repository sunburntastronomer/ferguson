import { useCallback, useMemo, useState } from 'react';
import type { EChartsOption } from 'echarts';
import { cached, getConfig, searchAll } from '../fhir';
import { fmtDate, isEnteredInError } from '../data';
import { useLoad } from '../useLoad';
import { EChart } from '../EChart';
import { loadMedRequests, medName } from './Home';
import { href } from '../router';
const docHref = (t: string, id: string) => href('/doc', { t, id });

interface IllnessConfig { groups: { name: string; include: string[]; exclude: string[]; excludeProduct?: string[] }[] }
interface Script { id: string; date: string; name: string; group: string; dose?: string; who?: string; year: number; week: number }

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/** Week of the year, 0 to 52, counted in 7-day blocks from 1 January. */
function weekOf(date: string): { year: number; week: number } {
  const d = new Date(date.slice(0, 10) + 'T00:00:00Z');
  const start = Date.UTC(d.getUTCFullYear(), 0, 1);
  return { year: d.getUTCFullYear(), week: Math.min(52, Math.floor((d.getTime() - start) / (7 * 864e5))) };
}
function weekRange(year: number, week: number): [string, string] {
  const a = new Date(Date.UTC(year, 0, 1 + week * 7));
  const b = new Date(Date.UTC(year, 0, 1 + week * 7 + 6));
  return [a.toISOString().slice(0, 10), b.toISOString().slice(0, 10)];
}

function medClass(m: fhir4.Medication): string {
  // Kept in a field of its own; the description is only a fallback for older entries
  return m.extension?.find((e) => e.url === 'urn:x-health-portal:medicine-class')?.valueString ?? m.text?.div?.match(/Class:\s*([^<]+)</)?.[1]?.trim() ?? '';
}

export function Heatmap() {
  const data = useLoad(() => cached('heatmap', async () => {
    const [reqs, meds, cfg, enc, docs] = await Promise.all([
      loadMedRequests(),
      cached('medications', () => searchAll<fhir4.Medication>('Medication')),
      getConfig<IllnessConfig>('illness'),
      searchAll<fhir4.Encounter>('Encounter'),
      searchAll<fhir4.DocumentReference>('DocumentReference', { _elements: 'context' }),
    ]);
    const classById = new Map(meds.map((m) => [`Medication/${m.id}`, medClass(m).toLowerCase()]));
    const scripts: Script[] = [];
    for (const r of reqs) {
      if (isEnteredInError(r) || !r.authoredOn) continue;
      const cls = classById.get(r.medicationReference?.reference ?? '') ?? '';
      const g = cfg.groups.find((x) => x.include.some((i) => cls.includes(i.toLowerCase())) && !x.exclude.some((e) => cls.includes(e.toLowerCase())));
      if (!g || g.excludeProduct?.some((w) => medName(r).toLowerCase().includes(w.toLowerCase()))) continue;
      scripts.push({ id: r.id!, date: r.authoredOn, name: medName(r), group: g.name, dose: r.dosageInstruction?.[0]?.text, who: r.requester?.display, ...weekOf(r.authoredOn) });
    }
    const noteByEncounter = new Map<string, string>();
    for (const d of docs) for (const e of d.context?.encounter ?? []) if (e.reference) noteByEncounter.set(e.reference, d.id!);
    return { scripts, enc, groups: cfg.groups.map((g) => g.name), noteByEncounter };
  }));
  const [sel, setSel] = useState<{ year: number; week: number } | null>(null);

  const view = useMemo(() => {
    if (!data.data) return null;
    const { scripts } = data.data;
    const first = Math.min(...scripts.map((s) => s.year)), last = new Date().getFullYear();
    const years = Array.from({ length: last - first + 1 }, (_, i) => last - i); // newest at top
    const perYear = new Map<number, number>();
    const cells = new Map<string, Script[]>();
    for (const s of scripts) {
      perYear.set(s.year, (perYear.get(s.year) ?? 0) + 1);
      const k = `${s.year}|${s.week}`;
      cells.set(k, [...(cells.get(k) ?? []), s]);
    }
    return { years, perYear, cells };
  }, [data.data]);

  const option = useMemo<EChartsOption | null>(() => {
    if (!view) return null;
    const { years, perYear, cells } = view;
    // Month labels on the week axis
    const monthAt = new Map<number, string>();
    MONTHS.forEach((m, i) => monthAt.set(Math.floor((Date.UTC(2025, i, 1) - Date.UTC(2025, 0, 1)) / (7 * 864e5) + 0.99), m));
    return {
      animation: false,
      grid: { left: 86, right: 16, top: 30, bottom: 46 },
      tooltip: {
        formatter: (p: any) => {
          const [w, yi, n] = p.value; const year = years[yi];
          const list = cells.get(`${year}|${w}`) ?? [];
          const [a, b] = weekRange(year, w);
          return `<b>${fmtDate(a)} to ${fmtDate(b)}</b><br/>${n} script${n > 1 ? 's' : ''}<br/>` + list.map((s) => `${s.name} (${s.group.toLowerCase()})`).join('<br/>');
        },
      },
      xAxis: {
        type: 'category', data: Array.from({ length: 53 }, (_, i) => i), position: 'top',
        axisLabel: { interval: 0, formatter: (v: string) => monthAt.get(Number(v)) ?? '' }, axisTick: { show: false }, splitArea: { show: false },
      },
      yAxis: {
        type: 'category', data: years.map((y) => `${y}  (${perYear.get(y) ?? 0})`), inverse: true,
        axisTick: { show: false }, axisLabel: { fontSize: 12 },
      },
      visualMap: {
        type: 'piecewise', orient: 'horizontal', left: 'center', bottom: 4, dimension: 2,
        pieces: [
          { value: 1, label: '1 script', color: '#fcd34d' },
          { value: 2, label: '2', color: '#f97316' },
          { gte: 3, label: '3 or more', color: '#b91c1c' },
        ],
      },
      series: [{
        type: 'heatmap',
        data: [...cells.entries()].map(([k, list]) => { const [y, w] = k.split('|').map(Number); return [w, years.indexOf(y), list.length]; }),
        itemStyle: { borderColor: '#fff', borderWidth: 2, borderRadius: 2 },
        emphasis: { itemStyle: { borderColor: '#0f172a', borderWidth: 1 } },
      }],
    };
  }, [view]);

  const onClick = useCallback((p: any) => {
    if (!view || !Array.isArray(p.value)) return;
    setSel({ year: view.years[p.value[1]], week: p.value[0] });
  }, [view]);

  if (data.loading) return <p className="muted">Loading…</p>;
  if (data.error) return <p className="err">{data.error}</p>;
  const { scripts, enc, groups, noteByEncounter } = data.data!;

  let detail = null;
  if (sel) {
    const [a, b] = weekRange(sel.year, sel.week);
    const from = new Date(Date.parse(a) - 3 * 864e5).toISOString().slice(0, 10);
    const to = new Date(Date.parse(b) + 3 * 864e5).toISOString().slice(0, 10);
    const sc = scripts.filter((s) => s.year === sel.year && s.week === sel.week).sort((x, y) => x.date.localeCompare(y.date));
    const visits = enc.filter((e) => e.period?.start && e.period.start.slice(0, 10) >= from && e.period.start.slice(0, 10) <= to)
      .sort((x, y) => x.period!.start!.localeCompare(y.period!.start!));
    detail = (
      <section className="card">
        <h2>{fmtDate(a)} to {fmtDate(b)}</h2>
        <div className="grid">
          <div>
            <h3>Scripts</h3>
            <table className="list"><tbody>
              {sc.map((s) => (
                <tr key={s.id}><td className="nowrap small">{fmtDate(s.date)}</td><td>{s.name}<div className="muted small">{s.group} · {s.dose}</div></td><td className="small muted">{s.who}</td></tr>
              ))}
            </tbody></table>
          </div>
          <div>
            <h3>Visits that week <span className="muted small">(3 days either side)</span></h3>
            {visits.length ? (
              <table className="list"><tbody>
                {visits.map((e) => {
                  const note = noteByEncounter.get(`Encounter/${e.id}`);
                  return (
                    <tr key={e.id}><td className="nowrap small">{fmtDate(e.period?.start)}</td>
                      <td>{e.participant?.[0]?.individual?.display ?? e.serviceType?.text}
                        {note && <> · <a className="small" href={docHref('DocumentReference', note)}>note</a></>}
                        <div className="muted small">{e.reasonCode?.[0]?.text}</div></td></tr>
                  );
                })}
              </tbody></table>
            ) : <p className="muted small">No visit recorded in that week.</p>}
          </div>
        </div>
      </section>
    );
  }

  return (
    <>
      <h1>Illness heatmap</h1>
      <section className="card">
        <p className="muted small">
          Each square is a week with a script for an {groups.join(' or ').toLowerCase()}: {scripts.length} scripts in all.
          The number beside each year is its total. Click a square to see the scripts and visits behind it.
          Illnesses treated without one of these scripts don't show here.
        </p>
        {option && view && <EChart option={option} height={view.years.length * 24 + 90} onClick={onClick} />}
      </section>
      {detail}
    </>
  );
}
