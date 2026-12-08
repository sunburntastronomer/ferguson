import { Fragment, useMemo, useState } from 'react';
import type { EChartsOption } from 'echarts';
import { cached, clearCache, read, save, searchAll } from '../fhir';
import { byYourOrder, fmtDate, isEnteredInError, ORDER_URL, orderOf } from '../data';
import { useLoad } from '../useLoad';
import { EChart } from '../EChart';
import { loadMedRequests, medName } from './Home';
import { href } from '../router';
import { loadFiles } from './Trend';
import { loadCovered, takes, type Covered } from './Genomics';
import { useSticky } from '../nav';

export function loadMedStatements() {
  return cached('medstatements', () => searchAll<fhir4.MedicationStatement>('MedicationStatement'));
}
function loadDispenses() {
  return cached('meddispenses', () => searchAll<fhir4.MedicationDispense>('MedicationDispense'));
}
function loadMedications() {
  return cached('medications', () => searchAll<fhir4.Medication>('Medication'));
}

const STATUS_LABEL: Record<string, string> = {
  active: 'Taking now', intended: 'Planned', 'on-hold': 'On hold', completed: 'Stopped', stopped: 'Stopped',
  'not-taken': 'Not taken', unknown: 'Unknown',
};

interface MedGroup { key: string; name: string; ingredient?: string; scripts: fhir4.MedicationRequest[]; supplies: fhir4.MedicationDispense[]; first: string; last: string }

export function Medications() {
  const data = useLoad(async () => ({
    statements: await loadMedStatements(), requests: await loadMedRequests(), meds: await loadMedications(),
    dispenses: await loadDispenses(), files: await loadFiles(), covered: await loadCovered(),
  }));
  const [open, setOpen] = useSticky<string | null>('meds:open', null);
  const [showStopped, setShowStopped] = useSticky('meds:stopped', false);
  const [ids, setIds] = useState<string[] | null>(null); // your order while it is being changed
  const [ordering, setOrdering] = useState(false);
  const [orderMsg, setOrderMsg] = useState('');

  const groups = useMemo<MedGroup[]>(() => {
    if (!data.data) return [];
    const medById = new Map(data.data.meds.map((m) => [`Medication/${m.id}`, m]));
    const by = new Map<string, MedGroup>();
    // Group by ingredient so brands of the same medicine share a row
    const group = (ref: string | undefined, fallback: string, date: string) => {
      const med = ref ? medById.get(ref) : undefined;
      const ingredient = med?.ingredient?.map((i) => i.itemCodeableConcept?.text).filter(Boolean).join(' + ');
      const key = (ingredient || fallback).toLowerCase();
      let g = by.get(key);
      if (!g) { g = { key, name: med?.code?.text ?? fallback, ingredient, scripts: [], supplies: [], first: date, last: date }; by.set(key, g); }
      if (date < g.first) g.first = date;
      if (date > g.last) g.last = date;
      return g;
    };
    for (const r of data.data.requests) {
      if (isEnteredInError(r) || !r.authoredOn) continue;
      group(r.medicationReference?.reference, medName(r), r.authoredOn).scripts.push(r);
    }
    for (const s of data.data.dispenses) {
      if (isEnteredInError(s) || !s.whenHandedOver) continue;
      group(s.medicationReference?.reference, s.medicationReference?.display ?? 'Unnamed medicine', s.whenHandedOver.slice(0, 10)).supplies.push(s);
    }
    return [...by.values()].sort((a, b) => b.last.localeCompare(a.last));
  }, [data.data]);

  if (data.loading) return <p className="muted">Loading medicines…</p>;
  if (data.error) return <p className="err">{data.error}</p>;

  const st = data.data!.statements.filter((s) => !isEnteredInError(s));
  const current = st.filter((s) => s.status === 'active').sort(byYourOrder);
  if (ids) current.sort((a, b) => ids.indexOf(a.id!) - ids.indexOf(b.id!));
  const move = (id: string, by: number) => {
    const list = current.map((s) => s.id!);
    const i = list.indexOf(id), j = by === -99 ? 0 : i + by;
    if (i < 0 || j < 0 || j >= list.length) return;
    list.splice(i, 1); list.splice(j, 0, id);
    setIds(list); setOrderMsg('');
  };
  async function saveOrder() {
    if (!ids) return;
    setOrderMsg('Saving…');
    try {
      for (const [i, id] of ids.entries()) {
        const s = current.find((x) => x.id === id);
        if (!s || orderOf(s) === i + 1) continue;
        const fresh = await read<fhir4.MedicationStatement>('MedicationStatement', id);
        fresh.extension = [...(fresh.extension ?? []).filter((e) => e.url !== ORDER_URL), { url: ORDER_URL, valueInteger: i + 1 }];
        delete fresh.text;
        await save(fresh, 'Set the order of current medicines');
      }
      clearCache();
      setOrderMsg('Order saved.'); setOrdering(false);
    } catch (e) { setOrderMsg(`Not saved: ${(e as Error).message}`); }
  }
  const planned = st.filter((s) => s.status === 'intended' || s.status === 'on-hold');
  const stopped = st.filter((s) => !['active', 'intended', 'on-hold'].includes(s.status));

  // History chart: only medicines with more than one script, to keep it readable
  const charted = groups.filter((g) => g.scripts.length > 1).sort((a, b) => a.first.localeCompare(b.first));
  const option: EChartsOption = {
    animation: false,
    grid: { left: 190, right: 24, top: 10, bottom: 40 },
    tooltip: {
      formatter: (p: any) => p.seriesType === 'scatter'
        ? `<b>${p.data.name}</b><br/>${fmtDate(p.data.date)}<br/>${p.data.dose ?? ''}`
        : `<b>${p.data.name}</b><br/>${fmtDate(p.data.first)} to ${fmtDate(p.data.last)}<br/>${p.data.count} scripts`,
    },
    xAxis: { type: 'time' },
    yAxis: { type: 'category', data: charted.map((g) => g.name), inverse: true, axisLabel: { fontSize: 11, width: 175, overflow: 'truncate' } },
    dataZoom: [{ type: 'inside', xAxisIndex: 0 }],
    series: [
      {
        type: 'custom',
        renderItem: (_params: any, api: any) => {
          const a = api.coord([api.value(1), api.value(0)]);
          const b = api.coord([api.value(2), api.value(0)]);
          const h = api.size([0, 1])[1] * 0.45;
          return { type: 'rect', shape: { x: a[0], y: a[1] - h / 2, width: Math.max(b[0] - a[0], 2), height: h },
            style: { fill: 'rgba(79,70,229,0.20)' } };
        },
        encode: { x: [1, 2], y: 0 },
        data: charted.map((g, i) => ({ value: [i, Date.parse(g.first), Date.parse(g.last)], name: g.name, first: g.first, last: g.last, count: g.scripts.length })),
      } as any,
      {
        type: 'scatter', symbolSize: 5, itemStyle: { color: '#4f46e5' },
        data: charted.flatMap((g, i) => g.scripts.map((s) => ({
          value: [Date.parse(s.authoredOn!), i], name: medName(s), date: s.authoredOn, dose: s.dosageInstruction?.[0]?.text,
        }))),
      },
    ],
  };

  return (
    <>
      <div className="toolbar">
        <h1>Medications</h1>
        <a className="btn ghost" href={href('/new', { t: 'MedicationStatement' })}>Record what I take</a>
      </div>

      <section className="card">
        <h2>Taking now <span className="muted small">{current.length} medicines, as you recorded them</span></h2>
        <p className="small">
          {!ordering && <button type="button" className="btn ghost small" onClick={() => { setOrdering(true); setOrderMsg(''); }}>Change the order</button>}
          {ordering && <><button type="button" className="btn small" disabled={!ids || orderMsg === 'Saving…'} onClick={saveOrder}>Save this order</button> <button type="button" className="btn ghost small" onClick={() => { setIds(null); setOrdering(false); setOrderMsg(''); }}>Cancel</button> <span className="muted">Most important first. This order is used on Home and the care plan too.</span></>}
          {orderMsg && <span className="muted"> {orderMsg}</span>}
        </p>
        <StatementTable rows={current} move={ordering ? move : undefined} covered={data.data!.covered} meds={data.data!.meds} />
        {planned.length > 0 && <><h2 style={{ marginTop: 16 }}>Planned or on hold</h2><StatementTable rows={planned} /></>}
        {stopped.length > 0 && (
          <p className="small"><a href="#" onClick={(e) => { e.preventDefault(); setShowStopped(!showStopped); }}>
            {showStopped ? 'Hide' : 'Show'} {stopped.length} stopped medicines</a></p>
        )}
        {showStopped && <StatementTable rows={stopped} />}
      </section>

      <section className="card">
        <h2>Prescription history <span className="muted small">{charted.length} medicines with more than one script; bar = first to last script, dot = each script</span></h2>
        <EChart option={option} height={Math.max(300, charted.length * 22 + 60)} />
      </section>

      <section className="card">
        <h2>Every script and pharmacy supply, by medicine <span className="muted small">{groups.length} medicines, {data.data!.requests.length} scripts, {data.data!.dispenses.length} pharmacy supplies</span></h2>
        <table className="list">
          <thead><tr><th>Medicine</th><th>Ingredient</th><th>First</th><th>Last</th><th className="right">Scripts</th><th className="right">Supplies</th></tr></thead>
          <tbody>
            {groups.map((g) => (
              <Fragment key={g.key}>
                <tr className="clickable" onClick={() => setOpen(open === g.key ? null : g.key)}>
                  <td><a href="#" onClick={(e) => e.preventDefault()}>{g.name}</a></td>
                  <td className="muted">{g.ingredient}</td>
                  <td className="nowrap">{fmtDate(g.first)}</td>
                  <td className="nowrap">{fmtDate(g.last)}</td>
                  <td className="right">{g.scripts.length || ''}</td>
                  <td className="right">{g.supplies.length || ''}</td>
                </tr>
                {open === g.key && events(g).map((e) => (
                  <tr key={e.ref} className="sub">
                    <td className="small"><span className="muted">{e.kind}</span> {e.name}</td>
                    <td className="small muted">{e.dose}</td>
                    <td className="small nowrap">{fmtDate(e.date)}</td>
                    <td className="small muted" colSpan={2}>{e.detail}</td>
                    <td className="small right">{data.data!.files.get(e.ref) && <a href={href('/file', { id: String(data.data!.files.get(e.ref)) })}>PDF</a>}</td>
                  </tr>
                ))}
              </Fragment>
            ))}
          </tbody>
        </table>
      </section>
    </>
  );
}

/** Scripts and pharmacy supplies of one medicine in one list, newest first. */
function events(g: MedGroup) {
  const supplyNote = (s: fhir4.MedicationDispense) => /(Original Supply|Repeat \d+ of \d+)/.exec(s.note?.map((n) => n.text).join(' ') ?? '')?.[1];
  return [
    ...g.scripts.map((s) => ({
      ref: `MedicationRequest/${s.id}`, kind: 'Script', name: medName(s), dose: s.dosageInstruction?.[0]?.text, date: s.authoredOn!,
      detail: [s.requester?.display, s.dispenseRequest?.quantity?.value != null ? `quantity ${s.dispenseRequest.quantity.value}` : '',
        s.dispenseRequest?.numberOfRepeatsAllowed != null ? `${s.dispenseRequest.numberOfRepeatsAllowed} repeat${s.dispenseRequest.numberOfRepeatsAllowed === 1 ? "" : "s"}` : ''].filter(Boolean).join(', '),
    })),
    ...g.supplies.map((s) => ({
      ref: `MedicationDispense/${s.id}`, kind: 'Supplied', name: (s.medicationReference?.display ?? '').replace(" Unknown - Unknown", ""), dose: s.dosageInstruction?.[0]?.text, date: s.whenHandedOver!.slice(0, 10),
      detail: [s.quantity?.value != null ? `quantity ${s.quantity.value}` : '', supplyNote(s)].filter(Boolean).join(', '),
    })),
  ].sort((a, b) => b.date.localeCompare(a.date) || a.kind.localeCompare(b.kind));
}

function StatementTable({ rows, move, covered, meds }: { rows: fhir4.MedicationStatement[]; move?: (id: string, by: number) => void; covered?: Covered[]; meds?: fhir4.Medication[] }) {
  const pgx = (s: fhir4.MedicationStatement) => {
    const m = meds?.find((x) => `Medication/${x.id}` === s.medicationReference?.reference);
    const text = [s.medicationCodeableConcept?.text, s.medicationReference?.display, m?.code?.text, ...(m?.ingredient ?? []).map((i) => i.itemCodeableConcept?.text)].filter(Boolean).join(' ').toLowerCase();
    return (covered ?? []).filter((c) => takes(text, c.drug));
  };
  return (
    <table className="list">
      <thead><tr>{move && <th>Order</th>}<th>Medicine</th><th>Dose</th><th>Since</th><th>Status</th><th>Notes</th><th></th></tr></thead>
      <tbody>
        {rows.map((s, i) => (
          <tr key={s.id}>
            {move && <td className="nowrap"><button type="button" className="order-btn" aria-label="Move up" disabled={i === 0} onClick={() => move(s.id!, -1)}>▲</button><button type="button" className="order-btn" aria-label="Move down" disabled={i === rows.length - 1} onClick={() => move(s.id!, 1)}>▼</button><button type="button" className="order-btn" aria-label="Move to top" disabled={i === 0} onClick={() => move(s.id!, -99)}>Top</button></td>}
            <td>{s.medicationCodeableConcept?.text ?? s.medicationReference?.display}{pgx(s).map((c) => <a key={c.drug} href="#/genomics" className={`gx-badge ${c.guidance ? (/alternative/i.test(c.cls) ? 'alt' : 'caution') : 'ok'}`} style={{ marginLeft: 8 }} title={c.guidance?.valueString ?? 'The pharmacogenomic report lists this under standard precautions'}>Genomic test: {c.cls.toLowerCase()}</a>)}</td>
            <td className="small">{s.dosage?.[0]?.text}</td>
            <td className="nowrap small">{fmtDate(s.effectivePeriod?.start ?? s.effectiveDateTime)}{s.effectivePeriod?.end ? ` to ${fmtDate(s.effectivePeriod.end)}` : ''}</td>
            <td className="small">{STATUS_LABEL[s.status] ?? s.status}</td>
            <td className="small muted clamp">{s.note?.map((n) => n.text).join(' ')}</td>
            <td className="small right"><a href={href('/edit', { t: 'MedicationStatement', id: s.id! })}>Edit</a></td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}
