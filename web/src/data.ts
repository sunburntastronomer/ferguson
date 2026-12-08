import { cached, getConfig, searchAll } from './fhir';

export interface Point {
  id: string;
  date: string;          // YYYY-MM-DD or full dateTime
  value: number | null;
  text?: string;         // when the value is not numeric, e.g. "<5"
  unit?: string;
  refLow?: number;
  refHigh?: number;
  refText?: string;
  flag?: 'H' | 'L' | 'A';
  performer?: string;
  draft: boolean;        // tagged needs-review (from imports, phase 3)
  series?: string;       // component name, e.g. Systolic
}

export interface Test {
  key: string;           // loinc:<code> or name:<lower text>
  loinc?: string;
  name: string;
  full?: string;         // spelled-out name for an abbreviation, from config/test-names.json
  also?: string[];       // other keys folded into this test (wording variants), so old links still open it
  about?: string;        // plain-language description, from config/test-info.json
  ptex?: string;         // page name on ptex.au for "More on ptex.au"
  panel: string;
  unit?: string;
  points: Point[];       // oldest first
}

export type ZoneKind = 'target' | 'borderline' | 'borderline-mild' | 'low' | 'excess' | 'upper' | 'disputed';
export interface Zone { from?: number; to?: number; kind: ZoneKind; label: string }
export interface OptimalRange {
  loinc: string[]; name: string; unit?: string; evidence?: string; zones: Zone[];
}

export function zoneOf(r: OptimalRange | undefined, v: number): Zone | undefined {
  return r?.zones.find((z) => (z.from == null || v >= z.from) && (z.to == null || v < z.to));
}
/** True when the value sits in a zone that isn't the target (or in no zone at all). */
export function offTarget(r: OptimalRange | undefined, v: number): Zone | 'gap' | undefined {
  if (!r) return undefined;
  const z = zoneOf(r, v);
  if (!z) return 'gap';
  return z.kind === 'target' || z.kind === 'disputed' || z.kind === 'upper' ? undefined : z;
}
interface Panels { panels: { name: string; loinc: string[]; names: string[] }[] }

const LOINC = 'http://loinc.org';
export const NEEDS_REVIEW = 'needs-review';

export function isDraft(r: fhir4.Resource): boolean {
  return !!r.meta?.tag?.some((t) => t.code === NEEDS_REVIEW);
}
export function isEnteredInError(r: { status?: string }): boolean {
  return r.status === 'entered-in-error';
}

export function effectiveDate(o: fhir4.Observation): string | undefined {
  return o.effectiveDateTime ?? o.effectivePeriod?.start ?? o.effectiveInstant ?? o.issued;
}

function flagOf(o: fhir4.Observation | fhir4.ObservationComponent): Point['flag'] {
  const code = o.interpretation?.[0]?.coding?.[0]?.code;
  if (code === 'H' || code === 'HH' || code === 'HU') return 'H';
  if (code === 'L' || code === 'LL' || code === 'LU') return 'L';
  if (code === 'A' || code === 'AA') return 'A';
  return undefined;
}

function pointFrom(o: fhir4.Observation, src: fhir4.Observation | fhir4.ObservationComponent, series?: string): Point | null {
  const date = effectiveDate(o);
  if (!date) return null;
  const rr = src.referenceRange?.[0] ?? o.referenceRange?.[0];
  const q = src.valueQuantity;
  const p: Point = {
    id: o.id!, date, series,
    value: typeof q?.value === 'number' ? q.value : null,
    text: q ? (q.comparator ? `${q.comparator}${q.value}` : undefined) : (src.valueString ?? src.valueCodeableConcept?.text),
    unit: q?.unit ?? q?.code,
    refLow: rr?.low?.value, refHigh: rr?.high?.value, refText: rr?.text,
    flag: flagOf(src),
    performer: o.performer?.[0]?.display,
    draft: isDraft(o),
  };
  if (!p.flag && p.value != null) {
    if (p.refHigh != null && p.value > p.refHigh) p.flag = 'H';
    else if (p.refLow != null && p.value < p.refLow) p.flag = 'L';
  }
  return p;
}

export function testKeyOf(o: fhir4.Observation): { key: string; loinc?: string; name: string } {
  const loinc = o.code.coding?.find((c) => c.system === LOINC)?.code;
  const name = o.code.text ?? o.code.coding?.[0]?.display ?? 'Unnamed test';
  return loinc ? { key: `loinc:${loinc}`, loinc, name } : { key: `name:${name.trim().toLowerCase()}`, name };
}

export function loadTestNames() {
  return cached("test-names", async () => {
    const c = await getConfig<{ names: Record<string, string>; sameAs?: Record<string, string> }>("test-names");
    return { names: c.names ?? {}, sameAs: c.sameAs ?? {} };
  }).catch(() => ({ names: {} as Record<string, string>, sameAs: {} as Record<string, string> }));
}
interface TestInfo { loinc: string[]; names: string[]; about: string; ptex?: string }
export function loadTestInfo() {
  return cached("test-info", async () => (await getConfig<{ tests: TestInfo[] }>("test-info")).tests).catch(() => [] as TestInfo[]);
}
export function loadPanels() { return cached('panels', () => getConfig<Panels>('panels')); }
export function loadOptimal() {
  return cached('optimal', async () => (await getConfig<{ ranges: OptimalRange[] }>('optimal-ranges')).ranges);
}

export function optimalFor(ranges: OptimalRange[], t: Test): OptimalRange | undefined {
  return t.loinc ? ranges.find((r) => r.loinc.includes(t.loinc!)) : undefined;
}

/** Wearable and home-device data (Apple Health, SleepHQ): thousands of entries, shown on Activity and vitals, kept out of Results. */
export const DEVICE_TAGS = 'urn:x-health-portal:source|apple-health,urn:x-health-portal:source|sleephq';
/** Genomic results have their own page and are kept out of pathology results. */
export const GENETICS = 'http://terminology.hl7.org/CodeSystem/v2-0074|GE';
export function loadObservations() {
  return cached('observations', () => searchAll<fhir4.Observation>('Observation', { _sort: 'date', '_tag:not': DEVICE_TAGS, 'category:not': GENETICS }));
}

/** All observations grouped into tests, newest result last. */
export function loadTests(): Promise<Test[]> {
  return cached('tests', async () => {
    const [obs, panels, { names, sameAs }, info] = await Promise.all([loadObservations(), loadPanels(), loadTestNames(), loadTestInfo()]);
    const byKey = new Map<string, Test>();
    for (const o of obs) {
      if (isEnteredInError(o)) continue;
      const k0 = testKeyOf(o);
      // The same test written differently by different labs or years (config/test-names.json, sameAs)
      const alias = k0.loinc ? undefined : sameAs[k0.name.trim().toLowerCase()];
      const loinc = k0.loinc, name = alias ?? k0.name, key = alias ? `name:${alias.trim().toLowerCase()}` : k0.key;
      let t = byKey.get(key);
      if (!t) {
        const lname = name.toLowerCase();
        const panel = panels.panels.find((p) => (loinc && p.loinc.includes(loinc)) || p.names.includes(lname))?.name ?? 'Other';
        t = { key, loinc, name, panel, points: [], also: [] };
        byKey.set(key, t);
      }
      if (o.component?.length && o.valueQuantity == null) {
        for (const c of o.component) {
          const label = c.code.text ?? c.code.coding?.[0]?.display ?? 'Value';
          const p = pointFrom(o, c, label);
          if (p) t.points.push(p);
        }
      } else {
        const p = pointFrom(o, o);
        if (p) t.points.push(p);
      }
      t.name = name; // newest name wins (sorted by date)
      if (k0.key !== key && !t.also!.includes(k0.key)) t.also!.push(k0.key);
    }
    const tests = [...byKey.values()].filter((t) => t.points.length);
    for (const t of tests) {
      t.points.sort((a, b) => a.date.localeCompare(b.date));
      t.unit = [...t.points].reverse().find((p) => p.unit)?.unit;
      t.full = names[t.name.trim().toLowerCase()];
      const lname = t.name.trim().toLowerCase();
      const i = (t.loinc && info.find((x) => x.loinc.includes(t.loinc!))) || info.find((x) => x.names.includes(lname));
      if (i) { t.about = i.about; t.ptex = i.ptex; }
    }
    // A percentage and a count of the same cells are different measurements: say which is which
    for (const t of tests) if (t.unit === "%" && tests.some((x) => x !== t && x.name === t.name)) t.name += " %";
    return tests.sort((a, b) => a.name.localeCompare(b.name));
  });
}

export function latest(t: Test): Point { return t.points[t.points.length - 1]; }

export function fmtDate(d?: string): string {
  if (!d) return '';
  const [y, m, day] = d.slice(0, 10).split('-');
  if (!m) return y;
  const mon = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'][Number(m) - 1];
  return day ? `${Number(day)} ${mon} ${y}` : `${mon} ${y}`;
}

export function fmtValue(p: Point): string {
  if (p.text) return p.text;
  if (p.value == null) return '–';
  return `${Number(p.value.toPrecision(4))}`;
}

export function refLabel(p: Point): string {
  if (p.refText) return p.refText.replace(/^\s*ref(erence)?(\s+range)?[:\s]+/i, '');
  if (p.refLow != null && p.refHigh != null) return `${p.refLow}–${p.refHigh}`;
  if (p.refHigh != null) return `< ${p.refHigh}`;
  if (p.refLow != null) return `> ${p.refLow}`;
  return '';
}

// ---- Your own ordering of current medicines (kept on each "taking now" entry) ----
export const ORDER_URL = 'urn:x-health-portal:display-order';
export function orderOf(s: { extension?: fhir4.Extension[] }): number {
  return s.extension?.find((e) => e.url === ORDER_URL)?.valueInteger ?? 9999;
}
export function stName(s: fhir4.MedicationStatement): string {
  return s.medicationCodeableConcept?.text ?? s.medicationReference?.display ?? s.medicationCodeableConcept?.coding?.[0]?.display ?? 'Unnamed medicine';
}
/** Your order first; anything not yet placed follows alphabetically. */
export function byYourOrder(a: fhir4.MedicationStatement, b: fhir4.MedicationStatement): number {
  return orderOf(a) - orderOf(b) || stName(a).localeCompare(stName(b));
}

// ---- What you have decided for a condition that has no treatment ----
export const APPROACH_URL = 'urn:x-health-portal:care-approach';
export const APPROACHES: Record<string, string> = { monitor: 'Monitor', 'no-action': 'No further action' };
export function approachOf(c: fhir4.Condition): { code: string; note: string } | undefined {
  const e = c.extension?.find((x) => x.url === APPROACH_URL);
  const code = e?.extension?.find((x) => x.url === 'approach')?.valueCode;
  return code ? { code, note: e?.extension?.find((x) => x.url === 'note')?.valueString ?? '' } : undefined;
}
