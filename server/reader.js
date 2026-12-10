// Reads one shared document with Claude and returns what it holds, for review on the Documents to file page.
// This sends the whole document to Anthropic's API. Nothing read here joins the record until the person adds it.
import Anthropic from '@anthropic-ai/sdk';
import { z } from 'zod';
import { betaZodOutputFormat } from '@anthropic-ai/sdk/helpers/beta/zod';
import { readFile, writeFile, unlink } from 'node:fs/promises';
import path from 'node:path';

const KEY_FILE = process.env.CLAUDE_KEY_FILE || '/secrets/anthropic-api-key.txt';
const MODEL = process.env.CLAUDE_MODEL || 'claude-opus-5-5';
// List prices in US dollars per million tokens, used only to estimate what each read cost
const PRICE = { in: Number(process.env.CLAUDE_PRICE_IN || 4), out: Number(process.env.CLAUDE_PRICE_OUT || 20) };
const MONTHLY_CAP = Number(process.env.CLAUDE_MONTHLY_CAP_USD || 10);

export const KINDS = ['Pathology report', 'Imaging report', 'Specialist letter', 'Discharge summary', 'Prescription', 'Health summary', 'Other document'];

const Extraction = z.object({
  kind: z.enum(KINDS),
  title: z.string().describe('Short name of the test, scan or document, e.g. "CT Sinuses", "Iron studies, Full blood count", "Letter from Dr Smith (cardiology)". No date, no patient name.'),
  date: z.string().describe('YYYY-MM-DD. The date the specimen was collected, the scan was performed or the letter was written. Empty if not stated.'),
  reported: z.string().describe('YYYY-MM-DD the report was issued, if stated and different. Otherwise empty.'),
  provider: z.string().describe('The laboratory, imaging practice, hospital or clinic that produced the document, with its site if stated.'),
  clinician: z.string().describe('The reporting pathologist or radiologist, or the author of a letter, with title. Empty if not stated.'),
  requester: z.string().describe('The doctor who requested the test. Empty if not stated.'),
  number: z.string().describe('The lab number, accession number or report number printed on the document. Empty if none.'),
  summary: z.string().describe('One or two plain sentences on what the document says.'),
  report: z.object({
    examination: z.string().describe('The examination or procedure performed.'),
    text: z.string().describe('The full wording of the report body (history, technique, findings, comment), transcribed exactly as written, with line breaks. No headers, footers or patient details.'),
    conclusion: z.string().describe('The conclusion or impression exactly as written. Empty if the report has none.'),
  }).nullable().describe('For imaging reports, histopathology and other written reports. Null for a table of pathology results.'),
  results: z.array(z.object({
    name: z.string().describe('The test name. When the test matches one in the list of tests already in the record, use that exact name.'),
    known: z.boolean().describe('True only if this is the same test as one in the list of tests already in the record.'),
    printed: z.string().describe('The test name exactly as printed on the document.'),
    value: z.number().nullable().describe('The numeric value. Null when the result is not a plain number.'),
    text: z.string().describe('The result exactly as printed when it is not a plain number, e.g. "<5", "Not Detected", "1:160". Otherwise empty.'),
    unit: z.string().describe('The unit as printed. Empty if none.'),
    low: z.number().nullable().describe('Lower limit of the reference range printed for this result.'),
    high: z.number().nullable().describe('Upper limit of the reference range printed for this result.'),
    range: z.string().describe('The reference range as printed when it is not a simple low to high pair, e.g. "<5.0". Otherwise empty.'),
    flag: z.enum(['', 'H', 'L', 'A']).describe('H or L when the document marks the result high or low, A when it marks it abnormal or detected. Empty when unmarked.'),
    collected: z.string().describe('YYYY-MM-DD this result was collected, when the document holds results from more than one date. Otherwise empty.'),
  })).describe('Every individual measured result in the document for the most recent collection. Empty for imaging reports and letters. Do not include earlier results shown in cumulative columns.'),
  allergies: z.array(z.object({
    substance: z.string().describe('What the allergy, adverse reaction or intolerance is to, as written, e.g. "Penicillin", "Peanuts", "Lactose".'),
    type: z.enum(['', 'allergy', 'intolerance']).describe('"allergy" or "intolerance" only when the document says which. Otherwise empty.'),
    category: z.enum(['', 'medication', 'food', 'environment', 'biologic']).describe('What kind of substance it is: a medicine, a food, something in the environment (pollen, animals, insects, latex) or a biologic (vaccine, blood product). Empty if unclear.'),
    reaction: z.string().describe('The reaction as written, e.g. "rash", "anaphylaxis", "nausea". Empty if not stated.'),
    severity: z.enum(['', 'mild', 'moderate', 'severe']).describe('Only when the document states how severe the reaction was. Otherwise empty.'),
    criticality: z.enum(['', 'low', 'high']).describe('"high" only when the document says the risk is high or life-threatening, "low" only when it says low. Otherwise empty.'),
    date: z.string().describe('When it first happened, as YYYY, YYYY-MM or YYYY-MM-DD, if stated. Otherwise empty.'),
    status: z.enum(['active', 'inactive', 'resolved']).describe('"resolved" or "inactive" only when the document says it has resolved or no longer applies. Otherwise "active".'),
    comment: z.string().describe('Anything else the document says about it, word for word. Empty if nothing.'),
  })).describe('Every allergy, adverse drug reaction and intolerance the document lists for this person, e.g. from an allergies or adverse reactions section. Empty if none are listed or the document says "nil known". Do not include family members\' allergies.'),
  noneKnown: z.boolean().describe('True only if the document explicitly says the person has no known allergies (e.g. "NKA", "Nil known allergies").'),
  earlier: z.boolean().describe('True if the document also shows earlier results in cumulative columns that were left out.'),
  unsure: z.array(z.string()).describe('Anything hard to read or ambiguous that the person should check against the document. Empty if none.'),
});

const SYSTEM = `You read one medical document that a person has added to their own health record, and return what it holds so they can check it and file it.

The person will compare everything you return against the document, and values go into charts they use to follow their health, so exactness matters more than completeness. Copy numbers, units and reference ranges exactly as printed. Never work out, convert or guess a value. If something is hard to read, leave it out of the results and say so in "unsure".

The documents are Australian: dates are day, month, year. My Health Record documents wrap the lab's report in a cover table, and the collection date or image date in that table is the date the test was done.

You are given the names of tests already in the record. When a result is plainly the same test (the same analyte in the same kind of specimen), use the record's name for it and set "known". If you are not sure it is the same test, keep the printed name and leave "known" false.

Health summaries, discharge summaries, letters and My Health Record summaries often list allergies and adverse reactions. Return each one the person has, with the reaction as written. A line such as "NKA" or "Nil known allergies" is not an allergy: set "noneKnown" instead.

Return only what the document says. Do not add interpretation or advice.`;

export async function readKey() {
  try { return (await readFile(KEY_FILE, 'utf8')).replace(/^﻿/, '').trim() || null; } catch { return null; }
}

const usageFile = (dir) => path.join(dir, 'claude-usage.json');
export async function readUsage(dir) {
  try { return JSON.parse(await readFile(usageFile(dir), 'utf8')); } catch { return []; }
}
export async function status(dir) {
  const month = new Date().toISOString().slice(0, 7);
  const all = await readUsage(dir);
  const mine = all.filter((u) => u.when.startsWith(month));
  const spent = mine.reduce((s, u) => s + u.usd, 0);
  return { ready: !!(await readKey()), model: MODEL, cap: MONTHLY_CAP, month, reads: mine.length, spent: Math.round(spent * 1000) / 1000, last: all[all.length - 1] ?? null, price: PRICE };
}

/** Read one document. `tests` are the names of tests already in the record. Returns { read, usage } or throws with a plain message. */
export async function readDocument({ buf, type, tests, dir, id }) {
  const apiKey = await readKey();
  if (!apiKey) throw new Error('Reading with Claude is not set up yet: no API key has been saved.');
  const st = await status(dir);
  if (st.spent >= MONTHLY_CAP) throw new Error(`This month's limit for reading documents (US$${MONTHLY_CAP}) has been reached.`);
  const data = buf.toString('base64');
  const source = type === 'application/pdf'
    ? { type: 'document', source: { type: 'base64', media_type: 'application/pdf', data } }
    : type === 'image/jpeg' || type === 'image/png'
      ? { type: 'image', source: { type: 'base64', media_type: type, data } }
      : null;
  if (!source) throw new Error('Only PDFs, JPEG and PNG photos can be read. Open this photo and save it as a JPEG, or share the PDF.');

  const client = new Anthropic({ apiKey });
  let message;
  try {
    message = await client.beta.messages.parse({
      model: MODEL,
      max_tokens: 16000,
      betas: ['server-side-fallback-2026-07-01'],
      fallbacks: 'default',
      output_config: { effort: 'high', format: betaZodOutputFormat(Extraction) },
      system: SYSTEM,
      messages: [{ role: 'user', content: [
        source,
        { type: 'text', text: `Tests already in the record:\n${tests.join('\n') || '(none)'}\n\nRead the document above and return what it holds.` },
      ] }],
    });
  } catch (e) {
    if (e instanceof Anthropic.AuthenticationError) throw new Error('The saved API key was not accepted. Check the key file.');
    if (e instanceof Anthropic.PermissionDeniedError) throw new Error('The API key does not have permission for this.');
    if (e instanceof Anthropic.RateLimitError) throw new Error('Claude is busy or the account limit was reached. Try again in a few minutes.');
    if (e instanceof Anthropic.BadRequestError) throw new Error(`Claude could not take this document: ${String(e.message).slice(0, 200)}`);
    if (e instanceof Anthropic.APIError) throw new Error(`Claude returned an error (${e.status ?? 'no status'}). Try again later.`);
    throw e;
  }

  const u = message.usage ?? {};
  const input = (u.input_tokens ?? 0) + (u.cache_creation_input_tokens ?? 0) + (u.cache_read_input_tokens ?? 0);
  const usage = { when: new Date().toISOString(), id, model: message.model, input, output: u.output_tokens ?? 0, usd: Math.round((input * PRICE.in + (u.output_tokens ?? 0) * PRICE.out) / 1e6 * 10000) / 10000 };
  await writeFile(usageFile(dir), JSON.stringify([...(await readUsage(dir)), usage], null, 2));

  if (message.stop_reason === 'refusal') throw Object.assign(new Error('Claude declined to read this document.'), { usage });
  if (message.stop_reason === 'max_tokens') throw Object.assign(new Error('This document is too long to read in one go.'), { usage });
  if (!message.parsed_output) throw Object.assign(new Error('Claude did not return a readable answer.'), { usage });
  return { read: message.parsed_output, usage };
}

/** Save the key typed into Settings. It is written to the key file and never returned, shown or logged. */
export async function saveKey(text) {
  const key = String(text ?? '').trim();
  if (!/^sk-ant-[A-Za-z0-9_-]{20,300}$/.test(key)) throw new Error('That does not look like an Anthropic API key. It should start with sk-ant- and have no spaces.');
  if (key.startsWith('sk-ant-admin')) throw new Error('That is an admin key. Create an ordinary API key instead.');
  await writeFile(KEY_FILE, key, { mode: 0o600 });
  // Ask Anthropic whether it accepts the key. This lists the model only; it reads no document and costs nothing.
  try { await new Anthropic({ apiKey: key, maxRetries: 0, timeout: 15000 }).models.retrieve(MODEL); return { accepted: true }; }
  catch (e) {
    if (e instanceof Anthropic.AuthenticationError) { await unlink(KEY_FILE).catch(() => {}); throw new Error('Anthropic did not accept that key, so it was not kept. Check it was copied in full.'); }
    return { accepted: null };
  }
}
export async function removeKey() { await unlink(KEY_FILE).catch(() => {}); }
/** The last four characters only, so you can tell which key is saved. */
export async function keyTail() { const k = await readKey(); return k ? k.slice(-4) : null; }
