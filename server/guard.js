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
