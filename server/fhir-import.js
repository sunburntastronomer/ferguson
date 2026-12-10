// Importing FHIR files (issue #1): a Bundle of any type, a single resource, or NDJSON (one resource per line, as bulk
// exports write them). The file is read, compared with the record, and shown as a plan; only the records the person
// ticks are added, in one transaction, so a file goes in whole or not at all.
//
// Rules:
// - The record holds one person. Every Patient in the file stands for that person: no Patient is added, and every
//   reference to a Patient points at the record's own. A file with two different people is refused.
// - Something already in the record is not added twice. Conditions, allergies, medicines and devices match on what
//   they are (a condition belongs to the clinician who first diagnosed it, so a later mention is not a new one);
//   results, visits, scripts and the like match on what they are and the day; people and places on their name.
// - Added records carry the "to check" tag unless the person says the source is checked, and a tag naming the import.
// - References between records in the file are kept; one to a record left out points at the matching record already
//   held, or is dropped (its display text stays).
import { ALLOWED_TYPES } from './guard.js';

export const IMPORT_TAG = 'urn:x-health-portal:import';
export const SOURCE = { system: 'urn:x-health-portal:source', code: 'fhir-file', display: 'Imported from a FHIR file' };
export const REVIEW = { system: 'urn:x-health-portal:tag', code: 'needs-review', display: 'Imported from a FHIR file; to be checked' };
// Profiles the FHIR server knows (AU Base, AU Core, AU PS, IPS). Others are dropped so they are not refused as unknown.
const KNOWN_PROFILE = /^https?:\/\/hl7\.org(\.au\/fhir\/|\/fhir\/uv\/ips\/|\/fhir\/StructureDefinition\/)/;

const SKIP_WHY = {
  Composition: 'The cover sheet of a summary or document. Its entries are imported; the sheet itself is not kept.',
  Provenance: 'History from the sending system. A new Provenance record says when and why this file was imported.',
  Bundle: 'A Bundle inside the file. Import it as a file of its own.',
  OperationOutcome: 'A message from the sending system, not part of a record.',
};

export class ImportError extends Error {
  constructor(message, status = 400) { super(message); this.status = status; }
}

/** Read the text of an uploaded file into resources. */
export function parseFile(text) {
  const t = String(text ?? '').replace(/^﻿/, '').trim();
  if (!t) throw new ImportError('The file is empty.');
  let items = [];
  let kind;
  if (t.startsWith('{') && !/}\s*\r?\n\s*{/.test(t)) {
    let j;
    try { j = JSON.parse(t); } catch (e) { throw new ImportError(`This is not a FHIR file in JSON: ${e.message}`); }
    if (!j || typeof j.resourceType !== 'string') throw new ImportError('This JSON is not a FHIR resource: it has no resourceType.');
    if (j.resourceType === 'Bundle') {
      kind = `${j.type ?? 'unknown'} Bundle`;
      for (const [i, e] of (j.entry ?? []).entries()) {
        if (!e?.resource) { if (e?.request?.method === 'DELETE') items.push({ at: i, skip: 'An instruction to delete a record. Imports never delete.' }); continue; }
        if (j.type === 'searchset' && e.search?.mode === 'outcome') continue;
        items.push({ at: i, resource: e.resource, fullUrl: e.fullUrl });
      }
    } else {
      kind = 'single resource';
      items = [{ at: 0, resource: j }];
    }
  } else {
    kind = 'NDJSON';
    const lines = t.split(/\r?\n/);
    lines.forEach((line, i) => {
      if (!line.trim()) return;
      try {
        const r = JSON.parse(line);
        if (!r?.resourceType) throw new Error('no resourceType');
        items.push({ at: i, resource: r });
      } catch (e) { throw new ImportError(`Line ${i + 1} is not a FHIR resource in JSON (${e.message}).`); }
    });
  }
  if (!items.length) throw new ImportError('There are no records in this file.');
  return { kind, items };
}

// ---- what a record is, for matching ----
const lc = (s) => String(s ?? '').trim().toLowerCase().replace(/\s+/g, ' ');
const day = (s) => (typeof s === 'string' ? s.slice(0, 10) : '');
export function dateOf(r) {
  return day(r.effectiveDateTime ?? r.effectiveInstant ?? r.effectivePeriod?.start ?? r.onsetDateTime ?? r.onsetPeriod?.start
    ?? r.performedDateTime ?? r.performedPeriod?.start ?? r.occurrenceDateTime ?? r.occurrencePeriod?.start ?? r.authoredOn
    ?? r.whenHandedOver ?? r.dateAsserted ?? r.recordedDate ?? r.period?.start ?? r.date ?? r.issued ?? '');
}
function conceptOf(r, find) {
  const med = (x) => x.medicationCodeableConcept ?? (x.medicationReference ? (find(x.medicationReference.reference)?.code ?? { text: x.medicationReference.display }) : undefined);
  switch (r.resourceType) {
    case 'Immunization': return r.vaccineCode;
    case 'MedicationStatement': case 'MedicationRequest': case 'MedicationDispense': return med(r);
    case 'Encounter': return r.type?.[0] ?? (r.class ? { coding: [r.class] } : undefined);
    case 'DocumentReference': return r.type ?? (r.description ? { text: r.description } : undefined);
    case 'FamilyMemberHistory': return { coding: [...(r.relationship?.coding ?? []), ...(r.condition ?? []).flatMap((c) => c.code?.coding ?? [])], text: [r.relationship?.text, ...(r.condition ?? []).map((c) => c.code?.text)].filter(Boolean).join(' ') };
    case 'CarePlan': return r.title ? { text: r.title } : r.category?.[0];
    case 'Device': return { coding: r.type?.coding, text: r.deviceName?.[0]?.name ?? r.type?.text };
    case 'Practitioner': case 'Patient': return { text: personName(r) };
    case 'Organization': return { text: r.name };
    default: return r.code;
  }
}
function keysOf(c) {
  const out = new Set();
  for (const x of c?.coding ?? []) if (x?.code) out.add(`${x.system ?? ''}|${x.code}`);
  const text = c?.text ?? c?.coding?.find((x) => x?.display)?.display;
  if (text) out.add(`text:${lc(text)}`);
  return out;
}
// The ways a result's value can be written: a coded answer may come as its code, its display or its text
function valuesOf(x) {
  if (x.valueQuantity?.value != null) return [`q:${Number(x.valueQuantity.value)}`];
  if (x.valueCodeableConcept) return [...keysOf(x.valueCodeableConcept)];
  const v = x.valueString ?? x.valueInteger ?? x.valueBoolean ?? x.valueDateTime;
  return v == null ? [] : [`text:${lc(v)}`];
}
/** Two results with values differ only when the values share no way of being written. */
function sameValue(a, b) {
  const va = valuesOf(a), vb = valuesOf(b);
  return !va.length || !vb.length || va.some((v) => vb.includes(v));
}
export function personName(r) {
  const n = r.name?.[0];
  return (n?.text ?? [n?.prefix?.join(' '), n?.given?.join(' '), n?.family].filter(Boolean).join(' ')) || '';
}
const bareName = (s) => lc(s).replace(/^(dr|doctor|prof|professor|mr|mrs|ms|miss)\.?\s+/, '').replace(/[.,]/g, '');
// Conditions, allergies, medicines taken and devices are one record each, whatever the date
const DATELESS = new Set(['Condition', 'AllergyIntolerance', 'MedicationStatement', 'Medication', 'Device', 'FamilyMemberHistory', 'Practitioner', 'Organization']);

function sameRecord(a, b, findA, findB) {
  if (a.resourceType !== b.resourceType) return false;
  const ids = new Set((a.identifier ?? []).filter((i) => i?.value).map((i) => `${i.system ?? ''}|${i.value}`));
  if ((b.identifier ?? []).some((i) => i?.value && ids.has(`${i.system ?? ''}|${i.value}`))) return true;
  if (a.resourceType === 'Practitioner' || a.resourceType === 'Organization') {
    const x = bareName(a.resourceType === 'Organization' ? a.name : personName(a));
    return !!x && x === bareName(b.resourceType === 'Organization' ? b.name : personName(b));
  }
  const ka = keysOf(conceptOf(a, findA));
  if (!ka.size || ![...keysOf(conceptOf(b, findB))].some((k) => ka.has(k))) return false;
  if (DATELESS.has(a.resourceType)) return true;
  if (dateOf(a) !== dateOf(b)) return false;
  if (a.resourceType === 'Observation' && !sameValue(a, b)) return false;
  return true;
}

// Records filed under everything that could make them match, so each comparison looks at a handful, not thousands
function matchKeys(r, find) {
  const out = (r.identifier ?? []).filter((i) => i?.value).map((i) => `id:${i.system ?? ''}|${i.value}`);
  if (r.resourceType === 'Practitioner' || r.resourceType === 'Organization') out.push(`name:${bareName(r.resourceType === 'Organization' ? r.name : personName(r))}`);
  else for (const k of keysOf(conceptOf(r, find))) out.push(k);
  return out.map((k) => `${r.resourceType} ${k}`);
}
function index() {
  const by = new Map();
  return {
    add(r, find) { for (const k of matchKeys(r, find)) by.set(k, [...(by.get(k) ?? []), r]); },
    candidates(r, find) { return [...new Set(matchKeys(r, find).flatMap((k) => by.get(k) ?? []))]; },
  };
}

/** A line for the person to read: what the record is, its value, and its date. */
export function labelOf(r, find = () => undefined) {
  const c = conceptOf(r, find);
  const name = c?.text ?? c?.coding?.find((x) => x?.display)?.display ?? c?.coding?.[0]?.code ?? r.title ?? r.type?.text ?? r.resourceType;
  const q = r.valueQuantity ? `${r.valueQuantity.value}${r.valueQuantity.unit ? ` ${r.valueQuantity.unit}` : ''}` : r.valueString ?? r.valueCodeableConcept?.text ?? r.valueCodeableConcept?.coding?.[0]?.display;
  return [name, q].filter(Boolean).join(': ');
}

// ---- references ----
const refKeys = (fullUrl, r) => {
  const out = [];
  if (fullUrl) out.push(fullUrl);
  if (r?.id) { out.push(`${r.resourceType}/${r.id}`); if (fullUrl && !fullUrl.startsWith('urn:')) out.push(fullUrl.replace(/\/_history\/.*$/, '')); }
  return out;
};
const tail = (ref) => /([A-Z][A-Za-z]+\/[A-Za-z0-9\-.]{1,64})(\/_history\/[^/]+)?$/.exec(ref ?? '')?.[1];
function walk(node, fn) {
  if (Array.isArray(node)) { node.forEach((x) => walk(x, fn)); return; }
  if (!node || typeof node !== 'object') return;
  if (typeof node.reference === 'string') fn(node);
  for (const [k, v] of Object.entries(node)) if (k !== 'contained' && v && typeof v === 'object') walk(v, fn);
}

/**
 * Compare the file with the record.
 * @param parsed what parseFile returned
 * @param existing record resources by type (only the types in the file are needed)
 * @param me the record's own Patient
 */
export function plan(parsed, existing, me) {
  const items = parsed.items.map((x, n) => ({ n, at: x.at, resource: x.resource, fullUrl: x.fullUrl, skip: x.skip }));
  const byKey = new Map();
  for (const it of items) if (it.resource) for (const k of refKeys(it.fullUrl, it.resource)) byKey.set(k, it);
  const inFile = (ref) => (ref ? byKey.get(ref) ?? byKey.get(tail(ref)) : undefined);
  const findInFile = (ref) => inFile(ref)?.resource;
  const held = new Map();
  for (const list of Object.values(existing)) for (const r of list) held.set(`${r.resourceType}/${r.id}`, r);
  const findHeld = (ref) => held.get(tail(ref) ?? '');

  // Who the file is about
  const patients = items.filter((i) => i.resource?.resourceType === 'Patient');
  const people = new Map();
  for (const p of patients) people.set(`${bareName(personName(p.resource))}|${p.resource.birthDate ?? ''}`, p.resource);
  if (people.size > 1) throw new ImportError(`This file holds records for ${people.size} different people (${[...people.values()].map((p) => personName(p) || 'no name').join(', ')}). Ferguson keeps one person's record, so it can't be imported.`);
  const filePerson = patients[0]?.resource;
  const person = { recordName: me ? personName(me) : '', recordBirthDate: me?.birthDate ?? '', fileName: filePerson ? personName(filePerson) : '', fileBirthDate: filePerson?.birthDate ?? '' };
  if (!filePerson) person.match = 'not-named';
  else {
    const fam = (p) => lc(p.name?.[0]?.family ?? personName(p).split(' ').pop());
    const sameBirth = !filePerson.birthDate || !me?.birthDate || filePerson.birthDate === me.birthDate;
    person.match = sameBirth && (!fam(filePerson) || fam(filePerson) === fam(me ?? {})) ? 'same' : 'different';
  }

  const heldIndex = index();
  for (const list of Object.values(existing)) for (const r of list) heldIndex.add(r, findHeld);
  const fileIndex = index();
  const adds = new Map();
  // The software that wrote a document is named as its author: it is not one of the person's devices
  const authors = new Set(items.filter((i) => i.resource?.resourceType === 'Composition').flatMap((i) => (i.resource.author ?? []).map((a) => inFile(a.reference))).filter(Boolean));
  for (const it of items) {
    if (it.skip) { it.action = 'skip'; it.why = it.skip; continue; }
    if (authors.has(it) && it.resource.resourceType === 'Device') { it.action = 'skip'; it.type = 'Device'; it.date = ''; it.label = labelOf(it.resource, findInFile); it.why = 'The software that wrote this document, not a device of yours.'; continue; }
    const r = it.resource;
    it.type = r.resourceType;
    it.date = dateOf(r);
    if (r.resourceType === 'Patient') { it.action = 'you'; it.label = personName(r) || 'Patient'; it.why = 'Stands for the person this record is about. Nothing is added; links to it point at your record.'; continue; }
    it.label = labelOf(r, findInFile);
    if (!ALLOWED_TYPES.has(r.resourceType) || SKIP_WHY[r.resourceType]) { it.action = 'skip'; it.why = SKIP_WHY[r.resourceType] ?? `Ferguson doesn't keep ${r.resourceType} records.`; continue; }
    if (r.status === 'entered-in-error' || r.verificationStatus?.coding?.some((c) => c.code === 'entered-in-error')) { it.action = 'skip'; it.why = 'Marked as entered in error by the sending system.'; continue; }
    const match = heldIndex.candidates(r, findInFile).find((x) => x.status !== 'entered-in-error' && sameRecord(r, x, findInFile, findHeld));
    if (match) {
      it.action = 'duplicate';
      it.match = { ref: `${match.resourceType}/${match.id}`, label: labelOf(match, findHeld), date: dateOf(match) };
      it.why = 'Already in your record.';
    } else {
      // The same thing twice in one file: the first one stands for both
      const twin = fileIndex.candidates(r, findInFile).map((x) => adds.get(x)).find((o) => o && sameRecord(r, o.resource, findInFile, findInFile));
      if (twin) { it.action = 'duplicate'; it.twin = twin.n; it.why = `The same as line ${twin.n + 1} of this list.`; }
      else { it.action = 'add'; adds.set(r, it); fileIndex.add(r, findInFile); }
    }
  }
  const counts = {};
  for (const it of items) counts[it.action] = (counts[it.action] ?? 0) + 1;
  return { kind: parsed.kind, person, counts, items };
}

/** Strip the plan down to what the page shows. */
export function planView(p) {
  return {
    kind: p.kind, person: p.person, counts: p.counts,
    items: p.items.map(({ n, type, date, label, action, why, match, twin }) => ({ n, type, date, label, action, why, match, twin })),
  };
}

/**
 * Build the transaction that adds the chosen records.
 * @param p what plan returned
 * @param include numbers (n) of the records to add: those planned as add or duplicate
 * @param o.me reference to the record's Patient, o.importId, o.checked (skip the "to check" tag), o.uuid
 */
export function transaction(p, include, o) {
  const chosen = new Set(include.map(Number));
  const adding = p.items.filter((it) => chosen.has(it.n) && (it.action === 'add' || it.action === 'duplicate'));
  if (!adding.length) throw new ImportError('Nothing was chosen to add.');
  const newRef = new Map(adding.map((it) => [it, `urn:uuid:${o.uuid()}`]));
  const byKey = new Map();
  for (const it of p.items) if (it.resource) for (const k of refKeys(it.fullUrl, it.resource)) byKey.set(k, it);
  const target = (ref) => {
    const it = byKey.get(ref) ?? byKey.get(tail(ref));
    // A link to a person not in the file can only mean the one person the record is about
    if (!it) return tail(ref)?.startsWith('Patient/') ? o.me : null;
    if (it.resource.resourceType === 'Patient') return o.me;
    if (newRef.has(it)) return newRef.get(it);
    if (it.match) return it.match.ref;
    if (it.twin != null) { const tw = p.items[it.twin]; return newRef.get(tw) ?? tw.match?.ref ?? null; }
    return null;
  };
  const dropped = [];
  const entry = adding.map((it) => {
    const r = structuredClone(it.resource);
    delete r.id;
    const profiles = (r.meta?.profile ?? []).filter((u) => KNOWN_PROFILE.test(u));
    // Tags from the file are kept (a file from another Ferguson keeps where its readings came from), apart from our own
    // "to check" and import tags, which this import sets afresh
    const kept = (r.meta?.tag ?? []).filter((t) => t?.code && t.system !== IMPORT_TAG && t.code !== REVIEW.code);
    r.meta = {
      ...(profiles.length ? { profile: profiles } : {}),
      tag: [...kept, ...(kept.some((t) => t.system === SOURCE.system) ? [] : [SOURCE]), { system: IMPORT_TAG, code: o.importId, display: 'Import of a FHIR file' }, ...(o.checked ? [] : [REVIEW])],
    };
    walk(r, (node) => {
      const ref = node.reference;
      if (ref.startsWith('#')) return;
      const to = target(ref);
      if (to) { node.reference = to; return; }
      delete node.reference;
      dropped.push(`${it.type}: ${ref}`);
    });
    // A medicine named only through a record that is not there keeps its name as text
    if (r.medicationReference && !r.medicationReference.reference) {
      r.medicationCodeableConcept = { text: r.medicationReference.display ?? it.label };
      delete r.medicationReference;
    }
    // A reference left with nothing in it is removed
    stripEmpty(r);
    return { fullUrl: newRef.get(it), resource: r, request: { method: 'POST', url: r.resourceType } };
  });
  return { bundle: { resourceType: 'Bundle', type: 'transaction', entry }, adding, dropped };
}

function stripEmpty(node) {
  if (Array.isArray(node)) {
    for (let i = node.length - 1; i >= 0; i--) { stripEmpty(node[i]); if (isEmpty(node[i])) node.splice(i, 1); }
  } else if (node && typeof node === 'object') {
    for (const [k, v] of Object.entries(node)) { stripEmpty(v); if (isEmpty(v)) delete node[k]; }
  }
}
const isEmpty = (v) => v == null || (Array.isArray(v) && v.length === 0) || (typeof v === 'object' && !Array.isArray(v) && Object.keys(v).length === 0);

/** The days of the results in the file, for comparing with device readings on those days only. */
export function resultDays(parsed) {
  return [...new Set(parsed.items.filter((i) => i.resource?.resourceType === 'Observation').map((i) => dateOf(i.resource)).filter(Boolean))].sort();
}

/** The types whose records must be read from the server to compare with the file. */
export function typesToCompare(parsed) {
  const types = new Set();
  for (const it of parsed.items) {
    const t = it.resource?.resourceType;
    if (t && ALLOWED_TYPES.has(t) && !SKIP_WHY[t] && t !== 'Patient') types.add(t);
    if (['MedicationStatement', 'MedicationRequest', 'MedicationDispense'].includes(t)) types.add('Medication');
  }
  return [...types];
}
