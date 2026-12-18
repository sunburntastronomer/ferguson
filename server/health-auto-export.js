// Health Auto Export (iPhone app) → FHIR Observations.
// The app posts JSON on a schedule, usually the last 7 days each time, so the same readings arrive again and again.
// Every record built here has the same identifier the Apple Health export loader (importers/apple-health-load.mjs) gives it,
// so a reading already loaded from the export, or from an earlier push, is found and updated instead of added twice.
// Pure functions: no network, no files. server/index.js does the reading and writing.

export const IDSYS = 'urn:x-apple-health-export';
export const TAG = { system: 'urn:x-health-portal:source', code: 'apple-health', display: 'Apple Health export' };
const LOINC = 'http://loinc.org', UCUM = 'http://unitsofmeasure.org', SCT = 'http://snomed.info/sct';
const CAT = 'http://terminology.hl7.org/CodeSystem/observation-category';

export class HaeError extends Error { constructor(msg, status = 400) { super(msg); this.status = status; } }

const r = (v, dp) => Math.round(v * 10 ** dp) / 10 ** dp;
const q = (value, unit, code = unit) => ({ value, unit, system: UCUM, code });
const coding = (code, display) => ({ system: LOINC, code, display });
const num = (v) => (typeof v === 'number' ? v : typeof v === 'string' && v.trim() !== '' ? Number(v) : v && typeof v === 'object' ? num(v.qty ?? v.value) : NaN);
const isWatch = (s) => /watch/i.test(s ?? '');
const device = (s) => (isWatch(s) ? 'Apple Watch' : /iphone/i.test(s ?? '') ? 'iPhone' : String(s ?? '').split('|')[0].trim() || undefined);

// Dates arrive as "2026-12-10 07:12:33 +1000" (the export's own format) or ISO. Keep the local clock time and offset.
const DATE = /^(\d{4}-\d\d-\d\d)[ T](\d\d:\d\d(?::\d\d)?)(?:\.\d+)?\s*(Z|[+-]\d\d:?\d\d)?$/;
function parts(s) {
  const m = DATE.exec(String(s ?? '').trim());
  if (!m) { const d = /^(\d{4}-\d\d-\d\d)$/.exec(String(s ?? '').trim()); return d ? { day: d[1], time: '00:00:00', off: null } : null; }
  const time = m[2].length === 5 ? `${m[2]}:00` : m[2];
  const off = !m[3] ? null : m[3] === 'Z' ? '+00:00' : m[3].includes(':') ? m[3] : `${m[3].slice(0, 3)}:${m[3].slice(3)}`;
  return { day: m[1], time, off };
}
/** FHIR dateTime from an app date. */
export function iso(s) { const p = parts(s); if (!p) return null; return p.off ? `${p.day}T${p.time}${p.off}` : `${p.day}T${p.time}`; }
/** The app's own date text, as the export loader keyed it ("yyyy-MM-dd HH:mm:ss Z"). */
function keyDate(s) { const p = parts(s); if (!p) return null; return `${p.day} ${p.time}${p.off ? ` ${p.off.replace(':', '')}` : ''}`; }
const ms = (s) => { const p = parts(s); return p ? Date.parse(`${p.day}T${p.time}${p.off ?? 'Z'}`) : NaN; };
// Local clock time as if it were UTC: used to work out which local day something falls on
const localMs = (s) => { const p = parts(s); return p ? Date.parse(`${p.day}T${p.time}Z`) : NaN; };

/** Accepts {data:{metrics,workouts}}, {metrics,workouts}, or a batch piece of either. */
export function parsePayload(text) {
  let j;
  try { j = typeof text === 'string' ? JSON.parse(text) : text; } catch { throw new HaeError('The body is not JSON. In Health Auto Export, choose the JSON format.'); }
  const d = j?.data && typeof j.data === 'object' ? j.data : j;
  const metrics = Array.isArray(d?.metrics) ? d.metrics : [];
  const workouts = Array.isArray(d?.workouts) ? d.workouts : [];
  if (!metrics.length && !workouts.length && !(d && ('metrics' in d || 'workouts' in d))) throw new HaeError('No "metrics" or "workouts" found in the JSON.');
  return { metrics, workouts };
}

// Names the app gives, as snake_case of the Health display name. A few spellings are allowed for.
const ALIAS = {
  step_count: 'steps', steps: 'steps',
  resting_heart_rate: 'resting-hr',
  heart_rate_variability: 'hrv', heart_rate_variability_sdnn: 'hrv',
  blood_oxygen_saturation: 'spo2', oxygen_saturation: 'spo2',
  respiratory_rate: 'breathing',
  sleep_analysis: 'sleep',
  weight_body_mass: 'weight', body_mass: 'weight', weight: 'weight',
  body_fat_percentage: 'body-fat',
  vo2_max: 'vo2',
  blood_pressure: 'bp',
};

const MEANS = {
  'resting-hr': { cat: 'vital-signs', codings: [coding('40443-4', 'Heart rate --resting')], text: 'Resting heart rate', unit: ['beats/min', '/min'], dp: 0 },
  hrv: { cat: 'vital-signs', codings: [coding('80404-7', 'R-R interval.standard deviation (Heart rate variability)')], text: 'Heart rate variability (SDNN), daily average', unit: ['ms', 'ms'], dp: 1 },
  spo2: { cat: 'vital-signs', codings: [coding('59408-5', 'Oxygen saturation in Arterial blood by Pulse oximetry'), coding('2708-6', 'Oxygen saturation in Arterial blood')], text: 'Blood oxygen, daily average', unit: ['%', '%'], dp: 1, lowest: true, watchOnly: true },
  breathing: { cat: 'vital-signs', codings: [coding('9279-1', 'Respiratory rate')], text: 'Breathing rate during sleep, daily average', unit: ['breaths/min', '/min'], dp: 1, lowest: true },
};

function obs(subject, key, cat, codings, text, when, value, src, extra = {}) {
  return {
    resourceType: 'Observation',
    meta: { tag: [TAG] },
    identifier: [{ system: IDSYS, value: key }],
    status: 'final',
    category: [{ coding: [{ system: CAT, code: cat }] }],
    code: { coding: codings, text },
    subject,
    ...(typeof when === 'string' ? { effectiveDateTime: when } : { effectivePeriod: when }),
    ...(value ? { valueQuantity: value } : {}),
    ...(src ? { device: { display: src } } : {}),
    ...extra,
  };
}

const kg = (v, unit) => (/^lb/i.test(unit ?? '') ? v * 0.45359237 : /^st/i.test(unit ?? '') ? v * 6.35029318 : /^g$/i.test(unit ?? '') ? v / 1000 : v);
const kcal = (v, unit) => (/kj/i.test(unit ?? '') ? v / 4.184 : v);
const km = (v, unit) => (/^mi/i.test(unit ?? '') ? v * 1.609344 : /^m$/i.test(unit ?? '') ? v / 1000 : /^(yd|yard)/i.test(unit ?? '') ? v * 0.0009144 : v);
const percent = (v) => (v <= 1.0001 ? v * 100 : v);

/**
 * Turns one payload into the records the portal keeps, keyed like the export loader.
 * Each item: { kind, key, policy, n?, res } where policy says how a changed value may replace a stored one:
 *   'grow'   sums that only go up as the day goes on (steps, sleep): a smaller value never replaces a larger one,
 *            because the first day of a 7-day window can be cut short;
 *   'more'   daily averages: replaced unless the stored one was worked out from more readings;
 *   'single' one reading at a time (weight, blood pressure, workouts): added once, never changed.
 */
export function convert(payload, subject) {
  const items = [], skipped = {};
  const skip = (name, n = 1) => { skipped[name] = (skipped[name] ?? 0) + n; };
  const add = (kind, key, policy, res, n) => items.push({ kind, key, policy, res, ...(n ? { n } : {}) });

  for (const m of payload.metrics) {
    const kind = ALIAS[String(m?.name ?? '').toLowerCase()];
    const data = Array.isArray(m?.data) ? m.data : [];
    if (!kind) { skip(String(m?.name ?? 'unnamed'), data.length); continue; }
    const units = String(m.units ?? '');

    if (MEANS[kind]) {
      const s = MEANS[kind], by = new Map();
      for (const p of data) {
        let v = num(p.qty ?? p.Avg ?? p.avg);
        if (!Number.isFinite(v)) continue;
        if (s.watchOnly && p.source && !isWatch(p.source)) continue;
        if (kind === 'spo2') v = percent(v);
        const lo = kind === 'spo2' ? percent(num(p.Min ?? p.min ?? v)) : num(p.Min ?? p.min ?? v);
        const day = parts(p.date)?.day; if (!day) continue;
        const g = by.get(day) ?? by.set(day, { sum: 0, n: 0, min: Infinity, src: p.source }).get(day);
        g.sum += v; g.n++; if (Number.isFinite(lo) && lo < g.min) g.min = lo;
      }
      for (const [day, g] of by) {
        const mean = g.sum / g.n;
        const extra = {};
        if (s.lowest && Number.isFinite(g.min)) extra.component = [{ code: { text: 'Lowest reading' }, valueQuantity: q(r(g.min, s.dp), ...s.unit) }];
        if (g.n > 1) extra.note = [{ text: `Average of ${g.n} readings that day.` }];
        add(kind, `${kind}|${day}`, 'more', obs(subject, `${kind}|${day}`, s.cat, s.codings, s.text, day, q(r(mean, s.dp), ...s.unit), 'Apple Watch', extra), g.n);
      }
    } else if (kind === 'steps') {
      // Per day and source; the Watch and iPhone count the same steps, so take whichever counted more, never both
      const by = new Map();
      for (const p of data) {
        const v = num(p.qty); const day = parts(p.date)?.day;
        if (!Number.isFinite(v) || !day) continue;
        const d = by.get(day) ?? by.set(day, new Map()).get(day);
        const src = p.source || 'Apple Health';
        d.set(src, (d.get(src) ?? 0) + v);
      }
      for (const [day, d] of by) {
        const watch = [...d].filter(([s]) => isWatch(s)).reduce((n, [, v]) => n + v, 0);
        const others = [...d].filter(([s]) => !isWatch(s));
        const best = others.sort((a, b) => b[1] - a[1])[0];
        const phone = best?.[1] ?? 0;
        const from = watch >= phone ? 'Apple Watch' : device(best[0]);
        add('steps', `steps|${day}`, 'grow', obs(subject, `steps|${day}`, 'activity', [coding('41950-7', 'Number of steps in 24 hour Measured')], 'Steps', day, q(Math.round(Math.max(watch, phone)), 'steps', '{steps}'), from));
      }
    } else if (kind === 'sleep') {
      const nights = new Map(); // day -> source -> {hours} | {iv: [[s,e]]}
      for (const p of data) {
        const total = num(p.totalSleep);
        const partsSum = ['asleep', 'core', 'deep', 'rem'].map((k) => num(p[k])).filter(Number.isFinite);
        if (Number.isFinite(total) || (partsSum.length && p.qty === undefined)) {
          // Summarised: one entry per night, dated the day it ends
          const hours = Number.isFinite(total) && total > 0 ? total : partsSum.reduce((a, b) => a + b, 0);
          const day = parts(p.sleepEnd ?? p.date)?.day; if (!day) continue;
          const n = nights.get(day) ?? nights.set(day, new Map()).get(day);
          n.set(p.source || 'Apple Health', { hours });
          continue;
        }
        // One entry per stretch of sleep: count only time asleep (Core, Deep, REM, Asleep), not In Bed or Awake
        if (!/asleep|core|deep|rem/i.test(String(p.value ?? ''))) continue;
        const start = p.startDate ?? p.start, end = p.endDate ?? p.end;
        const s = ms(start), e = ms(end);
        if (!Number.isFinite(s) || !Number.isFinite(e) || e <= s) continue;
        // A night belongs to the day it ends on: shift by 12 hours so an evening start counts for the next day
        const day = new Date(localMs(start) + 12 * 3600e3).toISOString().slice(0, 10);
        const n = nights.get(day) ?? nights.set(day, new Map()).get(day);
        const src = p.source || 'Apple Health';
        const g = n.get(src) ?? n.set(src, { iv: [] }).get(src);
        g.iv?.push([s, e]);
      }
      const union = (iv) => { iv.sort((a, b) => a[0] - b[0]); let tot = 0, end = -Infinity; for (const [s, e] of iv) { if (e <= end) continue; tot += e - Math.max(s, end); end = e; } return tot / 3600e3; };
      for (const [day, n] of nights) {
        const opts = [...n].map(([src, g]) => [src, g.hours ?? union(g.iv)]);
        const pick = opts.sort((a, b) => (isWatch(b[0]) - isWatch(a[0])) || b[1] - a[1])[0];
        const h = pick[1];
        if (!(h >= 1 && h <= 16)) { skip('sleep_analysis (under 1 or over 16 hours)'); continue; }
        add('sleep', `sleep|${day}`, 'grow', obs(subject, `sleep|${day}`, 'activity', [coding('93832-4', 'Sleep duration')], 'Sleep', day, q(r(h, 2), 'h'), device(pick[0])));
      }
    } else if (kind === 'weight' || kind === 'body-fat' || kind === 'vo2') {
      for (const p of data) {
        let v = num(p.qty); const kd = keyDate(p.date), when = iso(p.date);
        if (!Number.isFinite(v) || !kd) continue;
        const src = p.source || 'Apple Health';
        if (kind === 'weight') {
          v = kg(v, units);
          add(kind, `weight|${kd}|${src}`, 'single', obs(subject, `weight|${kd}|${src}`, 'vital-signs', [coding('29463-7', 'Body weight')], 'Weight', when, q(r(v, 2), 'kg'), src));
        } else if (kind === 'body-fat') {
          add(kind, `body-fat|${kd}|${src}`, 'single', obs(subject, `body-fat|${kd}|${src}`, 'vital-signs', [coding('41982-0', 'Percentage of body fat Measured')], 'Body fat', when, q(r(percent(v), 1), '%'), src));
        } else {
          add(kind, `vo2|${kd}`, 'single', obs(subject, `vo2|${kd}`, 'activity', [coding('60842-2', 'Oxygen consumption (VO2)')], 'VO2 max (Apple Watch estimate)', when, q(r(v, 2), 'mL/kg/min'), 'Apple Watch'));
        }
      }
    } else if (kind === 'bp') {
      for (const p of data) {
        const sys = num(p.systolic), dia = num(p.diastolic), kd = keyDate(p.start ?? p.date), when = iso(p.start ?? p.date);
        if (!Number.isFinite(sys) || !Number.isFinite(dia) || !kd) continue;
        const o = obs(subject, `bp|${kd}`, 'vital-signs', [coding('85354-9', 'Blood pressure panel with all children optional'), { system: SCT, code: '75367002', display: 'Blood pressure' }], 'Blood pressure', when, null, p.source || 'Home monitor', {
          component: [
            { code: { coding: [coding('8480-6', 'Systolic blood pressure'), { system: SCT, code: '271649006', display: 'Systolic blood pressure' }] }, valueQuantity: { value: Math.round(sys), unit: 'mmHg', system: UCUM, code: 'mm[Hg]' } },
            { code: { coding: [coding('8462-4', 'Diastolic blood pressure'), { system: SCT, code: '271650006', display: 'Diastolic blood pressure' }] }, valueQuantity: { value: Math.round(dia), unit: 'mmHg', system: UCUM, code: 'mm[Hg]' } },
          ],
        });
        o.meta.profile = ['http://hl7.org.au/fhir/core/StructureDefinition/au-core-bloodpressure'];
        add('bp', `bp|${kd}`, 'single', o);
      }
    }
  }

  const NAMES = { FunctionalStrengthTraining: 'Strength training', TraditionalStrengthTraining: 'Strength training' };
  for (const w of payload.workouts) {
    const start = w?.start, end = w?.end, kd = keyDate(start);
    if (!kd || !iso(end)) { skip('workout without start or end'); continue; }
    const name = String(w.name ?? 'Workout').trim();
    const type = name.replace(/[^A-Za-z0-9]/g, '');
    let minutes = num(w.duration) / 60;
    if (!Number.isFinite(minutes)) minutes = (ms(end) - ms(start)) / 60000;
    if (!Number.isFinite(minutes) || minutes <= 0) { skip('workout without a length'); continue; }
    const comp = [];
    const dist = w.distance, energy = w.activeEnergyBurned ?? w.activeEnergy;
    const avgHr = num(w.heartRate?.avg ?? w.avgHeartRate);
    if (Number.isFinite(num(dist)) && num(dist) > 0) comp.push({ code: { text: 'Distance' }, valueQuantity: q(r(km(num(dist), dist.units), 2), 'km') });
    if (Number.isFinite(num(energy)) && !Array.isArray(energy)) comp.push({ code: { coding: [coding('41981-2', 'Calories burned')], text: 'Active energy' }, valueQuantity: q(Math.round(kcal(num(energy), energy.units)), 'kcal') });
    if (Number.isFinite(avgHr)) comp.push({ code: { coding: [coding('8867-4', 'Heart rate')], text: 'Average heart rate' }, valueQuantity: q(Math.round(avgHr), 'beats/min', '/min') });
    const src = typeof w.source === 'object' ? w.source?.name : w.source;
    const res = obs(subject, `workout|${kd}|${type}`, 'activity', [coding('55411-3', 'Exercise duration')], `Workout: ${NAMES[type] ?? name}`, { start: iso(start), end: iso(end) }, q(r(minutes, 1), 'min'), src ? device(src) : 'Apple Watch', comp.length ? { component: comp } : {});
    items.push({ kind: 'workout', key: `workout|${kd}|${type}`, policy: 'single', res, startMs: ms(start) });
  }

  // The same key twice in one payload: keep the last
  const byKey = new Map(); for (const it of items) byKey.set(it.key, it);
  return { items: [...byKey.values()], skipped };
}

/** Days the items cover, widened by one each side, for fetching what is already stored. */
export function daysCovered(items) {
  const days = items.map((it) => (it.res.effectiveDateTime ?? it.res.effectivePeriod?.start ?? '').slice(0, 10)).filter(Boolean).sort();
  if (!days.length) return null;
  const shift = (d, n) => new Date(Date.parse(`${d}T00:00:00Z`) + n * 864e5).toISOString().slice(0, 10);
  return { from: shift(days[0], -1), to: shift(days.at(-1), 1) };
}

const val = (o) => o.valueQuantity?.value;
const day = (o) => (o.effectiveDateTime ?? o.effectivePeriod?.start ?? '').slice(0, 10);
const codeOf = (o) => o.code?.coding?.[0]?.code;
const bpPair = (o) => (o.component ?? []).map((c) => c.valueQuantity?.value).join('/');
const readingsIn = (o) => Number(/Average of (\d+) reading/.exec(o.note?.[0]?.text ?? '')?.[1]) || 0;
const sameContent = (a, b) => JSON.stringify([val(a), a.component ?? null, a.device?.display ?? null, a.note ?? null, a.effectiveDateTime ?? a.effectivePeriod ?? null])
  === JSON.stringify([val(b), b.component ?? null, b.device?.display ?? null, b.note ?? null, b.effectiveDateTime ?? b.effectivePeriod ?? null]);

/**
 * Compares new items with what is stored (Observations with the apple-health tag over the same days).
 * Returns what to create, what to update (with the stored id and version) and why the rest were left alone.
 */
export function plan(items, existing) {
  const live = existing.filter((o) => o.status !== 'entered-in-error');
  const byKey = new Map();
  for (const o of live) for (const id of o.identifier ?? []) if (id.system === IDSYS) byKey.set(id.value, o);
  const create = [], update = [], same = [], kept = [];
  for (const it of items) {
    let old = byKey.get(it.key);
    if (!old && it.policy === 'single') {
      // A reading the export stored under a slightly different key: same measure, same day, same value (or a workout starting within 2 minutes)
      old = live.find((o) => {
        if (codeOf(o) !== codeOf(it.res)) return false;
        if (it.kind === 'workout') return Math.abs(Date.parse(o.effectivePeriod?.start ?? '') - it.startMs) <= 120000;
        if (day(o) !== day(it.res)) return false;
        if (it.kind === 'bp') return bpPair(o) === bpPair(it.res);
        return Math.abs((val(o) ?? NaN) - val(it.res)) < 0.05;
      });
    }
    if (!old) { create.push(it); continue; }
    if (it.policy === 'single' || sameContent(old, it.res)) { same.push({ ...it, id: old.id }); continue; }
    if (it.policy === 'grow' && val(it.res) < val(old)) { kept.push({ ...it, id: old.id, why: `stored ${val(old)} is larger than ${val(it.res)}` }); continue; }
    if (it.policy === 'more' && readingsIn(old) > (it.n ?? 0)) { kept.push({ ...it, id: old.id, why: `stored average is from ${readingsIn(old)} readings, this one from ${it.n ?? 1}` }); continue; }
    // Keep any tags the stored record has (for example one added in the portal) alongside the source tag
    const tags = [...(old.meta?.tag ?? [])];
    for (const t of it.res.meta.tag) if (!tags.some((x) => x.system === t.system && x.code === t.code)) tags.push(t);
    update.push({ ...it, id: old.id, version: old.meta?.versionId, res: { ...it.res, id: old.id, meta: { ...it.res.meta, tag: tags }, identifier: old.identifier } });
  }
  return { create, update, same, kept };
}

/**
 * A FHIR transaction for the plan. New records are created only if their identifier is still unknown.
 * Every entry has a fullUrl: the FHIR server's validator refuses a relative reference such as
 * Patient/1 inside an entry without one, which made every push that changed a stored reading fail.
 */
export function transaction(p, uuid, base = '') {
  const root = String(base).replace(/\/$/, '');
  const entry = [];
  for (const it of p.create) entry.push({ fullUrl: `urn:uuid:${uuid()}`, resource: it.res, request: { method: 'POST', url: 'Observation', ifNoneExist: `identifier=${encodeURIComponent(`${IDSYS}|${it.key}`)}` } });
  for (const it of p.update) entry.push({ fullUrl: `${root}/Observation/${it.id}`, resource: it.res, request: { method: 'PUT', url: `Observation/${it.id}`, ...(it.version ? { ifMatch: `W/"${it.version}"` } : {}) } });
  return { resourceType: 'Bundle', type: 'transaction', entry };
}

/** What the FHIR server said was wrong, errors before warnings, so a refusal is explained by its cause. */
export function refusalText(outcome, max = 3) {
  const rank = { fatal: 0, error: 1, warning: 2, information: 3 };
  return (outcome?.issue ?? []).filter((i) => i?.diagnostics)
    .sort((a, b) => (rank[a.severity] ?? 4) - (rank[b.severity] ?? 4))
    .slice(0, max).map((i) => i.diagnostics).join('; ');
}
