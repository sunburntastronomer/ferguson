// Thin FHIR client: everything goes through the portal's guarded /api/fhir.
export const BASE = '/api/fhir';

export class FhirError extends Error {
  constructor(public status: number, message: string) { super(message); }
}

async function get<T>(url: string): Promise<T> {
  const res = await fetch(url, { headers: { accept: 'application/fhir+json' } });
  if (!res.ok) {
    let msg = `HTTP ${res.status}`;
    try {
      const oo = await res.json();
      msg = oo?.issue?.map((i: fhir4.OperationOutcomeIssue) => i.diagnostics).join('; ') || msg;
    } catch { /* not JSON */ }
    throw new FhirError(res.status, msg);
  }
  return res.json() as Promise<T>;
}

/** Search and follow every next link. */
export async function searchAll<T extends fhir4.Resource>(type: string, params: Record<string, string> = {}): Promise<T[]> {
  const qs = new URLSearchParams({ _count: '500', ...params });
  let url: string | undefined = `${BASE}/${type}?${qs}`;
  const out: T[] = [];
  while (url) {
    const bundle: fhir4.Bundle = await get<fhir4.Bundle>(toLocal(url));
    for (const e of bundle.entry ?? []) {
      if (e.resource && e.resource.resourceType === type) out.push(e.resource as T);
    }
    url = bundle.link?.find((l) => l.relation === 'next')?.url;
  }
  return out;
}

export function read<T extends fhir4.Resource>(type: string, id: string): Promise<T> {
  return get<T>(`${BASE}/${type}/${encodeURIComponent(id)}`);
}

export interface Issue { severity: 'error' | 'warning'; text: string; where?: string }

/** Things the validator says about every record here because no terminology server is attached: not useful to show. */
const NOISE = /ValueSet '.*' not found|CodeSystem is unknown|can't be validated|could not be validated|dom-6|No issues detected/i;

/** Ask the server to check a record against its profile. Nothing is saved. */
export async function validate(r: fhir4.Resource): Promise<Issue[]> {
  const res = await fetch(`${BASE}/${r.resourceType}/$validate`, {
    method: 'POST', headers: { 'content-type': 'application/fhir+json', accept: 'application/fhir+json' }, body: JSON.stringify(r),
  });
  const oo = await res.json().catch(() => null);
  if (!oo?.issue) throw new FhirError(res.status, `The check didn't answer (HTTP ${res.status})`);
  const seen = new Set<string>();
  const out: Issue[] = [];
  for (const i of oo.issue as fhir4.OperationOutcomeIssue[]) {
    const text = i.diagnostics ?? i.details?.text ?? '';
    if (i.severity === 'information' || NOISE.test(text)) continue;
    const where = i.expression?.[0] ?? i.location?.[0];
    const k = `${i.severity}|${where}|${text}`;
    if (seen.has(k)) continue;
    seen.add(k);
    out.push({ severity: i.severity === 'warning' ? 'warning' : 'error', text, where });
  }
  return out;
}

/** Create (no id) or update. Updates name the version they replace, so a change made elsewhere is never overwritten. */
export async function save<T extends fhir4.Resource>(r: T, reason?: string, replacesVersion?: string): Promise<T> {
  const isNew = !r.id;
  const headers: Record<string, string> = { 'content-type': 'application/fhir+json', accept: 'application/fhir+json', prefer: 'return=representation' };
  if (!isNew) headers['if-match'] = `W/"${replacesVersion ?? r.meta?.versionId}"`;
  if (reason?.trim()) headers['x-portal-reason'] = encodeURIComponent(reason.trim());
  const res = await fetch(isNew ? `${BASE}/${r.resourceType}` : `${BASE}/${r.resourceType}/${encodeURIComponent(r.id!)}`, {
    method: isNew ? 'POST' : 'PUT', headers, body: JSON.stringify(r),
  });
  const body = await res.json().catch(() => null);
  if (!res.ok) {
    if (res.status === 409 || res.status === 412) throw new FhirError(res.status, 'This record was changed somewhere else after you opened it. Reload the page and try again.');
    throw new FhirError(res.status, body?.issue?.map((i: fhir4.OperationOutcomeIssue) => i.diagnostics).join('; ') || `HTTP ${res.status}`);
  }
  return body as T;
}

/** Every saved version of a record, newest first. */
export async function history<T extends fhir4.Resource>(type: string, id: string): Promise<T[]> {
  const b = await get<fhir4.Bundle>(`${BASE}/${type}/${encodeURIComponent(id)}/_history?_count=200`);
  return (b.entry ?? []).map((e) => e.resource).filter((x) => !!x && x.resourceType === type) as unknown as T[];
}

/** Add to (or clear from) the Data to check list. */
export async function reportQuality(ref: string, title: string, messages: string[]): Promise<void> {
  await fetch('/api/quality', {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ ref, kind: 'profile', title, messages, resolved: messages.length === 0 }),
  }).catch(() => undefined);
}

/** Links come back absolute; keep only path and query so they stay on this origin. */
function toLocal(url: string): string {
  if (url.startsWith('/')) return url;
  const u = new URL(url);
  return u.pathname + u.search;
}

// Simple in-memory cache for the session; nothing is persisted.
const cache = new Map<string, Promise<unknown>>();
export function cached<T>(key: string, load: () => Promise<T>): Promise<T> {
  if (!cache.has(key)) cache.set(key, load().catch((e) => { cache.delete(key); throw e; }));
  return cache.get(key) as Promise<T>;
}
export function clearCache() { cache.clear(); }

export async function getConfig<T>(name: string): Promise<T> {
  const r = await fetch(`/api/config/${name}`);
  if (!r.ok) throw new Error(`config ${name}: HTTP ${r.status}`);
  return r.json();
}
