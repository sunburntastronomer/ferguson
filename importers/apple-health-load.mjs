// Loads the Apple Health export summaries (apple-health/export/daily.json, made by apple-health-aggregate.mjs)
// and the ECG recordings into the FHIR server, through the portal so every record gets its Provenance.
// Every record is tagged urn:x-health-portal:source|apple-health and has an identifier, so a re-run creates
// nothing twice (conditional create). Dry run by default; --apply writes; --only=<kind> limits to one kind.
import fs from 'fs';
const BASE = process.env.PORTAL || 'http://portal:3000/api/fhir';
const APPLY = process.argv.includes('--apply');
const ONLY = (process.argv.find((a) => a.startsWith('--only=')) ?? '').slice(7);
const LIMIT = Number((process.argv.find((a) => a.startsWith('--limit=')) ?? '').slice(8)) || Infinity;
const d = JSON.parse(fs.readFileSync('/d/daily.json', 'utf8'));
const LOINC = 'http://loinc.org', UCUM = 'http://unitsofmeasure.org', CAT = 'http://terminology.hl7.org/CodeSystem/observation-category';
const IDSYS = 'urn:x-apple-health-export', TAG = { system: 'urn:x-health-portal:source', code: 'apple-health', display: 'Apple Health export' };
// The record holds one patient: find them instead of naming them here
const PATIENT = (await (await fetch(`${BASE}/Patient?_count=1&_elements=name`)).json()).entry?.[0]?.resource;
if (!PATIENT) throw new Error("No Patient in the record yet: create one first (see docs/setup.md)");
const SUBJECT = { reference: `Patient/${PATIENT.id}` };
const REASON = `Loaded from the Apple Health export on ${new Date().toISOString().slice(0, 10)}`;
const r = (v, dp) => Math.round(v * 10 ** dp) / 10 ** dp;
const iso = (s) => s.replace(/^(\S+) (\S+) ([+-]\d\d)(\d\d)$/, '$1T$2$3:$4');
const q = (value, unit, code = unit) => ({ value, unit, system: UCUM, code });
const coding = (code, display) => ({ system: LOINC, code, display });

function obs(key, cat, codings, text, when, value, src, extra = {}) {
  return {
    resourceType: 'Observation',
    meta: { tag: [TAG] },
    identifier: [{ system: IDSYS, value: key }],
    status: 'final',
    category: [{ coding: [{ system: CAT, code: cat }] }],
    code: { coding: codings, text },
    subject: SUBJECT,
    ...(typeof when === 'string' ? { effectiveDateTime: when } : { effectivePeriod: when }),
    ...(value ? { valueQuantity: value } : {}),
    ...(src ? { device: { display: src } } : {}),
    ...extra,
  };
}
const lowest = (value) => ({ component: [{ code: { text: 'Lowest reading' }, valueQuantity: value }] });
const out = [];
const add = (kind, res) => out.push({ kind, res });

for (const x of d.daily.RestingHeartRate) add('resting-hr', obs(`resting-hr|${x.day}`, 'vital-signs', [coding('40443-4', 'Heart rate --resting')], 'Resting heart rate', x.day, q(r(x.mean, 0), 'beats/min', '/min'), 'Apple Watch'));
for (const x of d.daily.HeartRateVariabilitySDNN) add('hrv', obs(`hrv|${x.day}`, 'vital-signs', [coding('80404-7', 'R-R interval.standard deviation (Heart rate variability)')], 'Heart rate variability (SDNN), daily average', x.day, q(r(x.mean, 1), 'ms'), 'Apple Watch',
  { note: [{ text: `Average of ${x.n} reading${x.n === 1 ? '' : 's'} that day.` }] }));
for (const x of d.daily.OxygenSaturation) add('spo2', obs(`spo2|${x.day}`, 'vital-signs', [coding('59408-5', 'Oxygen saturation in Arterial blood by Pulse oximetry'), coding('2708-6', 'Oxygen saturation in Arterial blood')], 'Blood oxygen, daily average', x.day, q(r(x.mean * 100, 1), '%'), 'Apple Watch',
  { ...lowest(q(r(x.min * 100, 1), '%')), note: [{ text: `Average of ${x.n} reading${x.n === 1 ? '' : 's'} that day.` }] }));
for (const x of d.daily.RespiratoryRate) add('breathing', obs(`breathing|${x.day}`, 'vital-signs', [coding('9279-1', 'Respiratory rate')], 'Breathing rate during sleep, daily average', x.day, q(r(x.mean, 1), 'breaths/min', '/min'), 'Apple Watch',
  { ...lowest(q(r(x.min, 1), 'breaths/min', '/min')) }));
for (const x of d.steps) add('steps', obs(`steps|${x.day}`, 'activity', [coding('41950-7', 'Number of steps in 24 hour Measured')], 'Steps', x.day, q(Math.round(x.steps), 'steps', '{steps}'), x.from === 'Watch' ? 'Apple Watch' : x.from));
for (const x of d.sleep) add('sleep', obs(`sleep|${x.day}`, 'activity', [coding('93832-4', 'Sleep duration')], 'Sleep', x.day, q(r(x.hours, 2), 'h'), /Watch/.test(x.src) ? 'Apple Watch' : x.src));
for (const x of d.weight) add('weight', obs(`weight|${x.start}|${x.src}`, 'vital-signs', [coding('29463-7', 'Body weight')], 'Weight', iso(x.start), q(r(x.v, 2), 'kg'), x.src));
for (const x of d.bodyFat) add('body-fat', obs(`body-fat|${x.start}|${x.src}`, 'vital-signs', [coding('41982-0', 'Percentage of body fat Measured')], 'Body fat', iso(x.start), q(r(x.v * 100, 1), '%'), x.src));
for (const x of d.vo2) add('vo2', obs(`vo2|${x.start}`, 'activity', [coding('60842-2', 'Oxygen consumption (VO2)')], 'VO2 max (Apple Watch estimate)', iso(x.start), q(r(x.v, 2), 'mL/kg/min'), 'Apple Watch'));
for (const x of d.bp) {
  const o = obs(`bp|${x.start}`, 'vital-signs', [coding('85354-9', 'Blood pressure panel with all children optional'), { system: 'http://snomed.info/sct', code: '75367002', display: 'Blood pressure' }], 'Blood pressure', iso(x.start), null, x.src ?? 'Home monitor', {
    component: [
      { code: { coding: [coding('8480-6', 'Systolic blood pressure'), { system: 'http://snomed.info/sct', code: '271649006', display: 'Systolic blood pressure' }] }, valueQuantity: { value: x.sys, unit: 'mmHg', system: UCUM, code: 'mm[Hg]' } },
      { code: { coding: [coding('8462-4', 'Diastolic blood pressure'), { system: 'http://snomed.info/sct', code: '271650006', display: 'Diastolic blood pressure' }] }, valueQuantity: { value: x.dia, unit: 'mmHg', system: UCUM, code: 'mm[Hg]' } },
    ],
  });
  o.meta.profile = ['http://hl7.org.au/fhir/core/StructureDefinition/au-core-bloodpressure'];
  add('bp', o);
}
const WORKOUT = { FunctionalStrengthTraining: 'Strength training' };
for (const x of d.workouts) {
  const type = WORKOUT[x.type] ?? x.type;
  const comp = [];
  if (x.distance != null && x.distanceUnit === 'km') comp.push({ code: { text: 'Distance' }, valueQuantity: q(r(x.distance, 2), 'km') });
  if (x.energy != null) comp.push({ code: { coding: [coding('41981-2', 'Calories burned')], text: 'Active energy' }, valueQuantity: q(Math.round(x.energy), 'kcal') });
  if (x.avgHr != null) comp.push({ code: { coding: [coding('8867-4', 'Heart rate')], text: 'Average heart rate' }, valueQuantity: q(Math.round(x.avgHr), 'beats/min', '/min') });
  add('workout', obs(`workout|${x.start}|${x.type}`, 'activity', [coding('55411-3', 'Exercise duration')], `Workout: ${type}`, { start: iso(x.start), end: iso(x.end) }, q(r(x.minutes, 1), 'min'), /Watch/.test(x.src) ? 'Apple Watch' : x.src, comp.length ? { component: comp } : {}));
}
// ECG recordings: the CSV as it was exported, kept whole
if (fs.existsSync('/d/ecg')) for (const f of fs.readdirSync('/d/ecg').filter((n) => n.endsWith('.csv')).sort()) {
  const buf = fs.readFileSync(`/d/ecg/${f}`);
  const head = Object.fromEntries(buf.subarray(0, 600).toString('utf8').split(/\r?\n/).map((l) => { const i = l.indexOf(','); return i < 0 ? [l, ''] : [l.slice(0, i), l.slice(i + 1).replace(/^"|"$/g, '')]; }));
  const when = iso(head['Recorded Date']);
  add('ecg', {
    resourceType: 'DocumentReference', meta: { tag: [TAG] },
    identifier: [{ system: IDSYS, value: `ecg|${head['Recorded Date']}` }],
    status: 'current',
    type: { coding: [coding('11524-6', 'EKG study')], text: 'ECG (Apple Watch)' },
    subject: SUBJECT, date: when,
    description: `Apple Watch ECG ${when.slice(0, 10)}: ${head.Classification || 'no classification'}${head.Symptoms ? `. Symptoms: ${head.Symptoms}` : ''}`,
    content: [{ attachment: { contentType: 'text/csv; charset=utf-8', title: f, creation: when, data: buf.toString('base64') } }],
  });
}

// Drop exact repeats of the same key
const seen = new Set(); let dupes = 0;
const list = out.filter((x) => { const k = x.res.identifier[0].value; if (seen.has(k)) { dupes++; return false; } seen.add(k); return true; })
  .filter((x) => !ONLY || x.kind === ONLY);
const counts = {}; for (const x of list) counts[x.kind] = (counts[x.kind] || 0) + 1;
console.log('planned', counts, 'total', list.length, 'repeats dropped', dupes);
if (!APPLY) {
  const shown = new Set();
  for (const x of list) if (!shown.has(x.kind)) { shown.add(x.kind); const c = structuredClone(x.res); if (c.content) c.content[0].attachment.data = c.content[0].attachment.data.slice(0, 40) + '…'; console.log(x.kind, JSON.stringify(c)); }
  process.exit(0);
}
const todo = list.slice(0, LIMIT);
let created = 0, existed = 0, failed = 0, i = 0;
const t0 = Date.now();
async function worker() {
  while (i < todo.length) {
    const x = todo[i++];
    const key = x.res.identifier[0].value;
    for (let attempt = 1; ; attempt++) {
      try {
        const res = await fetch(`${BASE}/${x.res.resourceType}`, { method: 'POST', headers: { 'content-type': 'application/fhir+json', accept: 'application/fhir+json', prefer: 'return=minimal',
          'if-none-exist': `identifier=${encodeURIComponent(IDSYS + '|' + key)}`, 'x-portal-reason': encodeURIComponent(REASON) }, body: JSON.stringify(x.res) });
        if (res.status === 201) created++; else if (res.status === 200) existed++;
        else { failed++; if (failed <= 10) console.log('FAILED', key, res.status, (await res.text()).slice(0, 300)); }
        if (res.status !== 201 && res.status !== 200 && failed > 50) { console.log('too many failures, stopping'); process.exit(1); }
        await res.arrayBuffer().catch(() => {});
        break;
      } catch (e) { if (attempt >= 3) { failed++; console.log('ERROR', key, e.message); break; } await new Promise((s) => setTimeout(s, 2000 * attempt)); }
    }
    const done = created + existed + failed;
    if (done % 1000 === 0) console.log(`${done}/${todo.length} after ${Math.round((Date.now() - t0) / 1000)}s`);
  }
}
await Promise.all(Array.from({ length: 4 }, worker));
console.log(`created ${created}, already there ${existed}, failed ${failed}, in ${Math.round((Date.now() - t0) / 1000)}s`);
