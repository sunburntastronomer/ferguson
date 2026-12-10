// Words and helpers for allergies, adverse reactions and intolerances (FHIR AllergyIntolerance).
export const SCT = 'http://snomed.info/sct';
export const AI_CLINICAL = 'http://terminology.hl7.org/CodeSystem/allergyintolerance-clinical';
export const AI_VERIFICATION = 'http://terminology.hl7.org/CodeSystem/allergyintolerance-verification';

export const TYPES: [string, string][] = [['', 'Not stated'], ['allergy', 'Allergy'], ['intolerance', 'Intolerance']];
export const CATEGORIES: [string, string][] = [['', 'Not stated'], ['medication', 'Medicine'], ['food', 'Food'], ['environment', 'Environment (pollen, animals, insects…)'], ['biologic', 'Biologic (vaccine, blood product…)']];
export const CRITICALITY: [string, string][] = [['', 'Not stated'], ['low', 'Low risk'], ['high', 'High risk'], ['unable-to-assess', 'Unable to assess']];
export const CLINICAL: [string, string][] = [['active', 'Current'], ['inactive', 'No longer'], ['resolved', 'Resolved']];
export const VERIFICATION: [string, string][] = [['', 'Not stated'], ['confirmed', 'Confirmed'], ['unconfirmed', 'Unconfirmed'], ['refuted', 'Ruled out']];
export const SEVERITY: [string, string][] = [['', 'Not stated'], ['mild', 'Mild'], ['moderate', 'Moderate'], ['severe', 'Severe']];

export const label = (list: [string, string][], v?: string) => list.find(([k]) => k === (v ?? ''))?.[1] ?? v ?? '';
const short: Record<string, string> = { medication: 'medicine', food: 'food', environment: 'environment', biologic: 'biologic' };

export const textOf = (cc?: fhir4.CodeableConcept) => cc?.text ?? cc?.coding?.find((c) => c.display)?.display ?? '';
export const clinicalOf = (a: fhir4.AllergyIntolerance) => a.clinicalStatus?.coding?.[0]?.code ?? '';
export const verificationOf = (a: fhir4.AllergyIntolerance) => a.verificationStatus?.coding?.[0]?.code ?? '';
export const isWrong = (a: fhir4.AllergyIntolerance) => verificationOf(a) === 'entered-in-error';
export const categoryText = (a: fhir4.AllergyIntolerance) => (a.category ?? []).map((c) => short[c] ?? c).join(', ');
export const reactionsOf = (a: fhir4.AllergyIntolerance) => (a.reaction ?? []).map((r) => ({
  what: (r.manifestation ?? []).map(textOf).filter(Boolean).join(', '),
  severity: r.severity, description: r.description, when: r.onset, route: textOf(r.exposureRoute),
  substance: textOf(r.substance),
}));
export const onsetOf = (a: fhir4.AllergyIntolerance) => a.onsetDateTime ?? a.onsetString ?? (a.onsetAge ? `at age ${a.onsetAge.value}` : a.onsetPeriod?.start) ?? '';

/** Words that differ only in case, spacing or punctuation name the same substance. */
export const sameSubstance = (a: string, b: string) => {
  const n = (s: string) => s.toLowerCase().replace(/\b(allergy|allergic|intolerance|to|reaction)\b/g, ' ').replace(/[^a-z0-9]+/g, ' ').trim();
  return !!n(a) && n(a) === n(b);
};
