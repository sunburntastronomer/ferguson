// Allow-list for calls forwarded to HAPI. Everything not matched here is refused.
// Used by both the app (/api/fhir) and, from phase 3, Claude's connector (/fhir).

export const ALLOWED_TYPES = new Set([
  'Patient', 'Observation', 'DiagnosticReport', 'MedicationRequest', 'MedicationStatement', 'MedicationDispense',
  'Medication', 'Encounter', 'DocumentReference', 'ServiceRequest', 'Condition',
  'FamilyMemberHistory', 'Immunization', 'Practitioner', 'PractitionerRole', 'Organization',
  'Provenance', 'AllergyIntolerance', 'Procedure', 'CarePlan', 'Device',
]);

// Search parameters that change server behaviour rather than filter results.
const BLOCKED_PARAMS = ['_cascade', '_expunge', '_purge'];

/**
 * Decide whether a call may go through.
 * @param {string} method HTTP method
 * @param {string[]} seg path segments after the FHIR base
 * @param {URLSearchParams} query
 * @param {{writes: boolean}} opts
 * @returns {{ok: true, write: boolean} | {ok: false, status: number, reason: string}}
 */
export function checkCall(method, seg, query, opts) {
  for (const p of BLOCKED_PARAMS) {
    if (query.has(p)) return deny(403, `Parameter ${p} is not allowed`);
  }
  if (seg.some((s) => s === '' || s === '..' || s.includes('\\'))) return deny(400, 'Bad path');

  const [type, a, b, c] = seg;

  if (method === 'GET' || method === 'HEAD') {
    if (seg.length === 0) {
      // Paging links point at the base with _getpages
      return query.has('_getpages') ? allow(false) : deny(403, 'Whole-system search is not allowed');
    }
    if (seg.length === 1 && type === 'metadata') return allow(false);
    if (!ALLOWED_TYPES.has(type)) return deny(403, `Resource type ${type} is not allowed`);
    if (seg.some((s) => s.startsWith('$'))) return deny(403, 'Operations are not allowed');
    if (seg.length === 1) return allow(false);                                // search
    if (seg.length === 2) return allow(false);                                // read, or Type/_history
    if (seg.length === 3 && b === '_history') return allow(false);            // instance history
    if (seg.length === 4 && b === '_history' && /^\d+$/.test(c)) return allow(false); // vread
    return deny(403, 'Path not allowed');
  }

  if (method === 'POST') {
    if (!type || !ALLOWED_TYPES.has(type)) return deny(403, 'Resource type not allowed');
    if (seg.length === 2 && a === '$validate') return allow(false);
    if (seg.length === 3 && b === '$validate') return allow(false);
    if (seg.length === 2 && a === '_search') return allow(false);
    if (seg.length === 1) {
      if (!opts.writes) return deny(403, 'Saving is switched off in this version of the portal');
      return allow(true);                                                     // create
    }
    return deny(403, 'Operation not allowed');
  }

  if (method === 'PUT') {
    if (seg.length !== 2 || !ALLOWED_TYPES.has(type) || a.startsWith('$') || a.startsWith('_')) {
      return deny(403, 'Only updates of a single record are allowed');
    }
    if ([...query.keys()].length) return deny(403, 'Conditional updates are not allowed');
    if (!opts.writes) return deny(403, 'Saving is switched off in this version of the portal');
    return allow(true);
  }

  // DELETE, PATCH and anything else
  return deny(405, `${method} is not allowed. Mark wrong records entered-in-error instead.`);
}

function allow(write) { return { ok: true, write }; }
function deny(status, reason) { return { ok: false, status, reason }; }

export function operationOutcome(reason) {
  return {
    resourceType: 'OperationOutcome',
    issue: [{ severity: 'error', code: 'forbidden', diagnostics: `Health portal: ${reason}` }],
  };
}

/**
 * Is this a change being asked for by a page on another website?
 * A browser will send a POST from any page to http://localhost, and the portal trusts localhost. So every request
 * that changes something must come from the portal's own pages, or from something that is not a browser page at all
 * (a phone Shortcut, the importers), which sends neither header.
 * @param {string} method HTTP method
 * @param {Record<string, string|string[]|undefined>} headers request headers, lower-case names
 * @returns {boolean} true when the request must be refused
 */
export function fromAnotherSite(method, headers) {
  if (['GET', 'HEAD', 'OPTIONS'].includes(String(method).toUpperCase())) return false;
  const one = (v) => String(Array.isArray(v) ? v[0] : v ?? '').trim().toLowerCase();
  const origin = one(headers.origin);
  // "null" is what a browser sends from a sandboxed frame or a local file: never the portal's own page
  if (origin && origin.replace(/^https?:\/\//, '') !== one(headers.host)) return true;
  const site = one(headers['sec-fetch-site']);
  if (site && site !== 'same-origin' && site !== 'none') return true;
  return false;
}

/**
 * The Content-Type to send on to the FHIR server with a request body, or null if the body must be refused.
 * Only FHIR JSON goes through, under one clean header. The FHIR server reads a comma-separated header loosely,
 * so a value such as "text/plain;a=b,application/fhir+json" must not reach it.
 * @param {string|undefined} header the Content-Type the portal received
 * @param {{form?: boolean}} [opts] form: also allow a form body (a search sent by POST)
 * @returns {string|null}
 */
export function fhirContentType(header, opts = {}) {
  const value = String(header ?? '').trim().toLowerCase();
  if (!value || value.includes(',')) return null;
  const type = value.split(';')[0].trim();
  if (type === 'application/fhir+json' || type === 'application/json') return 'application/fhir+json; charset=utf-8';
  if (opts.form && type === 'application/x-www-form-urlencoded') return 'application/x-www-form-urlencoded';
  return null;
}
