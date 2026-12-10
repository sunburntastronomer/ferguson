// Takes the pictures in docs/screens from the running demo (see demo/docker-compose.yml).
//   docker run --rm --network host -v "$PWD/demo:/s:ro" -v "$PWD/docs/screens:/out" mcr.microsoft.com/playwright:v1.56.0-noble \
//     sh -c "mkdir /w && cd /w && npm i playwright@1.56.0 && cp /s/screenshots.mjs . && node screenshots.mjs"
import { chromium } from 'playwright';
const ORIGIN = process.env.DEMO_URL || 'http://127.0.0.1:8091';
const first = async (q) => (await (await fetch(`${ORIGIN}/api/fhir/${q}`)).json()).entry?.[0]?.resource?.id;
const gene = await first('Observation?code=urn:x-health-portal:genomics%7Cgene-result&_count=1');
const ct = await first('DiagnosticReport?_count=500&category:not=http://terminology.hl7.org/CodeSystem/v2-0074%7CGE&status=final&_sort=-date&_count=1');
const SHOTS = [
  ['home', '/'], ['patient-summary', '/summary'], ['pathology-results', '/results'], ['trend', '/trend?k=loinc:2276-4'], ['genomic-tests', '/genomics'], ['gene', `/gene?id=${gene}`],
  ['diagnostic-imaging', '/reports'], ['report', `/doc?t=DiagnosticReport&id=${ct}`], ['observations', '/observations'], ['activity', '/activity'], ['activity-cpap', '/activity?at=cpap'],
  ['care-plan', '/care'], ['medications', '/medications'], ['allergies', '/allergies'], ['timeline', '/timeline'], ['illness-heatmap', '/heatmap'], ['conditions', '/conditions'],
  ['doctors-and-clinics', '/people'], ['documents-to-file', '/import'], ['data-to-check', '/quality'], ['look-up-a-code', '/codes?kind=loinc-lab&q=ferritin&code=2276-4'], ['search', '/search?q=iron'], ['settings', '/settings'], ['about', '/about'],
];
// CPAP moved from Activity to Medical devices
SHOTS.splice(SHOTS.findIndex(([n]) => n === 'activity-cpap'), 1, ['medical-devices', '/devices']);
const b = await chromium.launch();
const p = await b.newPage({ viewport: { width: 1300, height: 900 }, deviceScaleFactor: 1.5 });
const errs = []; p.on('pageerror', (e) => errs.push(e.message));
for (const [name, path] of SHOTS) {
  await p.goto(`${ORIGIN}/#${path}`); await p.waitForLoadState('networkidle'); await p.waitForTimeout(2500);
  if (name === 'data-to-check') { for (const label of ['Possible duplicate people and places', 'Read from a document, still to check']) await p.getByText(label).click(); await p.waitForTimeout(800); }
  await p.screenshot({ path: `/out/${name}.png` });
  const text = await p.locator('main').innerText().catch(() => '');
  console.log(name, text.length, /error|failed|not found/i.test(text) ? `!! ${text.match(/.{0,60}(error|failed|not found).{0,60}/i)?.[0]}` : '');
}
const m = await b.newPage({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true });
await m.goto(`${ORIGIN}/#/`); await m.waitForTimeout(3000); await m.screenshot({ path: '/out/phone-home.png' });
console.log('page errors:', errs.join(' | ') || 'none');
await b.close();
