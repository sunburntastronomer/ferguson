// Australian Patient Summary (AU PS 1.0.0, https://hl7.org.au/fhir/ps) built from the record.
//
// gather() reads what the summary needs from the FHIR server and picks the entries for each section.
// assemble() turns that into a FHIR document Bundle: a Composition with a narrative for every section,
// followed by every resource it points at. It also returns a plain "view" of the same content,
// which the PDF is drawn from, so the PDF and the FHIR document always say the same thing.
//
// Rules followed (AU PS general requirements):
// - Problems, Allergies and Medications are always present. With nothing recorded they carry
//   emptyReason "unavailable", never "no known ...", which only the person can assert.
// - Other sections are left out when there is nothing to put in them.
// - Nothing still marked "to check" (needs-review) and nothing entered in error goes in.
// - References that do not resolve inside the document keep only their display text.
// - Ferguson's own bookkeeping (urn:x- extensions and identifiers, tags, versions) is taken out.

const PS = 'http://hl7.org.au/fhir/ps/StructureDefinition/';
export const BUNDLE_PROFILE = `${PS}au-ps-bundle`;
const PROFILE = {
  Patient: `${PS}au-ps-patient`, Condition: `${PS}au-ps-condition`, AllergyIntolerance: `${PS}au-ps-allergyintolerance`,
  MedicationStatement: `${PS}au-ps-medicationstatement`, Medication: `${PS}au-ps-medication`, Immunization: `${PS}au-ps-immunization`,
  Procedure: `${PS}au-ps-procedure`, Practitioner: `${PS}au-ps-practitioner`, PractitionerRole: `${PS}au-ps-practitionerrole`,
  Organization: `${PS}au-ps-organization`, RelatedPerson: `${PS}au-ps-relatedperson`,
  DiagnosticReport: 'http://hl7.org/fhir/uv/ips/StructureDefinition/DiagnosticReport-uv-ips',
  DeviceUseStatement: 'http://hl7.org/fhir/uv/ips/StructureDefinition/DeviceUseStatement-uv-ips', Device: 'http://hl7.org/fhir/uv/ips/StructureDefinition/Device-uv-ips',
};
const LAB_PROFILE = `${PS}au-ps-diagnosticresult-path`;
const VITALS_PROFILE = 'http://hl7.org/fhir/StructureDefinition/vitalsigns';

const LOINC = 'http://loinc.org';
const SCT = 'http://snomed.info/sct';
// SNOMED CT codes from the Australian extension (namespace 1000036), such as AMT medicines, are only in the AU edition
const AU_SCT = 'http://snomed.info/sct/32506021000036107';
const isAuCode = (c) => c.system === SCT && /1000036\d{3}$/.test(String(c.code ?? ''));
const CPAP = 'urn:x-health-portal:measure|cpap-night';
const GE = 'http://terminology.hl7.org/CodeSystem/v2-0074|GE';
const GX = 'urn:x-health-portal:genomics';
const ORDER_URL = 'urn:x-health-portal:display-order';
const DEVICE_TAGS = 'urn:x-health-portal:source|apple-health,urn:x-health-portal:source|sleephq';
const FERGUSON_ID = 'urn:x-ferguson:patient';

/**
 * What goes in, following how clinical systems prune a patient summary (HL7 IPS design conventions; issue #14):
 * by status first, then rolling time windows for results and other episodic records, then leaving out routine
 * and short-lived entries. Anything left out by these rules is listed on the page, where the person can tick it
 * back in, and anything put in can be unticked. site.json's "summary" object can change any of these numbers.
 */
export const RULES = {
  resultsMonths: 12,          // the latest result of each test, if it is this recent
  reportsMonths: 12,          // imaging and other written reports
  vitalsMonths: 12,           // the latest vital sign of each kind
  stoppedMedicineMonths: 6,   // medicines stopped this recently still go in: they can still interact
  routineProcedureMonths: 12, // routine procedures (a blood test, a dressing) older than this are left out
  shortIllnessDays: 90,       // a past problem that lasted no longer than this ...
  pastIllnessYears: 5,        // ... and ended longer ago than this is left out
};
/** Older results and reports than the windows above are read too, so they can be offered on the page. */
const LOOKBACK_MONTHS = 24;
export function rulesFrom(site) {
  const out = { ...RULES };
  for (const [k, v] of Object.entries(site ?? {})) if (k in RULES && Number.isFinite(Number(v)) && Number(v) >= 0) out[k] = Number(v);
  return out;
}

// Procedures that are routine: left out once they are older than routineProcedureMonths. Matched on the words the record and
// its codes use, so no list of codes has to be kept right.
const ROUTINE_WORDS = /\b(blood (test|collection|draw)|venepuncture|venipuncture|phlebotomy|urine (test|sample)|dressing|wound care|vaccination|immuni[sz]ation|consultation|check[- ]?up|follow[- ]?up|ecg|electrocardiogram|swab)\b/i;
const isRoutine = (p) => [p.code?.text, ...(p.code?.coding ?? []).map((c) => c.display)].some((t) => t && ROUTINE_WORDS.test(t));
const isFlu = (i) => /influenza|\bflu\b/i.test(textOf(i.vaccineCode)) || (i.vaccineCode?.coding ?? []).some((c) => /influenza/i.test(c.display ?? ''));

// Vital signs that belong in the summary, by LOINC code, in the order shown
const VITALS = [
  ['85354-9', 'Blood pressure'], ['8867-4', 'Heart rate'], ['9279-1', 'Breathing rate'], ['59408-5', 'Oxygen saturation'], ['2708-6', 'Oxygen saturation'],
  ['8310-5', 'Body temperature'], ['8302-2', 'Height'], ['29463-7', 'Weight'], ['39156-5', 'Body mass index'], ['8280-0', 'Waist circumference'],
];

// Section codes and titles from the AU PS Composition profile; the displays are LOINC's own
export const SECTIONS = {
  problems: ['11450-4', 'Problem list - Reported', 'Problems'],
  allergies: ['48765-2', 'Allergies and adverse reactions Document', 'Allergies and intolerances'],
  medications: ['10160-0', 'History of Medication use Narrative', 'Medicines'],
  immunizations: ['11369-6', 'History of Immunization note', 'Immunisations'],
  results: ['30954-2', 'Relevant diagnostic tests/laboratory data note', 'Results'],
  procedures: ['47519-4', 'History of Procedures Document', 'Procedures'],
  devices: ['46264-8', 'History of medical device use', 'Medical devices'],
  vitals: ['8716-3', 'Vital signs note', 'Vital signs'],
  plans: ['18776-5', 'Plan of care note', 'Plan of care'],
  past: ['11348-0', 'History of Past illness note', 'Past problems'],
};
const REQUIRED = ['problems', 'allergies', 'medications'];

// ---------- small readers ----------
const has = (codings, system, code) => (codings ?? []).some((c) => c.system === system && c.code === code);
const codeOf = (cc) => cc?.coding?.[0]?.code;
export const textOf = (cc) => cc?.text?.trim() || cc?.coding?.find((c) => c.display)?.display || cc?.coding?.[0]?.code || '';
const isDraft = (r) => !!r.meta?.tag?.some((t) => t.code === 'needs-review');
const verifiedWrong = (r) => ['entered-in-error', 'refuted'].includes(codeOf(r.verificationStatus));
const clinical = (r) => codeOf(r.clinicalStatus);
const STATUS = { active: 'Active', recurrence: 'Recurrence', relapse: 'Relapse', inactive: 'Inactive', remission: 'In remission', resolved: 'Resolved' };
const statusText = (r) => STATUS[clinical(r)] ?? clinical(r) ?? 'Not recorded';
const obsDate = (o) => o.effectiveDateTime ?? o.effectivePeriod?.start ?? o.effectiveInstant ?? o.issued ?? '';
const reportDate = (r) => r.effectiveDateTime ?? r.effectivePeriod?.start ?? r.issued ?? '';
const byDateDesc = (get) => (a, b) => String(get(b)).localeCompare(String(get(a)));
const orderOf = (s) => s.extension?.find((e) => e.url === ORDER_URL)?.valueInteger || 9999;
const medName = (s) => s.medicationCodeableConcept?.text || s.medicationReference?.display || textOf(s.medicationCodeableConcept) || 'Unnamed medicine';
const refText = (refs) => (refs ?? []).map((r) => r.display).filter(Boolean).join(', ');
const notes = (r) => (r.note ?? []).map((n) => n.text).filter(Boolean).join(' ');
const isDevice = (o) => !!o.meta?.tag?.some((t) => t.system === 'urn:x-health-portal:source');
const isGenomic = (o) => (o.category ?? []).some((c) => has(c.coding, 'http://terminology.hl7.org/CodeSystem/v2-0074', 'GE'));
// A genomic result's parts, found by Ferguson's own component codes (urn:x-health-portal:genomics)
const gxPart = (o, code) => o.component?.find((c) => has(c.code?.coding, GX, code));
/** What a gene result means (its phenotype), and what a prescribing-guidance result asks the prescriber to do. Older records kept both in interpretation. */
export const phenotypeOf = (o) => textOf(gxPart(o, 'phenotype')?.valueCodeableConcept) || (o.interpretation ?? []).map(textOf).join(', ');
export const actionOf = (o) => textOf(gxPart(o, 'action')?.valueCodeableConcept) || (o.interpretation ?? []).map(textOf).join(', ');
const resultOk = (o) => ['final', 'amended', 'corrected'].includes(o.status) && !isDraft(o);
function monthsBefore(now, months) {
  const d = new Date(now);
  d.setUTCMonth(d.getUTCMonth() - months);
  return d.toISOString().slice(0, 10);
}

/** 12 Apr 1968, Apr 1968 or 1968, as the date has it. */
export function fmtDate(d) {
  if (!d) return '';
  const [y, m, day] = String(d).slice(0, 10).split('-');
  if (!m) return y;
  const mon = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'][Number(m) - 1];
  return day ? `${Number(day)} ${mon} ${y}` : `${mon} ${y}`;
}
const num = (v) => (typeof v === 'number' ? String(v) : '');
const qty = (q) => (q && q.value != null ? `${num(q.value)}${q.unit ? ` ${q.unit}` : ''}` : '');
export function valueOf(o) {
  if (o.valueQuantity) return `${o.valueQuantity.comparator ?? ''}${qty(o.valueQuantity)}`;
  if (o.valueString != null) return o.valueString;
  if (o.valueCodeableConcept) return textOf(o.valueCodeableConcept);
  if (o.valueBoolean != null) return o.valueBoolean ? 'Yes' : 'No';
  if (o.valueInteger != null) return String(o.valueInteger);
  const sys = o.component?.find((c) => has(c.code?.coding, LOINC, '8480-6'))?.valueQuantity;
  const dia = o.component?.find((c) => has(c.code?.coding, LOINC, '8462-4'))?.valueQuantity;
  if (sys && dia) return `${num(sys.value)}/${num(dia.value)} ${sys.unit ?? 'mmHg'}`;
  if (o.dataAbsentReason) return `Not available (${textOf(o.dataAbsentReason)})`;
  return '';
}
function rangeOf(o) {
  const r = o.referenceRange?.[0];
  if (!r) return '';
  if (r.text) return r.text;
  const lo = r.low?.value, hi = r.high?.value, unit = r.low?.unit ?? r.high?.unit ?? '';
  if (lo != null && hi != null) return `${lo} to ${hi}${unit ? ` ${unit}` : ''}`;
  if (lo != null) return `${lo} or more${unit ? ` ${unit}` : ''}`;
  if (hi != null) return `${hi} or less${unit ? ` ${unit}` : ''}`;
  return '';
}
function flagOf(o) {
  const i = o.interpretation?.[0];
  const code = codeOf(i);
  const words = { H: 'High', HH: 'Very high', L: 'Low', LL: 'Very low', A: 'Abnormal', AA: 'Very abnormal', N: '' };
  if (code && code in words) return words[code];
  if (i?.text) return i.text;
  const v = o.valueQuantity?.value, r = o.referenceRange?.[0];
  if (typeof v !== 'number' || !r) return '';
  if (r.low?.value != null && v < r.low.value) return 'Low';
  if (r.high?.value != null && v > r.high.value) return 'High';
  return '';
}
const testKey = (o) => o.code?.coding?.find((c) => c.system === LOINC)?.code ?? textOf(o.code).toLowerCase();

// ---------- gathering ----------

const refOf = (r) => `${r.resourceType}/${r.id}`;
const daysBetween = (a, b) => (Date.parse(b) - Date.parse(a)) / 86400000;
const fullDate = (d) => typeof d === 'string' && /^\d{4}-\d{2}-\d{2}/.test(d);
const medEnd = (s) => s.effectivePeriod?.end ?? (['completed', 'stopped'].includes(s.status) ? s.effectiveDateTime : undefined);
const procDate = (p) => p.performedDateTime ?? p.performedPeriod?.start ?? '';
/** What the page calls an entry on the list of what goes in. */
function labelOf(r) {
  if (r.resourceType === 'MedicationStatement') return medName(r);
  if (r.resourceType === 'DeviceUseStatement') return r.device?.display || 'Device';
  if (r.resourceType === 'CarePlan') return r.title || r.description || 'Care plan';
  return textOf(r.code ?? r.vaccineCode) || r.resourceType;
}
function whenOf(r) {
  switch (r.resourceType) {
    case 'Condition': return [r.onsetDateTime ?? r.onsetPeriod?.start, r.abatementDateTime ?? r.abatementPeriod?.end].filter(Boolean).map(fmtDate).join(' to ');
    case 'MedicationStatement': return medEnd(r) ? `stopped ${fmtDate(medEnd(r))}` : (r.effectivePeriod?.start || r.effectiveDateTime ? `since ${fmtDate(r.effectivePeriod?.start ?? r.effectiveDateTime)}` : '');
    case 'Observation': return fmtDate(obsDate(r));
    case 'DiagnosticReport': return fmtDate(reportDate(r));
    case 'Immunization': return fmtDate(r.occurrenceDateTime) || r.occurrenceString || '';
    case 'Procedure': return fmtDate(procDate(r)) || r.performedString || '';
    case 'AllergyIntolerance': return fmtDate(r.recordedDate ?? r.onsetDateTime);
    case 'DeviceUseStatement': return fmtDate(r.timingPeriod?.start ?? r.timingDateTime ?? r.recordedOn);
    default: return '';
  }
}

/**
 * Read the record and pick each section's entries.
 * @param {{ search: (type: string, params?: Record<string,string>) => Promise<any[]>, read: (type: string, id: string) => Promise<any|null> }} fhir
 * @param {{ now?: number, cpapDevice?: string, rules?: Partial<typeof RULES>, choices?: { include?: string[], exclude?: string[] } }} [opts]
 *   choices: the person's own picks, by "Type/id": include puts in an entry the rules left out, exclude takes out one they put in
 */
export async function gather(fhir, { now = Date.now(), cpapDevice, rules: given, choices = {} } = {}) {
  const rules = { ...RULES, ...given };
  const resultsFrom = monthsBefore(now, rules.resultsMonths), reportsFrom = monthsBefore(now, rules.reportsMonths), vitalsFrom = monthsBefore(now, rules.vitalsMonths);
  const lookFrom = monthsBefore(now, Math.max(LOOKBACK_MONTHS, rules.resultsMonths, rules.reportsMonths));
  const stoppedFrom = monthsBefore(now, rules.stoppedMedicineMonths), routineFrom = monthsBefore(now, rules.routineProcedureMonths);
  const pastFrom = monthsBefore(now, rules.pastIllnessYears * 12);
  const [patients, conditions, allergies, statements, immunizations, procedures, plans, labs, genomic, reports, vitals, deviceUses, cpapFirst, cpapLast] = await Promise.all([
    fhir.search('Patient', { _count: '1' }),
    fhir.search('Condition'),
    fhir.search('AllergyIntolerance'),
    fhir.search('MedicationStatement'),
    fhir.search('Immunization'),
    fhir.search('Procedure'),
    fhir.search('CarePlan'),
    fhir.search('Observation', { category: 'laboratory', 'category:not': GE, '_tag:not': DEVICE_TAGS, date: `ge${lookFrom}` }),
    fhir.search('Observation', { category: GE }),
    fhir.search('DiagnosticReport', { date: `ge${lookFrom}` }),
    fhir.search('Observation', { category: 'vital-signs', date: `ge${vitalsFrom}` }),
    fhir.search('DeviceUseStatement'),
    fhir.search('Observation', { code: CPAP, _sort: 'date', _count: '1' }),
    fhir.search('Observation', { code: CPAP, _sort: '-date', _count: '1' }),
  ]);
  const patient = patients[0];
  if (!patient) throw new Error('There is no patient record yet, so there is nothing to summarise.');
  const left = { drafts: 0, noStatus: 0 };
  const keep = (r) => { if (isDraft(r)) { left.drafts++; return false; } return true; };
  // Each section's candidates, as [resource, why left out]; why is empty for an entry the rules put in
  const cand = {};

  const liveConditions = conditions.filter((c) => !verifiedWrong(c) && keep(c));
  cand.problems = liveConditions.filter((c) => ['active', 'recurrence', 'relapse', undefined].includes(clinical(c)))
    .sort(byDateDesc((c) => c.onsetDateTime ?? c.onsetPeriod?.start ?? c.recordedDate ?? '')).map((c) => [c, '']);
  // Past problems: a short illness that ended long ago (a broken wrist, a chest infection) is history that no longer helps
  cand.past = liveConditions.filter((c) => ['inactive', 'remission', 'resolved'].includes(clinical(c)))
    .sort(byDateDesc((c) => c.abatementDateTime ?? c.onsetDateTime ?? c.recordedDate ?? ''))
    .map((c) => {
      const from = c.onsetDateTime ?? c.onsetPeriod?.start, to = c.abatementDateTime ?? c.abatementPeriod?.end;
      const short = fullDate(from) && fullDate(to) && daysBetween(from, to) <= rules.shortIllnessDays && to.slice(0, 10) < pastFrom;
      return [c, short ? `A short illness that ended more than ${rules.pastIllnessYears} years ago` : ''];
    });
  cand.allergies = allergies.filter((a) => !verifiedWrong(a) && keep(a))
    .map((a) => [a, ['inactive', 'resolved'].includes(clinical(a)) ? 'No longer active' : '']);
  // Medicines: what is taken now, and what was stopped recently enough to still matter
  cand.medications = statements.filter((s) => !['entered-in-error', 'not-taken'].includes(s.status) && keep(s))
    .map((s) => {
      if (['active', 'on-hold', 'intended'].includes(s.status)) return [s, ''];
      const end = medEnd(s);
      if (['completed', 'stopped'].includes(s.status)) {
        if (!end) return [s, 'Stopped, with no date recorded'];
        return [s, end.slice(0, 10) >= stoppedFrom ? '' : `Stopped more than ${rules.stoppedMedicineMonths} months ago`];
      }
      return [s, 'Not known whether still taken'];
    })
    .sort(([a], [b]) => (medEnd(a) ? 1 : 0) - (medEnd(b) ? 1 : 0) || orderOf(a) - orderOf(b) || String(medEnd(b) ?? '').localeCompare(String(medEnd(a) ?? '')) || medName(a).localeCompare(medName(b)));
  // Immunisations: every dose once; for the yearly flu vaccine only the latest dose
  const doses = new Set();
  let flu = false;
  cand.immunizations = immunizations.filter((i) => i.status === 'completed' && keep(i)).sort(byDateDesc((i) => i.occurrenceDateTime ?? i.occurrenceString ?? ''))
    .map((i) => {
      const k = `${codeOf(i.vaccineCode) ?? textOf(i.vaccineCode).toLowerCase()}|${(i.occurrenceDateTime ?? i.occurrenceString ?? '').slice(0, 10)}`;
      if (doses.has(k)) return [i, 'The same dose is recorded twice'];
      doses.add(k);
      if (isFlu(i)) { if (flu) return [i, 'An earlier flu vaccine: only the latest is included']; flu = true; }
      return [i, ''];
    });
  cand.procedures = procedures.filter((p) => !['entered-in-error', 'not-done'].includes(p.status) && keep(p))
    .sort(byDateDesc((p) => procDate(p) || p.performedString || ''))
    .map((p) => [p, isRoutine(p) && !(procDate(p).slice(0, 10) >= routineFrom) ? `A routine procedure more than ${rules.routineProcedureMonths} months ago` : '']);
  cand.plans = plans.filter((p) => p.status === 'active' && keep(p)).map((p) => [p, '']);
  cand.devices = deviceUses.filter((d) => !['entered-in-error', 'not-done'].includes(d.status) && keep(d))
    .map((d) => [d, ['completed', 'stopped'].includes(d.status) ? 'No longer in use' : '']);

  // Results: the latest result of each test (older ones than the window are offered), then genomic results, then written reports
  const latest = new Map();
  for (const o of labs) {
    if (!resultOk(o)) { if (isDraft(o)) left.drafts++; continue; }
    if (!valueOf(o) && !o.component) continue;
    const k = testKey(o);
    if (!latest.has(k) || obsDate(o) > obsDate(latest.get(k))) latest.set(k, o);
  }
  const labAll = [...latest.values()].sort((a, b) => textOf(a.code).localeCompare(textOf(b.code)));
  const genesAll = genomic.filter((o) => resultOk(o) && has(o.code?.coding, GX, 'gene-result')).sort((a, b) => textOf(a.code).localeCompare(textOf(b.code)));
  const guidanceAll = genomic.filter((o) => resultOk(o) && has(o.code?.coding, GX, 'medicine-guidance'));
  const writtenAll = reports.filter((r) => ['final', 'amended', 'corrected'].includes(r.status) && !isDraft(r)
    && !(r.category ?? []).some((c) => (c.coding ?? []).some((x) => ['LAB', 'GE'].includes(x.code)))).sort(byDateDesc(reportDate));
  cand.results = [
    ...labAll.map((o) => [o, String(obsDate(o)).slice(0, 10) >= resultsFrom ? '' : `The latest result is more than ${rules.resultsMonths} months old`]),
    ...genesAll.map((o) => [o, '']), ...guidanceAll.map((o) => [o, '']),
    ...writtenAll.map((r) => [r, String(reportDate(r)).slice(0, 10) >= reportsFrom ? '' : `More than ${rules.reportsMonths} months old`]),
  ];

  // Vital signs: the latest of each kind, preferring one taken at a visit over a home device's
  const best = new Map();
  for (const o of vitals) {
    const v = VITALS.find(([code]) => has(o.code?.coding, LOINC, code));
    if (!v || !resultOk(o) || !valueOf(o)) continue;
    const cur = best.get(v[1]);
    const better = !cur || (isDevice(cur) && !isDevice(o)) || (isDevice(cur) === isDevice(o) && obsDate(o) > obsDate(cur));
    if (better) best.set(v[1], o);
  }
  cand.vitals = VITALS.map(([, name]) => name).filter((n, i, all) => all.indexOf(n) === i).map((n) => best.get(n)).filter(Boolean).map((o) => [o, '']);

  // CPAP: nightly machine data shows a device in use even when no one has recorded it as such; say so in the Medical devices section
  const made = [];
  if (!deviceUses.length && cpapFirst[0] && cpapLast[0]) {
    const last = cpapLast[0];
    // site.json words it for a sentence ("the ResMed AirSense 11"); a device name has no article, and "your CPAP machine" is the unset default
    const fromSite = /^your /i.test(cpapDevice ?? '') ? '' : String(cpapDevice ?? '').replace(/^(the|my)\s+/i, '').trim();
    const name = fromSite || last.device?.display || 'CPAP machine';
    const settings = last.component?.find((x) => has(x.code?.coding, 'urn:x-health-portal:measure', 'settings') || x.code?.text === 'Settings')?.valueString;
    const osa = cand.problems.map(([c]) => c).find((c) => has(c.code?.coding, SCT, '78275009'));
    const device = { resourceType: 'Device', id: 'ferguson-cpap', status: 'active', deviceName: [{ name, type: 'user-friendly-name' }],
      type: { coding: [{ system: SCT, code: '702172008', display: 'Home continuous positive airway pressure unit' }], text: 'CPAP machine' }, patient: { reference: `Patient/${patient.id}` } };
    cand.devices.push([{ resourceType: 'DeviceUseStatement', id: 'ferguson-cpap', status: 'active', subject: { reference: `Patient/${patient.id}` },
      timingPeriod: { start: obsDate(cpapFirst[0]) }, device: { reference: 'Device/ferguson-cpap', display: name },
      ...(osa ? { reasonReference: [{ reference: `Condition/${osa.id}`, display: textOf(osa.code) }] } : {}),
      note: [{ text: `Nights on record from ${fmtDate(obsDate(cpapFirst[0]))} to ${fmtDate(obsDate(last))}.${settings ? ` Latest settings: ${settings}.` : ''}` }] }, '']);
    made.push(device);
  }

  // The person's own picks win over the rules. The list of every candidate, in or out, is what the page shows.
  const include = new Set(choices.include ?? []), exclude = new Set(choices.exclude ?? []);
  const sections = {}, curation = [];
  for (const key of Object.keys(SECTIONS)) {
    sections[key] = [];
    const items = [];
    for (const [r, why] of cand[key] ?? []) {
      const ref = refOf(r);
      const yours = why ? include.has(ref) : exclude.has(ref);
      const included = why ? yours : !yours;
      if (included) sections[key].push(r);
      items.push({ ref, label: labelOf(r), when: whenOf(r), included, rule: why || null, yours });
    }
    if (items.length && key !== 'vitals') curation.push({ key, title: SECTIONS[key][2], items });
  }
  left.noStatus = sections.problems.filter((c) => !clinical(c)).length;
  const inResults = new Set(sections.results);
  const labLatest = labAll.filter((o) => inResults.has(o)), genes = genesAll.filter((o) => inResults.has(o));
  const guidance = guidanceAll.filter((o) => inResults.has(o)), written = writtenAll.filter((r) => inResults.has(r));
  if (!sections.devices.some((d) => d.id === 'ferguson-cpap')) made.length = 0;

  // Everything those entries point at that a reader needs: who, where, which medicine, which device
  const support = new Map(made.map((r) => [`${r.resourceType}/${r.id}`, r]));
  const wanted = new Set(['Practitioner', 'PractitionerRole', 'Organization', 'Medication', 'RelatedPerson', 'Device']);
  const inDoc = new Set([`Patient/${patient.id}`, ...Object.values(sections).flat().map((r) => `${r.resourceType}/${r.id}`)]);
  let queue = [patient, ...Object.values(sections).flat()];
  for (let depth = 0; depth < 3 && queue.length; depth++) {
    const refs = new Set();
    for (const r of queue) for (const ref of refsIn(r)) if (wanted.has(ref.split('/')[0]) && !inDoc.has(ref) && !support.has(ref)) refs.add(ref);
    const found = await Promise.all([...refs].map((ref) => fhir.read(...ref.split('/')).catch(() => null)));
    queue = found.filter(Boolean);
    for (const r of queue) support.set(`${r.resourceType}/${r.id}`, r);
  }
  return { patient, sections, support: [...support.values()], left, rules, curation, resultsFrom, reportsFrom, vitalsFrom, genes, guidance, labLatest, written };
}

/** Every "Type/id" reference inside a resource. */
function refsIn(r) {
  const out = [];
  const walk = (x) => {
    if (Array.isArray(x)) { x.forEach(walk); return; }
    if (!x || typeof x !== 'object') return;
    if (typeof x.reference === 'string') { const m = /([A-Za-z]+)\/([A-Za-z0-9.-]{1,64})(\/_history\/[^/]+)?$/.exec(x.reference); if (m) out.push(`${m[1]}/${m[2]}`); }
    for (const v of Object.values(x)) walk(v);
  };
  walk(r);
  return out;
}

// ---------- assembling ----------

const esc = (s) => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

/** A one-line narrative for an entry, so every resource can be read on its own (FHIR dom-6). Made from what the entry holds, nothing more. */
export function entryText(r) {
  const name = r.resourceType === 'MedicationStatement' ? medName(r)
    : ['Patient', 'Practitioner', 'RelatedPerson'].includes(r.resourceType) ? nameOf(r)
    : r.resourceType === 'Organization' ? r.name
    : r.resourceType === 'Device' ? r.deviceName?.[0]?.name
    : r.resourceType === 'DeviceUseStatement' ? r.device?.display
    : r.resourceType === 'CarePlan' ? (r.title || r.description)
    : textOf(r.code ?? r.vaccineCode);
  const when = r.resourceType === 'Patient' ? (r.birthDate && `born ${fmtDate(r.birthDate)}`)
    : fmtDate(r.onsetDateTime ?? r.onsetPeriod?.start ?? r.occurrenceDateTime ?? r.performedDateTime ?? r.performedPeriod?.start
      ?? r.effectivePeriod?.start ?? r.effectiveDateTime ?? r.issued ?? r.recordedDate ?? r.period?.start ?? r.timingPeriod?.start ?? r.timingDateTime);
  const detail = r.resourceType === 'Observation' ? valueOf(r)
    : r.resourceType === 'Condition' ? statusText(r)
    : r.resourceType === 'MedicationStatement' ? r.dosage?.[0]?.text
    : r.resourceType === 'DiagnosticReport' ? r.conclusion
    : r.resourceType === 'AllergyIntolerance' ? (r.reaction ?? []).flatMap((x) => (x.manifestation ?? []).map(textOf)).join(', ')
    : '';
  const line = [name || r.resourceType, detail, when].filter(Boolean).join('. ');
  return { status: 'generated', div: `<div xmlns="http://www.w3.org/1999/xhtml"><p>${esc(line)}</p></div>` };
}

/** One block of a section: an optional caption, then a table. */
function block(caption, columns, rows) { return { caption, columns, rows: rows.map((r) => r.map((c) => String(c ?? ''))) }; }

function xhtml(blocks, empty) {
  if (empty) return `<div xmlns="http://www.w3.org/1999/xhtml"><p>${esc(empty)}</p></div>`;
  const parts = blocks.map((b) => `${b.caption ? `<p><b>${esc(b.caption)}</b></p>` : ''}<table><thead><tr>${b.columns.map((c) => `<th>${esc(c)}</th>`).join('')}</tr></thead><tbody>${
    b.rows.map((r) => `<tr>${r.map((c) => `<td>${esc(c)}</td>`).join('')}</tr>`).join('')}</tbody></table>`);
  return `<div xmlns="http://www.w3.org/1999/xhtml">${parts.join('')}</div>`;
}

const IDS = {
  'http://ns.electronichealth.net.au/id/hi/ihi/1.0': 'IHI',
  'http://ns.electronichealth.net.au/id/medicare-number': 'Medicare number',
  'http://ns.electronichealth.net.au/id/dva': 'DVA number',
};
export const NATIONAL_IDS = Object.keys(IDS);
const idLabel = (i) => IDS[i.system] ?? (textOf(i.type) || 'Identifier');
const nameOf = (p) => p.name?.[0]?.text ?? [p.name?.[0]?.prefix?.join(' '), p.name?.[0]?.given?.join(' '), p.name?.[0]?.family].filter(Boolean).join(' ') ?? '';
const SEX = { male: 'Male', female: 'Female', other: 'Other', unknown: 'Not stated' };

/** The rows each section shows, in the narrative and the PDF alike. */
/** A vital sign's name: the record's own words when they say more than the general name ("Breathing rate during sleep, daily average"). */
export function vitalName(o) {
  const general = VITALS.find(([code]) => has(o.code?.coding, LOINC, code))?.[1];
  const own = o.code?.text?.trim();
  if (!general) return textOf(o.code);
  if (!own || own.toLowerCase() === general.toLowerCase()) return general;
  return own.toLowerCase().includes(general.toLowerCase()) ? own : `${own} (${general.toLowerCase()})`;
}

function sectionBlocks(key, list, g) {
  switch (key) {
    case 'problems': return [block('', ['Problem', 'Since', 'Status', 'Diagnosed by'], list.map((c) => [
      textOf(c.code), fmtDate(c.onsetDateTime ?? c.onsetPeriod?.start ?? c.onsetString ?? c.recordedDate), statusText(c), c.asserter?.display ?? c.recorder?.display ?? '']))];
    case 'past': return [block('', ['Problem', 'From', 'To', 'Status'], list.map((c) => [
      textOf(c.code), fmtDate(c.onsetDateTime ?? c.onsetPeriod?.start ?? c.onsetString), fmtDate(c.abatementDateTime ?? c.abatementPeriod?.end ?? c.abatementString), statusText(c)]))];
    case 'allergies': return [block('', ['Substance', 'Reaction', 'Type', 'Recorded'], list.map((a) => [
      textOf(a.code), (a.reaction ?? []).flatMap((x) => (x.manifestation ?? []).map(textOf)).join(', '), [a.type, a.criticality && `${a.criticality} criticality`].filter(Boolean).join(', '), fmtDate(a.recordedDate ?? a.onsetDateTime)]))];
    case 'medications': {
      const row = (s) => [medName(s), [s.dosage?.[0]?.text].filter((t) => t && t !== 'undefined').join(''), fmtDate(s.effectivePeriod?.start ?? (medEnd(s) ? '' : s.effectiveDateTime)),
        refText(s.reasonReference) || (s.reasonCode ?? []).map(textOf).join(', ')];
      const now = list.filter((s) => !medEnd(s)), stopped = list.filter((s) => medEnd(s));
      const out = [];
      if (now.length || !stopped.length) out.push(block('', ['Medicine', 'Dose', 'Since', 'For'], now.map(row)));
      if (stopped.length) out.push(block('Stopped recently', ['Medicine', 'Dose', 'Stopped', 'For'], stopped.map((s) => { const r = row(s); r[2] = fmtDate(medEnd(s)); return r; })));
      return out;
    }
    case 'immunizations': return [block('', ['Vaccine', 'Date'], list.map((i) => [textOf(i.vaccineCode), fmtDate(i.occurrenceDateTime) || i.occurrenceString || '']))];
    case 'procedures': return [block('', ['Procedure', 'Date', 'Notes'], list.map((p) => [
      textOf(p.code), fmtDate(p.performedDateTime ?? p.performedPeriod?.start) || p.performedString || '', notes(p)]))];
    case 'plans': return [block('', ['Plan', 'For', 'Period'], list.map((p) => [
      p.title || p.description || (p.category ?? []).map(textOf).join(', ') || 'Care plan', refText(p.addresses),
      [fmtDate(p.period?.start), fmtDate(p.period?.end)].filter(Boolean).join(' to ')]))];
    case 'vitals': return [block('', ['Measurement', 'Value', 'Date', 'Measured by'], list.map((o) => [
      vitalName(o), valueOf(o), fmtDate(obsDate(o)), o.device?.display ?? refText(o.performer)]))];
    case 'devices': return [block('', ['Device', 'Since', 'Settings and notes', 'For'], list.map((d) => [
      d.device?.display ?? '', fmtDate(d.timingPeriod?.start ?? d.timingDateTime ?? d.recordedOn), notes(d), refText(d.reasonReference)]))];
    case 'results': {
      const out = [];
      if (g.labLatest.length) out.push(block(g.labLatest.every((o) => String(obsDate(o)).slice(0, 10) >= g.resultsFrom) ? `Latest result of each test since ${fmtDate(g.resultsFrom)}` : 'Latest result of each test', ['Test', 'Result', 'Range', 'Flag', 'Date'],
        g.labLatest.map((o) => [textOf(o.code), valueOf(o), rangeOf(o), flagOf(o), fmtDate(obsDate(o))])));
      if (g.genes.length) out.push(block('Genomic results', ['Gene', 'Result', 'Meaning', 'Date'],
        g.genes.map((o) => [textOf(o.code), valueOf(o), phenotypeOf(o), fmtDate(obsDate(o))])));
      if (g.guidance.length) out.push(block('Prescribing guidance from genomic results', ['Medicine', 'Guidance', 'Action'],
        g.guidance.map((o) => [textOf(o.component?.find((c) => has(c.code?.coding, LOINC, '51963-7'))?.valueCodeableConcept) || textOf(o.code), valueOf(o), actionOf(o)])));
      if (g.written.length) out.push(block(g.written.every((r) => String(reportDate(r)).slice(0, 10) >= g.reportsFrom) ? `Imaging and other reports since ${fmtDate(g.reportsFrom)}` : 'Imaging and other reports', ['Report', 'Date', 'Conclusion'],
        g.written.map((r) => [textOf(r.code), fmtDate(reportDate(r)), r.conclusion ?? ''])));
      return out;
    }
    default: return [];
  }
}

const EMPTY = {
  problems: 'No problems are recorded.',
  allergies: 'No information about allergies or adverse reactions is recorded.',
  medications: 'No current medicines are recorded.',
};

/** A copy of a resource that is fit to go in the document. */
function clean(r, profile) {
  const walk = (x) => {
    if (Array.isArray(x)) return x.map(walk).filter((v) => v !== undefined);
    if (!x || typeof x !== 'object') return x;
    const out = {};
    for (const [k, v] of Object.entries(x)) {
      if ((k === 'extension' || k === 'modifierExtension') && Array.isArray(v)) {
        const kept = v.filter((e) => !String(e.url ?? '').startsWith('urn:x-')).map(walk);
        if (kept.length) out[k] = kept;
        continue;
      }
      if (k === 'identifier' && Array.isArray(v)) {
        const kept = v.filter((i) => !String(i.system ?? '').startsWith('urn:x-')).map(walk);
        if (kept.length) out[k] = kept;
        continue;
      }
      if (k === 'coding' && Array.isArray(v)) {
        // Ferguson's own codes mean nothing elsewhere; keep the words if they were the only thing saying what it is
        const kept = v.filter((c) => !String(c.system ?? '').startsWith('urn:x-')).map(walk).map((c) => (isAuCode(c) && !c.version ? { ...c, version: AU_SCT } : c));
        if (kept.length) out[k] = kept;
        else if (!x.text) out.text = v.find((c) => c.display)?.display ?? v[0]?.code;
        continue;
      }
      const w = walk(v);
      if (w !== undefined && !(Array.isArray(w) && w.length === 0)) out[k] = w;
    }
    return out;
  };
  const { meta: _m, text: _t, ...rest } = r;
  const c = walk(rest);
  if (c.resourceType === 'DiagnosticReport') delete c.presentedForm;
  // AU PS makes when a medicine was taken mandatory: with no date recorded, say it is unknown rather than leave it out
  if (c.resourceType === 'MedicationStatement' && !c.effectiveDateTime && !c.effectivePeriod) {
    c._effectiveDateTime = { extension: [{ url: 'http://hl7.org/fhir/StructureDefinition/data-absent-reason', valueCode: 'unknown' }] };
  }
  if (profile) c.meta = { profile: [profile] };
  return c;
}

/** Point references at entries in the document, or keep only their display text. */
function relink(r, fullUrlOf) {
  const walk = (x, key) => {
    if (Array.isArray(x)) return x.map((v) => walk(v, key)).filter((v) => v !== undefined);
    if (!x || typeof x !== 'object') return x;
    if (typeof x.reference === 'string' && key !== 'identifier') {
      const m = /([A-Za-z]+)\/([A-Za-z0-9.-]{1,64})(\/_history\/[^/]+)?$/.exec(x.reference);
      const target = m && fullUrlOf.get(`${m[1]}/${m[2]}`);
      const { reference: _r, ...rest } = x;
      if (target) return { ...rest, reference: target };
      return rest.display || rest.identifier ? rest : undefined;
    }
    const out = {};
    for (const [k, v] of Object.entries(x)) {
      const w = walk(v, k);
      if (w !== undefined && !(Array.isArray(w) && w.length === 0)) out[k] = w;
    }
    return out;
  };
  return walk(r, '');
}

/**
 * Who keeps the record, for Composition.custodian (AU PS: populate if known).
 * From site.json summary.custodian: a name, and an ABN or HPI-O where the organisation has one.
 * With none set, the record is the person's own, kept in this software, and the summary says so.
 */
export function custodianFrom(conf, patientName, software = 'Ferguson') {
  const name = typeof conf?.name === 'string' ? conf.name.trim().slice(0, 200) : '';
  const digits = (v) => String(v ?? '').replace(/\s/g, '');
  const identifier = [];
  if (name) {
    const hpio = digits(conf.hpio), abn = digits(conf.abn);
    if (/^800362\d{10}$/.test(hpio)) identifier.push({
      type: { coding: [{ system: 'http://terminology.hl7.org.au/CodeSystem/v2-0203', code: 'NOI', display: 'National Organisation Identifier' }], text: 'HPI-O' },
      system: 'http://ns.electronichealth.net.au/id/hi/hpio/1.0', value: hpio,
    });
    if (/^\d{11}$/.test(abn)) identifier.push({
      type: { coding: [{ system: 'http://terminology.hl7.org/CodeSystem/v2-0203', code: 'XX', display: 'Organization identifier' }], text: 'ABN' },
      system: 'http://hl7.org.au/id/abn', value: abn,
    });
  }
  return {
    resourceType: 'Organization', meta: { profile: [PROFILE.Organization] },
    ...(identifier.length ? { identifier } : {}),
    active: true,
    name: name || `Personal health record of ${patientName || 'the patient'}, kept by them in ${software}`,
  };
}

/**
 * Build the document Bundle and the view of it.
 * @param {Awaited<ReturnType<typeof gather>>} g
 * @param {{ now?: number, uuid: () => string, software?: string, timeZone?: string, custodian?: { name?: string, abn?: string, hpio?: string } }} opts
 */
export function assemble(g, { now = Date.now(), uuid, software = 'Ferguson', timeZone = 'Australia/Sydney', custodian }) {
  const when = new Date(now).toISOString().replace(/\.\d{3}Z$/, 'Z');
  // The day as the person sees it, not as the server's clock (UTC) has it
  let day;
  try { day = new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(now); }
  catch { day = when.slice(0, 10); }
  const ids = new Map(); // "Type/id" -> uuid
  const idFor = (ref) => { if (!ids.has(ref)) ids.set(ref, uuid()); return ids.get(ref); };
  const all = [g.patient, ...Object.values(g.sections).flat(), ...g.support];
  for (const r of all) idFor(`${r.resourceType}/${r.id}`);
  const deviceId = uuid(), compId = uuid(), custodianId = uuid();
  const fullUrlOf = new Map([...ids].map(([k, v]) => [k, `urn:uuid:${v}`]));

  const profileFor = (r) => {
    if (r.resourceType !== 'Observation') return PROFILE[r.resourceType];
    return g.sections.vitals.includes(r) ? VITALS_PROFILE : LAB_PROFILE;
  };
  const entryFor = (r) => {
    const id = ids.get(`${r.resourceType}/${r.id}`);
    const c = relink(clean(r, profileFor(r)), fullUrlOf);
    c.id = id;
    if (g.sections.vitals.includes(r)) {
      // Pulse oximetry (59408-5) is a kind of oxygen saturation (2708-6); the vital signs profile looks for the general code
      if (has(c.code?.coding, LOINC, '59408-5') && !has(c.code?.coding, LOINC, '2708-6')) {
        c.code.coding.unshift({ system: LOINC, code: '2708-6', display: 'Oxygen saturation in Arterial blood' });
      }
      // A home device's extra figures (lowest reading and the like) have no standard code: they stay in Ferguson, not the summary
      if (c.component) { c.component = c.component.filter((x) => x.code?.coding?.length); if (!c.component.length) delete c.component; }
      // A reading from the person's own watch, scale or monitor was measured by the person
      const self = fullUrlOf.get(`Patient/${g.patient.id}`);
      if (isDevice(r) && !c.performer?.length && self) c.performer = [{ reference: self, display: nameOf(g.patient) }];
    }
    if (isGenomic(r)) {
      // Interpretation takes coded values only; words alone (such as an old "Rapid Metabolizer") move to a note so nothing is lost
      const words = (c.interpretation ?? []).filter((i) => !i.coding?.length).map(textOf).filter(Boolean);
      if (words.length) {
        c.interpretation = c.interpretation.filter((i) => i.coding?.length);
        if (!c.interpretation.length) delete c.interpretation;
        c.note = [...(c.note ?? []), ...words.map((t) => ({ text: `Interpretation: ${t}` }))];
      }
    }
    c.text = entryText(c);
    return { fullUrl: `urn:uuid:${id}`, resource: c };
  };

  // The patient: keep their identifiers; with none, the record's own number so the summary still names them
  const pEntry = entryFor(g.patient);
  if (!pEntry.resource.identifier?.length) {
    pEntry.resource.identifier = [{
      type: { coding: [{ system: 'http://terminology.hl7.org/CodeSystem/v2-0203', code: 'MR', display: 'Medical record number' }], text: 'Ferguson record number' },
      system: FERGUSON_ID, value: g.patient.id,
    }];
  }
  const p = pEntry.resource;
  const patientRef = { reference: pEntry.fullUrl, display: nameOf(p) };

  // Sections, in the order the AU PS lists them
  const view = {
    title: '',
    generated: when,
    day,
    patient: {
      name: nameOf(p), born: fmtDate(p.birthDate), sex: SEX[p.gender] ?? '',
      ids: (p.identifier ?? []).map((i) => ({ label: idLabel(i), value: i.value ?? '' })),
      address: (p.address ?? []).map((a) => a.text ?? [...(a.line ?? []), a.city, a.state, a.postalCode].filter(Boolean).join(', '))[0] ?? '',
    },
    about: `Produced on ${fmtDate(day)} by ${nameOf(p) || 'the patient'} from their own health record, kept in ${software}. It has not been reviewed by a clinician.`,
    sections: [],
  };
  // David's wording: "Patient Summary for [patient name] as of [date generated]"
  view.title = `Patient Summary for ${view.patient.name || 'the patient'} as of ${fmtDate(day)}`;
  const sections = [];
  for (const [key, [code, display, title]] of Object.entries(SECTIONS)) {
    const list = g.sections[key];
    if (!list.length && !REQUIRED.includes(key)) continue;
    const blocks = list.length ? sectionBlocks(key, list, g) : [];
    const empty = list.length ? undefined : EMPTY[key];
    view.sections.push({ key, title, blocks, empty });
    sections.push({
      title, code: { coding: [{ system: LOINC, code, display }] },
      text: { status: 'generated', div: xhtml(blocks, empty) },
      ...(list.length
        ? { entry: list.map((r) => ({ reference: fullUrlOf.get(`${r.resourceType}/${r.id}`), display: textOf(r.code ?? r.vaccineCode) || r.device?.display || undefined })) }
        : { emptyReason: { coding: [{ system: 'http://terminology.hl7.org/CodeSystem/list-empty-reason', code: 'unavailable', display: 'Unavailable' }] } }),
    });
  }

  const device = { resourceType: 'Device', id: deviceId, deviceName: [{ name: software, type: 'user-friendly-name' }], type: { text: 'Personal health record software' } };
  device.text = entryText(device);
  const keeper = { ...custodianFrom(custodian, nameOf(p), software), id: custodianId };
  keeper.text = entryText(keeper);
  const composition = {
    resourceType: 'Composition', id: compId,
    meta: { profile: [`${PS}au-ps-composition`] },
    text: { status: 'generated', div: `<div xmlns="http://www.w3.org/1999/xhtml"><p><b>${esc(view.title)}</b></p><p>${esc([view.patient.name, view.patient.born && `Born ${view.patient.born}`, view.patient.sex && `Sex: ${view.patient.sex}`].filter(Boolean).join('. '))}.</p>${
      view.patient.ids.map((i) => `<p>${esc(i.label)}: ${esc(i.value)}</p>`).join('')}<p>${esc(view.about)}</p></div>` },
    identifier: { system: 'urn:ietf:rfc:3986', value: `urn:uuid:${compId}` },
    status: 'final',
    type: { coding: [{ system: LOINC, code: '60591-5', display: 'Patient summary Document' }] },
    subject: patientRef,
    date: when,
    author: [patientRef, { reference: `urn:uuid:${deviceId}`, display: software }],
    title: view.title,
    attester: [{ mode: 'personal', time: when, party: patientRef }],
    custodian: { reference: `urn:uuid:${custodianId}`, display: keeper.name },
    section: sections,
  };
  for (const s of composition.section) for (const e of s.entry ?? []) if (e.display === undefined) delete e.display;

  const entries = [
    { fullUrl: `urn:uuid:${compId}`, resource: composition },
    pEntry,
    ...[...new Set(Object.values(g.sections).flat())].map(entryFor),
    ...g.support.map(entryFor),
    { fullUrl: `urn:uuid:${deviceId}`, resource: device },
    { fullUrl: `urn:uuid:${custodianId}`, resource: keeper },
  ];
  const bundle = {
    resourceType: 'Bundle', id: uuid(),
    meta: { profile: [BUNDLE_PROFILE] },
    identifier: { system: 'urn:ietf:rfc:3986', value: `urn:uuid:${uuid()}` },
    type: 'document', timestamp: when, entry: entries,
  };
  // Where each entry came from in the record, so a problem found by the profile check can be traced back
  const sources = entries.map((e) => [...ids].find(([, v]) => `urn:uuid:${v}` === e.fullUrl)?.[0] ?? null);
  return { bundle, view, sources };
}

/** Things worth saying on the page about how the summary was made. Not part of the document. */
export function notesFor(g) {
  const out = [];
  const ids = (g.patient.identifier ?? []).filter((i) => NATIONAL_IDS.includes(i.system));
  if (!ids.length) out.push('Your record has no IHI, Medicare or DVA number, so the summary identifies you by your Ferguson record number. A clinical system will want one of the national numbers.');
  if (!g.sections.allergies.length) out.push('No allergies are recorded, so the Allergies section says there is no information. Once you add allergies, or record that you have none, the summary will show them.');
  if (g.left.noStatus) out.push(`${g.left.noStatus} condition${g.left.noStatus === 1 ? ' has' : 's have'} no status and ${g.left.noStatus === 1 ? 'is' : 'are'} listed under Problems. Set a status on Data to check.`);
  const items = (g.curation ?? []).flatMap((s) => s.items);
  const byRules = items.filter((i) => i.rule && !i.yours).length, yours = items.filter((i) => i.yours).length;
  if (byRules) out.push(`${byRules} older or routine ${byRules === 1 ? 'entry was' : 'entries were'} left out by the usual rules for a patient summary. Open "Choose what goes in" to see ${byRules === 1 ? 'it' : 'them'} and tick any you want.`);
  if (yours) out.push(`${yours} ${yours === 1 ? 'entry follows' : 'entries follow'} your own choice rather than the usual rules.`);
  if (g.left.drafts) out.push(`${g.left.drafts} record${g.left.drafts === 1 ? ' is' : 's are'} still marked "to check" and ${g.left.drafts === 1 ? 'was' : 'were'} left out.`);
  return out;
}

/** The file name for a download: "2026-12-10 Australian Patient Summary - Alex Example.pdf". */
export function fileName(view, ext) {
  return `${view.day} Australian Patient Summary - ${view.patient.name || 'patient'}.${ext}`.replace(/[\u0000-\u001f\/:*?"<>|\\]/g, ' ');
}

// Warnings that only say the FHIR server could not look a code up, because it has no copy of the code system or
// value set (LOINC, SNOMED CT-AU, AMT and the NCTS value sets are not loaded). They say nothing about the summary
// itself. The wordings are the ones HAPI FHIR 9 gave for the demo patient's summary; an error is never one of these.
const NOT_LOADED = [
  /^ValueSet '[^']+' not found\b/,
  /^CodeSystem is unknown and can't be validated\b/,
  /^A definition for CodeSystem '[^']+'(?: version '[^']+')? could not be found, so the code cannot be validated\b/,
  /^Unable to expand ValueSet\b.*\bCodeSystem '[^']+' is ignored\/not-present\b/,
];
export function terminologyNotLoaded(issue) {
  if (issue?.severity !== 'warning' && issue?.severity !== 'information') return false;
  const text = String(issue.text ?? '');
  return NOT_LOADED.some((re) => re.test(text));
}
