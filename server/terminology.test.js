import { test } from 'node:test';
import assert from 'node:assert/strict';
import { search, lookup, LOINC, SCT, SCT_AU } from './terminology.js';

// A stand-in for the terminology server: records what was asked, answers from a table
const asked = [];
function serve(answer) {
  globalThis.fetch = async (url, init = {}) => {
    const u = new URL(url);
    const body = init.body ? JSON.parse(init.body) : undefined;
    asked.push({ path: u.pathname, params: u.searchParams, body });
    const [status, json] = answer(u, body);
    return { ok: status < 400, status, json: async () => json };
  };
}
const expansion = (items, total = items.length) => ({ resourceType: 'ValueSet', expansion: { total, contains: items.map(([code, display]) => ({ system: 'x', code, display })) } });

test('a SNOMED CT search asks for active concepts in the Australian edition, by name only', async () => {
  serve(() => [200, expansion([['195967001', 'Asthma'], ['225057002', 'Brittle asthma']], 183)]);
  const r = await search('condition', 'asthma unique-1');
  const a = asked.at(-1);
  assert.equal(a.path.endsWith('/ValueSet/$expand'), true);
  assert.match(a.params.get('url'), new RegExp(`^${SCT_AU.replace(/[./]/g, '\\$&')}\\?fhir_vs=ecl/`));
  assert.equal(a.params.get('filter'), 'asthma unique-1');
  assert.equal(a.params.get('activeOnly'), 'true');
  assert.equal(r.system, SCT);
  assert.equal(r.total, 183);
  assert.deepEqual(r.items[0], { code: '195967001', display: 'Asthma' });
});

test('a LOINC lab search sends its value set in the request', async () => {
  serve(() => [200, expansion([['2276-4', 'Ferritin [Mass/volume] in Serum or Plasma']])]);
  const r = await search('loinc-lab', 'ferritin unique-2');
  const a = asked.at(-1);
  assert.equal(a.body.resourceType, 'Parameters');
  const vs = a.body.parameter.find((p) => p.name === 'valueSet').resource;
  assert.equal(vs.compose.include[0].system, LOINC);
  assert.deepEqual(vs.compose.include[0].filter[0], { property: 'CLASSTYPE', op: '=', value: '1' });
  assert.equal(r.items[0].code, '2276-4');
});

test('a typed code is looked up as well and comes first', async () => {
  serve((u) => (u.pathname.endsWith('$lookup')
    ? [200, { resourceType: 'Parameters', parameter: [{ name: 'display', valueString: 'Penicillin' }, { name: 'property', part: [{ name: 'code', valueCode: 'inactive' }, { name: 'value', valueBoolean: false }] }] }]
    : [200, expansion([['111', 'Other'], ['764146007', 'Penicillin']])]));
  const r = await search('substance', '764146007');
  assert.deepEqual(r.items.map((i) => i.code), ['764146007', '111']);
});

test('too short a search sends nothing, and unknown kinds are refused', async () => {
  const before = asked.length;
  const r = await search('condition', 'a');
  assert.equal(r.items.length, 0);
  assert.equal(asked.length, before);
  await assert.rejects(search('nope', 'asthma'), /Unknown kind/);
});

test('lookup gives the name, other English names, retired status and LOINC parts', async () => {
  serve(() => [200, { resourceType: 'Parameters', parameter: [
    { name: 'display', valueString: 'Ferritin [Mass/volume] in Serum or Plasma' }, { name: 'version', valueString: '2.83' },
    { name: 'designation', part: [{ name: 'language', valueCode: 'en' }, { name: 'value', valueString: 'Ferritin SerPl-mCnc' }] },
    { name: 'designation', part: [{ name: 'language', valueCode: 'de-DE' }, { name: 'value', valueString: 'Ferritin [Masse/Volumen]' }] },
    { name: 'property', part: [{ name: 'code', valueCode: 'COMPONENT' }, { name: 'value', valueCoding: { code: 'LP15568-6', display: 'Ferritin' } }] },
    { name: 'property', part: [{ name: 'code', valueCode: 'STATUS' }, { name: 'value', valueString: 'ACTIVE' }] },
  ] }]);
  const d = await lookup('loinc', '2276-4');
  assert.equal(d.display, 'Ferritin [Mass/volume] in Serum or Plasma');
  assert.deepEqual(d.synonyms.map((s) => s.text), ['Ferritin SerPl-mCnc']);
  assert.equal(d.properties.COMPONENT, 'Ferritin');
  assert.equal(d.inactive, false);
});

test('lookup refuses malformed codes without asking the server', async () => {
  const before = asked.length;
  await assert.rejects(lookup('snomed', 'abc'), /6 to 18 digits/);
  await assert.rejects(lookup('loinc', '2276'), /check digit/);
  assert.equal(asked.length, before);
});

test('a code the server does not know comes back as not found', async () => {
  serve(() => [404, { resourceType: 'OperationOutcome', issue: [{ details: { text: '[a61f8d66-58a5-4ada]: The code 999999999 was not found.' } }] }]);
  await assert.rejects(lookup('snomed', '999999999'), (e) => e.status === 404 && /^The code 999999999 was not found/.test(e.message));
});
