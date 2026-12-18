// Builds one entirely made-up patient, "Alex Example", for the demo and for screenshots.
// Every name, date, value and report here is invented. Nothing is taken from a real record.
const LOINC = 'http://loinc.org', UCUM = 'http://unitsofmeasure.org', SCT = 'http://snomed.info/sct';
const CAT = 'http://terminology.hl7.org/CodeSystem/observation-category';
const GE = { coding: [{ system: 'http://terminology.hl7.org/CodeSystem/v2-0074', code: 'GE', display: 'Genetics' }] };
const GX = 'urn:x-health-portal:genomics', M = 'urn:x-health-portal:measure';
const REVIEW = { system: 'urn:x-health-portal:tag', code: 'needs-review', display: 'Read from a shared document; to be checked' };
const DAY = 864e5;

export function build(now = Date.now()) {
  const out = [];
  let n = 100;
  const add = (r) => { r.id = String(++n); out.push(r); return r; };
  const ref = (r, display) => ({ reference: `${r.resourceType}/${r.id}`, ...(display ? { display } : {}) });
  // The same "random" numbers on every run, so screenshots do not change for no reason
  let seed = 20261209;
  const rnd = () => { seed = (seed * 1664525 + 1013904223) % 4294967296; return seed / 4294967296; };
  const jitter = (v, pct) => v * (1 + (rnd() - 0.5) * 2 * pct);
  const round = (v, dp = 0) => Math.round(v * 10 ** dp) / 10 ** dp;
  const day = (ago) => new Date(now - ago * DAY).toISOString().slice(0, 10);
  const q = (value, unit, code = unit) => ({ value, unit, system: UCUM, code });

  const patient = add({ resourceType: 'Patient', name: [{ text: 'Alex Example', family: 'Example', given: ['Alex'] }], gender: 'male', birthDate: '1968-04-12' });
  const subject = ref(patient, 'Alex Example');

  // ---- people and places ----
  const org = (name) => add({ resourceType: 'Organization', active: true, name });
  const lab = org('Riverside Pathology'), rad = org('Harbour Radiology'), gpClinic = org('Northside Family Practice'), sleepClinic = org('City Sleep and Lung Clinic'), pharmacy = org('Corner Street Pharmacy');
  const dr = (given, family, role) => add({ resourceType: 'Practitioner', active: true, name: [{ text: `Dr ${given} ${family}`, family, given: [given], prefix: ['Dr'] }], qualification: [{ code: { text: role } }] });
  const gp = dr('Sam', 'Sample', 'General practitioner'), resp = dr('Priya', 'Placeholder', 'Sleep and respiratory physician'), cardio = dr('Lee', 'Fictional', 'Cardiologist');
  const who = (p) => ref(p, p.name[0].text);
  add({ resourceType: 'Organization', active: true, name: 'Riverside Pathology.' }); // entered twice on purpose, so Data to check has a duplicate to show

  // ---- conditions ----
  const cond = (text, code, since, by, status = 'active', extra = {}) => add({
    resourceType: 'Condition', clinicalStatus: { coding: [{ system: 'http://terminology.hl7.org/CodeSystem/condition-clinical', code: status }] },
    verificationStatus: { coding: [{ system: 'http://terminology.hl7.org/CodeSystem/condition-ver-status', code: 'confirmed' }] },
    category: [{ coding: [{ system: 'http://terminology.hl7.org/CodeSystem/condition-category', code: 'problem-list-item', display: 'Problem List Item' }] }],
    code: { coding: [{ system: SCT, code: code[0], display: code[1] }], text }, subject, onsetDateTime: since, recordedDate: extra.abatementDateTime ?? since, asserter: who(by), ...extra }); // a resolved problem is recorded once it has ended, never before
  const osa = cond('Obstructive sleep apnoea', ['78275009', 'Obstructive sleep apnoea syndrome'], '2019-08-14', resp);
  const htn = cond('High blood pressure', ['38341003', 'Hypertension'], '2016-03-02', gp);
  const lipids = cond('High cholesterol', ['13644009', 'Hypercholesterolaemia'], '2017-05-20', gp);
  const reflux = cond('Gastro-oesophageal reflux', ['235595009', 'Gastro-oesophageal reflux disease'], '2018-11-09', gp);
  const iron = cond('Iron deficiency', ['35240004', 'Iron deficiency'], '2021-06-18', gp);
  cond('Seasonal hay fever', ['367498001', 'Seasonal allergic rhinitis'], '1995', gp);
  cond('Broken left wrist', ['263199001', 'Fracture of distal end of radius'], '2012-07-03', gp, 'resolved', { abatementDateTime: '2012-09-20', bodySite: [{ coding: [{ system: SCT, code: '5951000', display: 'Structure of left wrist' }], text: 'Left wrist' }] });
  // A small lung nodule found on CT, being watched with a repeat scan (Ferguson's care approach: monitor)
  const nodule = cond('Lung nodule', ['427359005', 'Solitary nodule of lung'], day(785), gp, 'active', { extension: [{ url: 'urn:x-health-portal:care-approach', extension: [{ url: 'approach', valueCode: 'monitor' }, { url: 'note', valueString: 'Repeat CT chest every 12 months while it stays the same' }] }] });

  // ---- medicines ----
  // Current medicines carry their AMT (SNOMED CT-AU) medicinal product unit of use code, checked on the CSIRO Ontoserver
  const med = (name, ingredient, cls, amt) => add({ resourceType: 'Medication', code: { ...(amt ? { coding: [{ system: SCT, code: amt[0], display: amt[1] }] } : {}), text: name }, ingredient: [{ itemCodeableConcept: { text: ingredient } }], extension: [{ url: 'urn:x-health-portal:medicine-class', valueString: cls }] });
  const mPer = med('Perindopril 5 mg tablet', 'Perindopril', 'ACE inhibitor', ['21966011000036105', 'Perindopril arginine 5 mg tablet']), mAto = med('Atorvastatin 20 mg tablet', 'Atorvastatin', 'Statin', ['22784011000036109', 'Atorvastatin 20 mg tablet']),
    mOme = med('Omeprazole 20 mg capsule', 'Omeprazole', 'Proton pump inhibitor', ['75861000036107', 'Omeprazole 20 mg enteric capsule']), mFer = med('Ferrous sulfate 325 mg modified release tablet', 'Iron', 'Iron supplement', ['62023011000036106', 'Ferrous sulfate 325 mg (iron 105 mg) modified release tablet']),
    mAmo = med('Amoxicillin 500 mg capsule', 'Amoxicillin', 'Antibiotic'), mDox = med('Doxycycline 100 mg tablet', 'Doxycycline', 'Antibiotic'),
    mCef = med('Cefalexin 500 mg capsule', 'Cefalexin', 'Antibiotic'), mPred = med('Prednisolone 25 mg tablet', 'Prednisolone', 'Systemic corticosteroid');
  const taking = (m, dose, since, why, order, status = 'active', end) => add({
    resourceType: 'MedicationStatement', status, medicationCodeableConcept: { ...(m.code.coding ? { coding: m.code.coding } : {}), text: m.code.text }, subject, dateAsserted: day(30), informationSource: subject,
    effectivePeriod: { start: since, ...(end ? { end } : {}) }, dosage: [{ text: dose }], ...(why ? { reasonReference: [ref(why, why.code.text)] } : {}),
    ...(order ? { extension: [{ url: 'urn:x-health-portal:display-order', valueInteger: order }] } : {}) });
  taking(mPer, 'One tablet each morning', '2016-03-10', htn, 1);
  taking(mAto, 'One tablet at night', '2017-06-01', lipids, 2);
  taking(mOme, 'One capsule before breakfast', '2018-11-15', reflux, 3);
  taking(mFer, 'One tablet every second day with orange juice', '2021-06-25', iron, 4);
  taking(mAmo, 'One capsule three times a day for 7 days', day(410), null, 0, 'completed', day(403));
  taking(mPred, 'One tablet each morning for 5 days', day(65), null, 0, 'completed', day(60)); // stopped recently: still goes in the Patient summary
  const script = (m, ago, dose, by = gp, repeats = 0) => add({ resourceType: 'MedicationRequest', status: 'completed', intent: 'order', medicationReference: ref(m, m.code.text), subject, authoredOn: day(ago), requester: who(by),
    dosageInstruction: [{ text: dose }], dispenseRequest: { numberOfRepeatsAllowed: repeats, quantity: { value: 30 } } });
  for (let ago = 3300; ago > 0; ago -= 182) { script(mPer, ago + 3, 'One tablet each morning', gp, 5); if (ago < 3000) script(mAto, ago, 'One tablet at night', gp, 5); if (ago < 2500) script(mOme, ago - 2, 'One capsule before breakfast', gp, 5); }
  // Winter chest infections and a few steroid courses, for the illness heatmap
  const thisYear = new Date(now).getFullYear();
  for (let y = thisYear - 9; y <= thisYear; y++) {
    const courses = 1 + Math.floor(rnd() * 3);
    for (let i = 0; i < courses; i++) {
      const date = new Date(Date.UTC(y, 4 + Math.floor(rnd() * 5), 1 + Math.floor(rnd() * 27)));
      const ago = Math.round((now - date.getTime()) / DAY);
      if (ago < 20) continue;
      const m = [mAmo, mDox, mCef][Math.floor(rnd() * 3)];
      script(m, ago, m === mDox ? 'One tablet daily for 7 days' : 'One capsule three times a day for 7 days');
      if (rnd() < 0.3) script(mPred, ago - 2, 'One tablet each morning for 5 days');
    }
  }
  for (let ago = 700; ago > 0; ago -= 31) add({ resourceType: 'MedicationDispense', status: 'completed', medicationReference: ref([mPer, mAto, mOme][Math.floor(rnd() * 3)]), subject,
    whenHandedOver: `${day(ago)}T10:30:00+10:00`, quantity: { value: 30 }, performer: [{ actor: ref(pharmacy, pharmacy.name) }] });
  for (const d of out.filter((r) => r.resourceType === 'MedicationDispense')) d.medicationReference.display = out.find((r) => `Medication/${r.id}` === d.medicationReference.reference).code.text;

  // ---- pathology: a blood test every six months for eight years ----
  // name, LOINC, display, unit, low, high, start value, end value, noise
  // Units are shown as labs write them; the UCUM code for each is in UCUM_CODE when it differs
  const UCUM_CODE = { 'x10^9/L': '10*9/L', 'mIU/L': 'm[IU]/L' };
  const TESTS = [
    ['Ferritin', '2276-4', 'Ferritin [Mass/volume] in Serum or Plasma', 'ug/L', 30, 300, 95, 68, 0.12, 'dip'],
    ['Iron', '14798-3', 'Iron [Moles/volume] in Serum or Plasma', 'umol/L', 10, 30, 17, 15, 0.15, 'dip'],
    ['Transferrin saturation', '2502-3', 'Iron saturation [Mass Fraction] in Serum or Plasma', '%', 15, 45, 28, 24, 0.12, 'dip'],
    ['Haemoglobin', '718-7', 'Hemoglobin [Mass/volume] in Blood', 'g/L', 130, 180, 148, 144, 0.02, 'dip'],
    ['White cell count', '6690-2', 'Leukocytes [#/volume] in Blood by Automated count', 'x10^9/L', 4, 11, 6.4, 6.8, 0.1],
    ['Platelets', '777-3', 'Platelets [#/volume] in Blood by Automated count', 'x10^9/L', 150, 450, 262, 248, 0.06],
    ['Vitamin D', '68438-1', '25-Hydroxyvitamin D3+25-Hydroxyvitamin D2 [Moles/volume] in Serum or Plasma', 'nmol/L', 50, 150, 44, 78, 0.1],
    ['Vitamin B12', '14685-2', 'Cobalamin (Vitamin B12) [Moles/volume] in Serum or Plasma', 'pmol/L', 135, 650, 310, 355, 0.08],
    ['Creatinine', '14682-9', 'Creatinine [Moles/volume] in Serum or Plasma', 'umol/L', 60, 110, 82, 90, 0.04],
    ['Sodium', '2951-2', 'Sodium [Moles/volume] in Serum or Plasma', 'mmol/L', 135, 145, 140, 139, 0.008],
    ['Potassium', '2823-3', 'Potassium [Moles/volume] in Serum or Plasma', 'mmol/L', 3.5, 5.2, 4.3, 4.5, 0.04],
    ['ALT', '1742-6', 'Alanine aminotransferase [Enzymatic activity/volume] in Serum or Plasma', 'U/L', 5, 40, 31, 27, 0.15],
    ['GGT', '2324-2', 'Gamma glutamyl transferase [Enzymatic activity/volume] in Serum or Plasma', 'U/L', 5, 50, 38, 33, 0.12],
    ['Total cholesterol', '14647-2', 'Cholesterol [Moles/volume] in Serum or Plasma', 'mmol/L', null, 5.5, 6.4, 4.3, 0.05],
    ['LDL cholesterol', '22748-8', 'Cholesterol in LDL [Moles/volume] in Serum or Plasma', 'mmol/L', null, 3.5, 4.2, 2.3, 0.06],
    ['HDL cholesterol', '14646-4', 'Cholesterol in HDL [Moles/volume] in Serum or Plasma', 'mmol/L', 1.0, null, 1.2, 1.3, 0.05],
    ['Triglycerides', '14927-8', 'Triglyceride [Moles/volume] in Serum or Plasma', 'mmol/L', null, 2.0, 1.9, 1.4, 0.12],
    ['HbA1c', '4548-4', 'Hemoglobin A1c/Hemoglobin.total in Blood', '%', null, 6.0, 5.4, 5.6, 0.02],
    ['TSH', '3016-3', 'Thyrotropin [Units/volume] in Serum or Plasma', 'mIU/L', 0.4, 4.0, 1.8, 2.1, 0.1],
    ['CRP', '1988-5', 'C reactive protein [Mass/volume] in Serum or Plasma', 'mg/L', null, 5, 2.1, 1.6, 0.4],
  ];
  const visits = 16;
  let lastReport, lastResults = [];
  for (let i = 0; i < visits; i++) {
    const ago = Math.round((visits - 1 - i) * 182 + 40), date = day(ago), frac = i / (visits - 1), results = [];
    for (const [name, code, display, unit, low, high, start, end, noise, shape] of TESTS) {
      let v = start + (end - start) * frac;
      if (shape === 'dip') v *= 1 - 0.55 * Math.exp(-((frac - 0.62) ** 2) / 0.012) * (name === 'Haemoglobin' ? 0.2 : 1); // the iron-deficient stretch around 2021
      v = round(jitter(v, noise), v < 10 ? 1 : 0);
      results.push(add({ resourceType: 'Observation', status: 'final', ...(i === visits - 1 ? { meta: { tag: [REVIEW] } } : {}),
        category: [{ coding: [{ system: CAT, code: 'laboratory', display: 'Laboratory' }] }], code: { coding: [{ system: LOINC, code, display }], text: name }, subject,
        effectiveDateTime: date, performer: [ref(lab, lab.name)], valueQuantity: q(v, unit, UCUM_CODE[unit]),
        referenceRange: [{ ...(low != null ? { low: q(low, unit, UCUM_CODE[unit]) } : {}), ...(high != null ? { high: q(high, unit, UCUM_CODE[unit]) } : {}) }] }));
    }
    lastResults = results;
    lastReport = add({ resourceType: 'DiagnosticReport', status: 'final', ...(i === visits - 1 ? { meta: { tag: [REVIEW] } } : {}), category: [{ coding: [{ system: 'http://terminology.hl7.org/CodeSystem/v2-0074', code: 'LAB' }] }],
      code: { text: 'Blood test: iron studies, full blood count, lipids, general chemistry' }, subject, effectiveDateTime: date, performer: [ref(lab, lab.name)], result: results.map((r) => ref(r)) });
  }
  // One stored PDF for the latest blood test, linked to the report and each of its results
  const PDF = Buffer.from('%PDF-1.4\n1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj\n2 0 obj<</Type/Pages/Kids[3 0 R]/Count 1>>endobj\n3 0 obj<</Type/Page/Parent 2 0 R/MediaBox[0 0 595 842]/Contents 4 0 R/Resources<</Font<</F1 5 0 R>>>>>>endobj\n4 0 obj<</Length 86>>stream\nBT /F1 18 Tf 60 760 Td (Sample report: made-up data for the Ferguson demo) Tj ET\nendstream endobj\n5 0 obj<</Type/Font/Subtype/Type1/BaseFont/Helvetica>>endobj\ntrailer<</Root 1 0 R>>\n%%EOF\n').toString('base64');
  add({ resourceType: 'DocumentReference', status: 'current', type: { text: 'Pathology report' }, subject, date: `${lastReport.effectiveDateTime}T00:00:00+10:00`, author: [{ display: lab.name }],
    description: `${lastReport.effectiveDateTime} Blood test`, content: [{ attachment: { contentType: 'application/pdf', title: `${lastReport.effectiveDateTime} Blood test.pdf`, data: PDF } }],
    context: { related: [ref(lastReport), ...lastResults.map((r) => ref(r))] } });

  // ---- imaging and other written reports ----
  const report = (title, ago, by, conclusion, body, { codes = [], category = ['RAD', 'Radiology'], reason } = {}) => add({ resourceType: 'DiagnosticReport', status: 'final', category: [{ coding: [{ system: 'http://terminology.hl7.org/CodeSystem/v2-0074', code: category[0], display: category[1] }] }],
    code: { ...(codes.length ? { coding: codes.map(([system, code, display]) => ({ system, code, display })) } : {}), text: title }, subject, ...(reason ? { extension: [{ url: 'http://hl7.org/fhir/StructureDefinition/workflow-reasonCode', valueCodeableConcept: { text: reason } }] } : {}), effectiveDateTime: day(ago), issued: `${day(ago - 1)}T09:00:00+10:00`, performer: [ref(by, by.name)], conclusion,
    presentedForm: [{ contentType: 'text/markdown; charset=utf-8', title, data: Buffer.from(`# ${title}\n\n*Made-up report for the Ferguson demo.*\n\n${body}\n\n**Conclusion:** ${conclusion}`).toString('base64') }] });
  const heart = org('Eastside Heart Clinic');
  const CT_CHEST = [[SCT, '169069000', 'CT of chest'], [LOINC, '24627-2', 'CT Chest']];
  report('CT chest', 785, rad, 'A 3 mm nodule in the right lower lobe. A repeat CT in 12 months is suggested.', '**Technique:** Non-contrast CT of the chest.\n\n**Findings:** A 3 mm solid nodule in the right lower lobe. The lungs are otherwise clear. No pleural effusion.\n\n**Recommendation:** Repeat CT in 12 months.', { codes: CT_CHEST, reason: 'Cough lasting several weeks' });
  report('CT chest', 420, rad, 'No acute abnormality. A 3 mm nodule in the right lower lobe, unchanged from the earlier scan.', '**Technique:** Non-contrast CT of the chest.\n\n**Findings:** The lungs are clear apart from a 3 mm nodule in the right lower lobe, stable over 12 months. No pleural effusion. Heart size is normal.', { codes: CT_CHEST, reason: 'Follow-up of a right lower lobe lung nodule' });
  report('Ultrasound abdomen', 900, rad, 'Mild fatty change in the liver. Otherwise normal.', '**Findings:** The liver is mildly bright in keeping with fatty change. Gallbladder, pancreas, spleen and both kidneys appear normal.', { codes: [[SCT, '45036003', 'Ultrasound of abdomen'], [LOINC, '24558-9', 'US Abdomen']], reason: 'Abnormal liver blood tests' });
  report('X-ray left knee', 1500, rad, 'Mild medial joint space narrowing.', '**Findings:** Mild narrowing of the medial joint space. No fracture or effusion.', { codes: [[SCT, '74016001', 'Knee X-ray']], reason: 'Left knee pain' });
  report('Echocardiogram', 650, heart, 'Normal heart size and pumping function.', '**Findings:** Normal left ventricular size and function, ejection fraction 62%. Valves are normal.', { codes: [[SCT, '40701008', 'Echocardiography'], [LOINC, '42148-7', 'US Heart']], category: ['CUS', 'Cardiac Ultrasound'], reason: 'Shortness of breath on exertion' });
  report('Sleep study (polysomnography)', 2650, sleepClinic, 'Moderate obstructive sleep apnoea, AHI 22 events an hour.', '**Findings:** Total sleep time 6 h 10 min. Apnoea-hypopnoea index 22 an hour, worse on the back. Lowest oxygen saturation 84%.\n\n**Recommendation:** A trial of CPAP.', { codes: [[SCT, '60554003', 'Polysomnography']], category: ['OTH', 'Other'], reason: 'Snoring and daytime sleepiness' });

  // ---- visits, immunisations, history ----
  const visit = (ago, by, kind, summary) => add({ resourceType: 'Encounter', status: 'finished', class: { system: 'http://terminology.hl7.org/CodeSystem/v3-ActCode', code: 'AMB' }, subject,
    period: { start: day(ago), end: day(ago) }, participant: [{ individual: who(by) }], serviceType: { text: kind }, reasonCode: [{ text: summary }] });
  visit(35, gp, 'GP consultation', 'Reviewed blood tests. Iron stores recovering. Continue iron every second day and repeat in six months.');
  visit(120, resp, 'Sleep physician review', 'CPAP working well, AHI under 3. Pressure range left unchanged. Review in 12 months.');
  visit(214, gp, 'GP consultation', 'Blood pressure 128/80 on home readings. Scripts renewed.');
  visit(400, gp, 'GP consultation', 'Chest infection, a week of cough and fever. Started amoxicillin.');
  visit(480, cardio, 'Cardiology review', 'Echocardiogram normal. No change to treatment.');
  visit(760, gp, 'GP consultation', 'Annual check. Flu vaccine given.');
  visit(1980, gp, 'GP consultation', 'Tired for some months. Ferritin low. Started iron and arranged follow-up tests.');
  visit(2640, resp, 'Sleep physician consultation', 'Sleep study shows moderate obstructive sleep apnoea. CPAP started.');
  // Measurements taken at appointments (no device tag, so they appear under Observations)
  for (let i = 0; i < 12; i++) {
    const d = day(35 + i * 200), at = [ref(gpClinic, gpClinic.name)], vital = [{ coding: [{ system: CAT, code: 'vital-signs', display: 'Vital Signs' }] }];
    add({ resourceType: 'Observation', status: 'final', category: vital, code: { coding: [{ system: LOINC, code: '85354-9', display: 'Blood pressure panel with all children optional' }], text: 'Blood pressure' }, subject, effectiveDateTime: d, performer: at, component: [
      { code: { coding: [{ system: LOINC, code: '8480-6', display: 'Systolic blood pressure' }], text: 'Systolic' }, valueQuantity: { value: Math.round(jitter(130 + i * 1.5, 0.04)), unit: 'mmHg', system: UCUM, code: 'mm[Hg]' } },
      { code: { coding: [{ system: LOINC, code: '8462-4', display: 'Diastolic blood pressure' }], text: 'Diastolic' }, valueQuantity: { value: Math.round(jitter(81 + i * 0.6, 0.04)), unit: 'mmHg', system: UCUM, code: 'mm[Hg]' } }] });
    const kg = round(jitter(82.5 + i * 0.5, 0.01), 1);
    add({ resourceType: 'Observation', status: 'final', category: vital, code: { coding: [{ system: LOINC, code: '29463-7', display: 'Body weight' }], text: 'Weight' }, subject, effectiveDateTime: d, performer: at, valueQuantity: q(kg, 'kg') });
    add({ resourceType: 'Observation', status: 'final', category: vital, code: { coding: [{ system: LOINC, code: '8302-2', display: 'Body height' }], text: 'Height' }, subject, effectiveDateTime: d, performer: at, valueQuantity: q(178, 'cm') });
    add({ resourceType: 'Observation', status: 'final', category: vital, code: { coding: [{ system: LOINC, code: '39156-5', display: 'Body mass index (BMI) [Ratio]' }], text: 'Body mass index' }, subject, effectiveDateTime: d, performer: at, valueQuantity: q(round(kg / 1.78 ** 2, 1), 'kg/m2', 'kg/m2') });
    add({ resourceType: 'Observation', status: 'final', category: vital, code: { coding: [{ system: LOINC, code: '8867-4', display: 'Heart rate' }], text: 'Heart rate' }, subject, effectiveDateTime: d, performer: at, valueQuantity: q(Math.round(jitter(66, 0.08)), 'beats/min', '/min') });
  }
  const vax = (text, code, ago) => add({ resourceType: 'Immunization', status: 'completed', vaccineCode: { coding: [{ system: SCT, code: code[0], display: code[1] }], text }, patient: subject, occurrenceDateTime: day(ago), primarySource: true, performer: [{ actor: who(gp) }] });
  for (let y = 0; y < 6; y++) vax('Influenza vaccine', ['1181000221105', 'Influenza virus antigen only vaccine product'], 240 + y * 365);
  vax('COVID-19 vaccine', ['1119349007', 'SARS-CoV-2 mRNA vaccine'], 600); vax('COVID-19 vaccine', ['1119349007', 'SARS-CoV-2 mRNA vaccine'], 1500); // vaccine codes are vaccine products (under 787859002), as the IPS vaccines value set asks
  vax('Tetanus and diphtheria booster', ['871826000', 'Clostridium tetani and Corynebacterium diphtheriae antigens only vaccine product'], 2300);
  add({ resourceType: 'AllergyIntolerance', clinicalStatus: { coding: [{ system: 'http://terminology.hl7.org/CodeSystem/allergyintolerance-clinical', code: 'active' }] },
    verificationStatus: { coding: [{ system: 'http://terminology.hl7.org/CodeSystem/allergyintolerance-verification', code: 'confirmed' }] }, type: 'allergy', criticality: 'low', recordedDate: '2009-05-14', code: { coding: [{ system: SCT, code: '387406002', display: 'Sulfonamide' }], text: 'Sulfonamide antibiotics' }, patient: subject,
    reaction: [{ manifestation: [{ coding: [{ system: SCT, code: '271807003', display: 'Rash' }], text: 'Rash' }] }] });
  add({ resourceType: 'FamilyMemberHistory', status: 'completed', patient: subject, relationship: { text: 'Father' }, deceasedBoolean: true, condition: [{ code: { text: 'Heart attack' }, onsetAge: { value: 62, unit: 'years', system: UCUM, code: 'a' } }] });
  add({ resourceType: 'FamilyMemberHistory', status: 'completed', patient: subject, relationship: { text: 'Mother' }, condition: [{ code: { text: 'Type 2 diabetes' }, onsetAge: { value: 70, unit: 'years', system: UCUM, code: 'a' } }] });
  add({ resourceType: 'Procedure', status: 'completed', code: { coding: [{ system: SCT, code: '73761001', display: 'Colonoscopy' }], text: 'Colonoscopy' }, subject, performedDateTime: day(1700), note: [{ text: 'Normal. Repeat in ten years.' }] });
  add({ resourceType: 'ServiceRequest', status: 'active', intent: 'order', code: { text: 'Referral: follow-up CT chest in 12 months' }, subject, authoredOn: day(35), reasonReference: [ref(nodule, 'Lung nodule')], requester: who(gp), performer: [ref(rad, rad.name)] });

  // ---- a pharmacogenomic report ----
  // Phenotypes carry their LOINC answer code; CYP genes also have a gene-specific phenotype code
  const PHENOTYPE = { 'Rapid Metabolizer': 'LA25390-8', 'Normal Metabolizer': 'LA25391-6', 'Intermediate Metabolizer': 'LA10317-8', 'Decreased Function': 'LA25395-7' };
  const PHEN_CODE = { CYP2C19: ['79714-2', 'CYP2C19 gene product metabolic activity interpretation in Blood or Tissue Qualitative by Molecular genetics method'], CYP2C9: ['79716-7', 'CYP2C9 gene product metabolic activity interpretation in Blood or Tissue Qualitative by Molecular genetics method'], CYP2D6: ['79715-9', 'CYP2D6 gene product metabolic activity interpretation in Blood or Tissue Qualitative by Molecular genetics method'] };
  const geneObs = (gene, hgnc, full, genotype, phenotype, tested) => add({ resourceType: 'Observation', status: 'final', identifier: [{ system: GX, value: `demo gene ${gene}` }],
    category: [{ coding: [{ system: CAT, code: 'laboratory' }] }, GE], code: { coding: [{ system: LOINC, code: '84413-4', display: 'Genotype display name' }, { system: GX, code: 'gene-result', display: 'Gene result' }], text: gene },
    subject, effectiveDateTime: day(300), issued: `${day(286)}T09:00:00+10:00`, performer: [ref(lab, lab.name)], valueCodeableConcept: { text: genotype },
    method: { text: 'Targeted genotyping panel' }, specimen: { display: 'EDTA blood' },
    component: [
      { code: { coding: [{ system: LOINC, code: '48018-6', display: 'Gene studied [ID]' }] }, valueCodeableConcept: { coding: [{ system: 'http://www.genenames.org/geneId', code: hgnc, display: gene }], text: `${gene} (${full})` } },
      { code: { coding: [...(PHEN_CODE[gene] ? [{ system: LOINC, code: PHEN_CODE[gene][0], display: PHEN_CODE[gene][1] }] : []), { system: GX, code: 'phenotype' }], text: 'Phenotype' },
        valueCodeableConcept: { coding: [{ system: LOINC, code: PHENOTYPE[phenotype], display: phenotype.charAt(0) + phenotype.slice(1).toLowerCase() }], text: phenotype } },
      { code: { coding: [{ system: GX, code: 'tested' }], text: 'Alleles or variant tested' }, valueString: `${tested} (*1 when none of these is found)` },
    ] });
  const g19 = geneObs('CYP2C19', 'HGNC:2621', 'cytochrome P450 family 2 subfamily C member 19', '*1/*17', 'Rapid Metabolizer', '*2, *3, *17');
  const g2d6 = geneObs('CYP2D6', 'HGNC:2625', 'cytochrome P450 family 2 subfamily D member 6', '*1/*4', 'Intermediate Metabolizer', '*3, *4, *5 (gene deletion), *6, *10, *17, *41');
  const g2c9 = geneObs('CYP2C9', 'HGNC:2623', 'cytochrome P450 family 2 subfamily C member 9', '*1/*1', 'Normal Metabolizer', '*2, *3');
  const gSl = geneObs('SLCO1B1', 'HGNC:10959', 'solute carrier organic anion transporter family member 1B1', '*1/*5', 'Decreased Function', '*5, *15');
  const guide = (drug, cls, headline, genes, text) => add({ resourceType: 'Observation', status: 'final', identifier: [{ system: GX, value: `demo medicine ${drug}` }], category: [{ coding: [{ system: CAT, code: 'laboratory' }] }, GE],
    code: { coding: [{ system: GX, code: 'medicine-guidance', display: 'Pharmacogenomic prescribing guidance' }], text: `Prescribing guidance: ${drug}` }, subject, effectiveDateTime: day(300), performer: [ref(lab, lab.name)],
    valueString: headline, derivedFrom: genes.map((g) => ref(g, `${g.code.text} ${g.valueCodeableConcept.text}: ${g.component[1].valueCodeableConcept.text}`)),
    note: [{ text }, { text: 'Made-up guidance for the Ferguson demo. Not clinical advice.' }],
    component: [{ code: { coding: [{ system: GX, code: 'action' }], text: 'Recommended action' }, valueCodeableConcept: { text: cls } }, { code: { coding: [{ system: LOINC, code: '51963-7', display: 'Medication assessed [ID]' }] }, valueCodeableConcept: { text: drug } }, { code: { coding: [{ system: LOINC, code: '93044-6', display: 'Level of evidence' }] }, valueCodeableConcept: { text: 'ACTIONABLE' } }] });
  const guides = [
    guide('Omeprazole', 'Use with caution', 'Possible Reduced Response to Omeprazole', [g19], 'This genotype is associated with faster clearance of omeprazole, which may reduce its effect at standard doses. If the response is not adequate, the prescriber may consider a higher dose.'),
    guide('Simvastatin', 'Consider alternatives', 'Increased Simvastatin Exposure', [gSl], 'This genotype is associated with higher simvastatin levels and a higher risk of muscle side effects. The prescriber may consider a lower dose or a different statin.'),
    guide('Atorvastatin', 'Use with caution', 'Increased Atorvastatin Exposure', [gSl], 'This genotype is associated with somewhat higher atorvastatin levels and a small rise in the risk of muscle side effects. The prescriber may keep to a lower dose and review if muscle aches appear.'),
    guide('Codeine', 'Use with caution', 'Possible Reduced Response to Codeine', [g2d6], 'This genotype is associated with reduced conversion of codeine to its active form, so pain relief may be less than expected.'),
  ];
  const overview = [['Cardiovascular', 'Statins', 'Pravastatin, Rosuvastatin', 'Atorvastatin', 'Simvastatin'], ['Cardiovascular', 'Anticoagulants', 'Warfarin', '', ''], ['Gastrointestinal', 'Proton pump inhibitors', 'Esomeprazole, Rabeprazole', 'Omeprazole', ''], ['Pain', 'Opioids', 'Morphine, Oxycodone', 'Codeine', ''], ['Pain', 'NSAIDs', 'Celecoxib, Ibuprofen', '', '']];
  add({ resourceType: 'DiagnosticReport', status: 'final', identifier: [{ system: GX, value: 'demo report' }], category: [GE], code: { coding: [{ system: LOINC, code: '51969-4', display: 'Genetic analysis report' }], text: 'Pharmacogenomic panel' },
    subject, effectiveDateTime: day(300), issued: `${day(286)}T09:00:00+10:00`, performer: [ref(lab, lab.name)], result: [g19, g2d6, g2c9, gSl, ...guides].map((r) => ref(r)),
    conclusion: 'Four genes tested. CYP2C19 rapid metaboliser, CYP2D6 intermediate metaboliser, SLCO1B1 decreased function; CYP2C9 normal. Alternatives recommended for simvastatin; caution for atorvastatin, omeprazole and codeine.',
    presentedForm: [{ contentType: 'text/markdown; charset=utf-8', title: 'Pharmacogenomic panel', data: Buffer.from(`# Pharmacogenomic panel\n\n*Made-up report for the Ferguson demo.*\n\n## Guidance overview\n\n| Category | Drug class | Standard precautions | Caution | Alternatives recommended |\n|---|---|---|---|---|\n${overview.map((r) => `| ${r.join(' | ')} |`).join('\n')}\n`).toString('base64') }] });

  // ---- a recorded device, for the Medical devices page. Its readings carry the name "CPAP machine". A Device on its own does not go in
  // the Patient summary.
  add({ resourceType: 'Device', status: 'active', patient: subject, deviceName: [{ name: 'Breeze 2 CPAP', type: 'user-friendly-name' }, { name: 'CPAP machine', type: 'other' }],
    type: { coding: [{ system: SCT, code: '702172008', display: 'Continuous positive airway pressure unit' }], text: 'CPAP machine' }, manufacturer: 'Example Medical', modelNumber: 'Breeze 2', serialNumber: 'DEMO-000123',
    note: [{ text: 'Made-up device for the demo. Nasal mask.' }] });

  // ---- wearable and home-device data (tagged so it stays out of pathology results) ----
  const APPLE = { system: 'urn:x-health-portal:source', code: 'apple-health', display: 'Apple Health export' }, SHQ = { system: 'urn:x-health-portal:source', code: 'sleephq', display: 'SleepHQ' };
  const dev = (tag, cat, coding, text, when, value, device, extra = {}) => add({ resourceType: 'Observation', meta: { tag: [tag] }, status: 'final', category: [{ coding: [{ system: CAT, code: cat }] }],
    code: { coding, text }, subject, effectiveDateTime: when, ...(value ? { valueQuantity: value } : {}), device: { display: device }, ...extra });
  const lc = (code, display) => [{ system: LOINC, code, display }];
  for (let ago = 760; ago >= 1; ago--) {
    const d = day(ago), season = Math.cos(((now - ago * DAY) / DAY / 365) * 2 * Math.PI), ill = ago > 396 && ago < 408 ? 1 : 0;
    dev(APPLE, 'vital-signs', lc('40443-4', 'Heart rate --resting'), 'Resting heart rate', d, q(round(jitter(58 + ill * 9 - ago / 400, 0.04)), 'beats/min', '/min'), 'Watch');
    dev(APPLE, 'vital-signs', lc('80404-7', 'R-R interval.standard deviation (Heart rate variability)'), 'Heart rate variability (SDNN), daily average', d, q(round(jitter(42 - ill * 14, 0.18), 1), 'ms'), 'Watch');
    dev(APPLE, 'activity', lc('93832-4', 'Sleep duration'), 'Sleep', d, q(round(jitter(7.1 - ill * 0.8, 0.12), 2), 'h'), 'Watch');
    dev(APPLE, 'vital-signs', lc('59408-5', 'Oxygen saturation in Arterial blood by Pulse oximetry'), 'Blood oxygen, daily average', d, q(round(jitter(96.2, 0.008), 1), '%'), 'Watch', { component: [{ code: { text: 'Lowest reading' }, valueQuantity: q(round(jitter(91.5, 0.015), 1), '%') }] });
    dev(APPLE, 'vital-signs', lc('9279-1', 'Respiratory rate'), 'Breathing rate during sleep, daily average', d, q(round(jitter(14.6 + ill * 2, 0.04), 1), 'breaths/min', '/min'), 'Watch');
    dev(APPLE, 'activity', lc('41950-7', 'Number of steps in 24 hour Measured'), 'Steps', d, q(Math.round(jitter(8200 + season * 1500 - ill * 5000, 0.35)), 'steps', '{steps}'), 'Watch');
    if (ago % 7 === 0) {
      dev(APPLE, 'vital-signs', lc('29463-7', 'Body weight'), 'Weight', `${d}T07:00:00+10:00`, q(round(jitter(86 - (760 - ago) / 190, 0.006), 1), 'kg'), 'Bathroom scale');
      dev(APPLE, 'vital-signs', [...lc('85354-9', 'Blood pressure panel with all children optional'), { system: SCT, code: '75367002', display: 'Blood pressure' }], 'Blood pressure', `${d}T07:05:00+10:00`, null, 'Home monitor', { component: [
        { code: { coding: lc('8480-6', 'Systolic blood pressure') }, valueQuantity: { value: Math.round(jitter(127, 0.05)), unit: 'mmHg', system: UCUM, code: 'mm[Hg]' } },
        { code: { coding: lc('8462-4', 'Diastolic blood pressure') }, valueQuantity: { value: Math.round(jitter(79, 0.05)), unit: 'mmHg', system: UCUM, code: 'mm[Hg]' } }] });
    }
    if (ago % 30 === 0) dev(APPLE, 'activity', lc('60842-2', 'Oxygen consumption (VO2)'), 'VO2 max (estimate)', `${d}T18:00:00+10:00`, q(round(jitter(36 + (760 - ago) / 300, 0.02), 1), 'mL/kg/min'), 'Watch');
  }
  // CPAP nights with two changes of pressure, and a stretch of overnight oximetry
  const part = (code, text, value) => ({ code: { coding: [{ system: M, code }], text }, ...(typeof value === 'string' ? { valueString: value } : { valueQuantity: value }) });
  const ev = (v) => q(round(v, 2), 'events/h', '{events}/h');
  const settingsAt = (ago) => (ago > 300 ? 'APAP 6 to 12 cmH2O' : ago > 120 ? 'APAP 7 to 13 cmH2O' : 'APAP 8 to 13 cmH2O');
  let prev = '';
  for (let ago = 420; ago >= 1; ago--) {
    if (rnd() < 0.04) continue; // a night without the machine
    const d = day(ago), set = settingsAt(ago), base = ago > 300 ? 5.2 : ago > 120 ? 3.1 : 1.9, ahi = Math.max(0.2, jitter(base, 0.5));
    if (set !== prev) {
      add({ resourceType: 'Observation', meta: { tag: [SHQ] }, status: 'final', category: [{ coding: [{ system: CAT, code: 'therapy' }] }], code: { coding: [{ system: M, code: 'cpap-settings-change', display: 'CPAP settings change' }], text: 'CPAP settings change' }, subject, effectiveDateTime: d,
        device: { display: 'CPAP machine' }, valueString: prev ? `Pressure changed from ${prev} to ${set}` : `First night on record: ${set}`, component: [part('change-kind', 'What changed', prev ? 'pressure' : 'first'), part('settings', 'Settings', `${set}, EPR level 2, nasal mask`)] });
      prev = set;
    }
    dev(SHQ, 'therapy', [{ system: M, code: 'cpap-night', display: 'CPAP night' }], 'CPAP night', d, q(round(jitter(6.9, 0.12), 2), 'h'), 'CPAP machine', { component: [
      part('ahi', 'AHI', ev(ahi)), part('ahi-obstructive', 'Obstructive apnoeas', ev(ahi * 0.35)), part('ahi-clear-airway', 'Clear airway (central) apnoeas', ev(ahi * 0.2)), part('ahi-hypopnea', 'Hypopnoeas', ev(ahi * 0.45)),
      part('pressure-median', 'Pressure, median', q(round(jitter(9.2, 0.06), 1), 'cmH2O', 'cm[H2O]')), part('pressure-95', 'Pressure, 95th percentile', q(round(jitter(11.4, 0.05), 1), 'cmH2O', 'cm[H2O]')),
      part('leak-median', 'Leak, median', q(round(jitter(3, 0.6), 1), 'L/min')), part('leak-95', 'Leak, 95th percentile', q(round(jitter(14, 0.5), 1), 'L/min')),
      part('resp-rate-median', 'Breathing rate, median', q(round(jitter(14.2, 0.05), 1), 'breaths/min', '/min')), part('settings', 'Settings', `${set}, EPR level 2, nasal mask`)] });
    if (ago < 75 && rnd() < 0.85) dev(SHQ, 'therapy', [{ system: M, code: 'o2ring-night', display: 'Overnight oximetry' }], 'Overnight oximetry', d, q(round(jitter(94.8, 0.008), 1), '%'), 'Ring oximeter', { component: [
      part('spo2-lowest', 'Lowest SpO2', q(Math.round(jitter(88, 0.03)), '%')), part('minutes-below-90', 'Time below 90%', q(round(Math.max(0, jitter(1.5, 1)), 1), 'min')),
      part('odi-3', 'ODI 3%', ev(jitter(4.5, 0.4))), part('odi-4', 'ODI 4%', ev(jitter(2.2, 0.4))), part('pulse-average', 'Average pulse', q(Math.round(jitter(57, 0.06)), 'beats/min', '/min')), part('hours-worn', 'Time worn', q(round(jitter(6.8, 0.1), 2), 'h'))] });
  }
  // ---- more allergies, for the Allergies and intolerances page: none of these goes in the Patient summary ----
  // (one outgrown, one ruled out by testing, one read from a letter and still to check). Added last so nothing above changes.
  const AIC = 'http://terminology.hl7.org/CodeSystem/allergyintolerance-clinical', AIV = 'http://terminology.hl7.org/CodeSystem/allergyintolerance-verification';
  const allergy = (clin, ver, rest) => add({ resourceType: 'AllergyIntolerance', clinicalStatus: { coding: [{ system: AIC, code: clin }] }, verificationStatus: { coding: [{ system: AIV, code: ver }] }, patient: subject, ...rest });
  allergy('resolved', 'confirmed', { type: 'allergy', category: ['food'], criticality: 'low', code: { coding: [{ system: SCT, code: '102263004', display: 'Eggs (edible)' }], text: 'Egg' },
    onsetAge: { value: 2, unit: 'years', system: 'http://unitsofmeasure.org', code: 'a' }, recordedDate: '1998-03-02', reaction: [{ manifestation: [{ coding: [{ system: SCT, code: '126485001', display: 'Urticaria' }], text: 'Hives' }], severity: 'mild' }],
    note: [{ text: 'Outgrown by school age; eats egg without trouble.' }] });
  allergy('inactive', 'refuted', { type: 'allergy', category: ['medication'], code: { coding: [{ system: SCT, code: '764146007', display: 'Penicillin' }], text: 'Penicillin' }, recordedDate: '2015-08-20',
    note: [{ text: 'Childhood rash on amoxicillin. Skin testing and an oral challenge in 2015 were negative: not allergic.' }] });
  allergy('active', 'unconfirmed', { meta: { tag: [REVIEW] }, type: 'intolerance', category: ['food'], code: { text: 'Lactose' }, recordedDate: day(120),
    asserter: { display: 'Dr Sam Example' }, reaction: [{ manifestation: [{ text: 'Bloating' }] }], note: [{ text: 'Read by Claude from "Letter from the gastroenterologist".' }] });
  return out;
}
