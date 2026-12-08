// Streams Apple Health export.xml from stdin and writes daily summaries to /out/daily.json. Writes nothing to the record.
import readline from 'node:readline';
import { writeFileSync } from 'node:fs';
const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
const attr = (l, a) => { const i = l.indexOf(` ${a}="`); if (i < 0) return; const s = i + a.length + 3; return l.slice(s, l.indexOf('"', s)); };
const P = 'HKQuantityTypeIdentifier';
const mean = new Map();   // type -> day -> {sum,n,min}
const steps = new Map();  // day -> source -> sum
const single = { BodyMass: [], BodyFatPercentage: [], VO2Max: [] };
const bp = new Map();     // startDate -> {sys,dia}
const sleep = new Map();  // night -> source -> [[start,end]]
const workouts = [];
let cur = null;
const ts = (s) => Date.parse(s.replace(' ', 'T').replace(' +', '+').replace(/(\d\d)(\d\d)$/, '$1:$2'));
const MEAN = { RestingHeartRate: 1, HeartRateVariabilitySDNN: 1, OxygenSaturation: 1, RespiratoryRate: 1 };
for await (const line of rl) {
  const t = line.trimStart();
  if (t.startsWith('<Record ')) {
    const type = attr(t, 'type'), start = attr(t, 'startDate'), day = start.slice(0, 10), src = attr(t, 'sourceName') ?? '?';
    if (type === 'HKCategoryTypeIdentifierSleepAnalysis') {
      const v = attr(t, 'value') ?? '';
      if (!/Asleep/.test(v)) continue;
      const s = ts(start), e = ts(attr(t, 'endDate'));
      // a night belongs to the day it ends on: shift by 12 hours so an evening start counts for the next day
      const local = new Date(s + 12 * 3600e3 + Number(start.slice(-5, -2)) * 3600e3).toISOString().slice(0, 10);
      let n = sleep.get(local); if (!n) sleep.set(local, n = new Map());
      (n.get(src) ?? n.set(src, []).get(src)).push([s, e]);
      continue;
    }
    if (!type.startsWith(P)) continue;
    const k = type.slice(P.length), v = Number(attr(t, 'value'));
    if (!Number.isFinite(v)) continue;
    if (MEAN[k]) {
      if (k === 'OxygenSaturation' && !/Watch/.test(src)) continue;
      let m = mean.get(k); if (!m) mean.set(k, m = new Map());
      const g = m.get(day) ?? m.set(day, { sum: 0, n: 0, min: v }).get(day);
      g.sum += v; g.n++; if (v < g.min) g.min = v;
    } else if (k === 'StepCount') {
      let d = steps.get(day); if (!d) steps.set(day, d = new Map());
      d.set(src, (d.get(src) ?? 0) + v);
    } else if (single[k]) single[k].push({ start, v, src, unit: attr(t, 'unit') });
    else if (k === 'BloodPressureSystolic' || k === 'BloodPressureDiastolic') {
      const g = bp.get(start) ?? bp.set(start, {}).get(start);
      g[k.endsWith('Systolic') ? 'sys' : 'dia'] = v;
    }
  } else if (t.startsWith('<Workout ')) {
    cur = { type: (attr(t, 'workoutActivityType') ?? '').replace('HKWorkoutActivityType', ''), start: attr(t, 'startDate'), end: attr(t, 'endDate'),
      minutes: Number(attr(t, 'duration')), durUnit: attr(t, 'durationUnit'), src: attr(t, 'sourceName') };
    workouts.push(cur);
    if (t.endsWith('/>')) cur = null;
  } else if (cur && t.startsWith('<WorkoutStatistics ')) {
    const ty = attr(t, 'type') ?? '';
    if (/ActiveEnergyBurned/.test(ty)) { cur.energy = Number(attr(t, 'sum')); cur.energyUnit = attr(t, 'unit'); }
    if (/Distance/.test(ty)) { cur.distance = Number(attr(t, 'sum')); cur.distanceUnit = attr(t, 'unit'); }
    if (/HeartRate$/.test(ty)) cur.avgHr = Number(attr(t, 'average'));
  } else if (t.startsWith('</Workout>')) cur = null;
}
const union = (iv) => { iv.sort((a, b) => a[0] - b[0]); let tot = 0, end = -Infinity; for (const [s, e] of iv) { if (e <= end) continue; tot += e - Math.max(s, end); end = e; } return tot / 3600e3; };
const out = { daily: {}, steps: [], sleep: [], weight: [], bodyFat: [], vo2: [], bp: [], workouts };
for (const [k, m] of mean) out.daily[k] = [...m].sort().map(([day, g]) => ({ day, mean: g.sum / g.n, min: g.min, n: g.n }));
for (const [day, d] of [...steps].sort()) {
  const watch = [...d].filter(([s]) => /Watch/.test(s)).reduce((n, [, v]) => n + v, 0);
  const phone = Math.max(0, ...[...d].filter(([s]) => !/Watch/.test(s)).map(([, v]) => v));
  out.steps.push({ day, steps: Math.round(Math.max(watch, phone)), from: watch >= phone ? 'Watch' : 'iPhone' });
}
for (const [day, n] of [...sleep].sort()) {
  const pick = [...n].sort((a, b) => (/Watch/.test(b[0]) - /Watch/.test(a[0])) || union(b[1]) - union(a[1]))[0];
  const h = union(pick[1]); if (h >= 1 && h <= 16) out.sleep.push({ day, hours: Math.round(h * 100) / 100, src: pick[0] });
}
// Weight: Withings first; another source only on days Withings has nothing; identical repeats dropped
const seenW = new Set(), withingsDays = new Set(single.BodyMass.filter((x) => /Withings/.test(x.src)).map((x) => x.start.slice(0, 10)));
for (const x of single.BodyMass) { if (!/Withings/.test(x.src) && withingsDays.has(x.start.slice(0, 10))) continue; const key = x.start + x.v; if (seenW.has(key)) continue; seenW.add(key); out.weight.push(x); }
out.bodyFat = single.BodyFatPercentage; out.vo2 = single.VO2Max;
for (const [start, g] of [...bp].sort()) if (g.sys && g.dia) out.bp.push({ start, ...g });
writeFileSync('/out/daily.json', JSON.stringify(out));
const c = { ...Object.fromEntries(Object.entries(out.daily).map(([k, v]) => [k, v.length])), steps: out.steps.length, sleep: out.sleep.length, weight: out.weight.length, bodyFat: out.bodyFat.length, vo2: out.vo2.length, bp: out.bp.length, workouts: workouts.length };
console.log(JSON.stringify(c), 'total', Object.values(c).reduce((a, b) => a + b, 0));
const last = (a) => JSON.stringify(a.slice(-2));
console.log('RHR', last(out.daily.RestingHeartRate), '\nHRV', last(out.daily.HeartRateVariabilitySDNN), '\nSpO2', last(out.daily.OxygenSaturation), '\nsteps', last(out.steps), '\nsleep', last(out.sleep), '\nweight', last(out.weight), '\nbp', last(out.bp), '\nworkout', last(workouts));
const sl = out.sleep.map((x) => x.hours).sort((a, b) => a - b); console.log('sleep median', sl[sl.length >> 1], 'p5', sl[Math.floor(sl.length * .05)], 'p95', sl[Math.floor(sl.length * .95)]);
