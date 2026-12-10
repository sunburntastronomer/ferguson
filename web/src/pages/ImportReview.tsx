import { useEffect, useRef, useState } from 'react';
import { cached, clearCache, save, searchAll } from '../fhir';
import { fileRecord, patientRef, storedName, toBase64 } from '../Files';
import { isEnteredInError, loadTests } from '../data';
import { fmtDate } from '../data';
import { fileAllergy, fileReport, fileResult, fillReport, findAllergy, type DocRead } from '../reading';

interface Links { reports: { ref: string; date: string; title: string }[]; results: Map<string, string[]> }
/** What a document can be attached to: each scan or report, and the pathology results collected on each day. */
const loadLinks = () => cached('import-links', async (): Promise<Links> => {
  const reps = (await searchAll<fhir4.DiagnosticReport>('DiagnosticReport', { _elements: 'code,status,effectiveDateTime,effectivePeriod' })).filter((r) => !isEnteredInError(r));
  const results = new Map<string, string[]>();
  for (const t of await loadTests()) if (t.panel !== 'Vital signs') for (const p of t.points) { const d = p.date.slice(0, 10); results.set(d, [...new Set([...(results.get(d) ?? []), `Observation/${p.id}`])]); }
  return { results, reports: reps.map((r) => ({ ref: `DiagnosticReport/${r.id}`, date: (r.effectiveDateTime ?? r.effectivePeriod?.start ?? '').slice(0, 10), title: r.code?.text ?? 'Report' })).sort((a, b) => b.date.localeCompare(a.date)) };
});
import { useLoad } from '../useLoad';
import { href } from '../router';

interface Item { id: string; name: string; type: string; size: number; received: string; via: string; status: 'new' | 'filed' | 'set-aside'; ref?: string; note?: string; suggest?: { readable: boolean; title?: string; date?: string; kind?: string; from?: string }; read?: DocRead; readError?: string; readUsage?: { usd: number; input: number; output: number; model: string; when: string } }
interface Reader { ready: boolean; reading: string[]; cap: number; spent: number; reads: number }
const TYPES = ['Pathology report', 'Imaging report', 'Specialist letter', 'Discharge summary', 'Prescription', 'Health summary', 'Other document'];
const kb = (n: number) => (n > 1048576 ? `${(n / 1048576).toFixed(1)} MB` : `${Math.max(1, Math.round(n / 1024))} KB`);
const when = (iso: string) => `${fmtDate(iso.slice(0, 10))}, ${new Date(iso).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}`;
const setStatus = (id: string, body: object) => fetch(`/api/inbox/${id}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });

/** Documents shared from the phone or added here wait in this list. Nothing joins the record until you add it. */
export function ImportReview() {
  const [nonce, setNonce] = useState(0);
  const [msg, setMsg] = useState('');
  const [showDone, setShowDone] = useState(false);
  const pick = useRef<HTMLInputElement>(null);
  const data = useLoad(() => fetch('/api/inbox').then((r) => r.json() as Promise<Item[]>), [nonce]);
  const refresh = () => setNonce((n) => n + 1);
  const links = useLoad(loadLinks);
  // Whether reading with Claude is set up, and which documents are being read right now
  const reader = useLoad(() => fetch('/api/reader').then((r) => r.json() as Promise<Reader>), [nonce]);
  const busyReading = reader.data?.reading ?? [];
  useEffect(() => {
    if (!busyReading.length) return;
    const t = setTimeout(() => setNonce((n) => n + 1), 5000);
    return () => clearTimeout(t);
  }, [busyReading.join(','), nonce]);

  async function upload(files: FileList | null) {
    if (!files?.length) return;
    const out: string[] = [];
    for (const f of [...files]) {
      setMsg(`Sending ${f.name}…`);
      const r = await fetch('/api/inbox', { method: 'POST', headers: { 'content-type': f.type || 'application/octet-stream', 'x-filename': encodeURIComponent(f.name) }, body: f });
      out.push(await r.text());
    }
    setMsg(out.join(' ')); if (pick.current) pick.current.value = '';
    refresh();
  }

  const list = data.data ?? [];
  const waiting = list.filter((x) => x.status === 'new').sort((a, b) => b.received.localeCompare(a.received));
  const done = list.filter((x) => x.status !== 'new').sort((a, b) => b.received.localeCompare(a.received));

  return (
    <>
      <div className="toolbar">
        <h1>Documents to file</h1>
        <button type="button" className="btn ghost" onClick={() => pick.current?.click()}>Add a document</button>
        <a className="btn ghost" href="#/fhir-import">Import a FHIR file</a>
        <input ref={pick} type="file" accept="application/pdf,image/*" multiple hidden onChange={(e) => upload(e.target.files)} />
      </div>
      <p className="muted small">Documents you share from your phone, or add here, wait in this list. Nothing joins your record until you add it. If a document is for a result, scan or report you already have, choose that under "Belongs to" and the file is attached there. Otherwise it is filed as a new document you can open and search for. {reader.data?.ready
        ? <> Each new document is sent to Claude (Anthropic's service) to be read, and what it finds is shown here for you to check before anything is added. Read this month: {reader.data.reads} {reader.data.reads === 1 ? 'document' : 'documents'}, about US${reader.data.spent.toFixed(2)} of a US${reader.data.cap} limit.</>
        : reader.data ? <> Reading documents with Claude is not switched on yet: it needs an API key saved on this computer.</> : null}</p>
      {msg && <p className="small">{msg}</p>}

      <section className="card">
        <h2>Waiting <span className="muted small">{waiting.length}</span></h2>
        {data.loading && !data.data && <p className="muted small">Loading…</p>}
        {data.error && <p className="err">{data.error}</p>}
        {data.data && waiting.length === 0 && <p className="muted small">Nothing is waiting.</p>}
        {waiting.map((x) => <Waiting key={x.id + (x.readUsage?.when ?? '')} item={x} links={links.data} onDone={refresh} canRead={!!reader.data?.ready} reading={busyReading.includes(x.id)} />)}
      </section>

      {done.length > 0 && (
        <section className="card">
          <h2>Dealt with <span className="muted small">{done.length}</span> <button type="button" className="btn ghost small" onClick={() => setShowDone(!showDone)}>{showDone ? 'Hide' : 'Show'}</button></h2>
          {showDone && (
            <table className="list"><tbody>
              {done.map((x) => (
                <tr key={x.id}>
                  <td><a href={href('/file', { src: `/api/inbox/${x.id}/file`, title: x.name })}>{x.name}</a><div className="small muted">Received {when(x.received)}</div></td>
                  <td className="small">{x.status === 'filed' ? (x.ref ? <a href={href('/doc', { t: 'DocumentReference', id: x.ref.split('/')[1] })}>Added to your record</a> : 'Added to your record') : 'Set aside'}</td>
                  <td className="right">{x.status === 'set-aside' && <button type="button" className="btn ghost small" onClick={() => setStatus(x.id, { status: 'new' }).then(refresh)}>Bring back</button>}</td>
                </tr>
              ))}
            </tbody></table>
          )}
        </section>
      )}
    </>
  );
}

function Waiting({ item, links, onDone, canRead, reading }: { item: Item; links?: Links; onDone: () => void; canRead: boolean; reading: boolean }) {
  const [to, setTo] = useState('');
  const rd = item.read;
  // Starting values for you to check: what Claude read, or failing that what the PDF's own text showed
  const sg = rd ? { readable: true, title: rd.title, date: rd.date, kind: rd.kind, from: rd.provider } : item.suggest?.readable ? item.suggest : undefined;
  const [skip, setSkip] = useState<Set<number>>(new Set());
  const [makeReport, setMakeReport] = useState(true);
  const [skipAllergy, setSkipAllergy] = useState<Set<number>>(new Set());
  const allergies = rd?.allergies ?? [];
  // Which of the allergies read are already in the record, so you can see nothing is added twice
  const [already, setAlready] = useState<(string | null)[]>([]);
  useEffect(() => {
    let live = true;
    Promise.all(allergies.map((a) => findAllergy(a.substance).then((x) => (x ? x.id! : null)))).then((v) => live && setAlready(v)).catch(() => undefined);
    return () => { live = false; };
  }, [item.id, allergies.length]);
  const [asking, setAsking] = useState(false);
  const [progress, setProgress] = useState('');
  async function readNow() {
    setAsking(true); setError('');
    const r = await fetch(`/api/inbox/${item.id}/read`, { method: 'POST' });
    if (!r.ok) setError((await r.json().catch(() => null))?.error ?? 'Could not be read.');
    setAsking(false); onDone();
  }
  const [title, setTitle] = useState(sg?.title || item.name.replace(/\.[A-Za-z0-9]{2,5}$/, ''));
  const [date, setDate] = useState(sg?.date ?? '');
  const [type, setType] = useState(sg?.kind && TYPES.includes(sg.kind) ? sg.kind : '');
  const [from, setFrom] = useState(sg?.from ?? '');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const ready = title.trim() && /^\d{4}-\d{2}-\d{2}$/.test(date) && type;
  // Records already here from the same day are the likely match: attach to one instead of making a second entry
  const sameDay = (links?.reports ?? []).filter((r) => r.date === date);
  const others = (links?.reports ?? []).filter((r) => r.date !== date);
  const dayResults = links?.results.get(date) ?? [];
  const wantsImaging = type === 'Imaging report', wantsPath = type === 'Pathology report';
  const isPathRep = (t: string) => /blood test|histopath|biops|microbiol|swab|culture/i.test(t);
  const likely = sameDay.filter((r) => (wantsImaging ? !isPathRep(r.title) : wantsPath ? isPathRep(r.title) : true));
  // Suggest only when there is exactly one candidate; you can always change it
  const suggested = !(wantsImaging || wantsPath) ? '' : likely.length === 1 ? likely[0].ref : likely.length === 0 && wantsPath && dayResults.length ? 'results' : '';
  const choice = to === 'none' ? '' : to || suggested;
  const matches = sameDay.length + (dayResults.length ? 1 : 0);

  async function add() {
    setBusy(true); setError('');
    try {
      const buf = new Uint8Array(await (await fetch(`/api/inbox/${item.id}/file`)).arrayBuffer());
      const targets = choice === 'results' ? [...dayResults] : choice ? [choice] : [];
      const subject = await patientRef();
      let added = 0;
      if (rd) {
        // Each ticked result: the one already in your record for that test and day, or a new one marked "to check"
        const wanted = rd.results.map((r, i) => ({ r, i })).filter((x) => !skip.has(x.i));
        for (const [n, { r }] of wanted.entries()) {
          setProgress(`Adding result ${n + 1} of ${wanted.length}…`);
          const out = await fileResult(r, rd, { subject, date, source: title.trim(), inboxId: item.id });
          if (out.added) added++;
          if (!targets.includes(out.ref)) targets.push(out.ref);
        }
        const wantedAllergies = allergies.filter((_, i) => !skipAllergy.has(i));
        for (const [n, a] of wantedAllergies.entries()) {
          setProgress(`Adding allergy ${n + 1} of ${wantedAllergies.length}…`);
          const out = await fileAllergy(a, rd, { subject, source: title.trim(), inboxId: item.id });
          if (!targets.includes(out.ref)) targets.push(out.ref);
        }
        if (rd.report?.text) {
          if (choice && choice !== 'results') await fillReport(choice, rd, title.trim());
          else if (makeReport && (wantsImaging || !rd.results.length)) targets.push(await fileReport(rd, { subject, date, title: title.trim(), imaging: wantsImaging, inboxId: item.id }));
        }
        setProgress('Saving the file…');
      }
      const doc = fileRecord({ subject, title: title.trim(), date, kind: type, fileName: storedName(date, title, item.name), contentType: item.type, data: toBase64(buf), from, targets, inboxId: item.id });
      const saved = await save(doc, `Added from Documents to file (received ${item.received.slice(0, 10)})${targets.length ? ', attached to an existing record' : ''}`);
      clearCache();
      await setStatus(item.id, { status: 'filed', ref: `DocumentReference/${saved.id}` });
      onDone();
    } catch (e) { setError(`Not finished: ${(e as Error).message}. Nothing is lost: press Add again and it carries on without making anything twice.`); setBusy(false); setProgress(''); }
  }

  return (
    <div className="loinc-row">
      <div className="loinc-head">
        <a href={href('/file', { src: `/api/inbox/${item.id}/file`, title: item.name })}><b>{item.name}</b></a>
        <span className="muted small"> {kb(item.size)} · received {when(item.received)} from {item.via}</span>
      </div>
      {reading && <p className="small">Claude is reading this document now. This usually takes under a minute.</p>}
      {rd && <p className="small"><span className="tag rec">Read by Claude</span> {rd.summary}{item.readUsage && <span className="muted"> This read cost about US${item.readUsage.usd.toFixed(3)}.</span>}</p>}
      {rd && rd.unsure.length > 0 && <div className="small err">Claude was not sure about: <ul>{rd.unsure.map((u, i) => <li key={i}>{u}</li>)}</ul></div>}
      {item.readError && !rd && <p className="small err">Claude could not read this: {item.readError}</p>}
      {sg && <p className="small muted">The title, date, kind and provider below were read from the document. Check them before adding.</p>}
      {item.suggest && !item.suggest.readable && <p className="small muted">This document is a scan or photo with no readable text, so the details could not be filled in for you.</p>}
      <div className="form inbox-form">
        <label>Title<input type="text" value={title} onChange={(e) => setTitle(e.target.value)} disabled={busy} /></label>
        <label>Date on the document<input type="date" value={date} onChange={(e) => setDate(e.target.value)} disabled={busy} /></label>
        <label>Kind<select value={type} onChange={(e) => setType(e.target.value)} disabled={busy}><option value="">Choose…</option>{TYPES.map((t) => <option key={t}>{t}</option>)}</select></label>
        <label>From (lab, clinic or clinician)<input type="text" value={from} onChange={(e) => setFrom(e.target.value)} disabled={busy} placeholder="Optional" /></label>
      </div>
      <div className="form inbox-attach">
        <label>Belongs to
          <select value={choice || 'none'} onChange={(e) => setTo(e.target.value)} disabled={busy || !links}>
            <option value="none">Nothing already here: file it as a new document</option>
            {matches > 0 && (
              <optgroup label="Already in your record on this date">
                {dayResults.length > 0 && <option value="results">The {dayResults.length} pathology results collected on {fmtDate(date)}</option>}
                {sameDay.map((r) => <option key={r.ref} value={r.ref}>{r.title}</option>)}
              </optgroup>
            )}
            <optgroup label="Other scans and reports">
              {others.map((r) => <option key={r.ref} value={r.ref}>{fmtDate(r.date)} · {r.title}</option>)}
            </optgroup>
          </select>
        </label>
        {ready && choice && !to && <span className="small">This looks like a record you already have, so the file will be attached to it and no second entry is made. Change it above if that is wrong.</span>}
        {ready && !choice && matches > 0 && <span className="small">You already have {matches === 1 ? 'a record' : 'records'} on this date. If this document is the same test, choose it above so it is attached there.</span>}
      </div>
      {rd && rd.results.length > 0 && (
        <details open>
          <summary>{rd.results.length - skip.size} of {rd.results.length} results to add. Untick any that are wrong.</summary>
          <table className="list read-results">
            <thead><tr><th></th><th>Test</th><th className="right">Result</th><th>Lab range</th></tr></thead>
            <tbody>
              {rd.results.map((r, i) => (
                <tr key={i}>
                  <td><input type="checkbox" aria-label={`Add ${r.name}`} checked={!skip.has(i)} disabled={busy} onChange={() => setSkip((s) => { const n = new Set(s); if (n.has(i)) n.delete(i); else n.add(i); return n; })} /></td>
                  <td>{r.name}{!r.known && <span className="tag">new test</span>}{r.printed && r.printed !== r.name && <div className="small muted">Printed as: {r.printed}</div>}</td>
                  <td className="right nowrap"><b className={r.flag ? 'bad' : ''}>{r.value ?? r.text}</b> {r.unit}{r.flag && <span className="small muted"> {r.flag === 'H' ? 'high' : r.flag === 'L' ? 'low' : 'flagged'}</span>}</td>
                  <td className="muted">{r.range || (r.low != null || r.high != null ? `${r.low ?? ''} to ${r.high ?? ''}` : '')}</td>
                </tr>
              ))}
            </tbody>
          </table>
          <p className="small muted">A result you already have for the same test on the same day is not added twice: the file is attached to it. New ones are marked "to check".{rd.earlier && ' Earlier results printed alongside for comparison were left out.'}</p>
        </details>
      )}
      {allergies.length > 0 && (
        <details open>
          <summary>{allergies.length - skipAllergy.size} of {allergies.length} allergies and intolerances to add. Untick any that are wrong.</summary>
          <table className="list read-results">
            <thead><tr><th></th><th>Allergy or intolerance</th><th>Reaction</th><th>First</th></tr></thead>
            <tbody>
              {allergies.map((a, i) => (
                <tr key={i}>
                  <td><input type="checkbox" aria-label={`Add ${a.substance}`} checked={!skipAllergy.has(i)} disabled={busy} onChange={() => setSkipAllergy((s) => { const n = new Set(s); if (n.has(i)) n.delete(i); else n.add(i); return n; })} /></td>
                  <td>{a.substance}{a.type && <span className="muted small"> · {a.type}</span>}{a.criticality === 'high' && <span className="tag bad-tag">high risk</span>}{a.status !== 'active' && <span className="tag">{a.status}</span>}
                    {already[i] ? <div className="small muted">Already in your record: the file is attached to it and nothing is added</div> : <span className="tag">new</span>}
                    {a.comment && <div className="small muted">{a.comment}</div>}</td>
                  <td className="small">{a.reaction}{a.severity && <span className="muted"> · {a.severity}</span>}</td>
                  <td className="small nowrap">{a.date}</td>
                </tr>
              ))}
            </tbody>
          </table>
          <p className="small muted">New ones are added as unconfirmed and marked "to check". Check them on Allergies and intolerances.</p>
        </details>
      )}
      {rd?.noneKnown && allergies.length === 0 && <p className="small muted">The document says there are no known allergies. Nothing is added for that: record it yourself if it is right.</p>}
      {rd?.report?.text && (
        <details>
          <summary>The report's wording as Claude read it</summary>
          <pre className="read-text">{rd.report.text}{rd.report.conclusion ? `\n\nConclusion\n${rd.report.conclusion}` : ''}</pre>
          {choice && choice !== 'results'
            ? <p className="small muted">The record you chose under "Belongs to" gains this wording or conclusion only if it has none. Nothing already there is changed.</p>
            : (wantsImaging || !rd.results.length) && <label className="small"><input type="checkbox" checked={makeReport} disabled={busy} onChange={(e) => setMakeReport(e.target.checked)} /> Also make a new {wantsImaging ? 'scan' : 'report'} entry from this wording, marked "to check"</label>}
        </details>
      )}
      <div className="actions">
        {canRead && !reading && <button type="button" className="btn ghost small" disabled={busy || asking} onClick={readNow}>{asking ? 'Reading…' : rd ? 'Read again with Claude' : 'Read with Claude'}</button>}
        <a className="btn ghost small" href={href('/file', { src: `/api/inbox/${item.id}/file`, title: item.name })}>Open it</a>
        <button type="button" className="btn small" disabled={!ready || busy} onClick={add}>{busy ? progress || 'Adding…' : 'Add to my record'}</button>
        <button type="button" className="btn ghost small" disabled={busy} onClick={() => setStatus(item.id, { status: 'set-aside' }).then(onDone)}>Set aside</button>
        {!ready && <span className="muted small">Give it a title, date and kind to add it.</span>}
      </div>
      {error && <p className="err small">{error}</p>}
    </div>
  );
}
