import { useEffect, useMemo } from 'react';
import { cached, searchAll } from '../fhir';
import { fmtDate } from '../data';
import { useLoad } from '../useLoad';
import { href } from '../router';
import { useSticky } from '../nav';
import { Cpap, O2Ring, RANGES } from './Activity';

/** One device the loaded readings name, worked out on the host. */
interface Seen { name: string; source: string; count: number; first: string; last: string; measures: { name: string; count: number }[] }

export const DEVICE_KINDS: [string, string?, string?][] = [
  // [label, SNOMED CT code where one is certain, its display]
  ['CPAP machine', '702172008', 'Continuous positive airway pressure unit'],
  ['Smartwatch'], ['Bathroom scales'], ['Blood pressure monitor'], ['Pulse oximeter'], ['Glucose meter'], ['Hearing aid'], ['Other'],
];

const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
export const deviceName = (d: fhir4.Device) => d.deviceName?.find((n) => n.type === 'user-friendly-name')?.name ?? d.deviceName?.[0]?.name ?? d.type?.text ?? 'Device';
/** Every name the device goes by, including the names its readings carry. */
const namesOf = (d: fhir4.Device) => (d.deviceName ?? []).map((n) => n.name).filter(Boolean);
const loadSeen = () => cached('devices-seen', async () => {
  const r = await fetch('/api/devices/seen');
  if (!r.ok) throw new Error((await r.json().catch(() => null))?.error ?? `HTTP ${r.status}`);
  return r.json() as Promise<Seen[]>;
});
/** Where the charts for a device's readings are. */
function chartsFor(seen: Seen[]): { to: string; label: string } | null {
  const m = seen.flatMap((s) => s.measures.map((x) => x.name));
  if (!m.length) return null;
  if (m.some((x) => /cpap/i.test(x))) return { to: '#/devices?at=cpap', label: 'CPAP charts below' };
  if (m.some((x) => /oximetry/i.test(x))) return { to: '#/devices?at=o2ring', label: 'Oxygen charts below' };
  return { to: '#/activity', label: 'Charts on Activity, sleep and vitals' };
}

function Readings({ seen }: { seen: Seen[] }) {
  if (!seen.length) return <div className="small muted">No readings from it in the record.</div>;
  const count = seen.reduce((n, s) => n + s.count, 0);
  const first = seen.map((s) => s.first).filter(Boolean).sort()[0], last = seen.map((s) => s.last).sort().reverse()[0];
  const measures = seen.flatMap((s) => s.measures).sort((a, b) => b.count - a.count);
  const charts = chartsFor(seen);
  return (
    <div className="small">
      <span className="muted">Readings:</span> {count.toLocaleString()} from {fmtDate(first)} to {fmtDate(last)}, through {[...new Set(seen.map((s) => s.source))].join(' and ')}
      {charts && <> · <a href={charts.to}>{charts.label}</a></>}
      <div className="muted">{measures.slice(0, 6).map((m) => m.name).join(', ')}{measures.length > 6 ? ` and ${measures.length - 6} more` : ''}</div>
    </div>
  );
}

/** Medical and health devices: the ones you record, the ones your readings come from, and the CPAP and oximeter results. */
export function Devices({ at }: { at?: string }) {
  useEffect(() => { if (!at) return; const t = setInterval(() => { const el = document.getElementById(at); if (el) { el.scrollIntoView(); clearInterval(t); } }, 300); const stop = setTimeout(() => clearInterval(t), 8000); return () => { clearInterval(t); clearTimeout(stop); }; }, [at]);
  const data = useLoad(async () => {
    const [devices, seen] = await Promise.all([
      cached('devices', () => searchAll<fhir4.Device>('Device')),
      loadSeen().catch((e: Error) => { console.warn(e); return null; }),
    ]);
    return { devices: devices.filter((d) => d.status !== 'entered-in-error'), seen };
  });
  const [days, setDays] = useSticky<number | null>('devices:days', 366);
  const start = useMemo(() => (days ? Date.now() - days * 864e5 : 0), [days]);
  if (data.loading) return <p className="muted">Loading…</p>;
  if (data.error) return <p className="err">{data.error}</p>;
  const { devices, seen } = data.data!;
  const matched = new Set<string>();
  const rows = devices.map((d) => {
    const names = namesOf(d).map(norm);
    const mine = (seen ?? []).filter((s) => names.includes(norm(s.name)));
    for (const s of mine) matched.add(s.name);
    return { d, mine };
  }).sort((a, b) => Number(b.d.status === 'active') - Number(a.d.status === 'active') || deviceName(a.d).localeCompare(deviceName(b.d)));
  const unrecorded = (seen ?? []).filter((s) => !matched.has(s.name));

  return (
    <>
      <div className="toolbar">
        <h1>Medical devices</h1>
        <a className="btn ghost" href={href('/new', { t: 'Device' })}>Add a device</a>
      </div>
      <p className="muted small">The machines and gadgets that treat or measure you: a CPAP machine, a watch, scales, a blood pressure cuff. Record each one with its make, model and serial number, and the names its readings come in under, so the readings are shown with it.</p>

      <section className="card">
        <h2>Your devices <span className="muted small">{devices.length}</span></h2>
        {devices.length === 0 && <p className="muted small">None recorded yet. Add one, or record one of the devices your readings come from below.</p>}
        <div className="cond-list">
          {rows.map(({ d, mine }) => (
            <div className="cond" key={d.id}>
              <div className="cond-head">
                <span className="cond-name">{deviceName(d)}{d.status !== 'active' && <span className="tag">{d.status === 'inactive' ? 'no longer used' : d.status}</span>}</span>
                <a className="small" href={href('/edit', { t: 'Device', id: d.id! })}>Edit</a>
              </div>
              <div className="small muted">{[d.type?.text, d.manufacturer, d.modelNumber && `model ${d.modelNumber}`, d.serialNumber && `serial ${d.serialNumber}`].filter(Boolean).join(' · ')}</div>
              <Readings seen={mine} />
              {(d.note ?? []).length > 0 && <details><summary className="small">Notes</summary>{d.note!.map((n, i) => <p className="small cond-note" key={i}>{n.text}</p>)}</details>}
            </div>
          ))}
        </div>
      </section>

      {seen === null && <p className="small err">The readings could not be counted just now, so they are not shown with the devices.</p>}
      {unrecorded.length > 0 && (
        <section className="card">
          <h2>Readings from devices not recorded yet <span className="muted small">{unrecorded.length}</span></h2>
          <p className="muted small">Each is a name your loaded readings carry. Record it as a device to keep its make, model and serial number with it.</p>
          <table className="list"><tbody>
            {unrecorded.map((s) => (
              <tr key={s.name}>
                <td><b>{s.name}</b><div className="small muted">{s.measures.slice(0, 5).map((m) => m.name).join(', ')}{s.measures.length > 5 ? ` and ${s.measures.length - 5} more` : ''}</div></td>
                <td className="small">{s.count.toLocaleString()} readings<div className="muted">{fmtDate(s.first)} to {fmtDate(s.last)} · {s.source}</div></td>
                <td className="small right nowrap"><a href={href('/new', { t: 'Device', like: s.name })}>Record this device</a></td>
              </tr>
            ))}
          </tbody></table>
        </section>
      )}

      {(seen ?? []).some((x) => x.measures.some((m) => /cpap|oximetry/i.test(m.name))) && <div className="toolbar">
        <span />
        <div className="seg">
          {RANGES.map((r) => <button key={r.label} className={days === r.days ? 'on' : ''} onClick={() => setDays(r.days)}>{r.label}</button>)}
        </div>
      </div>}
      <Cpap start={start} />
      <O2Ring start={start} />
    </>
  );
}
