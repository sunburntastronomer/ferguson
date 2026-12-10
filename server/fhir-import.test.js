// Importing FHIR files, checked against the demo's made-up patient. No real data.
import test from 'node:test';
import assert from 'node:assert/strict';
import { build } from '../demo/seed.mjs';
import { parseFile, plan, transaction, typesToCompare, resultDays, ImportError } from './fhir-import.js';

const NOW = Date.UTC(2026, 11, 10, 1, 0, 0);
const demo = () => build(NOW);
const byType = (list) => { const m = {}; for (const r of list) (m[r.resourceType] ??= []).push(r); return m; };
let u = 0;
const uuid = () => `00000000-0000-4000-8000-${String(++u).padStart(12, '0')}`;
const asBundle = (list, type = 'collection') => JSON.stringify({ resourceType: 'Bundle', type, entry: list.map((r) => ({ fullUrl: `http://other.example/fhir/${r.resourceType}/${r.id}`, resource: r })) });
const me = (all) => all.find((r) => r.resourceType === 'Patient');

test('reads a Bundle, a single resource and NDJSON', () => {
  const [p, o] = [{ resourceType: 'Patient', id: 'a' }, { resourceType: 'Observation', id: 'b', status: 'final', code: { text: 'x' } }];
  assert.equal(parseFile(asBundle([p, o])).items.length, 2);
  assert.equal(parseFile(JSON.stringify(o)).kind, 'single resource');
  const nd = parseFile(`${JSON.stringify(p)}\n${JSON.stringify(o)}\n`);
  assert.equal(nd.kind, 'NDJSON');
  assert.equal(nd.items.length, 2);
  assert.throws(() => parseFile('not json'), ImportError);
  assert.throws(() => parseFile('{"hello": 1}'), /no resourceType/);
  // A delete in a transaction is never carried out
  const tx = parseFile(JSON.stringify({ resourceType: 'Bundle', type: 'transaction', entry: [{ request: { method: 'DELETE', url: 'Observation/1' } }, { resource: o, request: { method: 'POST', url: 'Observation' } }] }));
  assert.equal(tx.items[0].skip.includes('delete'), true);
});

test('everything already in the record is found, so importing the record into itself adds nothing', () => {
  const all = demo();
  const p = plan(parseFile(asBundle(all)), byType(all), me(all));
  const adds = p.items.filter((i) => i.action === 'add');
  assert.deepEqual(adds.map((i) => i.label), [], 'nothing new');
  assert.equal(p.person.match, 'same');
  assert.equal(p.items.find((i) => i.type === 'Patient').action, 'you');
});

test('a fresh record takes everything once; a repeat in the same file is found', () => {
  const all = demo();
  const p = plan(parseFile(asBundle(all)), {}, me(all));
  // The demo has "Riverside Pathology" twice on purpose
  const twins = p.items.filter((i) => i.action === 'duplicate');
  assert.ok(twins.length >= 1);
  assert.ok(twins.every((i) => i.twin != null));
  assert.ok(twins.some((i) => /Riverside Pathology/.test(i.label)));
});

test('a condition matches on what it is, not when a later letter mentions it', () => {
  const all = demo();
  const osa = all.find((r) => r.resourceType === 'Condition' && /apnoea/i.test(r.code.text));
  const later = { ...structuredClone(osa), id: 'x1', onsetDateTime: '2024-01-01', recordedDate: '2024-01-01', asserter: { display: 'Another specialist' } };
  const p = plan(parseFile(JSON.stringify(later)), byType(all), me(all));
  assert.equal(p.items[0].action, 'duplicate');
  assert.equal(p.items[0].match.ref, `Condition/${osa.id}`);
});

test('a result matches on code, day and value; a different value is new', () => {
  const all = demo();
  const o = all.find((r) => r.resourceType === 'Observation' && r.valueQuantity && r.code?.coding?.some((c) => c.system === 'http://loinc.org'));
  const same = { ...structuredClone(o), id: 'y1', code: { coding: [o.code.coding.find((c) => c.system === 'http://loinc.org')] } };
  const other = { ...structuredClone(same), id: 'y2', valueQuantity: { ...o.valueQuantity, value: o.valueQuantity.value + 1000 } };
  const p = plan(parseFile(asBundle([same, other])), byType(all), me(all));
  assert.equal(p.items[0].action, 'duplicate');
  assert.equal(p.items[1].action, 'add');
  assert.ok(typesToCompare(parseFile(asBundle([same]))).includes('Observation'));
  assert.deepEqual(resultDays(parseFile(asBundle([same, other]))), [same.effectiveDateTime.slice(0, 10)]);
});

test('a file about someone else is flagged, and two people are refused', () => {
  const all = demo();
  const other = { resourceType: 'Patient', id: 'p2', name: [{ family: 'Person', given: ['Other'] }], birthDate: '1990-01-01' };
  const obs = { resourceType: 'Observation', id: 'o1', status: 'final', code: { text: 'Test' }, subject: { reference: 'Patient/p2' }, effectiveDateTime: '2026-01-01' };
  assert.equal(plan(parseFile(asBundle([other, obs])), byType(all), me(all)).person.match, 'different');
  assert.throws(() => plan(parseFile(asBundle([other, me(all), obs])), byType(all), me(all)), /2 different people/);
});

test('the transaction links records to each other, to your record, and to what is already held', () => {
  const all = demo();
  const held = all.filter((r) => r.resourceType === 'Practitioner');
  const pr = held[0];
  const patient = { resourceType: 'Patient', id: 'ext-1', name: [{ text: 'Alex Example', family: 'Example' }], birthDate: '1968-04-12' };
  const med = { resourceType: 'Medication', id: 'm1', code: { text: 'Madeupamol 10 mg tablet' } };
  const ms = { resourceType: 'MedicationStatement', id: 's1', status: 'active', medicationReference: { reference: 'Medication/m1' }, subject: { reference: 'Patient/ext-1' }, informationSource: { reference: `Practitioner/${pr.id}`, display: 'Dr' } };
  const obs = { resourceType: 'Observation', id: 'o9', status: 'final', code: { text: 'Madeup level' }, subject: { reference: 'urn:uuid:nowhere' }, performer: [{ reference: 'Organization/elsewhere', display: 'A lab' }], effectiveDateTime: '2026-03-01', valueQuantity: { value: 3 }, meta: { profile: ['http://example.org/StructureDefinition/theirs', 'http://hl7.org.au/fhir/core/StructureDefinition/au-core-diagnosticresult-path'] } };
  const parsed = parseFile(asBundle([patient, med, ms, structuredClone(pr), obs]));
  const p = plan(parsed, byType(all), me(all));
  assert.equal(p.items.find((i) => i.type === 'Practitioner').action, 'duplicate');
  const include = p.items.filter((i) => i.action === 'add').map((i) => i.n);
  const { bundle, dropped } = transaction(p, include, { me: 'Patient/101', importId: 'imp1', checked: false, uuid });
  assert.equal(bundle.type, 'transaction');
  assert.equal(bundle.entry.length, 3);
  const [m, s, o] = bundle.entry;
  assert.equal(s.resource.medicationReference.reference, m.fullUrl, 'medicine points at the new Medication');
  assert.equal(s.resource.subject.reference, 'Patient/101', 'patient becomes your record');
  assert.equal(s.resource.informationSource.reference, `Practitioner/${pr.id}`, 'clinician already held is reused');
  assert.equal(o.resource.performer[0].reference, undefined, 'a link to nothing is dropped');
  assert.equal(o.resource.performer[0].display, 'A lab', 'but its name stays');
  assert.equal(o.resource.subject, undefined);
  assert.deepEqual(dropped.length, 2);
  assert.deepEqual(o.resource.meta.profile, ['http://hl7.org.au/fhir/core/StructureDefinition/au-core-diagnosticresult-path']);
  assert.ok(o.resource.meta.tag.some((t) => t.code === 'needs-review'));
  assert.ok(o.resource.meta.tag.some((t) => t.system === 'urn:x-health-portal:import' && t.code === 'imp1'));
  assert.ok(bundle.entry.every((e) => e.request.method === 'POST' && !e.resource.id));
  // Marked as checked: no "to check" tag
  const checked = transaction(p, include, { me: 'Patient/101', importId: 'imp1', checked: true, uuid }).bundle;
  assert.ok(checked.entry.every((e) => !e.resource.meta.tag.some((t) => t.code === 'needs-review')));
  assert.throws(() => transaction(p, [], { me: 'Patient/101', importId: 'i', uuid }), /Nothing was chosen/);
});
