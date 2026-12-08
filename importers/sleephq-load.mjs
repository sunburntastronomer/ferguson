// Loads SleepHQ nightly summaries (sleephq/*.json) through the portal:
// one record per AirSense 11 night, one per O2 Ring night, and one for each change of pressure, mode, EPR or mask.
// Tagged urn:x-health-portal:source|sleephq, with identifiers so a re-run creates nothing twice.
// Dry run by default; --apply writes.
import fs from 'fs';
const BASE = process.env.PORTAL || 'http://portal:3000/api/fhir';
const APPLY = process.argv.includes('--apply');
const LIMIT = Number((process.argv.find((a) => a.startsWith('--limit=')) ?? '').slice(8)) || Infinity;
const ONLY = (process.argv.find((a) => a.startsWith('--only=')) ?? '').slice(7);
const air = JSON.parse(fs.readFileSync('/d/airsense11-nightly.json', 'utf8')).nights.sort((a, b) => a.date.localeCompare(b.date));
const ring = JSON.parse(fs.readFileSync('/d/o2ring-nightly.json', 'utf8')).nights.sort((a, b) => a.date.localeCompare(b.date));
const LOINC = 'http://loinc.org', UCUM = 'http://unitsofmeasure.org', CAT = 'http://terminology.hl7.org/CodeSystem/observation-category';
const M = 'urn:x-health-portal:measure', IDSYS = 'urn:x-sleephq';
const TAG = { system: 'urn:x-health-portal:source', code: 'sleephq', display: 'SleepHQ' };
// The record holds one patient: find them instead of naming them here
const PATIENT = (await (await fetch(`${BASE}/Patient?_count=1&_elements=name`)).json()).entry?.[0]?.resource;
if (!PATIENT) throw new Error("No Patient in the record yet: create one first (see docs/setup.md)");
const SUBJECT = { reference: `Patient/${PATIENT.id}` };
const REASON = `Loaded from SleepHQ on ${new Date().toISOString().slice(0, 10)}`;
const r = (v, dp) => Math.round(v * 10 ** dp) / 10 ** dp;
const num = (v) => typeof v === 'number' && Number.isFinite(v);
const q = (value, unit, code = unit) => ({ value, unit, system: UCUM, code });
const c = (code, text, value, loinc) => ({ code: { coding: [{ system: M, code }, ...(loinc ? [{ system: LOINC, code: loinc[0], display: loinc[1] }] : [])], text }, ...(typeof value === 'string' ? { valueString: value } : { valueQuantity: value }) });
const base = (key, code, display, when, device) => ({
  resourceType: 'Observation', meta: { tag: [TAG] }, identifier: [{ system: IDSYS, value: key }], status: 'final',
  category: [{ coding: [{ system: CAT, code: 'therapy' }] }], code: { coding: [{ system: M, code, display }], text: display },
  subject: SUBJECT, effectiveDateTime: when, device: { display: device },
});

const mask = (n) => (n.mask_name ?? '').replace(/^ResMed\s+/, '').replace(/\s+—\s+.*$/, '');
const pressureOf = (s) => (s.mode === 'cpap' ? `CPAP ${s.pressure} cmH2O` : `${String(s.mode).toUpperCase()} ${s.pressure_min} to ${s.pressure_max} cmH2O`);
const eprOf = (s) => `EPR ${s.epr === 'Off' ? 'off' : `${String(s.epr).toLowerCase()}${s.epr_level != null ? `, level ${s.epr_level}` : ''}`}`;
const out = [];
let prev = null, artefacts = 0, noBreakdown = 0;
for (const n of air) {
  const s = n.machine_settings, a = n.ahi_summary ?? {}, p = n.pressure_summary ?? {}, l = n.leak_rate_summary ?? {}, rr = n.resp_rate_summary ?? {};
  const now = { pressure: pressureOf(s), epr: eprOf(s), mask: mask(n) };
  const o = base(`airsense|${n.date}`, 'cpap-night', 'CPAP night', n.date, 'ResMed AirSense 11');
  o.valueQuantity = q(r(n.usage_seconds / 3600, 2), 'h');
  const comp = [];
  const notes = [];
  if (num(a.total)) comp.push(c('ahi', 'AHI', q(r(a.total, 2), 'events/h', '{events}/h'), ['69990-0', 'Apnea hypopnea index 24 hour']));
  // SleepHQ gives an all-zero breakdown on nights where it has only the total: that is missing, not zero
  const hasBreakdown = !(a.total > 0 && !a.obstructive_apnea && !a.clear_airway && !a.hypopnea && !a.unidentified_apnea);
  if (hasBreakdown) {
    if (num(a.obstructive_apnea)) comp.push(c('ahi-obstructive', 'Obstructive apnoeas', q(r(a.obstructive_apnea, 2), 'events/h', '{events}/h')));
    if (num(a.clear_airway)) comp.push(c('ahi-clear-airway', 'Clear airway (central) apnoeas', q(r(a.clear_airway, 2), 'events/h', '{events}/h')));
    if (num(a.hypopnea)) comp.push(c('ahi-hypopnea', 'Hypopnoeas', q(r(a.hypopnea, 2), 'events/h', '{events}/h')));
    if (num(a.unidentified_apnea) && a.unidentified_apnea > 0) comp.push(c('ahi-unidentified', 'Unidentified apnoeas', q(r(a.unidentified_apnea, 2), 'events/h', '{events}/h')));
    if (num(a.rera)) comp.push(c('rera', 'RERA index', q(r(a.rera, 2), 'events/h', '{events}/h'), ['90565-3', 'Respiratory effort-related arousal index']));
  } else { noBreakdown++; notes.push('SleepHQ has only the total AHI for this night, with no breakdown by event type.'); }
  const noP = !(p.med > 0), noL = !(l.max > 0); // SleepHQ gives zeros where it has no summary for the night
  if (noP || noL) notes.push(`SleepHQ has no ${[noP && 'pressure', noL && 'leak'].filter(Boolean).join(' or ')} summary for this night.`);
  if (!noP && num(p.med)) comp.push(c('pressure-median', 'Pressure, median', q(r(p.med, 1), 'cmH2O', 'cm[H2O]')));
  if (!noP && num(p.upper)) comp.push(c('pressure-95', 'Pressure, 95th percentile', q(r(p.upper, 1), 'cmH2O', 'cm[H2O]')));
  if (!noL && num(l.med)) comp.push(c('leak-median', 'Leak, median', q(r(l.med, 1), 'L/min')));
  if (!noL && num(l.upper)) comp.push(c('leak-95', 'Leak, 95th percentile', q(r(l.upper, 1), 'L/min')));
  if (num(rr.med)) comp.push(c('resp-rate-median', 'Breathing rate, median', q(r(rr.med, 1), 'breaths/min', '/min')));
  if (s.mode === 'cpap' && num(s.pressure)) comp.push(c('set-pressure', 'Set pressure', q(s.pressure, 'cmH2O', 'cm[H2O]')));
  if (s.mode !== 'cpap' && num(s.pressure_min)) comp.push(c('set-pressure-min', 'Set minimum pressure', q(s.pressure_min, 'cmH2O', 'cm[H2O]')));
  if (s.mode !== 'cpap' && num(s.pressure_max)) comp.push(c('set-pressure-max', 'Set maximum pressure', q(s.pressure_max, 'cmH2O', 'cm[H2O]')));
  comp.push(c('settings', 'Settings', `${now.pressure}, ${now.epr}, mask ${now.mask}`));
  if (s.mode === 'cpap' && (s.pressure_min != null || s.pressure_max != null)) {
    artefacts++;
    notes.push(`SleepHQ also shows a pressure range of ${s.pressure_min} to ${s.pressure_max} cmH2O for this night while the machine was in fixed CPAP mode at ${s.pressure}. Treated as a reporting quirk, not a change of settings.`);
  }
  o.component = comp;
  if (notes.length) o.note = notes.map((text) => ({ text }));
  out.push({ kind: 'cpap-night', res: o });

  // A change of pressure, mode, EPR or mask from the night before
  const what = prev ? ['pressure', 'epr', 'mask'].filter((k) => prev[k] !== now[k]) : ['first'];
  if (what.length) {
    const ch = base(`airsense-settings|${n.date}`, 'cpap-settings-change', 'CPAP settings change', n.date, 'ResMed AirSense 11');
    ch.valueString = prev
      ? what.map((k) => `${k === 'pressure' ? 'Pressure' : k === 'epr' ? 'EPR' : 'Mask'}: ${prev[k].replace(/^EPR /, '')} changed to ${now[k].replace(/^EPR /, '')}`).join('. ')
      : `First night on record: ${now.pressure}, ${now.epr}, mask ${now.mask}`;
    ch.component = [
      c('change-kind', 'What changed', what.includes('pressure') ? 'pressure' : what.includes('first') ? 'first' : what.join(', ')),
      c('settings', 'Settings from this night', `${now.pressure}, ${now.epr}, mask ${now.mask}`),
    ];
    ch.note = [{ text: 'Worked out by comparing each night\'s machine settings in SleepHQ with the night before. The date is the first night on the new setting.' }];
    out.push({ kind: 'settings', res: ch });
  }
  prev = now;
}
for (const n of ring) {
  const s = n.spo2_summary ?? {}, pr = n.pulse_rate_summary ?? {};
  if (!num(s.av)) continue;
  const o = base(`o2ring|${n.date}`, 'o2ring-night', 'Overnight oximetry (O2 Ring)', n.date, 'Wellue O2 Ring');
  o.valueQuantity = q(r(s.av, 1), '%');
  o.component = [
    ...(num(n.spo2_lowest) ? [c('spo2-lowest', 'Lowest SpO2', q(n.spo2_lowest, '%'))] : []),
    ...(num(n.spo2_duration_below_90) ? [c('minutes-below-90', 'Time below 90%', q(r(n.spo2_duration_below_90 / 60, 1), 'min'))] : []),
    ...(num(n.odi_3) ? [c('odi-3', 'ODI 3% (drops of 3% or more per hour)', q(n.odi_3, 'events/h', '{events}/h'))] : []),
    ...(num(n.odi_4) ? [c('odi-4', 'ODI 4% (drops of 4% or more per hour)', q(n.odi_4, 'events/h', '{events}/h'))] : []),
    ...(num(pr.av) ? [c('pulse-average', 'Average pulse', q(r(pr.av, 0), 'beats/min', '/min'))] : []),
    c('hours-worn', 'Time worn', q(r(n.usage_seconds / 3600, 2), 'h')),
  ];
  if (n.usage_seconds < 3600) o.note = [{ text: 'Worn for less than an hour, so this night says little.' }];
  out.push({ kind: 'o2ring-night', res: o });
}

const list = out.filter((x) => !ONLY || x.kind === ONLY);
const counts = {}; for (const x of list) counts[x.kind] = (counts[x.kind] || 0) + 1;
console.log('planned', counts, 'total', list.length, '| nights with the range quirk', artefacts, '| nights with no AHI breakdown', noBreakdown);
if (!APPLY) {
  for (const x of list.filter((x) => x.kind === 'settings')) console.log(x.res.effectiveDateTime, x.res.valueString);
  const shown = new Set();
  for (const x of list) if (!shown.has(x.kind)) { shown.add(x.kind); console.log(x.kind, JSON.stringify(x.res)); }
  process.exit(0);
}
const todo = list.slice(0, LIMIT);
let created = 0, existed = 0, failed = 0, i = 0;
async function worker() {
  while (i < todo.length) {
    const x = todo[i++], key = x.res.identifier[0].value;
    for (let attempt = 1; ; attempt++) {
      try {
        const res = await fetch(`${BASE}/Observation`, { method: 'POST', headers: { 'content-type': 'application/fhir+json', accept: 'application/fhir+json', prefer: 'return=minimal',
          'if-none-exist': `identifier=${encodeURIComponent(IDSYS + '|' + key)}`, 'x-portal-reason': encodeURIComponent(REASON) }, body: JSON.stringify(x.res) });
        if (res.status === 201) created++; else if (res.status === 200) existed++;
        else { failed++; if (failed <= 10) console.log('FAILED', key, res.status, (await res.text()).slice(0, 300)); if (failed > 30) process.exit(1); }
        await res.arrayBuffer().catch(() => {});
        break;
      } catch (e) { if (attempt >= 3) { failed++; console.log('ERROR', key, e.message); break; } await new Promise((s) => setTimeout(s, 2000 * attempt)); }
    }
  }
}
await Promise.all(Array.from({ length: 4 }, worker));
console.log(`created ${created}, already there ${existed}, failed ${failed}`);
