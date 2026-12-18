// Loads the made-up patient "Alex Example" (demo/seed.mjs) into the test copy's FHIR server.
// It runs once when the test copy starts, and does nothing if the server already holds a patient.
// This is first-time setup of an empty test server, so it talks to the server directly, as a restore would.
// Never point it at a real record.
import { randomUUID } from 'node:crypto';
import { build } from '../demo/seed.mjs';

const BASE = (process.env.FHIR_BASE || 'http://localhost:8080/fhir').replace(/\/$/, '');
const BATCH = Number(process.env.BATCH || 200);
const JSON_FHIR = { 'content-type': 'application/fhir+json', accept: 'application/fhir+json' };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function waitForServer() {
  const until = Date.now() + 30 * 60 * 1000;
  for (let n = 0; Date.now() < until; n++) {
    try {
      const r = await fetch(`${BASE}/metadata`, { headers: { accept: 'application/fhir+json' }, signal: AbortSignal.timeout(20000) });
      if (r.ok) return;
    } catch { /* still starting */ }
    if (n % 6 === 0) console.log('Waiting for the FHIR server (the first start installs the Australian profiles and takes several minutes)...');
    await sleep(10000);
  }
  throw new Error('The FHIR server did not start within 30 minutes.');
}

const problems = (oo) => (oo?.issue ?? []).filter((i) => ['error', 'fatal'].includes(i.severity))
  .map((i) => `${i.expression?.[0] ?? i.location?.[0] ?? ''} ${i.diagnostics ?? i.details?.text ?? ''}`.trim());

// Point every reference at where the record now lives: a server id once saved, or its place in the same batch
function relink(resource, placed) {
  return JSON.parse(JSON.stringify(resource), (k, v) => (k === 'reference' && typeof v === 'string' && placed.has(v) ? placed.get(v) : v));
}

async function sendBatch(list, placed) {
  const temp = new Map(list.map((r) => [`${r.resourceType}/${r.id}`, `urn:uuid:${randomUUID()}`]));
  const both = new Map([...placed, ...temp]);
  const bundle = { resourceType: 'Bundle', type: 'transaction', entry: list.map((r) => {
    const { id, ...body } = relink(r, both);
    return { fullUrl: temp.get(`${r.resourceType}/${id}`), resource: body, request: { method: 'POST', url: r.resourceType } };
  }) };
  const res = await fetch(BASE, { method: 'POST', headers: JSON_FHIR, body: JSON.stringify(bundle), signal: AbortSignal.timeout(600000) });
  const out = await res.json().catch(() => ({}));
  if (!res.ok || out.resourceType !== 'Bundle') return { ok: false, why: problems(out) };
  list.forEach((r, i) => {
    const loc = out.entry?.[i]?.response?.location ?? '';
    const m = /([A-Za-z]+\/[A-Za-z0-9.-]+)(\/_history\/.*)?$/.exec(loc);
    if (m) placed.set(`${r.resourceType}/${r.id}`, m[1]);
  });
  return { ok: true };
}

// A refused batch is sent again one record at a time, so the report names each record the server turned down
async function sendSingly(list, placed, failed) {
  for (const r of list) {
    const { id, ...body } = relink(r, placed);
    const res = await fetch(`${BASE}/${r.resourceType}`, { method: 'POST', headers: JSON_FHIR, body: JSON.stringify(body), signal: AbortSignal.timeout(120000) });
    const out = await res.json().catch(() => ({}));
    if (res.ok && out.id) placed.set(`${r.resourceType}/${id}`, `${r.resourceType}/${out.id}`);
    else failed.push({ what: `${r.resourceType} "${r.code?.text ?? r.vaccineCode?.text ?? r.medicationCodeableConcept?.text ?? r.name?.[0]?.text ?? r.name ?? r.description ?? id}"`, status: res.status, why: problems(out) });
  }
}

await waitForServer();
const have = await (await fetch(`${BASE}/Patient?_summary=count`, { headers: { accept: 'application/fhir+json', 'cache-control': 'no-cache' } })).json();
if ((have.total ?? 0) > 0) {
  console.log('The test server already holds a patient. Nothing loaded. To start afresh: docker compose -f testbed/docker-compose.yml down -v');
  process.exit(0);
}

const all = build();
const placed = new Map();
const failed = [];
console.log(`Loading ${all.length} made-up records for Alex Example...`);
for (let i = 0; i < all.length; i += BATCH) {
  const list = all.slice(i, i + BATCH);
  const sent = await sendBatch(list, placed);
  if (!sent.ok) {
    console.log(`Records ${i + 1} to ${i + list.length} were refused together (${sent.why[0] ?? 'no reason given'}); sending them one at a time.`);
    await sendSingly(list, placed, failed);
  }
  console.log(`  ${Math.min(i + BATCH, all.length)} of ${all.length}`);
}

if (failed.length) {
  // The same fault usually repeats across many records: show each kind once, with how often it happened
  const kinds = new Map();
  for (const f of failed) {
    const key = `${f.what.split(' ')[0]} | ${f.status} | ${(f.why[0] ?? 'no reason given').replace(/\d+/g, 'N')}`;
    kinds.set(key, { count: (kinds.get(key)?.count ?? 0) + 1, example: f });
  }
  console.log(`\n${failed.length} of ${all.length} records were refused by the FHIR server:`);
  for (const [key, k] of kinds) console.log(`- ${k.count} x ${key}\n    e.g. ${k.example.what}: ${k.example.why.slice(0, 3).join(' ; ')}`);
  process.exit(1);
}
console.log(`Done. ${all.length} records loaded. Open http://localhost:8092`);
