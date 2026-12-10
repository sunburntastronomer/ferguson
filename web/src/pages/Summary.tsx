import { useEffect, useMemo, useState } from 'react';
import { useLoad } from '../useLoad';
import { href } from '../router';

interface Issue { severity: string; text: string; where: string; ref: string | null }
interface Check { profilesInstalled: boolean; issues: Issue[] }
interface Loaded {
  bundle: fhir4.Bundle;
  notes: string[];
  files: { json: string; pdf: string };
}

// The narratives are made by the portal and every value in them is escaped there. As a second guard,
// only plain table and text elements are kept before they are shown, with no attributes at all.
const KEEP = new Set(['DIV', 'P', 'B', 'I', 'BR', 'TABLE', 'THEAD', 'TBODY', 'TR', 'TH', 'TD', 'UL', 'OL', 'LI', 'SPAN', 'H3', 'H4']);
function safeHtml(div?: string): string {
  if (!div) return '';
  const doc = new DOMParser().parseFromString(div, 'text/html');
  const clean = (el: Element) => {
    for (const child of [...el.children]) {
      if (!KEEP.has(child.tagName)) { child.replaceWith(document.createTextNode(child.textContent ?? '')); continue; }
      for (const a of [...child.attributes]) child.removeAttribute(a.name);
      clean(child);
    }
  };
  clean(doc.body);
  return doc.body.innerHTML;
}

async function fileFrom(url: string, name: string, type: string): Promise<File | undefined> {
  const r = await fetch(url);
  if (!r.ok) return undefined;
  return new File([await r.blob()], name, { type });
}
// A home-screen app on the iPhone opens a download link as a screen with no way back, so there Share
// (which offers Save to Files and Print) stands in for Download.
const homeScreenIPhone = (navigator as Navigator & { standalone?: boolean }).standalone === true;
const canShare = (f?: File) => !!f && typeof navigator.canShare === 'function' && navigator.canShare({ files: [f] });

export function Summary() {
  const [nonce, setNonce] = useState(0);
  const data = useLoad<Loaded>(async () => {
    const r = await fetch('/api/summary/view?fresh=1');
    const body = await r.json();
    if (!r.ok) throw new Error(body.error ?? `HTTP ${r.status}`);
    return body;
  }, [nonce]);
  // Fetched ahead, so Share can open the share sheet straight from the tap (iPhone refuses it after a wait)
  const [files, setFiles] = useState<{ pdf?: File; json?: File }>({});
  useEffect(() => {
    if (!data.data) return;
    setFiles({});
    let live = true;
    Promise.all([
      fileFrom('/api/summary/pdf', data.data.files.pdf, 'application/pdf'),
      fileFrom('/api/summary/fhir', data.data.files.json, 'application/fhir+json'),
    ]).then(([pdf, json]) => live && setFiles({ pdf, json })).catch(() => {});
    return () => { live = false; };
  }, [data.data]);
  const [check, setCheck] = useState<{ running?: boolean; result?: Check; error?: string }>({});
  const [shareError, setShareError] = useState('');
  const [showJson, setShowJson] = useState(false);

  const comp = data.data?.bundle.entry?.[0]?.resource as fhir4.Composition | undefined;
  const json = useMemo(() => (showJson && data.data ? JSON.stringify(data.data.bundle, null, 2) : ''), [showJson, data.data]);

  const share = (f?: File) => {
    if (!f) return;
    setShareError('');
    navigator.share({ files: [f], title: comp?.title }).catch((e: Error) => { if (e.name !== 'AbortError') setShareError(`Sharing didn't work: ${e.message}`); });
  };
  const runCheck = async () => {
    setCheck({ running: true });
    try {
      const r = await fetch('/api/summary/check', { method: 'POST' });
      const body = await r.json();
      if (!r.ok) throw new Error(body.error ?? `HTTP ${r.status}`);
      setCheck({ result: body });
    } catch (e) { setCheck({ error: String((e as Error).message ?? e) }); }
  };

  if (data.loading && !data.data) return <div className="card"><h1>Patient summary</h1><p className="muted">Putting the summary together…</p></div>;
  if (data.error) return <div className="card"><h1>Patient summary</h1><p className="err">{data.error}</p></div>;
  if (!data.data || !comp) return null;
  const entries = data.data.bundle.entry?.length ?? 0;
  const problems = check.result?.issues.filter((i) => i.severity === 'error' || i.severity === 'fatal') ?? [];
  const warnings = check.result?.issues.filter((i) => i.severity === 'warning') ?? [];
  const info = check.result?.issues.filter((i) => i.severity === 'information') ?? [];

  return (
    <div className="summary">
      <div className="toolbar">
        <h1>Patient summary</h1>
        <button type="button" className="btn ghost" onClick={() => { setCheck({}); setNonce(nonce + 1); }}>Make again</button>
      </div>

      <div className="card">
        <p>An <b>Australian Patient Summary</b> made from your record just now, following the HL7 Australia{' '}
          <a href="https://hl7.org.au/fhir/ps" target="_blank" rel="noreferrer">AU Patient Summary 1.0.0</a> standard. It holds your problems,
          allergies and medicines, and, where your record has them, immunisations, recent results, procedures, vital signs and past problems.
          Nothing in it is saved in the record.</p>
        <div className="summary-actions">
          <div>
            <b>PDF</b> <span className="muted small">to read, print or send</span><br />
            <a className="btn ghost" href={href('/file', { src: '/api/summary/pdf', title: comp.title ?? 'Patient summary' })}>Open</a>{' '}
            {!(homeScreenIPhone && canShare(files.pdf)) && <><a className="btn" href="/api/summary/pdf?download=1">Download PDF</a>{' '}</>}
            {canShare(files.pdf) && <button type="button" className="btn ghost" onClick={() => share(files.pdf)}>Share</button>}
          </div>
          <div>
            <b>FHIR document</b> <span className="muted small">for another clinical system to import ({entries} records)</span><br />
            {!(homeScreenIPhone && canShare(files.json)) && <><a className="btn" href="/api/summary/fhir?download=1">Download FHIR file</a>{' '}</>}
            {canShare(files.json) && <button type="button" className="btn ghost" onClick={() => share(files.json)}>Share</button>}{' '}
            <button type="button" className="btn ghost" onClick={() => setShowJson(!showJson)}>{showJson ? 'Hide' : 'Show'} FHIR</button>
          </div>
          <div>
            <b>Check</b> <span className="muted small">against the AU PS profiles on your FHIR server</span><br />
            <button type="button" className="btn ghost" disabled={check.running} onClick={runCheck}>{check.running ? 'Checking… (the first check can take a few minutes)' : 'Check against AU PS'}</button>
          </div>
        </div>
        {shareError && <p className="err small">{shareError}</p>}
        {data.data.notes.length > 0 && (
          <ul className="small summary-notes">{data.data.notes.map((n) => <li key={n}>{n}</li>)}</ul>
        )}
      </div>

      {(check.result || check.error) && (
        <div className="card">
          <h2>Profile check</h2>
          {check.error && <p className="err">{check.error}</p>}
          {check.result && !check.result.profilesInstalled && (
            <p className="warn">Your FHIR server doesn't have the AU Patient Summary profiles yet, so it could only check the parts it knows.
              See "Patient summary profiles" in the setup guide to add them.</p>
          )}
          {check.result && problems.length === 0 && warnings.length === 0 && (
            <p>{info.length ? info.map((i) => i.text).join(' ') : 'No problems found.'}</p>
          )}
          {problems.length > 0 && <IssueList title={`${problems.length} problem${problems.length === 1 ? '' : 's'}`} issues={problems} open />}
          {warnings.length > 0 && <IssueList title={`${warnings.length} warning${warnings.length === 1 ? '' : 's'}`} issues={warnings} open={problems.length === 0} />}
        </div>
      )}

      {showJson && <div className="card"><pre className="plain summary-json">{json}</pre></div>}

      <article className="card summary-doc">
        <div dangerouslySetInnerHTML={{ __html: safeHtml(comp.text?.div) }} />
        {(comp.section ?? []).map((s) => (
          <section key={s.code?.coding?.[0]?.code}>
            <h2>{s.title}</h2>
            <div className="summary-narrative" dangerouslySetInnerHTML={{ __html: safeHtml(s.text?.div) }} />
          </section>
        ))}
      </article>
    </div>
  );
}

function IssueList({ title, issues, open }: { title: string; issues: Issue[]; open?: boolean }) {
  return (
    <details open={open}>
      <summary>{title}</summary>
      <table className="list">
        <tbody>
          {issues.map((i, n) => {
            const [t, id] = i.ref?.split('/') ?? [];
            return (
              <tr key={n}>
                <td className="small">{i.text}<div className="muted">{i.where}</div></td>
                <td className="small nowrap">{t && id && <a href={href('/edit', { t, id })}>Edit record</a>}</td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </details>
  );
}
