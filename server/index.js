import Fastify from 'fastify';
import fastifyStatic from '@fastify/static';
import { readFile, writeFile, appendFile, mkdir } from 'node:fs/promises';
import path from 'node:path';
import { createHash, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { checkCall, operationOutcome, fromAnotherSite, fhirContentType } from './guard.js';
import { VERSION } from './version.js';
import { suggestFromPdf } from './suggest.js';
import { readDocument, status as readerStatus, saveKey, removeKey, keyTail } from './reader.js';
import { gather, assemble, notesFor, fileName, rulesFrom, terminologyNotLoaded } from './summary.js';
import { renderPdf } from './summary-pdf.js';
import { parseFile, plan as importPlan, planView, transaction as importTransaction, typesToCompare, resultDays, ImportError } from './fhir-import.js';
import { parsePayload, convert as haeConvert, daysCovered, plan as haePlan, transaction as haeTransaction, refusalText as haeRefusal, TAG as HAE_TAG, HaeError } from './health-auto-export.js';
import { KINDS as TX_KINDS, search as txSearch, lookup as txLookup, TxError, TERMINOLOGY_BASE } from './terminology.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const FHIR_BASE = (process.env.FHIR_BASE || 'http://fhir:8080/fhir').replace(/\/$/, '');
// The address HAPI writes into links (server_address in application.yaml)
const FHIR_PUBLIC = (process.env.FHIR_PUBLIC_BASE || 'http://localhost:8080/fhir').replace(/\/$/, '');
const WRITES = process.env.PORTAL_WRITES === 'true';              // saving from the app
const CONNECTOR_WRITES = process.env.CONNECTOR_WRITES === 'true'; // saving through Claude's connector (phase 3)
const CONFIG_DIR = process.env.CONFIG_DIR || path.join(here, '..', 'config');
const DATA_DIR = process.env.DATA_DIR || path.join(here, '..', 'data');
const PORT = Number(process.env.PORT || 3000);

const app = Fastify({ logger: { level: 'info' }, bodyLimit: 30 * 1024 * 1024, trustProxy: false });

// Keep request bodies raw so they are forwarded byte for byte
app.removeAllContentTypeParsers();
app.addContentTypeParser('*', { parseAs: 'buffer' }, (_req, body, done) => done(null, body));

await mkdir(DATA_DIR, { recursive: true });
async function audit(line) {
  await appendFile(path.join(DATA_DIR, 'audit.log'), `${new Date().toISOString()}\t${line}\n`);
}

// Phase 2: requests that arrive through Tailscale Serve must carry an allowed Tailscale login.
// Serve adds Tailscale-User-Login itself and strips any copy a client sends; it is absent for tagged devices.
// Requests made on the host itself (localhost) are accepted as before.
const TAILSCALE_LOGINS = (process.env.TAILSCALE_LOGINS || '').split(',').map((s) => s.trim().toLowerCase()).filter(Boolean);
const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]', 'portal']);
function arrivedRemotely(req) {
  const host = String(req.headers.host || '').toLowerCase().replace(/:\d+$/, '');
  return !LOCAL_HOSTS.has(host) || !!req.headers['x-forwarded-for'] || !!req.headers['x-forwarded-host'] || Object.keys(req.headers).some((h) => h.startsWith('tailscale-'));
}
app.addHook('onRequest', async (req, reply) => {
  if (!arrivedRemotely(req)) return;
  const login = String(req.headers['tailscale-user-login'] || '').toLowerCase();
  if (login && TAILSCALE_LOGINS.includes(login)) { req.remoteLogin = login; return; }
  req.log.warn({ host: req.headers.host, login }, 'remote request refused');
  await audit(`REFUSED-REMOTE\t${req.method}\t${req.url.split('?')[0]}\t${login || 'no login'}`);
  return reply.code(403).type('text/plain').send('This health portal is private. Sign in to Tailscale as its owner to open it.');
});

// Only the portal's own pages may change anything. A page on another website, open in a browser on this
// computer, could otherwise send a POST here: the browser would deliver it, and the portal trusts localhost.
// Phone Shortcuts and the importers are not browser pages and send neither header, so they pass.
app.addHook('onRequest', async (req, reply) => {
  if (!fromAnotherSite(req.method, req.headers)) return;
  req.log.warn({ method: req.method, path: req.url.split('?')[0], origin: req.headers.origin }, 'request from another site refused');
  await audit(`REFUSED-OTHER-SITE\t${req.method}\t${req.url.split('?')[0]}\t${String(req.headers.origin || req.headers['sec-fetch-site'] || '').slice(0, 200)}`);
  return reply.code(403).send({ error: 'not allowed from another site' });
});

// Health data must not be cached anywhere
app.addHook('onSend', async (req, reply) => {
  if (req.url.startsWith('/api') || req.url.startsWith('/fhir')) reply.header('Cache-Control', 'no-store');
});

app.get('/api/health', async (_req, reply) => {
  const t0 = Date.now();
  try {
    const r = await fetch(`${FHIR_BASE}/metadata?_summary=true`, { signal: AbortSignal.timeout(8000) });
    const ok = r.ok;
    const body = ok ? await r.json() : null;
    return reply.code(ok ? 200 : 502).send({
      portal: 'ok', version: VERSION, fhir: ok ? 'ok' : `HTTP ${r.status}`, fhirVersion: body?.software?.version,
      ms: Date.now() - t0, writes: WRITES,
    });
  } catch (e) {
    return reply.code(502).send({ portal: 'ok', version: VERSION, fhir: 'not answering', error: String(e.message || e), writes: WRITES });
  }
});

// Your own file in the config folder wins; otherwise the example shipped with the app is used.
const EXAMPLE_DIR = path.join(here, '..', 'config.example');
async function configText(file) {
  try { return await readFile(path.join(CONFIG_DIR, file), 'utf8'); }
  catch { return readFile(path.join(EXAMPLE_DIR, file), 'utf8'); }
}

app.get('/api/config/:name', async (req, reply) => {
  const allowed = { site: 'site.json', 'optimal-ranges': 'optimal-ranges.json', panels: 'panels.json', illness: 'illness.json', 'test-names': 'test-names.json', 'test-info': 'test-info.json', 'loinc-suggestions': 'loinc-suggestions.json', 'code-suggestions': 'code-suggestions.json' };
  const file = allowed[req.params.name];
  if (!file) return reply.code(404).send({ error: 'unknown config' });
  return reply.type('application/json').send(await configText(file));
});

async function forward(req, reply, prefix) {
  const url = new URL(req.url, 'http://portal');
  const rest = url.pathname.slice(prefix.length).replace(/^\//, '');
  const seg = rest === '' ? [] : rest.split('/').map(decodeURIComponent);
  const decision = checkCall(req.method, seg, url.searchParams, { writes: prefix === '/fhir' ? CONNECTOR_WRITES : WRITES });
  if (!decision.ok) {
    req.log.warn({ method: req.method, path: url.pathname, reason: decision.reason }, 'refused');
    if (req.method !== 'GET') await audit(`REFUSED\t${prefix}\t${req.method}\t${url.pathname}\t${decision.reason}`);
    return reply.code(decision.status).type('application/fhir+json').send(operationOutcome(decision.reason));
  }
  if (prefix === '/api/fhir' && req.method === 'PUT' && !req.headers['if-match']) {
    return reply.code(428).type('application/fhir+json')
      .send(operationOutcome('Updates must name the version they replace (If-Match)'));
  }

  const headers = {};
  for (const h of ['accept', 'if-match', 'if-none-exist', 'prefer']) {
    if (req.headers[h]) headers[h] = req.headers[h];
  }
  // A body goes on to the FHIR server only as FHIR JSON, under a header the portal writes itself
  if (!['GET', 'HEAD'].includes(req.method) && req.body?.length) {
    const type = fhirContentType(req.headers['content-type'], { form: seg.at(-1) === '_search' });
    if (!type) {
      if (decision.write) await audit(`REFUSED\t${prefix}\t${req.method}\t${url.pathname}\tcontent type`);
      return reply.code(415).type('application/fhir+json').send(operationOutcome('Records must be sent as FHIR JSON (Content-Type: application/fhir+json)'));
    }
    headers['content-type'] = type;
  }
  if (!headers.accept) headers.accept = 'application/fhir+json';
  // HAPI reuses search results for a minute; ask for fresh ones so a change shows straight away
  if (req.method === 'GET') headers['cache-control'] = 'no-cache';
  const target = `${FHIR_BASE}/${seg.map(encodeURIComponent).join('/')}${url.search}`;
  const upstream = await fetch(target, {
    method: req.method,
    headers,
    body: ['GET', 'HEAD'].includes(req.method) ? undefined : req.body,
    // The first validation after HAPI starts loads the AU profiles and can take minutes
    signal: AbortSignal.timeout(seg.some((s) => s === '$validate') ? 300000 : 120000),
  });

  // Point links at the portal instead of HAPI
  const publicBase = `${req.headers['x-forwarded-proto'] === 'https' ? 'https' : 'http'}://${req.headers.host}${prefix}`;
  const rewrite = (s) => s.split(FHIR_PUBLIC).join(publicBase).split(FHIR_BASE).join(publicBase);
  let body = await upstream.text();
  body = rewrite(body);
  for (const h of ['content-type', 'etag', 'last-modified']) {
    const v = upstream.headers.get(h);
    if (v) reply.header(h, v);
  }
  for (const h of ['location', 'content-location']) {
    const v = upstream.headers.get(h);
    if (v) reply.header(h, rewrite(v));
  }
  if (decision.write) {
    await audit(`${upstream.status}\t${prefix}\t${req.method}\t${url.pathname}\t${upstream.headers.get('location') || ''}`);
    if (upstream.ok && seg[0] !== 'Provenance') {
      await recordProvenance(req, prefix, body, upstream.headers.get('location') || upstream.headers.get('content-location') || '').catch((e) => {
        req.log.error(e, 'provenance failed');
        return audit(`PROVENANCE-FAILED\t${prefix}\t${req.method}\t${url.pathname}\t${e.message}`);
      });
    }
  }
  return reply.code(upstream.status).send(body);
}

let patientRef;
async function getPatientRef() {
  if (!patientRef) {
    const b = await (await fetch(`${FHIR_BASE}/Patient?_count=1&_elements=name`, { headers: { accept: 'application/fhir+json' } })).json();
    const p = b.entry?.[0]?.resource;
    if (p) patientRef = { reference: `Patient/${p.id}`, display: p.name?.[0]?.text ?? [p.name?.[0]?.given?.join(' '), p.name?.[0]?.family].filter(Boolean).join(' ') };
  }
  return patientRef;
}

// Every change made through the portal gets a Provenance record: what, when, who, and why if given.
async function recordProvenance(req, prefix, responseBody, location) {
  let saved;
  try { saved = JSON.parse(responseBody); } catch { /* no body returned */ }
  if (!saved?.id || !saved.resourceType || saved.resourceType === 'OperationOutcome') {
    // Fall back to the Location header: .../Type/id/_history/version
    const m = location.match(/([A-Za-z]+)\/([A-Za-z0-9.-]+)\/_history\/([A-Za-z0-9.-]+)$/);
    if (!m) throw new Error('could not tell what was saved');
    saved = { resourceType: m[1], id: m[2], meta: { versionId: m[3] } };
  }
  const part = (code) => ({ coding: [{ system: 'http://terminology.hl7.org/CodeSystem/provenance-participant-type', code }] });
  const viaConnector = prefix === '/fhir';
  const reason = req.headers['x-portal-reason'] ? decodeURIComponent(String(req.headers['x-portal-reason'])).slice(0, 500) : '';
  const prov = {
    resourceType: 'Provenance',
    target: [{ reference: `${saved.resourceType}/${saved.id}`, display: `version ${saved.meta?.versionId ?? '?'}` }],
    recorded: new Date().toISOString(),
    activity: { coding: [{ system: 'http://terminology.hl7.org/CodeSystem/v3-DataOperation', code: req.method === 'POST' ? 'CREATE' : 'UPDATE' }] },
    ...(reason ? { reason: [{ text: reason }] } : {}),
    agent: viaConnector
      ? [{ type: part('author'), who: { display: 'Claude (FHIR connector)' } }, { type: part('custodian'), who: await getPatientRef() }]
      : [{ type: part('author'), who: await getPatientRef() }, { type: part('assembler'), who: { display: 'Health portal' } }],
  };
  const r = await fetch(`${FHIR_BASE}/Provenance`, {
    method: 'POST', headers: { 'content-type': 'application/fhir+json', accept: 'application/fhir+json' }, body: JSON.stringify(prov),
  });
  if (!r.ok) throw new Error(`Provenance HTTP ${r.status}: ${(await r.text()).slice(0, 300)}`);
}

// Backup status, read from the log the nightly backup writes (the backups folder is mounted read-only)
const BACKUP_LOG = process.env.BACKUP_LOG || '/backups/backup.log';
app.get('/api/status', async () => {
  let lines = [];
  try { lines = (await readFile(BACKUP_LOG, 'utf8')).split(/\r?\n/).filter(Boolean); } catch { /* not mounted */ }
  const parse = (l) => { const [time, result, file, size, detail] = l.split(/\s{2,}/); return { time, result, file, size, detail }; };
  const last = (pred) => { const l = [...lines].reverse().find(pred); return l ? parse(l) : null; };
  return {
    writes: WRITES, connectorWrites: CONNECTOR_WRITES, remote: TAILSCALE_LOGINS.length > 0,
    backup: { local: last((l) => /\s{2}OK\s{2}/.test(l)), offsite: last((l) => /OK-OFFSITE/.test(l)), lastFailure: last((l) => !/\s{2}OK(-OFFSITE)?\s{2}/.test(l)), entries: lines.length },
  };
});

// Data quality list: things noticed while editing that need a deliberate fix (kept in the portal's data folder)
const QUALITY_FILE = path.join(DATA_DIR, 'quality.json');
async function readQuality() {
  try { return JSON.parse(await readFile(QUALITY_FILE, 'utf8')); } catch { return []; }
}
app.get('/api/quality', async () => readQuality());
app.post('/api/quality', async (req, reply) => {
  let item;
  try { item = JSON.parse(req.body.toString('utf8')); } catch { return reply.code(400).send({ error: 'bad JSON' }); }
  if (!/^[A-Za-z]+\/[A-Za-z0-9.-]+$/.test(item?.ref ?? '') || typeof item.kind !== 'string') return reply.code(400).send({ error: 'ref and kind are required' });
  const list = (await readQuality()).filter((x) => !(x.ref === item.ref && x.kind === item.kind));
  if (!item.resolved) {
    list.push({ ref: item.ref, kind: item.kind, title: String(item.title ?? '').slice(0, 200),
      messages: (item.messages ?? []).slice(0, 20).map((m) => String(m).slice(0, 500)), when: new Date().toISOString() });
  }
  await writeFile(QUALITY_FILE, JSON.stringify(list, null, 2));
  return { count: list.length };
});

// Inbox: documents shared from the phone (or dropped in on the host) wait here for Import review.
// Nothing in the inbox is part of the record until it is added on the Import review page.
const INBOX_DIR = path.join(DATA_DIR, 'inbox');
const INBOX_FILE = path.join(INBOX_DIR, 'inbox.json');
await mkdir(INBOX_DIR, { recursive: true });
async function readInbox() {
  try { return JSON.parse(await readFile(INBOX_FILE, 'utf8')); } catch { return []; }
}
function sniff(buf) {
  const head = buf.subarray(0, 12);
  if (head.subarray(0, 5).toString('latin1') === '%PDF-') return ['application/pdf', 'pdf'];
  if (head[0] === 0xff && head[1] === 0xd8) return ['image/jpeg', 'jpg'];
  if (head.subarray(1, 4).toString('latin1') === 'PNG') return ['image/png', 'png'];
  if (head.subarray(4, 8).toString('latin1') === 'ftyp' && /hei[cx]|mif1|heim|heis/.test(head.subarray(8, 12).toString('latin1'))) return ['image/heic', 'heic'];
  return null;
}
// A stored file (PDF or photo) from the record, sent as itself so any browser or phone can show it.
app.get('/api/file/:id', async (req, reply) => {
  if (!/^[A-Za-z0-9.-]{1,64}$/.test(req.params.id)) return reply.code(400).send({ error: 'bad id' });
  const r = await fetch(`${FHIR_BASE}/DocumentReference/${req.params.id}`, { headers: { accept: 'application/fhir+json' } });
  if (!r.ok) return reply.code(404).send({ error: 'not found' });
  const doc = await r.json();
  const a = (doc.content ?? []).map((c) => c.attachment).find((x) => x?.data);
  if (!a) return reply.code(404).send({ error: 'no file stored' });
  const type = String(a.contentType || 'application/octet-stream').split(';')[0].trim();
  if (!/^(application\/pdf|image\/(jpeg|png|heic))$/.test(type)) return reply.code(415).send({ error: 'not a PDF or photo' });
  return reply.type(type).header('Cache-Control', 'private, no-store')
    .header('Content-Disposition', `inline; filename*=UTF-8''${encodeURIComponent(a.title || 'document')}`).send(Buffer.from(a.data, 'base64'));
});
app.get('/api/inbox', async () => readInbox());
app.post('/api/inbox', async (req, reply) => {
  let buf = Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0);
  const ctype = String(req.headers['content-type'] || '');
  // A Shortcut set to send JSON puts the file in a field as base64 text: take the first field that holds a file
  if (/json/i.test(ctype) && buf.length && !sniff(buf)) {
    try {
      for (const v of Object.values(JSON.parse(buf.toString('utf8')))) {
        if (typeof v !== 'string' || v.length < 8) continue;
        const b = Buffer.from(v, 'base64');
        if (sniff(b)) { buf = b; break; }
      }
    } catch { /* not JSON after all: handled below */ }
  }
  let partName = '';
  // A phone Shortcut set to send a "Form" wraps the file in multipart: take the first file part out of it
  const bm = /multipart\/form-data;.*boundary=("?)([^";]+)\1/i.exec(ctype);
  if (bm) {
    const sep = Buffer.from(`--${bm[2]}`);
    let at = buf.indexOf(sep);
    while (at >= 0) {
      const next = buf.indexOf(sep, at + sep.length);
      if (next < 0) break;
      const part = buf.subarray(at + sep.length + 2, next - 2);
      const split = part.indexOf('\r\n\r\n');
      if (split > 0) {
        const head = part.subarray(0, split).toString('latin1');
        const body = part.subarray(split + 4);
        if (sniff(body)) { buf = body; partName = /filename="([^"]*)"/i.exec(head)?.[1] ?? ''; break; }
      }
      at = next;
    }
  }
  // Tolerate a few stray bytes before a PDF's header
  const pdfAt = buf.subarray(0, 1024).indexOf('%PDF-');
  if (pdfAt > 0) buf = buf.subarray(pdfAt);
  if (!buf.length) {
    await audit(`INBOX\trefused\tempty\t${ctype}\t${req.remoteLogin || 'local'}`);
    return reply.code(400).type('text/plain').send('Nothing was received. Share a PDF or a photo.');
  }
  const kind = sniff(buf);
  if (!kind) {
    // Keep what was sent so the cause can be found; it is not part of the record or the waiting list
    const rid = `${Date.now().toString(36)}${randomBytes(2).toString('hex')}`;
    await mkdir(path.join(INBOX_DIR, 'refused'), { recursive: true });
    await writeFile(path.join(INBOX_DIR, 'refused', `${rid}.bin`), buf.subarray(0, 30 * 1024 * 1024));
    await audit(`INBOX\trefused\t${rid}\t${ctype}\t${buf.length}\t${buf.subarray(0, 16).toString('hex')}\t${String(req.headers['x-filename'] || '').slice(0, 120)}\t${req.remoteLogin || 'local'}`);
    return reply.code(415).type('text/plain').send('Only PDFs and photos (JPEG, PNG, HEIC) can be sent here.');
  }
  let name = String(req.headers['x-filename'] || '') || partName;
  try { name = decodeURIComponent(name); } catch { /* keep as sent */ }
  name = name.replace(/[\u0000-\u001f\/:*?"<>|]/g, ' ').trim().slice(0, 150) || `Shared document.${kind[1]}`;
  if (!/\.[A-Za-z0-9]{2,5}$/.test(name)) name += `.${kind[1]}`;
  const sha = createHash('sha256').update(buf).digest('hex');
  const list = await readInbox();
  const dup = list.find((x) => x.sha256 === sha);
  if (dup) return reply.type('text/plain').send(`Already received: ${dup.name}. It is in Import review${dup.status === 'new' ? '' : ` (${dup.status})`}.`);
  // Read the PDF's own text here on the host and propose a title, date, kind and provider for the filing form
  let suggest;
  if (kind[1] === 'pdf') {
    try {
      const orgs = await (await fetch(`${FHIR_BASE}/Organization?_count=500&_elements=name`, { headers: { accept: 'application/fhir+json' }, signal: AbortSignal.timeout(8000) })).json();
      const site = JSON.parse(await configText('site.json').catch(() => '{}'));
      suggest = await suggestFromPdf(buf, (orgs.entry ?? []).map((e) => e.resource?.name).filter(Boolean), site.commonProviders ?? []);
    } catch (e) { req.log.warn({ err: String(e) }, 'could not read the PDF for suggestions'); }
    // Files are always named the same way: the date, then the name of the test or scan
    if (suggest?.title && suggest.date) name = `${suggest.date ? `${suggest.date} ` : ''}${suggest.title}.pdf`.replace(/[\u0000-\u001f\/:*?"<>|]/g, ' ').slice(0, 150);
  }
  const id = `${Date.now().toString(36)}${randomBytes(4).toString('hex')}`;
  await writeFile(path.join(INBOX_DIR, `${id}.${kind[1]}`), buf);
  list.push({ id, name, type: kind[0], ext: kind[1], size: buf.length, sha256: sha, received: new Date().toISOString(), via: req.remoteLogin ? 'phone or another device' : 'this computer', status: 'new', ...(suggest ? { suggest } : {}) });
  await writeFile(INBOX_FILE, JSON.stringify(list, null, 2));
  await audit(`INBOX\treceived\t${id}\t${kind[0]}\t${buf.length}\t${req.remoteLogin || 'local'}`);
  // Read it with Claude in the background, so the phone is not kept waiting
  if ((await readerStatus(DATA_DIR)).ready && kind[1] !== 'heic') readInboxItem(id).catch((e) => req.log.error(e, 'read failed'));
  return reply.code(201).type('text/plain').send(`Received: ${name} (${Math.max(1, Math.round(buf.length / 1024))} KB). Open Import review in the health portal to check it.`);
});
// Reading a waiting document with Claude. The whole document goes to Anthropic's API; what comes back waits for review.
let testNames = { at: 0, list: [] };
async function knownTests() {
  if (Date.now() - testNames.at < 10 * 60 * 1000) return testNames.list;
  const seen = new Map();
  let url = `${FHIR_BASE}/Observation?category=laboratory&_elements=code,status&_count=500`;
  while (url) {
    const b = await (await fetch(url, { headers: { accept: 'application/fhir+json', 'cache-control': 'no-cache' }, signal: AbortSignal.timeout(60000) })).json();
    for (const e of b.entry ?? []) {
      const o = e.resource;
      const name = o?.code?.text?.trim();
      if (!name || o.status === 'entered-in-error') continue;
      if (!seen.has(name.toLowerCase())) seen.set(name.toLowerCase(), name);
    }
    // HAPI writes its public address into the link to the next page: swap in the address this container can reach
    url = b.link?.find((l) => l.relation === 'next')?.url?.split(FHIR_PUBLIC).join(FHIR_BASE) ?? null;
  }
  testNames = { at: Date.now(), list: [...seen.values()].sort() };
  return testNames.list;
}
const reading = new Set();
async function readInboxItem(id) {
  const first = (await readInbox()).find((x) => x.id === id);
  if (!first) throw new Error('not found');
  if (reading.has(id)) throw new Error('This document is already being read.');
  reading.add(id);
  let outcome;
  try {
    const buf = await readFile(path.join(INBOX_DIR, `${first.id}.${first.ext}`));
    const { read, usage } = await readDocument({ buf, type: first.type, tests: await knownTests(), dir: DATA_DIR, id });
    outcome = { read, readUsage: usage, readError: undefined };
    await audit(`CLAUDE\tread\t${id}\t${usage.model}\t${usage.input} in\t${usage.output} out\tUS$${usage.usd}`);
  } catch (e) {
    outcome = { readError: String(e.message || e).slice(0, 300), ...(e.usage ? { readUsage: e.usage } : {}) };
    await audit(`CLAUDE\tfailed\t${id}\t${outcome.readError}`);
  } finally { reading.delete(id); }
  // Take the list again: other documents may have arrived while this one was being read
  const list = await readInbox();
  const item = list.find((x) => x.id === id);
  if (!item) throw new Error('not found');
  Object.assign(item, outcome);
  // Files are always named the same way: the date, then the name of the test or scan
  if (outcome.read?.title && /^\d{4}-\d{2}-\d{2}$/.test(outcome.read.date)) item.name = `${outcome.read.date} ${outcome.read.title}.${item.ext}`.replace(/[\u0000-\u001f\/:*?"<>|]/g, ' ').slice(0, 150);
  await writeFile(INBOX_FILE, JSON.stringify(list, null, 2));
  return item;
}
app.get('/api/reader', async () => ({ ...(await readerStatus(DATA_DIR)), keyEndsWith: await keyTail(), reading: [...reading] }));
// The API key box on Settings. The key is written to its file and never sent back, shown or logged.
app.post('/api/reader/key', async (req, reply) => {
  // Only this portal's own pages may set or remove the key
  const origin = String(req.headers.origin || '');
  if (origin && origin.replace(/^https?:\/\//, '') !== String(req.headers.host || '')) return reply.code(403).send({ error: 'not allowed from another site' });
  const text = Buffer.isBuffer(req.body) ? req.body.toString('utf8') : '';
  if (text.length > 1000) return reply.code(400).send({ error: 'That is too long to be an API key.' });
  try {
    if (req.headers['x-key-action'] === 'remove') { await removeKey(); await audit(`CLAUDE\tkey removed\t${req.remoteLogin || 'local'}`); return { saved: false }; }
    const { accepted } = await saveKey(text);
    await audit(`CLAUDE\tkey saved\t${accepted ? 'accepted by Anthropic' : 'could not be checked'}\t${req.remoteLogin || 'local'}`);
    return { saved: true, accepted, keyEndsWith: await keyTail() };
  } catch (e) {
    const known = /Anthropic API key|admin key|did not accept/.test(e.message);
    if (!known) req.log.error({ code: e.code }, 'key could not be saved');
    return reply.code(400).send({ error: known ? e.message : 'The key could not be saved on this computer.' });
  }
});
app.post('/api/inbox/:id/read', async (req, reply) => {
  if (!(await readerStatus(DATA_DIR)).ready) return reply.code(409).send({ error: 'Reading with Claude is not set up yet: no API key has been saved.' });
  try { return await readInboxItem(req.params.id); } catch (e) { return reply.code(e.message === 'not found' ? 404 : 409).send({ error: e.message }); }
});
app.get('/api/inbox/:id/file', async (req, reply) => {
  const item = (await readInbox()).find((x) => x.id === req.params.id);
  if (!item) return reply.code(404).send({ error: 'not found' });
  const buf = await readFile(path.join(INBOX_DIR, `${item.id}.${item.ext}`));
  return reply.type(item.type).header('Content-Disposition', `inline; filename*=UTF-8''${encodeURIComponent(item.name)}`).send(buf);
});
// Mark a waiting document as added to the record (with the record it became), set aside, or waiting again. Files are kept.
app.post('/api/inbox/:id', async (req, reply) => {
  let change;
  try { change = JSON.parse(req.body.toString('utf8')); } catch { return reply.code(400).send({ error: 'bad JSON' }); }
  if (!['new', 'filed', 'set-aside'].includes(change?.status)) return reply.code(400).send({ error: 'status must be new, filed or set-aside' });
  if (change.ref != null && !/^[A-Za-z]+\/[A-Za-z0-9.-]+$/.test(change.ref)) return reply.code(400).send({ error: 'bad ref' });
  const list = await readInbox();
  const item = list.find((x) => x.id === req.params.id);
  if (!item) return reply.code(404).send({ error: 'not found' });
  item.status = change.status;
  if (change.ref) item.ref = change.ref;
  if (typeof change.note === 'string') item.note = change.note.slice(0, 500);
  item.changed = new Date().toISOString();
  await writeFile(INBOX_FILE, JSON.stringify(list, null, 2));
  await audit(`INBOX\t${change.status}\t${item.id}\t${change.ref || ''}`);
  return item;
});

// Australian Patient Summary (AU PS): built on request from the record, never stored.
// The page asks for a fresh one; the PDF and FHIR downloads that follow reuse it, so all three are the same document.
const summaryReader = {
  async search(type, params = {}) {
    // A parameter given as a list is sent once for each value (date=ge…&date=le…)
    let url = `${FHIR_BASE}/${type}?${new URLSearchParams(Object.entries({ _count: '500', ...params }).flatMap(([k, v]) => (Array.isArray(v) ? v.map((x) => [k, x]) : [[k, v]])))}`;
    const out = [];
    while (url) {
      const r = await fetch(url, { headers: { accept: 'application/fhir+json', 'cache-control': 'no-cache' }, signal: AbortSignal.timeout(120000) });
      if (!r.ok) throw new Error(`The FHIR server answered HTTP ${r.status} when asked for ${type}`);
      const b = await r.json();
      for (const e of b.entry ?? []) if (e.resource?.resourceType === type) out.push(e.resource);
      if (Number(params._count) < 500) break; // a small count asks for the first few only, such as the latest
      // HAPI writes its public address into the link to the next page: swap in the address this container can reach
      url = b.link?.find((l) => l.relation === 'next')?.url?.split(FHIR_PUBLIC).join(FHIR_BASE) ?? null;
    }
    return out;
  },
  async read(type, id) {
    const r = await fetch(`${FHIR_BASE}/${type}/${encodeURIComponent(id)}`, { headers: { accept: 'application/fhir+json' }, signal: AbortSignal.timeout(30000) });
    return r.ok ? r.json() : null;
  },
};
// The person's own choices of what goes in, by "Type/id", kept in the portal's data folder (references only, no health data)
const SUMMARY_CHOICES_FILE = path.join(DATA_DIR, 'summary-choices.json');
async function readSummaryChoices() {
  try { const c = JSON.parse(await readFile(SUMMARY_CHOICES_FILE, 'utf8')); return { include: c.include ?? [], exclude: c.exclude ?? [] }; } catch { return { include: [], exclude: [] }; }
}
let lastSummary = null;
async function currentSummary(fresh) {
  if (!fresh && lastSummary && Date.now() - lastSummary.at < 15 * 60 * 1000) return lastSummary;
  const site = JSON.parse(await configText('site.json').catch(() => '{}'));
  const g = await gather(summaryReader, { cpapDevice: site.cpapDevice, rules: rulesFrom(site.summary), choices: await readSummaryChoices() });
  lastSummary = { at: Date.now(), ...assemble(g, { uuid: randomUUID, timeZone: site.timeZone || undefined, custodian: site.summary?.custodian }), notes: notesFor(g), curation: g.curation, rules: g.rules };
  return lastSummary;
}
async function summaryOr500(req, reply, fresh) {
  try { return await currentSummary(fresh); } catch (e) {
    req.log.error(e, 'summary failed');
    reply.code(e.message.startsWith('There is no patient') ? 409 : 502).send({ error: e.message });
    return null;
  }
}
const disposition = (kind, name) => `${kind}; filename*=UTF-8''${encodeURIComponent(name)}`;
// The page: the document plus notes on how it was made
app.get('/api/summary/view', async (req, reply) => {
  const s = await summaryOr500(req, reply, req.query.fresh === '1');
  if (!s) return reply;
  await audit(`SUMMARY\tview\t${req.remoteLogin || 'local'}`);
  return { bundle: s.bundle, view: s.view, notes: s.notes, curation: s.curation, rules: s.rules, files: { json: fileName(s.view, 'json'), pdf: fileName(s.view, 'pdf') } };
});
// What goes in: the person's ticks and unticks, replacing the ones kept before. Empty lists go back to the usual rules.
app.post('/api/summary/choices', async (req, reply) => {
  let body;
  try { body = JSON.parse(req.body.toString('utf8')); } catch { return reply.code(400).send({ error: 'bad JSON' }); }
  const refs = (v) => (Array.isArray(v) ? v : []).filter((r) => typeof r === 'string' && /^[A-Za-z]+\/[A-Za-z0-9.-]{1,64}$/.test(r)).slice(0, 5000);
  const include = [...new Set(refs(body?.include))], exclude = [...new Set(refs(body?.exclude))].filter((r) => !include.includes(r));
  await writeFile(SUMMARY_CHOICES_FILE, JSON.stringify({ include, exclude, changed: new Date().toISOString() }, null, 2));
  lastSummary = null;
  await audit(`SUMMARY\tchoices\t${include.length} in\t${exclude.length} out\t${req.remoteLogin || 'local'}`);
  return { include: include.length, exclude: exclude.length };
});
// The FHIR document Bundle, to import into another system
app.get('/api/summary/fhir', async (req, reply) => {
  const s = await summaryOr500(req, reply, false);
  if (!s) return reply;
  await audit(`SUMMARY\tfhir\t${req.remoteLogin || 'local'}`);
  return reply.type('application/fhir+json').header('Content-Disposition', disposition(req.query.download === '1' ? 'attachment' : 'inline', fileName(s.view, 'json')))
    .send(JSON.stringify(s.bundle, null, 2));
});
app.get('/api/summary/pdf', async (req, reply) => {
  const s = await summaryOr500(req, reply, false);
  if (!s) return reply;
  await audit(`SUMMARY\tpdf\t${req.remoteLogin || 'local'}`);
  return reply.type('application/pdf').header('Content-Disposition', disposition(req.query.download === '1' ? 'attachment' : 'inline', fileName(s.view, 'pdf')))
    .send(await renderPdf(s.view));
});
// Check the document against the AU PS profiles on the FHIR server. Nothing is saved.
app.post('/api/summary/check', async (req, reply) => {
  const s = await summaryOr500(req, reply, false);
  if (!s) return reply;
  let oo;
  try {
    const r = await fetch(`${FHIR_BASE}/Bundle/$validate`, {
      method: 'POST', headers: { 'content-type': 'application/fhir+json', accept: 'application/fhir+json' }, body: JSON.stringify(s.bundle),
      signal: AbortSignal.timeout(300000), // the first check after HAPI starts loads the profiles and can take minutes
    });
    oo = await r.json();
  } catch (e) {
    return reply.code(502).send({ error: `The FHIR server didn't answer the check: ${e.message}` });
  }
  if (!Array.isArray(oo?.issue)) return reply.code(502).send({ error: 'The FHIR server gave no answer to the check.' });
  const seen = new Set();
  const issues = [];
  for (const i of oo.issue) {
    const text = i.diagnostics ?? i.details?.text ?? '';
    const where = i.expression?.[0] ?? i.location?.[0] ?? '';
    const k = `${i.severity}|${where}|${text}`;
    if (seen.has(k)) continue;
    seen.add(k);
    const n = /^Bundle\.entry\[(\d+)\]/.exec(where)?.[1];
    const entry = n != null ? s.bundle.entry[Number(n)]?.resource : undefined;
    const issue = { severity: i.severity, text, where: where.replace(/^Bundle\.entry\[\d+\]\.resource/, entry?.resourceType ?? 'Bundle'),
      ref: n != null ? s.sources[Number(n)] : null };
    // The server has no terminology loaded, so it says so for every coded value. Marked, so the page can set them apart
    if (terminologyNotLoaded(issue)) issue.terminology = true;
    issues.push(issue);
  }
  // Only a profile the server has never heard of counts, not an unknown code system met while checking against one
  const unknownProfile = issues.some((i) => /(unknown profile|profile reference)\s+'?https?:\/\/hl7\.org(\.au\/fhir\/ps|\/fhir\/uv\/ips)\/StructureDefinition\//i.test(i.text));
  await audit(`SUMMARY\tcheck\t${issues.filter((i) => ['error', 'fatal'].includes(i.severity)).length} errors\t${req.remoteLogin || 'local'}`);
  return { profilesInstalled: !unknownProfile, issues };
});

// Importing FHIR files (issue #1). A file is kept in the data folder with its plan, and nothing joins the record
// until the person chooses what to add. The chosen records go in as one transaction: all of them, or none.
const FHIR_IMPORT_DIR = path.join(DATA_DIR, 'fhir-imports');
const FHIR_IMPORT_FILE = path.join(FHIR_IMPORT_DIR, 'imports.json');
await mkdir(FHIR_IMPORT_DIR, { recursive: true });
async function readImports() {
  try { return JSON.parse(await readFile(FHIR_IMPORT_FILE, 'utf8')); } catch { return []; }
}
const writeImports = (list) => writeFile(FHIR_IMPORT_FILE, JSON.stringify(list, null, 2));
async function recordPatient() {
  const b = await (await fetch(`${FHIR_BASE}/Patient?_count=2`, { headers: { accept: 'application/fhir+json', 'cache-control': 'no-cache' }, signal: AbortSignal.timeout(30000) })).json();
  const list = (b.entry ?? []).map((e) => e.resource).filter((r) => r?.resourceType === 'Patient');
  if (!list.length) throw new ImportError('There is no patient in the record yet, so there is nothing to import into.', 409);
  return list[0];
}
async function planFor(item) {
  const parsed = parseFile(await readFile(path.join(FHIR_IMPORT_DIR, `${item.id}.json`), 'utf8'));
  const existing = {};
  for (const type of typesToCompare(parsed)) {
    const params = type === 'DocumentReference' ? { _elements: 'identifier,type,description,date,status' }
      // Tens of thousands of device readings are left out of the comparison: files rarely hold them, and reading them all is slow
      : type === 'Observation' ? { '_tag:not': 'urn:x-health-portal:source|apple-health,urn:x-health-portal:source|sleephq' } : {};
    existing[type] = await summaryReader.search(type, params);
  }
  // Device readings: only those on the days the file has results for, when there are not too many days to ask about
  const days = existing.Observation ? resultDays(parsed) : [];
  if (days.length && days.length <= 200) {
    for (let i = 0; i < days.length; i += 8) {
      const got = await Promise.all(days.slice(i, i + 8).map((d) => summaryReader.search('Observation', { _tag: 'urn:x-health-portal:source|apple-health,urn:x-health-portal:source|sleephq', date: [`ge${d}`, `le${d}`] })));
      existing.Observation.push(...got.flat());
    }
  }
  const me = await recordPatient();
  return { parsed, me, plan: importPlan(parsed, existing, me) };
}
const importReply = (req, reply, e) => {
  if (!(e instanceof ImportError)) req.log.error(e, 'FHIR import failed');
  return reply.code(e instanceof ImportError ? e.status : 502).send({ error: e instanceof ImportError ? e.message : `The FHIR server could not be read: ${e.message}` });
};
app.get('/api/import/fhir', async () => (await readImports()).map(({ id, name, size, received, kind, counts, imported, status }) => ({ id, name, size, received, kind, counts, status, imported })).reverse());
// Only this portal's own pages may send a file or add records (a page on another site could otherwise post here)
const fromOtherSite = (req) => { const o = String(req.headers.origin || ''); return !!o && o.replace(/^https?:\/\//, '') !== String(req.headers.host || ''); };
app.post('/api/import/fhir', async (req, reply) => {
  if (fromOtherSite(req)) return reply.code(403).send({ error: 'not allowed from another site' });
  const buf = Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0);
  if (!buf.length) return reply.code(400).send({ error: 'Nothing was received. Choose a FHIR file in JSON or NDJSON.' });
  let name = String(req.headers['x-filename'] || 'FHIR file.json');
  try { name = decodeURIComponent(name); } catch { /* keep as sent */ }
  name = name.replace(/[\u0000-\u001f\/:*?"<>|]/g, ' ').trim().slice(0, 150) || 'FHIR file.json';
  try { parseFile(buf.toString('utf8')); } catch (e) { return importReply(req, reply, e); }
  const sha256 = createHash('sha256').update(buf).digest('hex');
  const list = await readImports();
  const before = list.find((x) => x.sha256 === sha256 && x.status === 'imported');
  const id = `${Date.now().toString(36)}${randomBytes(4).toString('hex')}`;
  await writeFile(path.join(FHIR_IMPORT_DIR, `${id}.json`), buf);
  const item = { id, name, size: buf.length, sha256, received: new Date().toISOString(), status: 'new' };
  try {
    const { plan } = await planFor(item);
    Object.assign(item, { kind: plan.kind, counts: plan.counts });
    list.push(item);
    await writeImports(list);
    await audit(`FHIR-IMPORT\treceived\t${id}\t${plan.kind}\t${buf.length}\t${req.remoteLogin || 'local'}`);
    return { id, name, ...(before ? { importedBefore: before.imported?.when } : {}), ...planView(plan) };
  } catch (e) { return importReply(req, reply, e); }
});
app.get('/api/import/fhir/:id', async (req, reply) => {
  const item = (await readImports()).find((x) => x.id === req.params.id);
  if (!item) return reply.code(404).send({ error: 'not found' });
  try { const { plan } = await planFor(item); return { id: item.id, name: item.name, status: item.status, imported: item.imported, ...planView(plan) }; } catch (e) { return importReply(req, reply, e); }
});
app.post('/api/import/fhir/:id', async (req, reply) => {
  if (fromOtherSite(req)) return reply.code(403).send({ error: 'not allowed from another site' });
  let ask;
  try { ask = JSON.parse(req.body.toString('utf8')); } catch { return reply.code(400).send({ error: 'bad JSON' }); }
  if (!WRITES) return reply.code(403).send({ error: 'Saving is switched off in this version of the portal.' });
  const list = await readImports();
  const item = list.find((x) => x.id === req.params.id);
  if (!item) return reply.code(404).send({ error: 'not found' });
  if (item.status === 'imported') return reply.code(409).send({ error: 'This file has already been imported.' });
  if (ask?.status === 'set-aside') { item.status = 'set-aside'; await writeImports(list); await audit(`FHIR-IMPORT\tset-aside\t${item.id}`); return { status: item.status }; }
  if (!Array.isArray(ask?.include)) return reply.code(400).send({ error: 'include must list the records to add' });
  let built, me;
  try {
    const p = await planFor(item);
    me = p.me;
    if (p.plan.person.match === 'different' && !ask.samePerson) throw new ImportError(`This file is about ${p.plan.person.fileName || 'someone'}${p.plan.person.fileBirthDate ? `, born ${p.plan.person.fileBirthDate}` : ''}. Confirm it is about you before importing it.`, 409);
    built = importTransaction(p.plan, ask.include, { me: `Patient/${me.id}`, importId: item.id, checked: ask.checked === true, uuid: randomUUID });
  } catch (e) { return importReply(req, reply, e); }
  const r = await fetch(FHIR_BASE, {
    method: 'POST', headers: { 'content-type': 'application/fhir+json', accept: 'application/fhir+json' }, body: JSON.stringify(built.bundle),
    signal: AbortSignal.timeout(600000),
  });
  const body = await r.json().catch(() => null);
  if (!r.ok || body?.resourceType !== 'Bundle') {
    // Point each problem at the record it is about, in the words of the list the person saw
    const issues = (body?.issue ?? []).filter((i) => i.severity === 'error' || i.severity === 'fatal').slice(0, 50).map((i) => {
      const text = i.diagnostics ?? i.details?.text ?? '';
      const n = /Bundle\.entry\[(\d+)\]/.exec(`${i.expression?.[0] ?? ''} ${i.location?.[0] ?? ''} ${text}`)?.[1];
      const it = n != null ? built.adding[Number(n)] : undefined;
      return { text, record: it ? `${it.type}: ${it.label}` : undefined, n: it?.n };
    });
    await audit(`FHIR-IMPORT\trefused\t${item.id}\tHTTP ${r.status}\t${issues.length} errors`);
    return reply.code(422).send({ error: 'The FHIR server refused the import, so nothing was added.', issues });
  }
  const created = (body.entry ?? []).map((e) => /([A-Za-z]+\/[A-Za-z0-9.-]+)\/_history/.exec(e.response?.location ?? '')?.[1]).filter(Boolean);
  // One Provenance record for the whole import: what was added, from which file, why, and by whom
  const reason = String(ask.reason ?? '').trim().slice(0, 500) || `Imported from the FHIR file ${item.name}`;
  const part = (code) => ({ coding: [{ system: 'http://terminology.hl7.org/CodeSystem/provenance-participant-type', code }] });
  const prov = {
    resourceType: 'Provenance', target: created.map((reference) => ({ reference })), recorded: new Date().toISOString(),
    activity: { coding: [{ system: 'http://terminology.hl7.org/CodeSystem/v3-DataOperation', code: 'CREATE' }] }, reason: [{ text: reason }],
    agent: [{ type: part('author'), who: { reference: `Patient/${me.id}`, display: me.name?.[0]?.text } }, { type: part('assembler'), who: { display: 'Health portal' } }],
    entity: [{ role: 'source', what: { display: `FHIR file ${item.name}` } }],
  };
  const pr = await fetch(`${FHIR_BASE}/Provenance`, { method: 'POST', headers: { 'content-type': 'application/fhir+json', accept: 'application/fhir+json' }, body: JSON.stringify(prov) }).catch((e) => ({ ok: false, status: String(e) }));
  if (!pr.ok) await audit(`PROVENANCE-FAILED\tFHIR-IMPORT\t${item.id}\t${pr.status}`);
  item.status = 'imported';
  item.imported = { when: new Date().toISOString(), created, checked: ask.checked === true, dropped: built.dropped.length, reason };
  await writeImports(list);
  await audit(`FHIR-IMPORT\timported\t${item.id}\t${created.length} records\t${req.remoteLogin || 'local'}`);
  return { created, dropped: built.dropped };
});

// Terminology lookup: SNOMED CT-AU, AMT and LOINC. Only the words or code typed are sent to the terminology server.
app.get('/api/terminology', async () => ({ server: TERMINOLOGY_BASE, kinds: Object.entries(TX_KINDS).map(([id, k]) => ({ id, label: k.label, system: k.system })) }));
const txReply = (reply, e) => reply.code(e instanceof TxError ? e.status : 502).send({ error: e.message });
app.get('/api/terminology/search', async (req, reply) => {
  try { return await txSearch(String(req.query.kind ?? ''), req.query.q, req.query.count); } catch (e) { return txReply(reply, e); }
});
app.get('/api/terminology/lookup', async (req, reply) => {
  try { return await txLookup(String(req.query.system ?? ''), req.query.code); } catch (e) { return txReply(reply, e); }
});

// Medical devices: which devices the loaded readings came from, how many, which measures and over what dates.
// Worked out here on the host because there are tens of thousands of readings; kept for ten minutes.
const SOURCE_NAMES = { 'apple-health': 'Apple Health', sleephq: 'SleepHQ' };
let seenDevices = { at: 0, list: null };
app.get('/api/devices/seen', async (req, reply) => {
  if (seenDevices.list && Date.now() - seenDevices.at < 10 * 60 * 1000 && req.query.fresh !== '1') return seenDevices.list;
  let obs;
  try {
    obs = await summaryReader.search('Observation', { _tag: 'urn:x-health-portal:source|apple-health,urn:x-health-portal:source|sleephq', _elements: 'meta,code,device,effectiveDateTime,effectivePeriod,status' });
  } catch (e) { return reply.code(502).send({ error: e.message }); }
  const by = new Map();
  for (const o of obs) {
    if (o.status === 'entered-in-error') continue;
    const src = o.meta?.tag?.find((t) => t.system === 'urn:x-health-portal:source')?.code ?? '';
    const name = o.device?.display?.trim() || `${SOURCE_NAMES[src] ?? 'Unnamed'} (no device named)`;
    const when = (o.effectiveDateTime ?? o.effectivePeriod?.start ?? '').slice(0, 10);
    const g = by.get(name) ?? { name, source: SOURCE_NAMES[src] ?? src, count: 0, first: '', last: '', measures: {} };
    g.count++;
    if (when && (!g.first || when < g.first)) g.first = when;
    if (when > g.last) g.last = when;
    const m = o.code?.text ?? o.code?.coding?.[0]?.display ?? 'Other';
    g.measures[m] = (g.measures[m] ?? 0) + 1;
    by.set(name, g);
  }
  const list = [...by.values()].map((g) => ({ ...g, measures: Object.entries(g.measures).sort((a, b) => b[1] - a[1]).map(([name, count]) => ({ name, count })) }))
    .sort((a, b) => b.last.localeCompare(a.last) || b.count - a.count);
  seenDevices = { at: Date.now(), list };
  return list;
});

// Health Auto Export: the iPhone app posts Apple Health readings here on a schedule (REST API automation, JSON).
// Needs the token from Settings in an Authorization: Bearer header, on top of the usual Tailscale login check.
// The same days arrive again and again: records are matched by identifier and updated, never added twice.
const HAE_TOKEN_FILE = process.env.HAE_TOKEN_FILE || '/secrets/health-auto-export-token.txt';
const HAE_DIR = path.join(DATA_DIR, 'health-auto-export');
const HAE_LOG = path.join(HAE_DIR, 'pushes.json');
await mkdir(path.join(HAE_DIR, 'payloads'), { recursive: true });
async function haeToken(make) {
  try { const t = (await readFile(HAE_TOKEN_FILE, 'utf8')).trim(); if (t) return t; } catch { /* none yet */ }
  if (!make) return null;
  const t = randomBytes(24).toString('base64url');
  await writeFile(HAE_TOKEN_FILE, t, { mode: 0o600 });
  await audit('HAE\ttoken made');
  return t;
}
async function haeLog() { try { return JSON.parse(await readFile(HAE_LOG, 'utf8')); } catch { return []; } }
let haeQueue = Promise.resolve(); // one push at a time, so two batches of the same push cannot both add a record
app.get('/api/health-auto-export', async (req, reply) => {
  if (fromOtherSite(req)) return reply.code(403).send({ error: 'not from this site' });
  return { path: '/api/health-auto-export', header: 'Authorization', token: await haeToken(true), pushes: (await haeLog()).slice(-20).reverse() };
});
app.post('/api/health-auto-export', { bodyLimit: 100 * 1024 * 1024 }, async (req, reply) => {
  const want = await haeToken(false);
  const got = String(req.headers.authorization ?? '').replace(/^Bearer\s+/i, '').trim();
  const ok = want && got.length === want.length && timingSafeEqual(Buffer.from(got), Buffer.from(want));
  if (!ok) {
    await audit(`HAE\trefused\t${want ? 'wrong or missing token' : 'no token set up'}\t${req.remoteLogin || 'local'}`);
    return reply.code(401).send({ error: want ? 'Wrong or missing token. Add the header Authorization: Bearer <token from Ferguson Settings>.' : 'Not set up yet: open Settings in Ferguson to make a token.' });
  }
  const run = haeQueue.then(() => haePush(req));
  haeQueue = run.catch(() => {});
  try { return await run; } catch (e) {
    await audit(`HAE\tfailed\t${e.message}`);
    return reply.code(e instanceof HaeError ? e.status : 502).send({ error: e.message });
  }
});
async function haePush(req) {
  const at = new Date().toISOString();
  const text = Buffer.isBuffer(req.body) ? req.body.toString('utf8') : String(req.body ?? '');
  // Keep the last 10 bodies as they came, to check the app's format against what was stored
  const name = `${at.replace(/[:.]/g, '-')}.json`;
  await writeFile(path.join(HAE_DIR, 'payloads', name), text);
  const { readdir, unlink } = await import('node:fs/promises');
  for (const old of (await readdir(path.join(HAE_DIR, 'payloads'))).sort().slice(0, -10)) await unlink(path.join(HAE_DIR, 'payloads', old)).catch(() => {});

  const payload = parsePayload(text);
  const subject = await getPatientRef();
  if (!subject) throw new HaeError('There is no patient in the record yet.', 409);
  const { items, skipped } = haeConvert(payload, subject);
  const span = daysCovered(items);
  const existing = span ? await summaryReader.search('Observation', { _tag: `${HAE_TAG.system}|${HAE_TAG.code}`, date: [`ge${span.from}`, `le${span.to}`] }) : [];
  const p = haePlan(items, existing);
  // ?dryRun=1 says what would change and changes nothing
  if (req.query?.dryRun === '1') {
    const show = (list) => list.map((it) => ({ key: it.key, id: it.id, value: it.res.valueQuantity?.value, why: it.why }));
    return { dryRun: true, from: span?.from ?? null, to: span?.to ?? null, received: items.length, create: show(p.create), update: show(p.update), same: show(p.same), kept: show(p.kept), notStored: skipped };
  }
  let created = [], updated = [];
  if (p.create.length || p.update.length) {
    const r = await fetch(FHIR_BASE, { method: 'POST', headers: { 'content-type': 'application/fhir+json', accept: 'application/fhir+json' }, body: JSON.stringify(haeTransaction(p, randomUUID, FHIR_BASE)), signal: AbortSignal.timeout(300000) });
    const body = await r.json().catch(() => null);
    if (!r.ok || body?.resourceType !== 'Bundle') throw new HaeError(`The FHIR server refused the readings (HTTP ${r.status}), so nothing was saved: ${haeRefusal(body)}`, 502);
    const refs = (body.entry ?? []).map((e) => ({ status: e.response?.status ?? '', ref: /([A-Za-z]+\/[A-Za-z0-9.-]+)\/_history/.exec(e.response?.location ?? '')?.[1] }));
    created = refs.slice(0, p.create.length).filter((x) => x.status.startsWith('201')).map((x) => x.ref);
    updated = refs.slice(p.create.length).map((x) => x.ref).filter(Boolean);
    const changed = [...created, ...updated];
    if (changed.length) {
      const part = (code) => ({ coding: [{ system: 'http://terminology.hl7.org/CodeSystem/provenance-participant-type', code }] });
      const prov = {
        resourceType: 'Provenance', target: changed.map((reference) => ({ reference })), recorded: at,
        activity: { coding: [{ system: 'http://terminology.hl7.org/CodeSystem/v3-DataOperation', code: updated.length && !created.length ? 'UPDATE' : 'CREATE' }] },
        reason: [{ text: `Apple Health readings sent by Health Auto Export${req.headers['automation-name'] ? ` (automation "${String(req.headers['automation-name']).slice(0, 80)}")` : ''}` }],
        agent: [{ type: part('author'), who: subject }, { type: part('assembler'), who: { display: 'Health portal (Health Auto Export receiver)' } }],
        entity: [{ role: 'source', what: { display: 'Health Auto Export (iPhone)' } }],
      };
      const pr = await fetch(`${FHIR_BASE}/Provenance`, { method: 'POST', headers: { 'content-type': 'application/fhir+json', accept: 'application/fhir+json' }, body: JSON.stringify(prov) }).catch((e) => ({ ok: false, status: String(e) }));
      if (!pr.ok) await audit(`PROVENANCE-FAILED\tHAE\t${pr.status}`);
    }
  }
  const count = (list) => list.reduce((m, it) => ({ ...m, [it.kind]: (m[it.kind] ?? 0) + 1 }), {});
  const summary = {
    at, from: span?.from ?? null, to: span?.to ?? null, received: items.length, added: created.length, updated: updated.length,
    unchanged: p.same.length + (p.create.length - created.length), kept: p.kept.length,
    byKind: { added: count(p.create), updated: count(p.update) }, notStored: skipped,
    keptWhy: p.kept.slice(0, 10).map((it) => `${it.key}: ${it.why}`),
    automation: String(req.headers['automation-name'] ?? '').slice(0, 80) || undefined, session: String(req.headers['session-id'] ?? '').slice(0, 80) || undefined,
  };
  const log = await haeLog(); log.push(summary); await writeFile(HAE_LOG, JSON.stringify(log.slice(-200), null, 2));
  await audit(`HAE\tpush\t${items.length} readings\t${created.length} added\t${updated.length} updated\t${summary.unchanged} unchanged\t${p.kept.length} kept\t${req.remoteLogin || 'local'}`);
  return summary;
}

for (const prefix of ['/api/fhir', '/fhir']) {
  app.all(prefix, (req, reply) => forward(req, reply, prefix));
  app.all(`${prefix}/*`, (req, reply) => forward(req, reply, prefix));
}

await app.register(fastifyStatic, {
  root: path.join(here, '..', 'public'),
  wildcard: false,
  setHeaders: (res, filePath) => {
    if (filePath.endsWith('index.html') || filePath.endsWith('sw.js')) res.setHeader('Cache-Control', 'no-cache');
  },
});
// Single-page app: unknown non-API paths get index.html
app.setNotFoundHandler((req, reply) => {
  if (req.method === 'GET' && !req.url.startsWith('/api') && !req.url.startsWith('/fhir')) {
    return reply.sendFile('index.html');
  }
  return reply.code(404).send({ error: 'not found' });
});

// 0.0.0.0 is deliberate. Inside its container the portal must listen on every interface, or Docker's port
// mapping cannot reach it. What keeps the portal off the network is the "127.0.0.1:" in front of the port in
// docker-compose.yml. Leave both as they are: changing this to 127.0.0.1 breaks the mapping, and loosening the
// mapping puts the portal on the network.
await app.listen({ host: '0.0.0.0', port: PORT });

// Warm up validation in the background so the first save isn't the slow one
(async () => {
  const sample = JSON.stringify({
    resourceType: 'Observation', status: 'final', code: { text: 'warm-up' },
    meta: { profile: ['http://hl7.org.au/fhir/core/StructureDefinition/au-core-diagnosticresult-path'] },
  });
  for (let i = 0; i < 20; i++) {
    try {
      const t0 = Date.now();
      const r = await fetch(`${FHIR_BASE}/Observation/$validate`, {
        method: 'POST', headers: { 'content-type': 'application/fhir+json' }, body: sample, signal: AbortSignal.timeout(600000),
      });
      if (r.status < 500) { app.log.info({ ms: Date.now() - t0 }, 'validation warmed up'); return; }
    } catch { /* HAPI still starting */ }
    await new Promise((res) => setTimeout(res, 30000));
  }
})();
