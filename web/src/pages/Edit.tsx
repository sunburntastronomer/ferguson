import { Fragment, useEffect, useMemo, useState } from 'react';
import { DEVICE_KINDS } from './Devices';
import { cached, clearCache, history, read, reportQuality, save, searchAll, validate, type Issue } from '../fhir';
import { fmtDate, isDraft, NEEDS_REVIEW, testKeyOf } from '../data';
import { useLoad } from '../useLoad';
import { href } from '../router';
import { Files } from '../Files';
import { CodeFinder, systemName, type Picked } from '../Terminology';
import type { Kind } from '../Terminology';
import { AI_CLINICAL, AI_VERIFICATION, CATEGORIES, CLINICAL as AI_STATUS, CRITICALITY, SCT, SEVERITY, TYPES as AI_TYPES, VERIFICATION as AI_VER } from '../allergy';

// Records are edited as plain JSON; the server's validator is the judge of what is allowed.
type R = any;

interface Field {
  key: string;
  label: string;
  kind: 'text' | 'date' | 'select' | 'area';
  path: string;                 // where validator messages for this field point
  options?: [string, string][];
  help?: string;
  wide?: boolean;
  hidden?: boolean;             // only used to describe changes in the history
  get: (r: R) => string;
  set?: (r: R, v: string) => void;
  /** A code box: what the Look up button searches, and the concept whose coding gets the picked code's name */
  lookup?: { kinds: Kind[]; system: string; concept: (r: R) => R };
}

/** The code system's coding in a concept, replaced by `code` (or removed when empty), keeping any other codings. */
function setCoding(cc: R, system: string, code: string) {
  const rest = (cc.coding ?? []).filter((c: R) => c.system !== system);
  const old = (cc.coding ?? []).find((c: R) => c.system === system && c.code === code);
  cc.coding = code ? [old ?? { system, code }, ...rest] : rest;
}

const DATE_RE = /^\d{4}(-\d{2}(-\d{2}(T.+)?)?)?$/;
const LOINC = 'http://loinc.org';
const LOINC_RE = /^\d{1,7}-\d$/;
const SCTID_RE = /^\d{6,18}$/;
const CLINICAL = 'http://terminology.hl7.org/CodeSystem/condition-clinical';
const VERIFICATION = 'http://terminology.hl7.org/CodeSystem/condition-ver-status';
const AU = 'http://hl7.org.au/fhir/core/StructureDefinition/';

const TYPE_LABEL: Record<string, string> = {
  Observation: 'result', MedicationStatement: 'medicine', Condition: 'condition', Immunization: 'immunisation', Encounter: 'visit', DiagnosticReport: 'report',
  AllergyIntolerance: 'allergy or intolerance',
};

function setOrDelete(obj: R, key: string, v: unknown) {
  if (v === undefined || v === '' || v === null) delete obj[key]; else obj[key] = v;
}

/** Value box: a number, a number with < or >, or words. */
function valueField(key: string, label: string, path: string, host: (r: R) => R): Field {
  return {
    key, label, kind: 'text', path,
    help: 'A number, a number with < or > in front, or words such as "Not detected"',
    get: (r) => {
      const h = host(r);
      const q = h?.valueQuantity;
      return q ? `${q.comparator ?? ''}${q.value ?? ''}` : h?.valueString ?? h?.valueCodeableConcept?.text ?? '';
    },
    set: (r, v) => {
      const h = host(r);
      const m = v.trim().match(/^([<>]=?)?\s*(-?\d+(?:\.\d+)?)$/);
      if (m) {
        h.valueQuantity = { ...(h.valueQuantity ?? {}), value: Number(m[2]) };
        setOrDelete(h.valueQuantity, 'comparator', m[1]);
        delete h.valueString; delete h.valueCodeableConcept;
      } else if (v.trim() === '') {
        delete h.valueQuantity; delete h.valueString; delete h.valueCodeableConcept;
      } else {
        delete h.valueQuantity; delete h.valueCodeableConcept;
        h.valueString = v.trim();
      }
    },
  };
}

function rangeBound(which: 'low' | 'high', label: string): Field {
  return {
    key: `ref-${which}`, label, kind: 'text', path: 'Observation.referenceRange',
    get: (r) => `${r.referenceRange?.[0]?.[which]?.value ?? ''}`,
    set: (r, v) => {
      const rr = (r.referenceRange ??= [{}])[0];
      const n = v.trim() === '' ? undefined : Number(v);
      if (n === undefined) delete rr[which];
      else {
        const q = r.valueQuantity ?? {};
        rr[which] = { ...(rr[which] ?? { unit: q.unit, system: q.system, code: q.code }), value: n };
      }
      // Keep a plain "low–high" label in step with the numbers
      if (!rr.text || /^\s*[\d.]+\s*[–-]\s*[\d.]+\s*$/.test(rr.text)) {
        if (rr.low?.value != null && rr.high?.value != null) rr.text = `${rr.low.value}–${rr.high.value}`; else delete rr.text;
      }
    },
  };
}

function withCurrent(options: [string, string][], current: string): [string, string][] {
  return options.some(([v]) => v === current) ? options : [...options, [current, current]];
}

TYPE_LABEL.Device = 'device';

export function fieldsFor(r: R): Field[] {
  const T = r.resourceType as string;
  const note: Field = {
    key: 'add-note', label: 'Add a note', kind: 'area', path: `${T}.note`, wide: true,
    get: () => '',
    set: (x, v) => { if (v.trim()) (x.note ??= []).push({ time: new Date().toISOString(), text: v.trim() }); },
  };
  const notes: Field = { key: 'notes', label: 'Notes', kind: 'text', path: `${T}.note`, hidden: true, get: (x) => (x.note ?? []).map((n: R) => n.text).join(' | ') };

  if (T === 'Observation') {
    const lc = r.code?.coding?.find((c: R) => c.system === LOINC);
    const loinc = lc?.code, loincName = lc?.display;
    const fs: Field[] = [
      { key: 'name', label: 'Test', kind: 'text', path: 'Observation.code',
        get: (x) => x.code?.text ?? x.code?.coding?.[0]?.display ?? '', set: (x, v) => { (x.code ??= {}).text = v.trim(); } },
      { key: 'loinc', label: 'LOINC code', kind: 'text', path: 'Observation.code.coding',
        lookup: { kinds: ['loinc-lab', 'loinc'], system: LOINC, concept: (x) => (x.code ??= {}) },
        help: `${loincName ? `${loincName}. ` : loinc ? '' : 'No LOINC code on this result. '}Changing it here changes this one result only; results are charted together by this code. Leave empty for none.`,
        get: (x) => x.code?.coding?.find((c: R) => c.system === LOINC)?.code ?? '',
        set: (x, v) => {
          const rest = (x.code?.coding ?? []).filter((c: R) => c.system !== LOINC);
          (x.code ??= {}).coding = v.trim() ? [{ system: LOINC, code: v.trim() }, ...rest] : rest;
        } },
      { key: 'date', label: 'Date collected', kind: 'date', path: 'Observation.effective',
        get: (x) => x.effectiveDateTime ?? x.effectivePeriod?.start ?? '',
        set: (x, v) => { if (x.effectivePeriod) x.effectivePeriod.start = v.trim(); else setOrDelete(x, 'effectiveDateTime', v.trim()); } },
    ];
    if (r.component?.length && !r.valueQuantity && !isGenomic(r)) {
      r.component.forEach((c: R, i: number) => {
        fs.push(valueField(`value-${i}`, `${c.code?.text ?? c.code?.coding?.[0]?.display ?? 'Value'}${c.valueQuantity?.unit ? ` (${c.valueQuantity.unit})` : ''}`,
          `Observation.component[${i}]`, (x) => x.component?.[i]));
      });
    } else {
      fs.push(valueField('value', 'Value', 'Observation.value', (x) => x));
      fs.push({
        key: 'unit', label: 'Unit', kind: 'text', path: 'Observation.value',
        get: (x) => x.valueQuantity?.unit ?? '',
        set: (x, v) => {
          const q = x.valueQuantity; if (!q) return;
          const old = q.unit; const u = v.trim();
          if (!u) { delete q.unit; delete q.code; delete q.system; return; }
          q.unit = u;
          if (q.system && (q.code === old || !q.code)) q.code = u; else if (q.code !== u) { delete q.code; delete q.system; }
        },
      });
      fs.push(rangeBound('low', 'Lab range from'), rangeBound('high', 'Lab range to'));
      const rt = r.referenceRange?.[0]?.text;
      if (rt && !/^\s*[\d.]+\s*[–-]\s*[\d.]+\s*$/.test(rt)) {
        fs.push({ key: 'ref-text', label: 'Lab range as written', kind: 'text', path: 'Observation.referenceRange',
          get: (x) => x.referenceRange?.[0]?.text ?? '', set: (x, v) => { if (x.referenceRange?.[0]) setOrDelete(x.referenceRange[0], 'text', v.trim()); } });
      }
    }
    fs.push({ key: 'status', label: 'Status', kind: 'select', path: 'Observation.status',
      options: withCurrent([['final', 'Final'], ['corrected', 'Corrected'], ['amended', 'Amended'], ['preliminary', 'Preliminary']], r.status ?? 'final'),
      help: 'Use Corrected when you fix a value that was recorded wrongly',
      get: (x) => x.status ?? '', set: (x, v) => { x.status = v; } });
    return [...fs, note, notes];
  }

  if (T === 'DiagnosticReport') {
    const lc = r.code?.coding?.find((c: R) => c.system === LOINC);
    return [
      { key: 'name', label: 'Report', kind: 'text', path: 'DiagnosticReport.code', wide: true,
        get: (x) => x.code?.text ?? x.code?.coding?.[0]?.display ?? '', set: (x, v) => { (x.code ??= {}).text = v.trim(); } },
      { key: 'loinc', label: 'LOINC code', kind: 'text', path: 'DiagnosticReport.code.coding',
        lookup: { kinds: ['loinc', 'loinc-lab'], system: LOINC, concept: (x) => (x.code ??= {}) },
        help: `${lc?.display ? `${lc.display}. ` : lc ? '' : 'No LOINC code on this report. '}Leave empty for none.`,
        get: (x) => x.code?.coding?.find((c: R) => c.system === LOINC)?.code ?? '',
        set: (x, v) => {
          const rest = (x.code?.coding ?? []).filter((c: R) => c.system !== LOINC);
          (x.code ??= {}).coding = v.trim() ? [{ system: LOINC, code: v.trim() }, ...rest] : rest;
        } },
      { key: 'date', label: 'Date', kind: 'date', path: 'DiagnosticReport.effective',
        get: (x) => x.effectiveDateTime ?? x.effectivePeriod?.start ?? '',
        set: (x, v) => { if (x.effectivePeriod) x.effectivePeriod.start = v.trim(); else setOrDelete(x, 'effectiveDateTime', v.trim()); } },
      { key: 'conclusion', label: 'Summary', kind: 'area', path: 'DiagnosticReport.conclusion', wide: true,
        get: (x) => x.conclusion ?? '', set: (x, v) => setOrDelete(x, 'conclusion', v.trim()) },
    ];
  }

  if (T === 'MedicationStatement') {
    return [
      { key: 'name', label: 'Medicine', kind: 'text', path: 'MedicationStatement.medication',
        help: r.medicationReference ? 'Linked to a medicine record, so the name is fixed here' : 'Name and strength, such as Telmisartan 40 mg',
        get: (x) => x.medicationCodeableConcept?.text ?? x.medicationReference?.display ?? '',
        set: r.medicationReference ? undefined : (x, v) => { x.medicationCodeableConcept = { ...(x.medicationCodeableConcept ?? {}), text: v.trim() }; } },
      ...(r.medicationReference ? [] : [{ key: 'amt', label: 'AMT code', kind: 'text', path: 'MedicationStatement.medication',
        lookup: { kinds: ['medicine'], system: SCT, concept: (x: R) => (x.medicationCodeableConcept ??= {}) },
        help: `${r.medicationCodeableConcept?.coding?.find((c: R) => c.system === SCT)?.display ? `${r.medicationCodeableConcept.coding.find((c: R) => c.system === SCT).display}. ` : ''}Optional: the medicine's Australian Medicines Terminology code. Leave empty for none.`,
        get: (x: R) => x.medicationCodeableConcept?.coding?.find((c: R) => c.system === SCT)?.code ?? '',
        set: (x: R, v: string) => setCoding((x.medicationCodeableConcept ??= {}), SCT, v.trim()) } as Field]),
      { key: 'dose', label: 'Dose and timing', kind: 'text', path: 'MedicationStatement.dosage', wide: true,
        get: (x) => x.dosage?.[0]?.text ?? '',
        set: (x, v) => { if (v.trim()) { (x.dosage ??= [{}])[0].text = v.trim(); } else if (x.dosage?.[0]) { delete x.dosage[0].text; } } },
      { key: 'status', label: 'Status', kind: 'select', path: 'MedicationStatement.status',
        options: withCurrent([['active', 'Taking now'], ['intended', 'Planned'], ['on-hold', 'On hold'], ['completed', 'Finished the course'], ['stopped', 'Stopped'], ['not-taken', 'Not taken'], ['unknown', 'Unknown']], r.status ?? 'active'),
        get: (x) => x.status ?? '', set: (x, v) => { x.status = v; } },
      { key: 'start', label: 'Started', kind: 'date', path: 'MedicationStatement.effective',
        get: (x) => x.effectivePeriod?.start ?? x.effectiveDateTime ?? '',
        set: (x, v) => { delete x.effectiveDateTime; setOrDelete((x.effectivePeriod ??= {}), 'start', v.trim()); } },
      { key: 'end', label: 'Stopped on', kind: 'date', path: 'MedicationStatement.effective',
        get: (x) => x.effectivePeriod?.end ?? '',
        set: (x, v) => {
          if (x.effectiveDateTime && v.trim()) { x.effectivePeriod = { start: x.effectiveDateTime }; delete x.effectiveDateTime; }
          if (x.effectivePeriod || v.trim()) setOrDelete((x.effectivePeriod ??= {}), 'end', v.trim());
        } },
      note, notes,
    ];
  }

  if (T === 'Condition') {
    const fs: Field[] = [
      { key: 'name', label: 'Condition', kind: 'text', path: 'Condition.code', wide: true,
        get: (x) => x.code?.text ?? x.code?.coding?.[0]?.display ?? '', set: (x, v) => { (x.code ??= {}).text = v.trim(); } },
      { key: 'snomed', label: 'SNOMED CT code', kind: 'text', path: 'Condition.code.coding',
        lookup: { kinds: ['condition', 'procedure', 'snomed'], system: SCT, concept: (x) => (x.code ??= {}) },
        help: `${r.code?.coding?.find((c: R) => c.system === SCT)?.display ? `${r.code.coding.find((c: R) => c.system === SCT).display}. ` : ''}Optional: the condition's SNOMED CT-AU code, such as 195967001 for asthma. Leave empty for none.`,
        get: (x) => x.code?.coding?.find((c: R) => c.system === SCT)?.code ?? '',
        set: (x, v) => setCoding((x.code ??= {}), SCT, v.trim()) },
      { key: 'clinical', label: 'Status', kind: 'select', path: 'Condition.clinicalStatus',
        options: [['', 'Not recorded'], ['active', 'Current'], ['recurrence', 'Recurring'], ['relapse', 'Relapsed'], ['remission', 'In remission'], ['inactive', 'Inactive'], ['resolved', 'Resolved']],
        get: (x) => x.clinicalStatus?.coding?.[0]?.code ?? '',
        set: (x, v) => { if (v) x.clinicalStatus = { coding: [{ system: CLINICAL, code: v }] }; else delete x.clinicalStatus; } },
    ];
    if (r.onsetString || r.onsetAge || r.onsetPeriod || r.onsetRange) {
      fs.push({ key: 'onset', label: 'Since', kind: 'text', path: 'Condition.onset', help: 'Recorded in words or as an age; not editable here yet',
        get: (x) => x.onsetString ?? (x.onsetAge ? `age ${x.onsetAge.value}` : x.onsetPeriod?.start ?? '') });
    } else {
      fs.push({ key: 'onset', label: 'Since', kind: 'date', path: 'Condition.onset',
        get: (x) => x.onsetDateTime ?? '', set: (x, v) => setOrDelete(x, 'onsetDateTime', v.trim()) });
    }
    fs.push({ key: 'abated', label: 'Resolved on', kind: 'date', path: 'Condition.abatement',
      get: (x) => x.abatementDateTime ?? '', set: (x, v) => setOrDelete(x, 'abatementDateTime', v.trim()) });
    fs.push({ key: 'verification', label: 'Verification', kind: 'text', path: 'Condition.verificationStatus', hidden: true,
      get: (x) => x.verificationStatus?.coding?.[0]?.code ?? '' });
    return [...fs, note, notes];
  }

  if (T === 'AllergyIntolerance') {
    const sc = r.code?.coding?.find((c: R) => c.system === SCT);
    // The first reaction is edited here; any others are kept as they are
    const rx = (x: R) => ((x.reaction ??= [{}])[0]);
    const fs: Field[] = [
      { key: 'name', label: 'Substance or cause', kind: 'text', path: 'AllergyIntolerance.code', wide: true,
        help: 'What it is to, such as Penicillin, Peanuts, Lactose or Cat dander',
        get: (x) => x.code?.text ?? x.code?.coding?.[0]?.display ?? '', set: (x, v) => { (x.code ??= {}).text = v.trim(); } },
      { key: 'snomed', label: 'SNOMED CT code', kind: 'text', path: 'AllergyIntolerance.code.coding',
        lookup: { kinds: ['substance', 'medicine', 'snomed'], system: SCT, concept: (x) => (x.code ??= {}) },
        help: `${sc?.display ? `${sc.display}. ` : ''}Optional: the substance's code, such as 764146007 for penicillin. Leave empty for none.`,
        get: (x) => x.code?.coding?.find((c: R) => c.system === SCT)?.code ?? '',
        set: (x, v) => {
          const rest = (x.code?.coding ?? []).filter((c: R) => c.system !== SCT);
          (x.code ??= {}).coding = v.trim() ? [{ system: SCT, code: v.trim() }, ...rest] : rest;
        } },
      { key: 'type', label: 'Kind', kind: 'select', path: 'AllergyIntolerance.type', options: withCurrent(AI_TYPES, r.type ?? ''),
        help: 'An allergy involves the immune system; an intolerance does not (such as lactose intolerance or a side effect)',
        get: (x) => x.type ?? '', set: (x, v) => setOrDelete(x, 'type', v) },
      { key: 'category', label: 'Group', kind: 'select', path: 'AllergyIntolerance.category', options: withCurrent(CATEGORIES, r.category?.[0] ?? ''),
        get: (x) => x.category?.[0] ?? '', set: (x, v) => { if (v) x.category = [v]; else delete x.category; } },
      { key: 'criticality', label: 'Risk of a serious reaction', kind: 'select', path: 'AllergyIntolerance.criticality', options: withCurrent(CRITICALITY, r.criticality ?? ''),
        help: 'High risk means a future reaction could be life-threatening, such as anaphylaxis',
        get: (x) => x.criticality ?? '', set: (x, v) => setOrDelete(x, 'criticality', v) },
      { key: 'clinical', label: 'Status', kind: 'select', path: 'AllergyIntolerance.clinicalStatus', options: withCurrent(AI_STATUS, r.clinicalStatus?.coding?.[0]?.code ?? 'active'),
        get: (x) => x.clinicalStatus?.coding?.[0]?.code ?? '', set: (x, v) => { x.clinicalStatus = { coding: [{ system: AI_CLINICAL, code: v }] }; } },
      { key: 'verification', label: 'How sure', kind: 'select', path: 'AllergyIntolerance.verificationStatus', options: withCurrent(AI_VER, r.verificationStatus?.coding?.[0]?.code ?? ''),
        help: 'Ruled out keeps it on record as not an allergy, so it is not recorded again',
        get: (x) => x.verificationStatus?.coding?.[0]?.code ?? '',
        set: (x, v) => { if (v) x.verificationStatus = { coding: [{ system: AI_VERIFICATION, code: v }] }; else delete x.verificationStatus; } },
    ];
    if (r.onsetString || r.onsetAge || r.onsetPeriod || r.onsetRange) {
      fs.push({ key: 'onset', label: 'First happened', kind: 'text', path: 'AllergyIntolerance.onset', help: 'Recorded in words or as an age; not editable here yet',
        get: (x) => x.onsetString ?? (x.onsetAge ? `age ${x.onsetAge.value}` : x.onsetPeriod?.start ?? '') });
    } else {
      fs.push({ key: 'onset', label: 'First happened', kind: 'date', path: 'AllergyIntolerance.onset',
        get: (x) => x.onsetDateTime ?? '', set: (x, v) => setOrDelete(x, 'onsetDateTime', v.trim()) });
    }
    fs.push(
      { key: 'last', label: 'Last happened', kind: 'date', path: 'AllergyIntolerance.lastOccurrence',
        get: (x) => x.lastOccurrence ?? '', set: (x, v) => setOrDelete(x, 'lastOccurrence', v.trim()) },
      { key: 'reaction', label: 'Reaction', kind: 'text', path: 'AllergyIntolerance.reaction', wide: true,
        help: `What happened, such as Rash, Hives or Swelling of the lips. Separate several with commas.${(r.reaction?.length ?? 0) > 1 ? ` This record has ${r.reaction.length} reactions; only the first is changed here.` : ''}`,
        get: (x) => (x.reaction?.[0]?.manifestation ?? []).map((m: R) => m.text ?? m.coding?.[0]?.display ?? '').join(', '),
        set: (x, v) => {
          const old: R[] = x.reaction?.[0]?.manifestation ?? [];
          const names = v.split(',').map((t) => t.trim()).filter(Boolean);
          // A name already there keeps its code
          const list = names.map((n) => old.find((m: R) => (m.text ?? m.coding?.[0]?.display ?? '').toLowerCase() === n.toLowerCase()) ?? { text: n });
          if (list.length) rx(x).manifestation = list; else if (x.reaction?.[0]) delete x.reaction[0].manifestation;
        } },
      { key: 'severity', label: 'How bad the reaction was', kind: 'select', path: 'AllergyIntolerance.reaction', options: withCurrent(SEVERITY, r.reaction?.[0]?.severity ?? ''),
        get: (x) => x.reaction?.[0]?.severity ?? '', set: (x, v) => { if (v) rx(x).severity = v; else if (x.reaction?.[0]) delete x.reaction[0].severity; } },
      { key: 'reaction-when', label: 'Date of the reaction', kind: 'date', path: 'AllergyIntolerance.reaction',
        get: (x) => x.reaction?.[0]?.onset ?? '', set: (x, v) => { if (v.trim()) rx(x).onset = v.trim(); else if (x.reaction?.[0]) delete x.reaction[0].onset; } },
      { key: 'reaction-text', label: 'About the reaction', kind: 'area', path: 'AllergyIntolerance.reaction', wide: true,
        help: 'Optional: what was taken, how soon it started, what treated it',
        get: (x) => x.reaction?.[0]?.description ?? '', set: (x, v) => { if (v.trim()) rx(x).description = v.trim(); else if (x.reaction?.[0]) delete x.reaction[0].description; } },
    );
    return [...fs, note, notes];
  }

  if (T === 'Immunization') {
    return [
      { key: 'name', label: 'Vaccine', kind: 'text', path: 'Immunization.vaccineCode', wide: true,
        get: (x) => x.vaccineCode?.text ?? x.vaccineCode?.coding?.[0]?.display ?? '', set: (x, v) => { (x.vaccineCode ??= {}).text = v.trim(); } },
      { key: 'date', label: 'Date given', kind: 'date', path: 'Immunization.occurrence',
        get: (x) => x.occurrenceDateTime ?? '', set: (x, v) => setOrDelete(x, 'occurrenceDateTime', v.trim()) },
      { key: 'status', label: 'Status', kind: 'select', path: 'Immunization.status',
        options: withCurrent([['completed', 'Given'], ['not-done', 'Not given']], r.status ?? 'completed'),
        get: (x) => x.status ?? '', set: (x, v) => { x.status = v; } },
      note, notes,
    ];
  }

  if (T === 'Device') {
    const SCT = 'http://snomed.info/sct';
    const main = (x: R) => x.deviceName?.find((n: R) => n.type === 'user-friendly-name');
    return [
      { key: 'name', label: 'Name', kind: 'text', path: 'Device.deviceName', wide: true, help: 'What you call it, such as "ResMed AirSense 11" or "Apple Watch"',
        get: (x) => main(x)?.name ?? '',
        set: (x, v) => {
          const rest = (x.deviceName ?? []).filter((n: R) => n !== main(x));
          x.deviceName = v.trim() ? [{ name: v.trim(), type: 'user-friendly-name' }, ...rest] : rest;
        } },
      { key: 'kind', label: 'Kind', kind: 'select', path: 'Device.type', options: withCurrent([['', 'Not stated'], ...DEVICE_KINDS.map(([k]) => [k, k] as [string, string])], r.type?.text ?? ''),
        get: (x) => x.type?.text ?? '',
        set: (x, v) => {
          const k = DEVICE_KINDS.find(([l]) => l === v);
          if (!v) delete x.type; else x.type = { ...(k?.[1] ? { coding: [{ system: SCT, code: k[1], display: k[2] }] } : {}), text: v };
        } },
      { key: 'maker', label: 'Maker', kind: 'text', path: 'Device.manufacturer', get: (x) => x.manufacturer ?? '', set: (x, v) => setOrDelete(x, 'manufacturer', v.trim()) },
      { key: 'model', label: 'Model', kind: 'text', path: 'Device.modelNumber', get: (x) => x.modelNumber ?? '', set: (x, v) => setOrDelete(x, 'modelNumber', v.trim()) },
      { key: 'serial', label: 'Serial number', kind: 'text', path: 'Device.serialNumber', get: (x) => x.serialNumber ?? '', set: (x, v) => setOrDelete(x, 'serialNumber', v.trim()) },
      { key: 'status', label: 'Status', kind: 'select', path: 'Device.status', options: withCurrent([['active', 'In use'], ['inactive', 'No longer used']], r.status ?? 'active'),
        get: (x) => x.status ?? '', set: (x, v) => { x.status = v; } },
      { key: 'aliases', label: 'Its readings come in as', kind: 'text', path: 'Device.deviceName', wide: true,
        help: 'The device name your loaded readings carry, such as "Watch" or "CPAP machine", so they are shown with this device. Separate several with commas.',
        get: (x) => (x.deviceName ?? []).filter((n: R) => n.type !== 'user-friendly-name').map((n: R) => n.name).join(', '),
        set: (x, v) => {
          const keep = (x.deviceName ?? []).filter((n: R) => n.type === 'user-friendly-name');
          x.deviceName = [...keep, ...v.split(',').map((t) => t.trim()).filter(Boolean).map((name) => ({ name, type: 'other' }))];
        } },
      note, notes,
    ];
  }


  if (T === 'Encounter') {
    return [
      { key: 'start', label: 'Date', kind: 'date', path: 'Encounter.period',
        get: (x) => x.period?.start ?? '',
        set: (x, v) => { const same = x.period?.end === x.period?.start; setOrDelete((x.period ??= {}), 'start', v.trim()); if (same) setOrDelete(x.period, 'end', v.trim()); } },
      { key: 'service', label: 'Kind of visit', kind: 'text', path: 'Encounter.serviceType',
        get: (x) => x.serviceType?.text ?? '', set: (x, v) => { if (v.trim()) x.serviceType = { ...(x.serviceType ?? {}), text: v.trim() }; else delete x.serviceType; } },
      { key: 'reason', label: 'Summary', kind: 'area', path: 'Encounter.reasonCode', wide: true,
        get: (x) => x.reasonCode?.[0]?.text ?? '',
        set: (x, v) => { if (v.trim()) { (x.reasonCode ??= [{}])[0].text = v.trim(); } else delete x.reasonCode; } },
      { key: 'status', label: 'Status', kind: 'select', path: 'Encounter.status',
        options: withCurrent([['finished', 'Finished'], ['planned', 'Planned'], ['cancelled', 'Cancelled']], r.status ?? 'finished'),
        get: (x) => x.status ?? '', set: (x, v) => { x.status = v; } },
    ];
  }
  return [];
}

const isGenomic = (r: R) => !!r.category?.some((c: R) => c.coding?.some((x: R) => x.code === 'GE'));
function isError(r: R): boolean {
  return r.status === 'entered-in-error' || !!r.verificationStatus?.coding?.some((c: R) => c.code === 'entered-in-error');
}
function markError(r: R) {
  if (r.resourceType === 'Condition' || r.resourceType === 'AllergyIntolerance') {
    r.verificationStatus = { coding: [{ system: r.resourceType === 'Condition' ? VERIFICATION : AI_VERIFICATION, code: 'entered-in-error' }] };
    delete r.clinicalStatus;
  } else r.status = 'entered-in-error';
}

function title(r: R): string {
  switch (r.resourceType) {
    case 'Observation': return `${r.code?.text ?? r.code?.coding?.[0]?.display ?? 'Result'}${r.effectiveDateTime ? `, ${fmtDate(r.effectiveDateTime)}` : ''}`;
    case 'MedicationStatement': return r.medicationCodeableConcept?.text ?? r.medicationReference?.display ?? 'Medicine';
    case 'DiagnosticReport': return r.code?.text ?? 'Report';
    case 'Condition': return r.code?.text ?? 'Condition';
    case 'AllergyIntolerance': return r.code?.text ?? r.code?.coding?.[0]?.display ?? 'Allergy or intolerance';
    case 'Immunization': return `${r.vaccineCode?.text ?? 'Immunisation'}${r.occurrenceDateTime ? `, ${fmtDate(r.occurrenceDateTime)}` : ''}`;
    case 'Device': return r.deviceName?.find((n: R) => n.type === 'user-friendly-name')?.name ?? r.deviceName?.[0]?.name ?? 'Device';
    case 'Encounter': return `Visit${r.period?.start ? ` on ${fmtDate(r.period.start)}` : ''}${r.participant?.[0]?.individual?.display ? ` with ${r.participant[0].individual.display}` : ''}`;
    default: return r.resourceType;
  }
}
function backLink(r: R): { to: string; label: string } {
  switch (r.resourceType) {
    case 'Observation': if (isGenomic(r)) return { to: '#/genomics', label: 'Back to Genomic tests' }; return r.code ? { to: href('/trend', { k: testKeyOf(r).key }), label: 'Back to the chart' } : { to: '#/results', label: 'Back to Pathology results' };
    case 'Device': return { to: '#/devices', label: 'Back to Medical devices' };
    case 'MedicationStatement': return { to: '#/medications', label: 'Back to Medications' };
    case 'DiagnosticReport': return { to: href('/doc', { t: 'DiagnosticReport', id: r.id }), label: 'Back to the report' };
    case 'Encounter': return { to: '#/timeline', label: 'Back to Timeline' };
    case 'AllergyIntolerance': return { to: '#/allergies', label: 'Back to Allergies' };
    default: return { to: '#/conditions', label: 'Back to Conditions' };
  }
}

const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
/** The short human-readable line stored with the record, kept in step with the fields. */
function narrative(r: R): string | undefined {
  switch (r.resourceType) {
    case 'Observation': {
      if (r.component?.length && !r.valueQuantity) return undefined;
      const q = r.valueQuantity; const rr = r.referenceRange?.[0];
      const v = q ? `${q.comparator ?? ''}${q.value ?? ''}${q.unit ? ` ${q.unit}` : ''}` : r.valueString ?? '';
      const ref = rr?.text ?? (rr?.low?.value != null && rr?.high?.value != null ? `${rr.low.value}–${rr.high.value}` : '');
      return `${r.code?.text ?? ''}: ${v}${ref ? ` (ref ${ref})` : ''}`;
    }
    case 'Condition': return r.code?.text;
    case 'AllergyIntolerance': {
      const what = (r.reaction?.[0]?.manifestation ?? []).map((m: R) => m.text ?? m.coding?.[0]?.display).filter(Boolean).join(', ');
      return `${r.code?.text ?? r.code?.coding?.[0]?.display ?? ''}${r.type === 'intolerance' ? ' (intolerance)' : ''}${what ? `: ${what}` : ''}`;
    }
    case 'Immunization': return `${r.vaccineCode?.text ?? ''} given ${r.occurrenceDateTime ?? ''}`.trim();
    case 'MedicationStatement': return `${r.medicationCodeableConcept?.text ?? ''} ${r.dosage?.[0]?.text ?? ''}`.trim();
    case 'Device': return [r.deviceName?.find((n: R) => n.type === 'user-friendly-name')?.name, r.type?.text, r.manufacturer, r.modelNumber].filter(Boolean).join(', ');
    default: return undefined;
  }
}

/** FHIR does not allow empty strings, objects or lists. */
function prune(v: R): R {
  if (Array.isArray(v)) { const a = v.map(prune).filter((x) => x !== undefined); return a.length ? a : undefined; }
  if (v && typeof v === 'object') {
    const o: R = {};
    for (const [k, x] of Object.entries(v)) { const p = prune(x); if (p !== undefined) o[k] = p; }
    return Object.keys(o).length ? o : undefined;
  }
  return v === '' || v === null ? undefined : v;
}

function loadPatient() {
  return cached('patient-ref', async () => {
    const p = (await searchAll<fhir4.Patient>('Patient', { _count: '1' }))[0];
    return { reference: `Patient/${p.id}`, display: p.name?.[0]?.text ?? [p.name?.[0]?.given?.join(' '), p.name?.[0]?.family].filter(Boolean).join(' ') };
  });
}

async function template(type: string, like?: string): Promise<R> {
  const subject = await loadPatient();
  const today = new Date().toISOString().slice(0, 10);
  if (type === 'Observation' && like) {
    const o: R = await read('Observation', like);
    const blank = (q?: R) => (q ? { unit: q.unit, system: q.system, code: q.code } : undefined);
    return prune({
      resourceType: 'Observation', meta: { profile: o.meta?.profile }, status: 'final', category: o.category, code: o.code, subject,
      effectiveDateTime: today, performer: o.performer,
      valueQuantity: o.component?.length ? undefined : blank(o.valueQuantity),
      component: o.component?.map((c: R) => ({ code: c.code, valueQuantity: blank(c.valueQuantity) })),
      referenceRange: o.referenceRange,
    });
  }
  if (type === 'Device') {
    // From "Record this device": the name its readings carry is kept, so they stay linked
    return { resourceType: type, status: 'active', patient: subject, ...(like ? { deviceName: [{ name: like, type: 'user-friendly-name' }, { name: like, type: 'other' }] } : {}) };
  }
  if (type === 'MedicationStatement') {
    return { resourceType: type, meta: { profile: [`${AU}au-core-medicationstatement`] }, status: 'active', subject, dateAsserted: today, informationSource: subject };
  }
  if (type === 'Condition') {
    return {
      resourceType: type, meta: { profile: [`${AU}au-core-condition`] }, clinicalStatus: { coding: [{ system: CLINICAL, code: 'active' }] },
      category: [{ coding: [{ system: 'http://terminology.hl7.org/CodeSystem/condition-category', code: 'problem-list-item', display: 'Problem List Item' }] }],
      subject, recordedDate: today, asserter: subject,
    };
  }
  if (type === 'AllergyIntolerance') {
    return {
      resourceType: type, meta: { profile: [`${AU}au-core-allergyintolerance`] },
      clinicalStatus: { coding: [{ system: AI_CLINICAL, code: 'active' }] },
      verificationStatus: { coding: [{ system: AI_VERIFICATION, code: 'confirmed' }] },
      patient: subject, recordedDate: today, recorder: subject, asserter: subject,
    };
  }
  throw new Error(`Adding a ${TYPE_LABEL[type] ?? type} isn't supported yet`);
}

export function Edit({ type, id, like }: { type: string; id?: string; like?: string }) {
  const [nonce, setNonce] = useState(0);
  const loaded = useLoad<R>(() => (id ? read(type, id) : template(type, like)), [type, id, like, nonce]);
  const original = loaded.data;
  const fields = useMemo(() => (original ? fieldsFor(original) : []), [original]);
  const initial = useMemo(() => Object.fromEntries(fields.map((f) => [f.key, f.get(original)])), [fields, original]);

  const [values, setValues] = useState<Record<string, string>>({});
  const [reason, setReason] = useState('');
  const [issues, setIssues] = useState<Issue[] | null>(null);
  const [baseline, setBaseline] = useState<Issue[] | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [message, setMessage] = useState<{ kind: 'ok' | 'err'; text: string } | null>(null);
  const [confirmError, setConfirmError] = useState(false);
  const [picked, setPicked] = useState<Record<string, Picked>>({});
  const [lookupOpen, setLookupOpen] = useState<string | null>(null);

  useEffect(() => { setValues(initial); setIssues(null); setReason(''); setConfirmError(false); setPicked({}); setLookupOpen(null); }, [initial]);

  // Check the record as it stands, and keep the Data to check list in step
  useEffect(() => {
    if (!original?.id) { setBaseline(null); return; }
    let live = true;
    setBaseline(null);
    validate(original).then((list) => {
      if (!live) return;
      setBaseline(list);
      if (!isError(original)) void reportQuality(`${type}/${original.id}`, title(original), list.map((i) => i.text));
    }).catch(() => live && setBaseline([]));
    return () => { live = false; };
  }, [original, type]);

  if (loaded.loading && !original) return <p className="muted">Loading…</p>;
  if (loaded.error) return <p className="err">{loaded.error}</p>;
  if (!fields.length) return <p>This kind of record can't be edited here yet. <a href="#/">Home</a></p>;

  const shown = fields.filter((f) => !f.hidden);
  // A new record may already be filled in (such as a device named from its readings), so it can be added unchanged
  const dirty = !id || shown.some((f) => f.set && (values[f.key] ?? '') !== (initial[f.key] ?? ''));
  const wrong = isError(original);
  const back = backLink(original);

  function build(): R {
    const next = structuredClone(original);
    for (const f of shown) if (f.set && (values[f.key] ?? '') !== (initial[f.key] ?? '')) f.set(next, values[f.key] ?? '');
    // A code picked from the lookup carries its name, which the person checked when they picked it
    for (const f of shown) {
      const p = picked[f.key];
      if (!f.lookup || !p || (values[f.key] ?? '').trim() !== p.code) continue;
      const c = (f.lookup.concept(next).coding ?? []).find((x: R) => x.system === p.system && x.code === p.code);
      if (c) c.display = p.display;
    }
    return finish(next);
  }
  function finish(next: R): R {
    const line = narrative(next);
    if (line && (!next.id || next.text?.status === 'generated')) {
      next.text = { status: 'generated', div: `<div xmlns="http://www.w3.org/1999/xhtml">${esc(line)}</div>` };
    }
    return prune(next);
  }

  async function check(next: R): Promise<boolean> {
    const local: Issue[] = shown.filter((f) => f.kind === 'date' && values[f.key] && !DATE_RE.test(values[f.key].trim()))
      .map((f) => ({ severity: 'error' as const, where: f.path, text: `${f.label}: write the date as 2024, 2024-03 or 2024-03-15` }));
    for (const f of shown) {
      const v = (values[f.key] ?? '').trim();
      if (!f.lookup || !v) continue;
      if (f.lookup.system === SCT && !SCTID_RE.test(v)) local.push({ severity: 'error', where: f.path, text: `${f.label}: write it as 6 to 18 digits, such as 764146007` });
      if (f.lookup.system === LOINC && !LOINC_RE.test(v)) local.push({ severity: 'error', where: f.path, text: `${f.label}: write it as numbers, a hyphen and a check digit, such as 2276-4` });
    }
    if (local.length) { setIssues(local); return false; }
    setBusy('Checking against the AU Core profile…');
    const list = await validate(next);
    setIssues(list);
    return !list.some((i) => i.severity === 'error');
  }

  async function run(next: R, why: string, replaces?: string) {
    setMessage(null);
    try {
      if (!(await check(next))) { setMessage({ kind: 'err', text: 'Not saved. Fix the problems shown below and try again.' }); return; }
      setBusy('Saving…');
      const saved: R = await save(next, why, replaces);
      clearCache();
      setMessage({ kind: 'ok', text: `Saved as version ${saved.meta?.versionId}. The earlier version is kept in the history.` });
      if (!id) location.replace(href('/edit', { t: type, id: saved.id }));
      else setNonce((n) => n + 1);
    } catch (e: any) {
      setMessage({ kind: 'err', text: `Not saved. ${e?.message ?? e}` });
    } finally { setBusy(null); }
  }

  const onSave = () => run(build(), reason);
  const draft = !!id && isDraft(original);
  const onChecked = () => {
    const next = structuredClone(original);
    next.meta.tag = (next.meta.tag ?? []).filter((t: R) => t.code !== NEEDS_REVIEW);
    return run(finish(next), reason || 'Checked against the document it was read from');
  };
  const onMarkError = () => { const next = structuredClone(original); markError(next); return run(finish(next), reason || 'Marked as entered in error'); };
  const onRestore = (old: R, n: string) => {
    const next = structuredClone(old);
    if (next.meta) { delete next.meta.versionId; delete next.meta.lastUpdated; delete next.meta.source; }
    return run(prune(next), `Restored version ${n}`, original.meta?.versionId);
  };

  const fieldIssues = (f: Field) => (issues ?? []).filter((i) => i.where && i.where.startsWith(f.path));
  const otherIssues = (issues ?? []).filter((i) => !shown.some((f) => i.where && i.where.startsWith(f.path)));

  return (
    <>
      <div className="toolbar">
        <h1>{id ? title(original) : `Add ${/^[aeiou]/.test(TYPE_LABEL[type] ?? type) ? 'an' : 'a'} ${TYPE_LABEL[type] ?? type}`}{wrong && <span className="tag">entered in error</span>}{draft && !wrong && <span className="tag">to check</span>}</h1>
        <a className="btn ghost" href={back.to}>{back.label}</a>
      </div>
      {message && <div className={message.kind === 'ok' ? 'notice ok' : 'notice bad'}>{message.text}</div>}
      {draft && !wrong && (
        <div className="notice warn">
          This was read from a document and is still marked "to check". Compare it with the document, correct anything below, then{' '}
          <button className="btn small" type="button" disabled={!!busy || dirty} onClick={() => void onChecked()}>clear the "to check" mark</button>
          {dirty && <span className="small muted"> (save your changes first)</span>}
        </div>
      )}

      <div className="edit-grid">
        <section className="card">
          <h2>{id ? `Edit this ${TYPE_LABEL[type] ?? 'record'}` : 'Details'}</h2>
          <form className="form" onSubmit={(e) => { e.preventDefault(); if (!busy) void onSave(); }}>
            {shown.map((f) => {
              const v = values[f.key] ?? '';
              const fi = fieldIssues(f);
              const common = { id: `f-${f.key}`, value: v, disabled: !f.set || !!busy || wrong,
                onChange: (e: any) => setValues((s) => ({ ...s, [f.key]: e.target.value })) };
              const pick = picked[f.key]?.code === v.trim() ? picked[f.key] : undefined;
              return (
                <Fragment key={f.key}>
                <label className={`${f.wide ? 'wide' : ''} ${fi.some((i) => i.severity === 'error') ? 'has-error' : ''}`} htmlFor={`f-${f.key}`}>
                  <span>{f.label}{f.set && v !== (initial[f.key] ?? '') && <em className="changed"> changed</em>}</span>
                  {f.kind === 'select' ? <select {...common}>{f.options!.map(([val, lab]) => <option key={val} value={val}>{lab}</option>)}</select>
                    : f.kind === 'area' ? <textarea {...common} rows={3} />
                    : <input type="text" {...common} placeholder={f.kind === 'date' ? '2024, 2024-03 or 2024-03-15' : undefined} />}
                  {pick ? <small className="ok-text">Picked: {pick.display} ({systemName(pick.system)})</small> : f.help && <small className="muted">{f.help}</small>}
                  {fi.map((i, k) => <small key={k} className={i.severity === 'error' ? 'err' : 'warn'}>{i.text}</small>)}
                  {f.lookup && f.set && (
                    <span><button type="button" className="btn ghost small" disabled={!!busy || wrong} aria-expanded={lookupOpen === f.key}
                      onClick={() => setLookupOpen(lookupOpen === f.key ? null : f.key)}>{lookupOpen === f.key ? 'Close the lookup' : 'Look up a code'}</button></span>
                  )}
                </label>
                {lookupOpen === f.key && f.lookup && (
                  <div className="wide tx-inline">
                    <CodeFinder kinds={f.lookup.kinds} q={values.name ?? ''} autoFocus
                      onPick={(p) => {
                        setValues((s) => ({ ...s, [f.key]: p.code, ...(!(s.name ?? '').trim() && fields.some((x) => x.key === 'name' && x.set) ? { name: p.display } : {}) }));
                        setPicked((s) => ({ ...s, [f.key]: p }));
                        setLookupOpen(null);
                      }} />
                  </div>
                )}
                </Fragment>
              );
            })}
            {id && (
              <label className="wide" htmlFor="f-reason">
                <span>Why are you changing it? <span className="muted">(optional, kept with the change)</span></span>
                <input id="f-reason" type="text" value={reason} disabled={!!busy || wrong} onChange={(e) => setReason(e.target.value)} placeholder="Such as: typed from the lab report; the import had the wrong unit" />
              </label>
            )}
            {otherIssues.length > 0 && (
              <div className="wide issues">
                {otherIssues.map((i, k) => <div key={k} className={i.severity === 'error' ? 'err' : 'warn'}>{i.severity === 'error' ? 'Problem' : 'Note'}: {i.text}{i.where ? <span className="muted small"> ({i.where})</span> : ''}</div>)}
              </div>
            )}
            <div className="wide actions">
              <button className="btn" type="submit" disabled={!dirty || !!busy || wrong}>{busy ?? (id ? 'Check and save' : 'Check and add')}</button>
              {id && !wrong && !confirmError && <button className="btn ghost danger" type="button" disabled={!!busy} onClick={() => setConfirmError(true)}>Mark as entered in error</button>}
              {confirmError && !wrong && (
                <span className="small">Hides it everywhere but keeps it in the history.{' '}
                  <button className="btn danger" type="button" disabled={!!busy} onClick={() => void onMarkError()}>Yes, mark it</button>{' '}
                  <button className="btn ghost" type="button" onClick={() => setConfirmError(false)}>Cancel</button></span>
              )}
            </div>
          </form>
          {wrong && <p className="muted small">This record is marked as entered in error, so it's hidden from the other screens. To bring it back, restore an earlier version from the history.</p>}
          {original.note?.length > 0 && (
            <details open={original.note.length <= 3}>
              <summary>Notes on this record ({original.note.length})</summary>
              {original.note.map((n: R, i: number) => <p key={i} className="small muted">{n.time ? `${fmtDate(n.time)}: ` : ''}{n.text}</p>)}
            </details>
          )}
          {id && (
            <p className="small muted">
              {baseline === null ? 'Checking this record against its profile…'
                : baseline.length === 0 ? 'This record passes its profile check as it stands.'
                : <>As it stands this record has {baseline.length} thing{baseline.length > 1 ? 's' : ''} for the Data to check list: {baseline.map((i) => i.text).join(' · ')}</>}
            </p>
          )}
        </section>

        {id && <History type={type} id={id} nonce={nonce} busy={!!busy} onRestore={onRestore} />}
      </div>
      {id && type === 'Observation' && <Files target={`Observation/${id}`} name={title(original)} date={(original as any).effectiveDateTime} kind="Pathology report" />}
    </>
  );
}

function describe(older: R | undefined, newer: R): { label: string; from: string; to: string }[] {
  if (!older) return [];
  const byKey = new Map<string, Field>();
  for (const f of [...fieldsFor(older), ...fieldsFor(newer)]) if (f.key !== 'add-note') byKey.set(f.key, f);
  const safe = (f: Field, r: R) => {
    try { const v = f.get(r) ?? ''; return f.options?.find(([val]) => val === v && val !== '')?.[1] ?? v; } catch { return ''; }
  };
  const out = [...byKey.values()].map((f) => ({ label: f.label, from: safe(f, older), to: safe(f, newer) })).filter((d) => d.from !== d.to);
  if (isError(newer) && !isError(older)) return [{ label: 'Marked', from: '', to: 'entered in error' }];
  return out;
}

function History({ type, id, nonce, busy, onRestore }: { type: string; id: string; nonce: number; busy: boolean; onRestore: (old: R, n: string) => void }) {
  const h = useLoad(async () => {
    const [versions, prov] = await Promise.all([
      history<fhir4.Resource>(type, id),
      searchAll<fhir4.Provenance>('Provenance', { target: `${type}/${id}` }),
    ]);
    return { versions: versions as R[], prov };
  }, [type, id, nonce]);

  if (h.loading && !h.data) return <section className="card"><h2>History</h2><p className="muted">Loading…</p></section>;
  if (h.error) return <section className="card"><h2>History</h2><p className="err">{h.error}</p></section>;
  const { versions, prov } = h.data!;
  const ref = `${type}/${id}`;

  return (
    <section className="card">
      <h2>History <span className="muted small">{versions.length} version{versions.length > 1 ? 's' : ''}, nothing is ever thrown away</span></h2>
      {versions.map((v, i) => {
        const n = v.meta?.versionId ?? '?';
        const p = prov.find((x) => x.target.some((t) => t.reference === ref && t.display === `version ${n}`));
        const loader = prov.find((x) => x.target.some((t) => t.reference === ref && !t.display));
        const older = versions[i + 1];
        const changes = describe(older, v);
        const who = p?.agent?.[0]?.who?.display;
        return (
          <div key={n} className="version">
            <div>
              <b>Version {n}</b>{i === 0 && <span className="tag">current</span>}
              <span className="muted small"> · {v.meta?.lastUpdated ? new Date(v.meta.lastUpdated).toLocaleString('en-AU', { dateStyle: 'medium', timeStyle: 'short' }) : ''}</span>
            </div>
            <div className="small muted">
              {p ? <>{p.activity?.coding?.[0]?.code === 'CREATE' ? 'Added' : 'Changed'} in the portal{who ? ` by ${who}` : ''}</>
                : !older ? <>Loaded into the record{loader?.agent?.[0]?.who?.display ? ` by ${loader.agent[0].who.display}` : ''}</>
                : 'Changed outside the portal (a data load)'}
            </div>
            {p?.reason?.[0]?.text && <div className="small">Reason: {p.reason[0].text}</div>}
            {changes.length > 0 && (
              <ul className="small changes">
                {changes.map((c) => <li key={c.label}>{c.label}: {c.from ? <><s>{c.from}</s> </> : ''}<b>{c.to || '(blank)'}</b></li>)}
              </ul>
            )}
            {older && changes.length === 0 && <div className="small muted">Other details changed</div>}
            {i > 0 && <button className="btn ghost small" type="button" disabled={busy} onClick={() => onRestore(v, n)}>Restore this version</button>}
          </div>
        );
      })}
    </section>
  );
}
