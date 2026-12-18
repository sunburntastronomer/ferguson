import { test } from 'node:test';
import assert from 'node:assert/strict';
import { checkCall, fromAnotherSite, fhirContentType } from './guard.js';

const q = (s = '') => new URLSearchParams(s);
const on = { writes: true };
const off = { writes: false };
const ok = (r) => assert.equal(r.ok, true, r.reason);
const no = (r) => assert.equal(r.ok, false);

test('reads and searches pass', () => {
  ok(checkCall('GET', ['metadata'], q(), off));
  ok(checkCall('GET', ['Observation'], q('code=2276-4'), off));
  ok(checkCall('GET', ['Observation', '123'], q(), off));
  ok(checkCall('GET', ['Observation', '123', '_history'], q(), off));
  ok(checkCall('GET', ['Observation', '123', '_history', '2'], q(), off));
  ok(checkCall('GET', [], q('_getpages=abc'), off));
  ok(checkCall('POST', ['Observation', '$validate'], q(), off));
  ok(checkCall('POST', ['Observation', '_search'], q(), off));
});

test('deletes, operations and admin calls are refused', () => {
  no(checkCall('DELETE', ['Observation', '123'], q(), on));
  no(checkCall('DELETE', ['Observation'], q('code=x'), on));
  no(checkCall('PATCH', ['Observation', '123'], q(), on));
  no(checkCall('POST', [], q(), on));                         // transaction / batch
  no(checkCall('POST', ['$expunge'], q(), on));
  no(checkCall('POST', ['Observation', '123', '$expunge'], q(), on));
  no(checkCall('GET', ['$reindex'], q(), on));
  no(checkCall('GET', ['Patient', '1', '$everything'], q(), on));
  no(checkCall('GET', [], q(), on));
  no(checkCall('GET', ['Subscription'], q(), on));
  no(checkCall('GET', ['Observation'], q('_cascade=delete'), on));
  no(checkCall('PUT', ['Observation'], q('identifier=x'), on)); // conditional update
  no(checkCall('PUT', ['Observation', '1'], q('identifier=x'), on));
  no(checkCall('GET', ['Observation', '..', 'x'], q(), on));
});

test('writes only when switched on', () => {
  no(checkCall('POST', ['Observation'], q(), off));
  no(checkCall('PUT', ['Observation', '1'], q(), off));
  ok(checkCall('POST', ['Observation'], q(), on));
  ok(checkCall('PUT', ['Observation', '1'], q(), on));
});

test('a change asked for by a page on another site is refused', () => {
  const host = 'localhost:8090';
  assert.equal(fromAnotherSite('POST', { host, origin: 'https://example.com' }), true);
  assert.equal(fromAnotherSite('PUT', { host, origin: 'http://localhost:3000' }), true, 'another port is another site');
  assert.equal(fromAnotherSite('POST', { host, origin: 'null' }), true, 'a sandboxed frame or local file');
  assert.equal(fromAnotherSite('POST', { host, 'sec-fetch-site': 'cross-site' }), true);
  assert.equal(fromAnotherSite('POST', { host, 'sec-fetch-site': 'same-site' }), true);
  assert.equal(fromAnotherSite('DELETE', { host, origin: 'https://example.com' }), true);
  assert.equal(fromAnotherSite('POST', { host, origin: 'http://localhost:8090', 'sec-fetch-site': 'cross-site' }), true, 'either header is enough');
});

test("the portal's own pages, phone Shortcuts and the importers still get through", () => {
  const host = 'localhost:8090';
  assert.equal(fromAnotherSite('POST', { host, origin: 'http://localhost:8090', 'sec-fetch-site': 'same-origin' }), false);
  assert.equal(fromAnotherSite('POST', { host: 'surface.example.ts.net', origin: 'https://surface.example.ts.net' }), false, 'through Tailscale');
  assert.equal(fromAnotherSite('POST', { host, origin: 'HTTP://LOCALHOST:8090' }), false);
  assert.equal(fromAnotherSite('POST', { host }), false, 'no browser headers: a Shortcut or an importer');
  assert.equal(fromAnotherSite('POST', { host, 'sec-fetch-site': 'none' }), false);
});

test('reading is never refused for where it came from', () => {
  for (const m of ['GET', 'HEAD', 'OPTIONS', 'get']) {
    assert.equal(fromAnotherSite(m, { host: 'localhost:8090', origin: 'https://example.com', 'sec-fetch-site': 'cross-site' }), false);
  }
});

test('only FHIR JSON bodies go on to the FHIR server, under a clean header', () => {
  const clean = 'application/fhir+json; charset=utf-8';
  assert.equal(fhirContentType('application/fhir+json'), clean);
  assert.equal(fhirContentType('application/json'), clean);
  assert.equal(fhirContentType('Application/FHIR+JSON; charset=UTF-8'), clean);
  assert.equal(fhirContentType('application/fhir+json; fhirVersion=4.0'), clean);
  assert.equal(fhirContentType('text/plain'), null);
  assert.equal(fhirContentType('text/plain;a=b,application/fhir+json'), null, 'a comma-separated header is read loosely by the FHIR server');
  assert.equal(fhirContentType('application/fhir+json, text/plain'), null);
  assert.equal(fhirContentType('application/fhir+xml'), null);
  assert.equal(fhirContentType('multipart/form-data; boundary=x'), null);
  assert.equal(fhirContentType(''), null);
  assert.equal(fhirContentType(undefined), null);
  assert.equal(fhirContentType('application/x-www-form-urlencoded'), null);
  assert.equal(fhirContentType('application/x-www-form-urlencoded', { form: true }), 'application/x-www-form-urlencoded');
});
