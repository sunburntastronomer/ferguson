// Reads a shared PDF's own text on the host and proposes a title, date, kind and provider for the filing form.
// Nothing is sent anywhere. These are suggestions for review, never saved without the person pressing Add.
import { extractText, getDocumentProxy } from 'unpdf';

const MONTHS = { jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6, jul: 7, aug: 8, sep: 9, oct: 10, nov: 11, dec: 12 };
const pad = (n) => String(n).padStart(2, '0');
const iso = (y, m, d) => (y > 1900 && y < 2100 && m >= 1 && m <= 12 && d >= 1 && d <= 31 ? `${y}-${pad(m)}-${pad(d)}` : null);

/** Every date in the text, with where it sits, skipping dates of birth. */
export function findDates(text) {
  const out = [];
  const add = (m, date) => {
    if (!date) return;
    const before = text.slice(Math.max(0, m.index - 28), m.index);
    if (/(d\.?o\.?b\.?|date of birth|born)\W{0,6}$/i.test(before)) return;
    out.push({ at: m.index, date, before });
  };
  for (const m of text.matchAll(/\b(\d{1,2})(?:st|nd|rd|th)?[ -]+(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\.?,?[ -]+(\d{4})\b/gi)) add(m, iso(+m[3], MONTHS[m[2].toLowerCase()], +m[1]));
  for (const m of text.matchAll(/\b(\d{1,2})[/.](\d{1,2})[/.](\d{4})\b/g)) add(m, iso(+m[3], +m[2], +m[1])); // Australian day/month/year
  for (const m of text.matchAll(/\b(20\d{2}|19\d{2})-(\d{2})-(\d{2})\b/g)) add(m, iso(+m[1], +m[2], +m[3]));
  return out.sort((a, b) => a.at - b.at);
}

// Labels that say which date matters, best first: when the test was done, then when it was reported
const DATE_LABELS = [
  /(collected|collection date|date collected|date of (service|exam|examination|procedure|study|test)|exam date|study date|performed|date taken|image date|specimen date)\W{0,12}$/i,
  /(reported|report date|date reported|date of report|date of letter|dictated|consultation date|date of consultation|seen on|admission date|admitted|date prescribed|prescribed)\W{0,12}$/i,
];
export function pickDate(text) {
  const dates = findDates(text);
  const today = new Date().toISOString().slice(0, 10);
  const ok = dates.filter((d) => d.date <= today);
  // My Health Record documents carry the collection or imaging date in a table of their own: that is the date the test was done
  const mhr = /(?:Collection Date|Image Date)[\s\S]{0,160}?(?:\b(\d{1,2}) ([A-Za-z]{3})[a-z]* (\d{4})\b|\b(20\d{2})(\d{2})(\d{2})\d{6})/.exec(text);
  if (mhr) { const d = mhr[4] ? iso(+mhr[4], +mhr[5], +mhr[6]) : iso(+mhr[3], MONTHS[mhr[2].toLowerCase()], +mhr[1]); if (d && d <= today) return d; }
  for (const re of DATE_LABELS) { const hit = ok.find((d) => re.test(d.before)); if (hit) return hit.date; }
  return ok[0]?.date ?? '';
}

const IMAGING = /\b(x-?ray|radiograph|ct\b|cta\b|computed tomography|mri\b|mra\b|magnetic resonance|ultrasound|sonograph|doppler|mammogra|bone scan|nuclear medicine|scintigra|pet\b|dexa|bone densit|echocardiogra|angiogra|fluoroscop|opg\b)/i;
const KINDS = [
  ['Discharge summary', /discharge summary/i],
  ['Prescription', /\b(prescription|e-?script|pbs authority|repeats?:)\b/i],
  ['Health summary', /(shared health summary|health summary|event summary|medicines view|immunisation history statement)/i],
  ['Imaging report', /(diagnostic imaging report|radiology|radiologist|medical imaging)/i],
  ['Pathology report', /(pathology|haematology|hematology|biochemistry|microbiology|histopathology|cytology|serology|laboratory|specimen|reference range|collected)/i],
  ['Imaging report', IMAGING],
  ['Specialist letter', /(dear (dr|doctor|colleague)|thank you for (referring|your referral)|yours sincerely|kind regards)/i],
];
export function pickKind(text) { return KINDS.find(([, re]) => re.test(text))?.[0] ?? ''; }

const norm = (s) => s.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
/** The provider named in the text: one already in the record if possible (longest name wins), else a common one, else a labelled line. */
export function pickProvider(text, known = [], common = []) {
  const hay = ` ${norm(text)} `;
  const named = (list) => list.filter((n) => n && norm(n).length > 3 && hay.includes(` ${norm(n)} `)).sort((a, b) => b.length - a.length)[0];
  const hit = named(known) ?? named(known.map((n) => n.split(',')[0])) ?? named(common);
  if (hit) return known.find((n) => n.split(',')[0] === hit && hay.includes(` ${norm(n.split(',')[1] ?? '')} `)) ?? hit;
  const m = /(?:^|\n)\s*(?:organisation|facility|laboratory|practice|clinic|hospital)\s*[:\t ]\s*([A-Z][^\n]{3,60})/i.exec(text);
  return m ? m[1].trim() : '';
}

const SMALL = new Set(['and', 'of', 'the', 'with', 'without', 'for', 'to', 'in', 'on', 'or']);
const PANELS = [
  ['Full blood count', /full blood (count|examination)|\bFBC\b|\bFBE\b|haemoglobin/i], ['Iron studies', /iron studies|ferritin|transferrin/i],
  ['Liver function', /liver function|\bE?\/?LFT|\bALT\b|\bGGT\b/i], ['Kidney and electrolytes', /electrolytes|creatinine|\beGFR\b/i],
  ['Lipids', /lipid|cholesterol|triglycerid/i], ['HbA1c', /hba1c/i], ['Thyroid', /\bTSH\b|thyroid/i], ['Vitamin D', /vitamin d|25-?oh/i],
  ['B12 and folate', /\bb12\b|folate/i], ['CRP', /\bCRP\b|c-reactive/i], ['ESR', /\bESR\b/i], ['PSA', /\bPSA\b/i], ['Testosterone', /testosterone/i],
  ['Urine', /urine|urinalysis/i], ['Histopathology', /histopathology/i],
];
const KEEP_UPPER = /^(PCR|DNA|RNA|RSV|COVID|CT|CTA|MRI|MRA|PET|OPG|DEXA|ECG|EEG|EMG|FBC|ELFT|LFT|TSH|PSA|INR|CRP|ESR|HIV|PCR|MCS|IV|KUB|L|R|HbA1c|AP|PA|TMJ)$/i;
function titleCase(s) {
  return s.toLowerCase().split(/\s+/).map((w, i) => (KEEP_UPPER.test(w) ? w.toUpperCase() : i && SMALL.has(w) ? w : w.charAt(0).toUpperCase() + w.slice(1))).join(' ');
}
/** A short title: the examination's own heading when there is one, else the kind and provider. */
export function pickTitle(text, kind, provider) {
  const lines = text.split(/\n/).map((l) => l.trim()).filter(Boolean).slice(0, 80);
  // My Health Record pathology documents name the report in a table: "Report Name" sits between the report time and the pathologist
  const rn = /Report DateTime Report Name[\s\S]{0,80}?Report Status\s*\n\s*\d{1,2} \w+ \d{4}\s*\n\s*[\d:+]+\s*\n([\s\S]{3,120}?)\n\s*(?:Dr|Prof|A\/Prof)\b/.exec(text);
  if (rn) return titleCase(rn[1].replace(/\s+/g, ' ').trim());
  if (kind === 'Pathology report') {
    // A lab's own heading directly above the specimen line, e.g. "RESPIRATORY VIRUS PCR"
    const all = text.split(/\n/).map((l) => l.trim());
    const si = all.findIndex((l) => /^specimen\s*:/i.test(l));
    const head = si > 0 ? all[si - 1] : '';
    if (head.length >= 4 && head.length <= 70 && head === head.toUpperCase() && /[A-Z]{3}/.test(head)) return titleCase(head);
    // Otherwise name the groups of tests found in it
    const found = PANELS.filter(([, re]) => re.test(text)).map(([n]) => n).slice(0, 5);
    if (found.length) return found.join(', ');
  }
  // A heading in capitals that names an examination, e.g. "CT NECK WITH CONTRAST & CTA BRAIN"
  const cap = lines.find((l) => l.length >= 5 && l.length <= 80 && l === l.toUpperCase() && /[A-Z]{2}/.test(l) && IMAGING.test(l) && !/\d{4}/.test(l));
  if (cap) return titleCase(cap.replace(/&/g, 'and').replace(/[:.]+$/, ''));
  const labelled = /(?:^|\n)\s*(?:examination|exam|procedure|study|test(?:s)? requested|re)\s*:\s*([^\n]{4,80})/i.exec(text);
  if (labelled && !/\b(mr|mrs|ms|miss|dob)\b/i.test(labelled[1])) return titleCase(labelled[1].trim().replace(/[:.]+$/, ''));
  const short = (provider || '').split(',')[0];
  return [kind || 'Document', short && `from ${short}`].filter(Boolean).join(' ');
}

/** Suggestions for one PDF. Returns nothing useful for scanned pages or photos, which hold no text to read. */
export async function suggestFromPdf(buf, known = [], common = []) {
  const pdf = await getDocumentProxy(new Uint8Array(buf));
  const { text } = await extractText(pdf, { mergePages: true });
  const body = String(text || '').slice(0, 60000);
  if (body.replace(/\s/g, '').length < 40) return { readable: false };
  const kind = pickKind(body), date = pickDate(body);
  let from = pickProvider(body, known, common);
  // A letter with no organisation named: the writer is usually the first "Dr ..." line that is not the greeting
  if (!from && kind === 'Specialist letter') from = body.split(/\n/).slice(0, 15).map((l) => l.trim()).find((l) => /^(dr|doctor|prof\w*|a\/prof)\.? [A-Z]/i.test(l) && l.length < 60) ?? '';
  return { readable: true, title: pickTitle(body, kind, from), date, kind, from };
}
