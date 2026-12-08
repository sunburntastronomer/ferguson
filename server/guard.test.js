import { test } from 'node:test';
import assert from 'node:assert/strict';
import { checkCall } from './guard.js';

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
