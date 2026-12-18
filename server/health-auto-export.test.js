// Health Auto Export pushes, with made-up readings. No real data.
import test from 'node:test';
import assert from 'node:assert/strict';
import { parsePayload, convert, plan, transaction, refusalText, daysCovered, iso, IDSYS, HaeError } from './health-auto-export.js';

const ME = { reference: 'Patient/1', display: 'Alex Example' };
let u = 0;
const uuid = () => `00000000-0000-4000-8000-${String(++u).padStart(12, '0')}`;
const W = 'Alex’s Apple Watch', P = 'Alex’s iPhone';
export const SAMPLE = {
  data: {
    metrics: [
      { name: 'step_count', units: 'count', data: [
        { qty: 3000, date: '2026-12-09 08:00:00 +1000', source: W }, { qty: 2500, date: '2026-12-09 12:00:00 +1000', source: W },
        { qty: 4000, date: '2026-12-09 09:00:00 +1000', source: P },
        { qty: 900, date: '2026-12-10 07:00:00 +1000', source: P },
      ] },
      { name: 'resting_heart_rate', units: 'count/min', data: [{ qty: 58.4, date: '2026-12-09 00:00:00 +1000', source: W }] },
      { name: 'heart_rate_variability', units: 'ms', data: [{ qty: 40, date: '2026-12-09 02:00:00 +1000', source: W }, { qty: 50, date: '2026-12-09 14:00:00 +1000', source: W }] },
      { name: 'blood_oxygen_saturation', units: '%', data: [{ qty: 97, date: '2026-12-09 01:00:00 +1000', source: W }, { qty: 93, date: '2026-12-09 03:00:00 +1000', source: W }, { qty: 80, date: '2026-12-09 04:00:00 +1000', source: 'Some ring' }] },
      { name: 'respiratory_rate', units: 'count/min', data: [{ qty: 14, date: '2026-12-09 01:00:00 +1000', source: W }, { qty: 13, date: '2026-12-09 02:00:00 +1000', source: W }] },
      { name: 'sleep_analysis', units: 'hr', data: [
        { startDate: '2026-12-08 22:30:00 +1000', endDate: '2026-12-09 02:30:00 +1000', qty: 4, value: 'Core', source: W },
        { startDate: '2026-12-09 02:30:00 +1000', endDate: '2026-12-09 03:00:00 +1000', qty: 0.5, value: 'Awake', source: W },
        { startDate: '2026-12-09 03:00:00 +1000', endDate: '2026-12-09 06:00:00 +1000', qty: 3, value: 'Deep', source: W },
        { startDate: '2026-12-08 22:00:00 +1000', endDate: '2026-12-09 06:30:00 +1000', qty: 8.5, value: 'In Bed', source: P },
      ] },
      { name: 'weight_body_mass', units: 'lb', data: [{ qty: 176.37, date: '2026-12-09 07:12:33 +1000', source: 'Scale app' }] },
      { name: 'blood_pressure', units: 'mmHg', data: [{ systolic: 121, diastolic: 79, date: '2026-12-09 07:20:00 +1000', source: 'Cuff' }] },
      { name: 'active_energy', units: 'kcal', data: [{ qty: 5, date: '2026-12-09 08:00:00 +1000' }] },
    ],
    workouts: [{ id: 'abc', name: 'Outdoor Walk', start: '2026-12-09 17:00:00 +1000', end: '2026-12-09 17:40:00 +1000', duration: 2400,
      activeEnergyBurned: { qty: 600, units: 'kJ' }, distance: { qty: 2, units: 'mi' }, heartRate: { avg: { qty: 101.6, units: 'bpm' } } }],
  },
};
const byKey = (items) => Object.fromEntries(items.map((it) => [it.key, it]));

test('reads the app\'s JSON, with or without the data wrapper, and refuses anything else', () => {
  assert.equal(parsePayload(JSON.stringify(SAMPLE)).metrics.length, 9);
  assert.equal(parsePayload(JSON.stringify(SAMPLE.data)).workouts.length, 1);
  assert.equal(parsePayload('{"data":{"metrics":[]}}').metrics.length, 0);
  assert.throws(() => parsePayload('nope'), HaeError);
  assert.throws(() => parsePayload('{"hello":1}'), /No "metrics"/);
  assert.equal(iso('2026-12-09 07:12:33 +1000'), '2026-12-09T07:12:33+10:00');
  assert.equal(iso('2026-12-09T07:12:33Z'), '2026-12-09T07:12:33+00:00');
});

test('builds records keyed like the Apple Health export loader', () => {
  const { items, skipped } = convert(parsePayload(SAMPLE), ME);
  const k = byKey(items);
  // Steps: Watch 5,500 against iPhone 4,000 on the 9th, never added together; iPhone only on the 10th
  assert.equal(k['steps|2026-12-09'].res.valueQuantity.value, 5500);
  assert.equal(k['steps|2026-12-09'].res.device.display, 'Apple Watch');
  assert.equal(k['steps|2026-12-10'].res.device.display, 'iPhone');
  assert.equal(k['resting-hr|2026-12-09'].res.valueQuantity.value, 58);
  assert.equal(k['hrv|2026-12-09'].res.valueQuantity.value, 45);
  assert.match(k['hrv|2026-12-09'].res.note[0].text, /Average of 2 readings/);
  // Blood oxygen: Watch readings only, with the lowest one
  assert.equal(k['spo2|2026-12-09'].res.valueQuantity.value, 95);
  assert.equal(k['spo2|2026-12-09'].res.component[0].valueQuantity.value, 93);
  assert.equal(k['breathing|2026-12-09'].res.component[0].valueQuantity.value, 13);
  // Sleep: asleep time only (4 h core + 3 h deep), counted for the day the night ends
  assert.equal(k['sleep|2026-12-09'].res.valueQuantity.value, 7);
  // Weight: pounds to kilograms, keyed by the app's own date text and source
  assert.equal(k['weight|2026-12-09 07:12:33 +1000|Scale app'].res.valueQuantity.value, 80);
  assert.equal(k['weight|2026-12-09 07:12:33 +1000|Scale app'].res.effectiveDateTime, '2026-12-09T07:12:33+10:00');
  assert.deepEqual(k['bp|2026-12-09 07:20:00 +1000'].res.component.map((c) => c.valueQuantity.value), [121, 79]);
  const w = k['workout|2026-12-09 17:00:00 +1000|OutdoorWalk'].res;
  assert.equal(w.valueQuantity.value, 40);
  assert.equal(w.code.text, 'Workout: Outdoor Walk');
  assert.deepEqual(w.component.map((c) => c.valueQuantity.value), [3.22, 143, 102]);
  assert.equal(skipped.active_energy, 1);
  for (const it of items) { assert.equal(it.res.subject, ME); assert.equal(it.res.identifier[0].system, IDSYS); assert.equal(it.res.meta.tag[0].code, 'apple-health'); }
  assert.deepEqual(daysCovered(items), { from: '2026-12-08', to: '2026-12-11' });
});

test('summarised data (one entry a day) works too', () => {
  const { items } = convert({ metrics: [
    { name: 'step_count', units: 'count', data: [{ qty: 8123, date: '2026-12-09 00:00:00 +1000', source: `${P}|${W}` }] },
    { name: 'sleep_analysis', units: 'hr', data: [{ date: '2026-12-09 00:00:00 +1000', totalSleep: 7.25, core: 4, deep: 1, rem: 2.25, asleep: 0, sleepEnd: '2026-12-09 06:10:00 +1000', source: W }] },
  ], workouts: [] }, ME);
  const k = byKey(items);
  assert.equal(k['steps|2026-12-09'].res.valueQuantity.value, 8123);
  assert.equal(k['sleep|2026-12-09'].res.valueQuantity.value, 7.25);
});

const stored = (it, id, change = {}) => ({ ...structuredClone(it.res), id, meta: { versionId: '1', tag: [...it.res.meta.tag, { system: 'x', code: 'kept-tag' }] }, ...change });

test('the same push twice changes nothing; changed days are updated, never added again', () => {
  const { items } = convert(parsePayload(SAMPLE), ME);
  const first = plan(items, []);
  assert.equal(first.create.length, items.length);
  const all = items.map((it, i) => stored(it, String(100 + i)));
  const again = plan(items, all);
  assert.equal(again.create.length, 0);
  assert.equal(again.update.length, 0);
  assert.equal(again.same.length, items.length);

  // Later the same day: more steps and a fresh HRV average from more readings
  const later = convert({ metrics: [
    { name: 'step_count', units: 'count', data: [{ qty: 7000, date: '2026-12-10 18:00:00 +1000', source: P }] },
    { name: 'heart_rate_variability', units: 'ms', data: [40, 50, 60].map((v, i) => ({ qty: v, date: `2026-12-09 0${i}:00:00 +1000`, source: W })) },
  ], workouts: [] }, ME).items;
  const p = plan(later, all);
  assert.equal(p.update.length, 2);
  const steps = p.update.find((x) => x.kind === 'steps');
  assert.equal(steps.res.valueQuantity.value, 7000);
  assert.ok(steps.res.meta.tag.some((t) => t.code === 'kept-tag'), 'tags added in the portal stay');
  const tx = transaction(p, uuid);
  assert.equal(tx.entry[0].request.method, 'PUT');
  assert.match(tx.entry[0].request.url, /^Observation\/1\d\d$/);
  assert.equal(tx.entry[0].request.ifMatch, 'W/"1"');
  const sent = transaction(p, uuid, 'http://fhir:8080/fhir/');
  assert.ok(sent.entry.every((e) => e.fullUrl), 'every entry has a fullUrl, or the server refuses its relative references');
  assert.equal(sent.entry[0].fullUrl, `http://fhir:8080/fhir/${sent.entry[0].request.url}`);
});

test('a day cut short at the start of the 7-day window never lowers what is stored', () => {
  const { items } = convert(parsePayload(SAMPLE), ME);
  const all = items.map((it, i) => stored(it, String(100 + i)));
  const short = convert({ metrics: [
    { name: 'step_count', units: 'count', data: [{ qty: 1200, date: '2026-12-09 22:00:00 +1000', source: W }] },
    { name: 'heart_rate_variability', units: 'ms', data: [{ qty: 70, date: '2026-12-09 23:00:00 +1000', source: W }] },
    { name: 'sleep_analysis', units: 'hr', data: [{ startDate: '2026-12-09 04:00:00 +1000', endDate: '2026-12-09 06:00:00 +1000', value: 'REM', source: W }] },
  ], workouts: [] }, ME).items;
  const p = plan(short, all);
  assert.equal(p.update.length, 0);
  assert.equal(p.kept.length, 3);
});

test('readings first loaded from the export are recognised even under a slightly different key', () => {
  const { items } = convert(parsePayload(SAMPLE), ME);
  const k = byKey(items);
  const fromExport = [
    stored(k['weight|2026-12-09 07:12:33 +1000|Scale app'], '7', { identifier: [{ system: IDSYS, value: 'weight|2026-12-09 07:12:33 +1000|Scale' }] }),
    stored(k['workout|2026-12-09 17:00:00 +1000|OutdoorWalk'], '8', { identifier: [{ system: IDSYS, value: 'workout|2026-12-09 17:00:30 +1000|Walking' }], effectivePeriod: { start: '2026-12-09T17:00:30+10:00', end: '2026-12-09T17:40:00+10:00' } }),
  ];
  const p = plan(items, fromExport);
  assert.deepEqual(p.same.map((x) => x.id).sort(), ['7', '8']);
  assert.ok(!p.create.some((x) => x.kind === 'weight' || x.kind === 'workout'));
  // A record marked entered in error does not count as stored
  const p2 = plan(items, fromExport.map((o) => ({ ...o, status: 'entered-in-error' })));
  assert.ok(p2.create.some((x) => x.kind === 'weight'));
});

test('new records are created only if their identifier is still unknown', () => {
  const { items } = convert(parsePayload(SAMPLE), ME);
  const tx = transaction(plan(items, []), uuid);
  assert.equal(tx.type, 'transaction');
  assert.ok(tx.entry.every((e) => e.request.method === 'POST' && e.request.ifNoneExist.startsWith('identifier=urn%3Ax-apple-health-export%7C')));
});

test('a refusal is explained by its errors, not by the warnings that came first', () => {
  const outcome = { issue: [
    { severity: 'warning', diagnostics: 'w1' }, { severity: 'warning', diagnostics: 'w2' }, { severity: 'warning', diagnostics: 'w3' },
    { severity: 'information' }, { severity: 'error', diagnostics: 'the real reason' },
  ] };
  assert.equal(refusalText(outcome), 'the real reason; w1; w2');
  assert.equal(refusalText(null), '');
});
