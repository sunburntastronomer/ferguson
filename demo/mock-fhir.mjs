// A tiny read-only stand-in for the FHIR server, holding one made-up patient in memory.
// It lets you try Ferguson, or take screenshots, without HAPI, a database or any real data.
// It understands only the searches the portal makes. It is not a FHIR server and must never hold a real record.
import http from 'node:http';
import { build } from './seed.mjs';

const PORT = Number(process.env.PORT || 8080);
const store = new Map(); // "Type" -> resources
for (const r of build()) store.set(r.resourceType, [...(store.get(r.resourceType) ?? []), r]);

const token = (t) => { const i = t.indexOf('|'); return i < 0 ? { code: t } : { system: t.slice(0, i), code: t.slice(i + 1) }; };
const hit = (codings, t) => (codings ?? []).some((c) => c.code === t.code && (!t.system || c.system === t.system));
const anyOf = (value, test) => value.split(',').some((v) => test(token(v)));
const when = (r) => r.effectiveDateTime ?? r.effectivePeriod?.start ?? r.authoredOn ?? r.occurrenceDateTime ?? r.date ?? r.period?.start ?? '';
const codingsOf = (r) => [...(r.code?.coding ?? []), ...(r.component ?? []).flatMap((c) => c.code?.coding ?? [])];

const FILTERS = {
  _id: (r, v) => v.split(',').includes(r.id),
  _tag: (r, v) => anyOf(v, (t) => hit(r.meta?.tag, t)),
  '_tag:not': (r, v) => !anyOf(v, (t) => hit(r.meta?.tag, t)),
  category: (r, v) => anyOf(v, (t) => (r.category ?? []).some((c) => hit(c.coding, t))),
  'category:not': (r, v) => !anyOf(v, (t) => (r.category ?? []).some((c) => hit(c.coding, t))),
  code: (r, v) => anyOf(v, (t) => hit(r.code?.coding, t)),
  'code:text': (r, v) => (r.code?.text ?? '').toLowerCase().startsWith(v.toLowerCase()),
  identifier: (r, v) => anyOf(v, (t) => (r.identifier ?? []).some((i) => i.value === t.code && (!t.system || i.system === t.system))),
  status: (r, v) => v.split(',').includes(r.status),
  related: (r, v) => (r.context?.related ?? []).some((x) => x.reference === v),
  'related:missing': (r, v) => ((r.context?.related ?? []).length === 0) === (v === 'true'),
  target: (r, v) => (r.target ?? []).some((x) => x.reference === v),
  date: (r, v) => { const m = /^(ge|le|gt|lt)?(.+)$/.exec(v); const d = when(r).slice(0, m[2].length); return m[1] === 'le' || m[1] === 'lt' ? d <= m[2] : d >= m[2]; },
};
void codingsOf;

function search(type, q) {
  let list = store.get(type) ?? [];
  for (const [k, v] of q) if (FILTERS[k]) list = list.filter((r) => FILTERS[k](r, v));
  const sort = q.get('_sort');
  if (sort) { const desc = sort.startsWith('-'); list = [...list].sort((a, b) => when(a).localeCompare(when(b)) * (desc ? -1 : 1)); }
  const count = Number(q.get('_count') || 0);
  if (count > 0 && count < 20) list = list.slice(0, count); // small counts are "just the latest"; otherwise everything in one page
  return { resourceType: 'Bundle', type: 'searchset', total: list.length, entry: list.map((resource) => ({ resource })) };
}

http.createServer((req, res) => {
  const url = new URL(req.url, 'http://x');
  const seg = url.pathname.replace(/^\/fhir\/?/, '').split('/').filter(Boolean);
  const send = (code, body) => { res.writeHead(code, { 'content-type': 'application/fhir+json' }); res.end(JSON.stringify(body)); };
  const outcome = (severity, text) => ({ resourceType: 'OperationOutcome', issue: [{ severity, code: 'informational', diagnostics: text }] });
  if (seg[0] === 'metadata') return send(200, { resourceType: 'CapabilityStatement', status: 'active', fhirVersion: '4.0.1', software: { name: 'Ferguson demo data', version: 'demo' } });
  if (seg.at(-1) === '$validate') return send(200, outcome('information', 'The demo does not check records.'));
  if (req.method !== 'GET') return send(405, outcome('error', 'The demo is read-only: nothing can be saved.'));
  if (seg.length === 1) return send(200, search(seg[0], url.searchParams));
  if (seg.length === 2) { const r = (store.get(seg[0]) ?? []).find((x) => x.id === seg[1]); return r ? send(200, r) : send(404, outcome('error', 'Not found')); }
  if (seg[2] === '_history') { const r = (store.get(seg[0]) ?? []).find((x) => x.id === seg[1]); return send(200, { resourceType: 'Bundle', type: 'history', entry: r ? [{ resource: r }] : [] }); }
  return send(404, outcome('error', 'Not supported by the demo'));
}).listen(PORT, () => console.log(`Demo FHIR data on :${PORT} (${[...store].map(([t, l]) => `${l.length} ${t}`).join(', ')})`));
