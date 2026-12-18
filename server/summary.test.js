// Builds the Australian Patient Summary from the demo's made-up patient and checks its shape.
import test from 'node:test';
import assert from 'node:assert/strict';
import { build } from '../demo/seed.mjs';
import { gather, assemble, notesFor, fileName, SECTIONS, vitalName, rulesFrom, RULES, custodianFrom, terminologyNotLoaded } from './summary.js';
import { renderPdf, plain } from './summary-pdf.js';

const NOW = Date.UTC(2026, 11, 10, 1, 0, 0);

/** A stand-in for the FHIR server over the demo data, filtering only as much as the summary asks. */
function demoReader(resources) {
  const token = (v) => { const i = v.indexOf('|'); return i < 0 ? { code: v } : { system: v.slice(0, i), code: v.slice(i + 1) }; };
  const hit = (codings, t) => (codings ?? []).some((c) => c.code === t.code && (!t.system || c.system === t.system));
  const inCat = (r, v) => v.split(',').some((x) => (r.category ?? []).some((c) => hit(c.coding, token(x))));
  const when = (r) => r.effectiveDateTime ?? r.effectivePeriod?.start ?? r.issued ?? '';
  return {
    async search(type, params = {}) {
      let list = resources.filter((r) => r.resourceType === type);
      if (params.category) list = list.filter((r) => inCat(r, params.category));
      if (params['category:not']) list = list.filter((r) => !inCat(r, params['category:not']));
      if (params['_tag:not']) list = list.filter((r) => !params['_tag:not'].split(',').some((x) => hit(r.meta?.tag, token(x))));
      if (params.date) list = list.filter((r) => when(r).slice(0, 10) >= params.date.slice(2));
      if (params.code) list = list.filter((r) => hit(r.code?.coding, token(params.code)));
      if (params._sort) list = [...list].sort((a, b) => when(a).localeCompare(when(b)) * (params._sort.startsWith('-') ? -1 : 1));
      if (params._count === '1') list = list.slice(0, 1);
      return structuredClone(list);
    },
    async read(type, id) { const r = resources.find((x) => x.resourceType === type && x.id === id); return r ? structuredClone(r) : null; },
  };
}

let n = 0;
const uuid = () => `00000000-0000-4000-8000-${String(++n).padStart(12, '0')}`;

async function summary(resources = build(NOW), opts = {}) {
  const g = await gather(demoReader(resources), { now: NOW, ...opts });
  return { g, ...assemble(g, { now: NOW, uuid }) };
}

test('a document Bundle with the Composition first and the AU PS profiles', async () => {
  const { bundle } = await summary();
  assert.equal(bundle.resourceType, 'Bundle');
  assert.equal(bundle.type, 'document');
  assert.ok(bundle.identifier?.value && bundle.timestamp);
  assert.deepEqual(bundle.meta.profile, ['http://hl7.org.au/fhir/ps/StructureDefinition/au-ps-bundle']);
  const comp = bundle.entry[0].resource;
  assert.equal(comp.resourceType, 'Composition');
  assert.equal(comp.type.coding[0].code, '60591-5');
  assert.equal(comp.status, 'final');
  assert.equal(comp.title, 'Patient Summary for Alex Example as of 10 Dec 2026');
  assert.ok(comp.author.length >= 1 && comp.title && comp.date && comp.text.div.startsWith('<div xmlns="http://www.w3.org/1999/xhtml">'));
  assert.equal(bundle.entry[1].resource.resourceType, 'Patient');
  assert.ok(bundle.entry.every((e) => e.fullUrl === `urn:uuid:${e.resource.id}`));
});

test('the three required sections are always there, the others only with something in them', async () => {
  const { bundle } = await summary();
  const codes = bundle.entry[0].resource.section.map((s) => s.code.coding[0].code);
  for (const k of ['problems', 'allergies', 'medications']) assert.ok(codes.includes(SECTIONS[k][0]), k);
  for (const s of bundle.entry[0].resource.section) {
    assert.ok(s.title && s.text.div.includes('xmlns'), s.title);
    assert.ok((s.entry?.length ?? 0) > 0 !== !!s.emptyReason, `${s.title}: entries or an empty reason, not both`);
  }
  // Without any allergies, the section says so with "unavailable", not "no known allergies"
  const { bundle: b2, g } = await summary(build(NOW).filter((r) => r.resourceType !== 'AllergyIntolerance'));
  const allergies = b2.entry[0].resource.section.find((s) => s.code.coding[0].code === '48765-2');
  assert.equal(allergies.emptyReason.coding[0].code, 'unavailable');
  assert.match(notesFor(g).join(' '), /No allergies are recorded/);
});

test('every reference resolves inside the document or keeps only its display text', async () => {
  const { bundle } = await summary();
  const urls = new Set(bundle.entry.map((e) => e.fullUrl));
  const walk = (x) => {
    if (Array.isArray(x)) return x.forEach(walk);
    if (!x || typeof x !== 'object') return;
    if (typeof x.reference === 'string') assert.ok(urls.has(x.reference), `unresolved ${x.reference}`);
    Object.values(x).forEach(walk);
  };
  walk(bundle);
});

test('drafts, Ferguson bookkeeping and stored files stay out', async () => {
  const { bundle, g } = await summary();
  const json = JSON.stringify(bundle);
  assert.ok(!json.includes('needs-review'));
  assert.ok(!json.includes('urn:x-health-portal'));
  assert.ok(!json.includes('presentedForm'));
  assert.ok(!json.includes('"versionId"'));
  assert.ok(g.left.drafts > 0, 'the demo has results still to check');
});

test('sections hold what the demo patient has', async () => {
  const { view } = await summary();
  const sec = (k) => view.sections.find((s) => s.key === k);
  assert.deepEqual(sec('medications').blocks[0].rows.map((r) => r[0]), ['Perindopril 5 mg tablet', 'Atorvastatin 20 mg tablet', 'Omeprazole 20 mg capsule', 'Ferrous sulfate 325 mg modified release tablet']);
  assert.ok(sec('problems').blocks[0].rows.some((r) => r[0] === 'Obstructive sleep apnoea'));
  assert.equal(sec('past'), undefined, 'the broken wrist, a short illness long ago, is left out by the rules');
  assert.deepEqual(sec('immunizations').blocks[0].rows.map((r) => r[0]).sort(), ['COVID-19 vaccine', 'COVID-19 vaccine', 'Influenza vaccine', 'Tetanus and diphtheria booster']);
  const results = sec('results').blocks;
  assert.ok(results[0].rows.length >= 15 && results[0].rows.length <= 25, 'one row per test');
  assert.ok(results.some((b) => b.caption === 'Genomic results'));
  assert.ok(sec('vitals').blocks[0].rows.some((r) => r[0] === 'Blood pressure' && /\d+\/\d+/.test(r[1])));
  assert.equal(view.patient.ids[0].label, 'Ferguson record number');
});

test('the PDF draws and names the file sensibly', async () => {
  const { view } = await summary();
  const pdf = await renderPdf(view);
  assert.equal(pdf.subarray(0, 5).toString('latin1'), '%PDF-');
  assert.ok(pdf.length > 3000);
  assert.equal(fileName(view, 'pdf'), '2026-12-10 Australian Patient Summary - Alex Example.pdf');
  assert.equal(plain('≥ 5 → µg'), '>= 5 -> µg');
});

test('an undated medicine says its date is unknown, and records with no AU PS profile get no empty meta', async () => {
  const resources = build(NOW);
  const st = resources.find((r) => r.resourceType === 'MedicationStatement' && r.status === 'active');
  delete st.effectivePeriod;
  resources.push({ resourceType: 'CarePlan', id: 'cp1', status: 'active', intent: 'plan', title: 'Made-up plan', subject: { reference: `Patient/${resources[0].id}` } });
  const { bundle } = await summary(resources);
  const ms = bundle.entry.map((e) => e.resource).filter((r) => r.resourceType === 'MedicationStatement');
  assert.ok(ms.every((r) => r.effectivePeriod || r.effectiveDateTime || r._effectiveDateTime?.extension?.[0]?.valueCode === 'unknown'));
  const cp = bundle.entry.map((e) => e.resource).find((r) => r.resourceType === 'CarePlan');
  assert.ok(cp && cp.meta === undefined);
  assert.ok(!JSON.stringify(bundle).includes('"profile":[null]'));
});

test('valid UCUM codes, a coded patient identifier type, oximetry under the general oxygen saturation code, and resolved problems recorded once they ended', async () => {
  const { bundle } = await summary();
  const res = bundle.entry.map((e) => e.resource);
  const ucum = JSON.stringify(res).match(/"system":"http:\/\/unitsofmeasure\.org","code":"[^"]*"/g) ?? [];
  assert.ok(ucum.length > 0);
  assert.ok(ucum.every((u) => !/"code":"(x10\^|mIU\/)/.test(u)), 'lab units use UCUM codes such as 10*9/L and m[IU]/L');
  const p = res.find((r) => r.resourceType === 'Patient');
  assert.equal(p.identifier[0].type.coding[0].code, 'MR');
  const ox = res.find((r) => r.resourceType === 'Observation' && r.code?.coding?.some((c) => c.code === '59408-5'));
  assert.ok(ox, 'the demo has an oximetry reading among its vital signs');
  assert.ok(ox.code.coding.some((c) => c.system === 'http://loinc.org' && c.code === '2708-6'));
  for (const c of res.filter((r) => r.resourceType === 'Condition' && r.abatementDateTime)) assert.ok(c.recordedDate >= c.abatementDateTime);
});

test('every entry carries its own short narrative, and section codes use LOINC display names', async () => {
  const { bundle } = await summary();
  for (const e of bundle.entry) {
    const div = e.resource.text?.div ?? '';
    assert.ok(div.startsWith('<div xmlns="http://www.w3.org/1999/xhtml">') && div.length > 50, `${e.resource.resourceType} has a narrative`);
  }
  const comp = bundle.entry[0].resource;
  const display = (code) => comp.section.find((s) => s.code.coding[0].code === code)?.code.coding[0].display;
  assert.equal(display('11369-6'), 'History of Immunization note');
  assert.equal(display('8716-3'), 'Vital signs note');
});

test('genomic phenotypes are coded, interpretation holds codes only, and home-device vitals are self-measured with coded parts only', async () => {
  const resources = build(NOW);
  // An older record that still keeps its phenotype as interpretation text
  const old = resources.find((r) => r.resourceType === 'Observation' && r.code?.text === 'CYP2C9');
  old.interpretation = [{ text: 'Normal Metabolizer' }];
  const { bundle, view } = await summary(resources);
  const res = bundle.entry.map((e) => e.resource);
  const gx = res.filter((r) => (r.category ?? []).some((c) => (c.coding ?? []).some((x) => x.code === 'GE')));
  assert.ok(gx.length >= 7);
  for (const o of gx) assert.ok((o.interpretation ?? []).every((i) => i.coding?.length), 'no text-only interpretation');
  const cyp2c9 = gx.find((o) => o.code.text === 'CYP2C9');
  assert.ok(cyp2c9.note.some((n) => n.text === 'Interpretation: Normal Metabolizer'), 'old interpretation text kept as a note');
  const phen = gx.find((o) => o.code.text === 'CYP2C19').component.find((c) => c.code.text === 'Phenotype').valueCodeableConcept;
  assert.deepEqual(phen.coding[0], { system: 'http://loinc.org', code: 'LA25390-8', display: 'Rapid metabolizer' });
  const results = view.sections.find((s) => s.key === 'results').blocks;
  assert.ok(results.find((b) => b.caption === 'Genomic results').rows.some((r) => r[0] === 'CYP2C19' && r[2] === 'Rapid Metabolizer'));
  assert.ok(results.find((b) => b.caption.startsWith('Prescribing guidance')).rows.some((r) => r[0] === 'Simvastatin' && r[2] === 'Consider alternatives'));
  const patient = bundle.entry.find((e) => e.resource.resourceType === 'Patient').fullUrl;
  const ox = res.find((r) => r.resourceType === 'Observation' && r.code?.coding?.some((c) => c.code === '59408-5'));
  assert.equal(ox.performer[0].reference, patient);
  assert.ok((ox.component ?? []).every((c) => c.code?.coding?.length));
});

test('CPAP nights make a Medical devices entry, with its Device, for the sleep apnoea', async () => {
  const { bundle, view } = await summary();
  const comp = bundle.entry[0].resource;
  const sec = comp.section.find((s) => s.code.coding[0].code === '46264-8');
  assert.ok(sec, 'a Medical devices section');
  assert.equal(sec.code.coding[0].display, 'History of medical device use');
  const dus = bundle.entry.find((e) => e.fullUrl === sec.entry[0].reference).resource;
  assert.equal(dus.resourceType, 'DeviceUseStatement');
  assert.deepEqual(dus.meta.profile, ['http://hl7.org/fhir/uv/ips/StructureDefinition/DeviceUseStatement-uv-ips']);
  assert.equal(dus.status, 'active');
  assert.match(dus.timingPeriod.start, /^[0-9]{4}-[0-9]{2}-[0-9]{2}/);
  const dev = bundle.entry.find((e) => e.fullUrl === dus.device.reference)?.resource;
  assert.equal(dev?.resourceType, 'Device');
  assert.equal(dev.type.coding[0].code, '702172008');
  const reason = bundle.entry.find((e) => e.fullUrl === dus.reasonReference?.[0]?.reference)?.resource;
  assert.equal(reason?.code.coding[0].code, '78275009');
  assert.match(dus.note[0].text, /^Nights on record from .+ to .+\. Latest settings: /);
  const rows = view.sections.find((s) => s.key === 'devices').blocks[0].rows;
  assert.equal(rows.length, 1);
});

test('vital sign names keep the record’s own words, and AU extension SNOMED codes name the AU edition', async () => {
  const L = 'http://loinc.org';
  assert.equal(vitalName({ code: { coding: [{ system: L, code: '9279-1' }], text: 'Breathing rate during sleep, daily average' } }), 'Breathing rate during sleep, daily average');
  assert.equal(vitalName({ code: { coding: [{ system: L, code: '59408-5' }], text: 'Blood oxygen, daily average' } }), 'Blood oxygen, daily average (oxygen saturation)');
  assert.equal(vitalName({ code: { coding: [{ system: L, code: '8867-4' }], text: 'Heart rate' } }), 'Heart rate');
  const { bundle } = await summary();
  const sct = [];
  const walk = (x) => { if (Array.isArray(x)) x.forEach(walk); else if (x && typeof x === 'object') { if (x.system === 'http://snomed.info/sct' && x.code) sct.push(x); Object.values(x).forEach(walk); } };
  walk(bundle.entry.map((e) => e.resource));
  const isAu = (c) => /1000036[0-9]{3}$/.test(c.code);
  assert.ok(sct.filter(isAu).length >= 4);
  for (const c of sct.filter(isAu)) assert.equal(c.version, 'http://snomed.info/sct/32506021000036107');
  for (const c of sct.filter((x) => !isAu(x))) assert.equal(c.version, undefined);
});

test('the CPAP device name drops the article site.json uses in sentences', async () => {
  const g = await gather(demoReader(build(NOW)), { now: NOW, cpapDevice: 'the ResMed AirSense 11' });
  assert.equal(g.sections.devices[0].device.display, 'ResMed AirSense 11');
  const g2 = await gather(demoReader(build(NOW)), { now: NOW, cpapDevice: 'your CPAP machine' });
  assert.equal(g2.sections.devices[0].device.display, 'CPAP machine');
});

// ---------- what goes in (issue #14) ----------
const DAY = 86400000;
const ago = (days) => new Date(NOW - days * DAY).toISOString().slice(0, 10);
function withExtras() {
  const res = build(NOW);
  const subject = { reference: `Patient/${res.find((r) => r.resourceType === 'Patient').id}` };
  res.push({ resourceType: 'Procedure', id: 'old-blood-test', status: 'completed', code: { text: 'Blood test' }, subject, performedDateTime: ago(900) });
  res.push({ resourceType: 'Procedure', id: 'new-blood-test', status: 'completed', code: { text: 'Blood test' }, subject, performedDateTime: ago(40) });
  return res;
}
const item = (g, ref) => g.curation.flatMap((s) => s.items).find((i) => i.ref === ref);
const refOfName = (g, key, name) => g.curation.find((s) => s.key === key)?.items.find((i) => i.label === name)?.ref;

test('the usual rules: recent courses in, old courses, old flu doses, old routine procedures and short past illnesses out, each with a reason', async () => {
  const { g, view } = await summary(withExtras());
  const sec = (k) => view.sections.find((s) => s.key === k);
  const meds = sec('medications').blocks;
  assert.equal(meds[1].caption, 'Stopped recently');
  assert.deepEqual(meds[1].rows.map((r) => r[0]), ['Prednisolone 25 mg tablet']);
  assert.equal(meds[1].rows[0][2], fmtDay(ago(60)));
  const amox = g.curation.find((s) => s.key === 'medications').items.find((i) => i.label === 'Amoxicillin 500 mg capsule');
  assert.equal(amox.included, false);
  assert.match(amox.rule, /Stopped more than 6 months ago/);
  const flu = g.curation.find((s) => s.key === 'immunizations').items.filter((i) => i.label === 'Influenza vaccine');
  assert.equal(flu.filter((i) => i.included).length, 1);
  assert.ok(flu.filter((i) => !i.included).every((i) => /only the latest/.test(i.rule)));
  assert.equal(item(g, 'Procedure/old-blood-test').included, false);
  assert.equal(item(g, 'Procedure/new-blood-test').included, true);
  assert.ok(sec('procedures').blocks[0].rows.some((r) => r[0] === 'Colonoscopy'), 'a major procedure stays, however old');
  const wrist = g.curation.find((s) => s.key === 'past').items[0];
  assert.equal(wrist.label, 'Broken left wrist');
  assert.match(wrist.rule, /short illness/);
  assert.ok(g.labLatest.every((o) => (o.effectiveDateTime ?? '').slice(0, 10) >= ago(366)), 'results in the summary are from the last 12 months');
  assert.ok(notesFor(g).some((n) => /left out by the usual rules/.test(n)));
});

test('the person\'s own choices win: an entry left out can be put in, and one put in can be taken out with what only it pointed at', async () => {
  const base = await summary(withExtras());
  const wrist = refOfName(base.g, 'past', 'Broken left wrist');
  const perindopril = refOfName(base.g, 'medications', 'Perindopril 5 mg tablet');
  const { g, view, bundle } = await summary(withExtras(), { choices: { include: [wrist], exclude: [perindopril] } });
  assert.ok(view.sections.find((s) => s.key === 'past').blocks[0].rows.some((r) => r[0] === 'Broken left wrist'));
  assert.ok(!view.sections.find((s) => s.key === 'medications').blocks[0].rows.some((r) => r[0] === 'Perindopril 5 mg tablet'));
  assert.equal(item(g, wrist).yours, true);
  assert.equal(item(g, perindopril).included, false);
  assert.ok(!bundle.entry.some((e) => e.resource.resourceType === 'MedicationStatement' && /Perindopril/.test(e.resource.medicationCodeableConcept?.text ?? '')));
  assert.ok(notesFor(g).some((n) => /your own choice/.test(n)));
});

test('site.json can change the numbers, and anything else in it is ignored', () => {
  assert.deepEqual(rulesFrom(undefined), RULES);
  const r = rulesFrom({ resultsMonths: 6, stoppedMedicineMonths: '3', pastIllnessYears: -1, colour: 'red' });
  assert.equal(r.resultsMonths, 6);
  assert.equal(r.stoppedMedicineMonths, 3);
  assert.equal(r.pastIllnessYears, RULES.pastIllnessYears);
  assert.ok(!('colour' in r));
});

function fmtDay(d) {
  const [y, m, day] = d.split('-');
  return `${Number(day)} ${['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'][Number(m) - 1]} ${y}`;
}

test('the Composition names a custodian that is an Organization inside the document', async () => {
  // Nothing configured: the record is the person's own, and the summary says so
  const { bundle } = await summary();
  const comp = bundle.entry[0].resource;
  const org = bundle.entry.find((e) => e.fullUrl === comp.custodian.reference)?.resource;
  assert.equal(org?.resourceType, 'Organization');
  assert.deepEqual(org.meta.profile, ['http://hl7.org.au/fhir/ps/StructureDefinition/au-ps-organization']);
  assert.equal(org.name, 'Personal health record of Alex Example, kept by them in Ferguson');
  assert.equal(comp.custodian.display, org.name);
  assert.ok(org.text?.div && !org.identifier);

  // site.json summary.custodian: a name, with an HPI-O and an ABN when they are well formed
  const g = await gather(demoReader(build(NOW)), { now: NOW });
  const named = assemble(g, { now: NOW, uuid, custodian: { name: ' Example Family Practice ', hpio: '8003 6200 0000 0001', abn: '12 345 678 901' } }).bundle;
  const o = named.entry.find((e) => e.fullUrl === named.entry[0].resource.custodian.reference).resource;
  assert.equal(o.name, 'Example Family Practice');
  assert.deepEqual(o.identifier.map((i) => [i.system, i.value]), [
    ['http://ns.electronichealth.net.au/id/hi/hpio/1.0', '8003620000000001'], ['http://hl7.org.au/id/abn', '12345678901'],
  ]);
  // Badly formed numbers are left out, never guessed at; without a name the setting is ignored
  assert.equal(custodianFrom({ name: 'Example Clinic', hpio: '123', abn: 'abc' }, 'Alex Example').identifier, undefined);
  assert.match(custodianFrom({ abn: '12345678901' }, 'Alex Example').name, /^Personal health record of Alex Example/);
  assert.equal(custodianFrom({ abn: '12345678901' }, 'Alex Example').identifier, undefined);
});

test('tells apart the warnings that only say the server has no terminology loaded', () => {
  const w = (text, severity = 'warning') => ({ severity, text });
  // The wordings HAPI FHIR 9 gave for the demo patient's summary
  for (const text of [
    "ValueSet 'https://healthterminologies.gov.au/fhir/ValueSet/clinical-condition-1' not found",
    "ValueSet 'https://healthterminologies.gov.au/fhir/ValueSet/spia-pathology-reporting-1' not found (validating against http://hl7.org.au/fhir/ps/StructureDefinition/au-ps-diagnosticresult-path|1.0.0 [AUPSPathologyResult])",
    "CodeSystem is unknown and can't be validated: http://loinc.org for 'http://loinc.org#60591-5'",
    "CodeSystem is unknown and can't be validated: http://loinc.org for 'http://loinc.org#85354-9' (validating against http://hl7.org/fhir/StructureDefinition/vitalsigns|4.0.1 [observation-vitalsigns])",
    "A definition for CodeSystem 'http://snomed.info/sct' version 'http://snomed.info/sct/32506021000036107' could not be found, so the code cannot be validated",
    "Unable to expand ValueSet: cannot apply filters '[org.hl7.fhir.r5.model.ValueSet$ConceptSetFilterComponent@1cbbf694]' because CodeSystem 'http://snomed.info/sct' is ignored/not-present",
  ]) assert.equal(terminologyNotLoaded(w(text)), true, text);
  // Things a person should still look at
  for (const text of [
    'Found multiple matching profiles among 2 choices: http://hl7.org.au/fhir/ps/StructureDefinition/au-ps-diagnosticresult-path, http://hl7.org/fhir/StructureDefinition/Observation',
    "None of the codings provided are in the value set 'Medical Devices - IPS' (http://hl7.org/fhir/uv/ips/ValueSet/medical-devices-uv-ips|2.0.1), and a coding is recommended to come from this value set (codes = http://snomed.info/sct#702172008)",
    'Code validation occurred using a ValueSet expansion that was pre-calculated at 2026-12-18T19:46:15.782+00:00',
    "Composition.custodian: minimum required = 1, but only found 0",
  ]) assert.equal(terminologyNotLoaded(w(text)), false, text);
  // An error is never set aside, whatever it says
  assert.equal(terminologyNotLoaded(w("CodeSystem is unknown and can't be validated: http://loinc.org for 'http://loinc.org#1-1'", 'error')), false);
  assert.equal(terminologyNotLoaded(w("ValueSet 'x' not found", 'fatal')), false);
});
