import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { VERSION } from './version.js';

const read = (p) => JSON.parse(readFileSync(new URL(p, import.meta.url), 'utf8'));

test('the version is a plain three-part number', () => {
  assert.match(VERSION, /^\d+\.\d+\.\d+$/);
});

test('the server, the web app and both lock files carry the same version', () => {
  assert.equal(read('../web/package.json').version, VERSION);
  assert.equal(read('../package-lock.json').version, VERSION);
  assert.equal(read('../web/package-lock.json').version, VERSION);
});
