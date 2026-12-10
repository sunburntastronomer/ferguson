import { localOffset } from './site';
import { cached, read, save, searchAll } from './fhir';
import { AI_CLINICAL, AI_VERIFICATION, isWrong, sameSubstance, textOf } from './allergy';

/** What Claude read out of one shared document. Everything here is a starting value for the person to check. */
export interface ReadResult {
  name: string; known: boolean; printed: string; value: number | null; text: string; unit: string;
  low: number | null; high: number | null; range: string; flag: '' | 'H' | 'L' | 'A'; collected: string;
}
export interface DocRead {
  kind: string; title: string; date: string; reported: string; provider: string; clinician: string; requester: string; number: string; summary: string;
  report: { examination: string; text: string; conclusion: string } | null;
  results: ReadResult[]; earlier: boolean; unsure: string[];
  /** Absent on documents read before allergies were read too. */
  allergies?: ReadAllergy[]; noneKnown?: boolean;
}
export interface ReadAllergy {
  substance: string; type: '' | 'allergy' | 'intolerance'; category: '' | 'medication' | 'food' | 'environment' | 'biologic';
  reaction: string; severity: '' | 'mild' | 'moderate' | 'severe'; criticality: '' | 'low' | 'high'; date: string;
  status: 'active' | 'inactive' | 'resolved'; comment: string;
}

const DRAFT = { system: 'urn:x-health-portal:tag', code: 'needs-review', display: 'Read from a shared document; to be checked' };
const INTERP = 'http://terminology.hl7.org/CodeSystem/v3-ObservationInterpretation';
const FLAGS = { H: 'High', L: 'Low', A: 'Abnormal' } as const;
const isDate = (s: string) => /^\d{4}-\d{2}-\d{2}$/.test(s);

/** The provider as a link to an organisation already in the record when the name is exactly the same, otherwise just its name. */
async function providerRef(name: string): Promise<fhir4.Reference | undefined> {
  const n = name.trim();
  if (!n) return undefined;
  const orgs = await cached('org-names', () => searchAll<fhir4.Organization>('Organization', { _elements: 'name' }));
  const hit = orgs.find((o) => o.name?.trim().toLowerCase() === n.toLowerCase());
  return hit ? { reference: `Organization/${hit.id}`, display: hit.name } : { display: n };
}

/** One result: the record it already is (same test, same day), or a new one marked "to check". Returns its reference and whether it was new. */
export async function fileResult(r: ReadResult, doc: DocRead, o: { subject: string; date: string; source: string; inboxId: string }): Promise<{ ref: string; added: boolean }> {
  const date = isDate(r.collected) ? r.collected : o.date;
  const ident = `${doc.number || o.inboxId} ${date} ${r.printed || r.name}`.slice(0, 200);
  const mine = await searchAll<fhir4.Observation>('Observation', { identifier: `urn:x-health-portal:import|${ident}`, _elements: 'status' });
  if (mine[0]) return { ref: `Observation/${mine[0].id}`, added: false };
  // The same test already in the record, newest first: its coding is reused so the result joins the same chart
  const like = r.known
    ? (await searchAll<fhir4.Observation>('Observation', { category: 'laboratory', 'code:text': r.name, _sort: '-date', _elements: 'code,status,effectiveDateTime,valueQuantity,meta' }))
        .filter((x) => x.status !== 'entered-in-error' && x.code?.text?.trim().toLowerCase() === r.name.trim().toLowerCase())
    : [];
  const same = like.find((x) => x.effectiveDateTime?.slice(0, 10) === date);
  if (same) return { ref: `Observation/${same.id}`, added: false };
  const tpl = like[0];
  const tq = tpl?.valueQuantity;
  const qty = (value: number): fhir4.Quantity => ({ value, ...(r.unit ? { unit: r.unit } : {}), ...(tq?.unit === r.unit && tq?.system && tq.code ? { system: tq.system, code: tq.code } : {}) });
  const range: fhir4.ObservationReferenceRange = { ...(r.low != null ? { low: qty(r.low) } : {}), ...(r.high != null ? { high: qty(r.high) } : {}), ...(r.range ? { text: r.range } : {}) };
  const performer = await providerRef(doc.provider);
  const obs: fhir4.Observation = {
    resourceType: 'Observation',
    meta: { profile: ['http://hl7.org.au/fhir/core/StructureDefinition/au-core-diagnosticresult-path'], tag: [DRAFT] },
    identifier: [{ system: 'urn:x-health-portal:import', value: ident }],
    status: 'final',
    category: [{ coding: [{ system: 'http://terminology.hl7.org/CodeSystem/observation-category', code: 'laboratory' }] }],
    // A test not seen before gets its name only: codes are chosen by you on Data to check, never guessed here
    code: tpl?.code ?? { text: r.name },
    subject: { reference: o.subject },
    effectiveDateTime: date,
    ...(isDate(doc.reported) ? { issued: `${doc.reported}T00:00:00${localOffset()}` } : {}),
    ...(performer ? { performer: [performer] } : {}),
    ...(r.value != null ? { valueQuantity: qty(r.value) } : { valueString: r.text || '' }),
    ...(r.flag ? { interpretation: [{ coding: [{ system: INTERP, code: r.flag, display: FLAGS[r.flag] }] }] } : {}),
    ...(Object.keys(range).length ? { referenceRange: [range] } : {}),
    note: [{ text: `Read by Claude from "${o.source}"${doc.number ? ` (number ${doc.number})` : ''}${r.printed && r.printed !== r.name ? `, printed there as "${r.printed}"` : ''}${doc.requester ? `, requested by ${doc.requester}` : ''}.` }],
  };
  const saved = await save(obs, `Read by Claude from the shared document "${o.source}"`);
  return { ref: `Observation/${saved.id}`, added: true };
}

/** A written report (a scan, a tissue sample) as a new entry marked "to check". */
export async function fileReport(doc: DocRead, o: { subject: string; date: string; title: string; imaging: boolean; inboxId: string }): Promise<string> {
  const ident = doc.number || `inbox ${o.inboxId}`;
  const mine = await searchAll<fhir4.DiagnosticReport>('DiagnosticReport', { identifier: `urn:x-health-portal:accession|${ident}`, _elements: 'status' });
  if (mine[0]) return `DiagnosticReport/${mine[0].id}`;
  const org = await providerRef(doc.provider);
  const who = doc.clinician.trim() ? { display: doc.clinician.trim() } : undefined;
  const md = `# ${o.title}\n\n${doc.report!.text}${doc.report!.conclusion ? `\n\n## Conclusion\n\n${doc.report!.conclusion}` : ''}\n`;
  const rep: fhir4.DiagnosticReport = {
    resourceType: 'DiagnosticReport',
    meta: { profile: ['http://hl7.org.au/fhir/StructureDefinition/au-diagnosticreport'], tag: [DRAFT] },
    identifier: [{ system: 'urn:x-health-portal:accession', value: ident }],
    status: 'final',
    category: [{ coding: o.imaging
      ? [{ system: 'http://loinc.org', code: 'LP29684-5', display: 'Radiology' }, { system: 'http://terminology.hl7.org/CodeSystem/v2-0074', code: 'RAD', display: 'Radiology' }]
      : [{ system: 'http://terminology.hl7.org/CodeSystem/v2-0074', code: 'LAB', display: 'Laboratory' }] }],
    code: { text: o.title },
    subject: { reference: o.subject },
    effectiveDateTime: o.date,
    ...(isDate(doc.reported) ? { issued: `${doc.reported}T00:00:00${localOffset()}` } : {}),
    ...(who || org ? { performer: [who, org].filter((x): x is fhir4.Reference => !!x) } : {}),
    ...(who ? { resultsInterpreter: [who] } : {}),
    ...(doc.report!.conclusion ? { conclusion: doc.report!.conclusion } : {}),
    presentedForm: [{ contentType: 'text/markdown; charset=utf-8', data: utf8b64(md), title: `${o.date} ${o.title}`, creation: o.date }],
  };
  const saved = await save(rep, 'Read by Claude from a shared document; no matching record existed');
  return `DiagnosticReport/${saved.id}`;
}

/** A report already in the record gains what it lacks (its conclusion, its wording). Nothing already there is changed. */
export async function fillReport(ref: string, doc: DocRead, title: string): Promise<boolean> {
  const [type, id] = ref.split('/');
  if (type !== 'DiagnosticReport' || !doc.report) return false;
  const rep = await read<fhir4.DiagnosticReport>('DiagnosticReport', id);
  const add: Partial<fhir4.DiagnosticReport> = {};
  if (!rep.conclusion?.trim() && doc.report.conclusion) add.conclusion = doc.report.conclusion;
  if (!rep.presentedForm?.length && doc.report.text) {
    const date = (rep.effectiveDateTime ?? '').slice(0, 10);
    add.presentedForm = [{ contentType: 'text/markdown; charset=utf-8', data: utf8b64(`# ${title}\n\n${doc.report.text}\n`), title: `${date} ${title}`.trim(), ...(date ? { creation: date } : {}) }];
  }
  if (!Object.keys(add).length) return false;
  await save({ ...rep, ...add }, 'Added what was missing, read by Claude from the shared document');
  return true;
}

/** The allergy already in the record for the same substance, if any (one ruled out counts too, so it is not added again). */
export async function findAllergy(substance: string): Promise<fhir4.AllergyIntolerance | undefined> {
  const all = await cached('allergies-for-import', () => searchAll<fhir4.AllergyIntolerance>('AllergyIntolerance'));
  return all.find((x) => !isWrong(x) && [textOf(x.code), ...(x.code?.coding ?? []).map((c) => c.display ?? '')].some((n) => sameSubstance(n, substance)));
}

/** One allergy or intolerance: the one already in the record for the same substance, or a new one marked "to check". */
export async function fileAllergy(a: ReadAllergy, doc: DocRead, o: { subject: string; source: string; inboxId: string }): Promise<{ ref: string; added: boolean }> {
  const ident = `${doc.number || o.inboxId} allergy ${a.substance}`.slice(0, 200);
  const mine = await searchAll<fhir4.AllergyIntolerance>('AllergyIntolerance', { identifier: `urn:x-health-portal:import|${ident}`, _elements: 'id' });
  if (mine[0]) return { ref: `AllergyIntolerance/${mine[0].id}`, added: false };
  const have = await findAllergy(a.substance);
  if (have) return { ref: `AllergyIntolerance/${have.id}`, added: false };
  const who = doc.clinician.trim() ? { display: doc.clinician.trim() } : undefined;
  const onset = /^\d{4}(-\d{2}(-\d{2})?)?$/.test(a.date) ? a.date : '';
  const r: fhir4.AllergyIntolerance = {
    resourceType: 'AllergyIntolerance',
    meta: { profile: ['http://hl7.org.au/fhir/core/StructureDefinition/au-core-allergyintolerance'], tag: [DRAFT] },
    identifier: [{ system: 'urn:x-health-portal:import', value: ident }],
    clinicalStatus: { coding: [{ system: AI_CLINICAL, code: a.status || 'active' }] },
    // Read from a document, so not confirmed until you say so
    verificationStatus: { coding: [{ system: AI_VERIFICATION, code: 'unconfirmed' }] },
    ...(a.type ? { type: a.type } : {}),
    ...(a.category ? { category: [a.category] } : {}),
    ...(a.criticality ? { criticality: a.criticality } : {}),
    // A name only: a code is chosen by you on Data to check, never guessed here
    code: { text: a.substance.trim() },
    patient: { reference: o.subject },
    // AU Core takes a date here, not words: an onset written in words ("as a child") goes in the note
    ...(onset ? { onsetDateTime: onset } : {}),
    ...(isDate(doc.date) ? { recordedDate: doc.date } : {}),
    ...(who ? { asserter: who } : {}),
    ...(a.reaction.trim() ? { reaction: [{ manifestation: a.reaction.split(/[,;]/).map((t) => t.trim()).filter(Boolean).map((text) => ({ text })), ...(a.severity ? { severity: a.severity } : {}) }] } : {}),
    note: [{ text: `Read by Claude from "${o.source}"${doc.number ? ` (number ${doc.number})` : ''}.${!onset && a.date.trim() ? ` First happened: ${a.date.trim()}.` : ''}${a.comment.trim() ? ` The document says: ${a.comment.trim()}` : ''}` }],
    text: { status: 'generated', div: `<div xmlns="http://www.w3.org/1999/xhtml">${esc(`${a.substance.trim()}${a.type === 'intolerance' ? ' (intolerance)' : ''}${a.reaction.trim() ? `: ${a.reaction.trim()}` : ''}`)}</div>` },
  };
  const saved = await save(r, `Read by Claude from the shared document "${o.source}"`);
  return { ref: `AllergyIntolerance/${saved.id}`, added: true };
}

const esc = (t: string) => t.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

function utf8b64(s: string): string {
  const bytes = new TextEncoder().encode(s);
  let bin = '';
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(bin);
}
