// Looks up SNOMED CT-AU, AMT and LOINC codes on a FHIR terminology server (CSIRO's public Ontoserver by default).
// Only the words typed into the search box, or a code, are sent. Nothing about the person ever is.
const TX_BASE = (process.env.TERMINOLOGY_BASE || 'https://tx.ontoserver.csiro.au/fhir').replace(/\/$/, '');

export const SCT = 'http://snomed.info/sct';
export const LOINC = 'http://loinc.org';
/** SNOMED CT-AU: the Australian edition, which also holds the Australian Medicines Terminology. */
export const SCT_AU = 'http://snomed.info/sct/32506021000036107';

const ecl = (q) => `${SCT_AU}?fhir_vs=ecl/${encodeURIComponent(q)}`;
const loincClass = (filter) => ({ resourceType: 'ValueSet', status: 'active', compose: { include: [{ system: LOINC, filter }] } });

/** What can be searched. `url` is a value set on the server; `valueSet` is one sent with the request. */
export const KINDS = {
  condition: { label: 'Conditions and findings', system: SCT, url: ecl('<< 404684003 OR << 272379006 OR << 243796009') },
  procedure: { label: 'Procedures and tests', system: SCT, url: ecl('<< 71388002') },
  substance: { label: 'Allergy causes', system: SCT, url: 'https://healthterminologies.gov.au/fhir/ValueSet/indicator-hypersensitivity-intolerance-to-substance-2' },
  medicine: { label: 'Medicines (AMT)', system: SCT, url: 'https://healthterminologies.gov.au/fhir/ValueSet/australian-medication-1' },
  snomed: { label: 'All of SNOMED CT-AU', system: SCT, url: `${SCT_AU}?fhir_vs` },
  'loinc-lab': { label: 'Lab tests (LOINC)', system: LOINC, valueSet: loincClass([{ property: 'CLASSTYPE', op: '=', value: '1' }]) },
  loinc: { label: 'All of LOINC', system: LOINC, valueSet: loincClass([{ property: 'CLASSTYPE', op: 'regex', value: '[1-4]' }]) },
};

export class TxError extends Error {
  constructor(message, status = 502) { super(message); this.status = status; }
}

// Answers are kept for a day: codes change twice a year at most
const cache = new Map();
const DAY = 24 * 60 * 60 * 1000;
async function call(pathAndQuery, body) {
  const key = `${pathAndQuery}\n${body ? JSON.stringify(body) : ''}`;
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < DAY) return hit.value;
  let r;
  try {
    r = await fetch(`${TX_BASE}${pathAndQuery}`, {
      method: body ? 'POST' : 'GET',
      headers: { accept: 'application/fhir+json', ...(body ? { 'content-type': 'application/fhir+json' } : {}) },
      body: body ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(15000),
    });
  } catch (e) {
    throw new TxError(`The terminology server isn't answering (${e.name === 'TimeoutError' ? 'timed out' : e.message}).`);
  }
  const json = await r.json().catch(() => null);
  if (!r.ok) {
    const text = json?.issue?.[0]?.details?.text ?? json?.issue?.[0]?.diagnostics ?? `HTTP ${r.status}`;
    // Ontoserver puts a request id in square brackets at the front; it means nothing to a person
    throw new TxError(String(text).replace(/^\[[0-9a-f-]+\]:\s*/i, ''), r.status === 404 || r.status === 422 ? 404 : 502);
  }
  if (cache.size > 2000) cache.delete(cache.keys().next().value);
  cache.set(key, { at: Date.now(), value: json });
  return json;
}

const VERSION = (system) => (system === SCT ? SCT_AU : undefined);
const hit = (c) => ({ code: c.code, display: c.display, ...(c.inactive ? { inactive: true } : {}) });

/** Codes whose names contain the words typed, best matches first. */
export async function search(kind, q, count = 25) {
  const k = KINDS[kind];
  if (!k) throw new TxError(`Unknown kind of code: ${kind}`, 400);
  const words = String(q ?? '').trim().slice(0, 100);
  if (words.length < 2) return { kind, system: k.system, total: 0, items: [] };
  const n = Math.min(Math.max(Number(count) || 25, 1), 100);
  // A code typed in full is looked up directly as well, so pasting one finds it
  const asCode = (k.system === SCT && /^\d{6,18}$/.test(words)) || (k.system === LOINC && /^\d{1,7}-\d$/.test(words));
  const exact = asCode ? await lookup(k.system, words, { near: false }).then((x) => [{ code: x.code, display: x.display, ...(x.inactive ? { inactive: true } : {}) }], () => []) : [];
  let json;
  if (k.url) {
    const p = new URLSearchParams({ url: k.url, filter: words, count: String(n), activeOnly: 'true' });
    json = await call(`/ValueSet/$expand?${p}`);
  } else {
    json = await call('/ValueSet/$expand', {
      resourceType: 'Parameters',
      parameter: [{ name: 'valueSet', resource: k.valueSet }, { name: 'filter', valueString: words }, { name: 'count', valueInteger: n }, { name: 'activeOnly', valueBoolean: true }],
    });
  }
  const found = (json.expansion?.contains ?? []).map(hit).filter((c) => !exact.some((e) => e.code === c.code));
  const version = json.expansion?.parameter?.find((p) => p.name === 'version' || p.name === 'used-codesystem')?.valueUri?.split('|')[1];
  return { kind, system: k.system, version, total: (json.expansion?.total ?? found.length) + exact.length, items: [...exact, ...found] };
}

const LOINC_PARTS = ['COMPONENT', 'PROPERTY', 'TIME_ASPCT', 'SYSTEM', 'SCALE_TYP', 'METHOD_TYP', 'CLASS', 'STATUS', 'LONG_COMMON_NAME', 'SHORTNAME', 'EXAMPLE_UNITS', 'EXAMPLE_UCUM_UNITS', 'ORDER_OBS'];
const valueOf = (part) => {
  const v = part.find((x) => x.name === 'value');
  if (!v) return undefined;
  return v.valueString ?? v.valueCode ?? v.valueBoolean ?? v.valueInteger ?? v.valueDecimal ?? (v.valueCoding ? v.valueCoding.display ?? v.valueCoding.code : undefined);
};

/** Everything a person needs to decide a code is the right one: its name, other names, whether it is still in use, and where it sits. */
export async function lookup(system, code, { near = true } = {}) {
  const sys = system === 'loinc' || system === LOINC ? LOINC : system === 'snomed' || system === SCT ? SCT : null;
  if (!sys) throw new TxError('Choose SNOMED CT or LOINC', 400);
  const c = String(code ?? '').trim();
  if (sys === SCT ? !/^\d{6,18}$/.test(c) : !/^(\d{1,7}-\d|L[APG]\d+-\d)$/.test(c)) throw new TxError(sys === SCT ? 'A SNOMED CT code is 6 to 18 digits' : 'A LOINC code is numbers, a hyphen and a check digit, such as 2276-4', 400);
  const p = new URLSearchParams({ system: sys, code: c });
  if (VERSION(sys)) p.set('version', VERSION(sys));
  for (const x of sys === LOINC ? LOINC_PARTS : ['inactive', 'parent']) p.append('property', x);
  const json = await call(`/CodeSystem/$lookup?${p}`);
  const params = json.parameter ?? [];
  const one = (n) => params.find((x) => x.name === n);
  const props = {};
  for (const x of params.filter((x) => x.name === 'property')) {
    const name = x.part?.find((y) => y.name === 'code')?.valueCode;
    if (name && name !== 'parent') props[name] = valueOf(x.part);
  }
  const display = one('display')?.valueString ?? '';
  const seen = new Set([display]);
  const synonyms = [];
  for (const d of params.filter((x) => x.name === 'designation')) {
    const lang = d.part?.find((y) => y.name === 'language')?.valueCode ?? 'en';
    const v = d.part?.find((y) => y.name === 'value')?.valueString;
    if (!v || !/^en($|-)/.test(lang) || seen.has(v)) continue;
    seen.add(v);
    const use = d.part?.find((y) => y.name === 'use')?.valueCoding;
    synonyms.push({ text: v, use: use?.code === '900000000000003001' ? 'Fully specified name' : use?.display === 'Synonym' || use?.code === '900000000000013009' ? 'Synonym' : 'Other name' });
  }
  const out = {
    system: sys, code: c, display, version: one('version')?.valueString,
    inactive: props.inactive === true || props.inactive === 'true' || (sys === LOINC && /DEPRECATED|DISCOURAGED/.test(String(props.STATUS ?? ''))),
    synonyms, properties: sys === LOINC ? Object.fromEntries(LOINC_PARTS.filter((n) => props[n] != null && props[n] !== '').map((n) => [n, props[n]])) : {},
  };
  if (sys === SCT && near) {
    // Where it sits: the concepts directly above and below, with their names
    const near = async (q) => (await call(`/ValueSet/$expand?${new URLSearchParams({ url: ecl(q), count: '30' })}`)).expansion?.contains?.map(hit) ?? [];
    const [parents, children] = await Promise.all([near(`>! ${c}`).catch(() => []), near(`<! ${c}`).catch(() => [])]);
    out.parents = parents; out.children = children;
  }
  return out;
}

export const TERMINOLOGY_BASE = TX_BASE;
