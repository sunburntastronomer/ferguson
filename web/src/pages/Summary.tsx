import { useEffect, useMemo, useState } from 'react';
import { useLoad } from '../useLoad';
import { href } from '../router';

interface Issue { severity: string; text: string; where: string; ref: string | null; terminology?: boolean }
interface Check { profilesInstalled: boolean; issues: Issue[] }
interface Item { ref: string; label: string; when: string; included: boolean; rule: string | null; yours: boolean }
interface Curation { key: string; title: string; items: Item[] }
interface Loaded {
  bundle: fhir4.Bundle;
  notes: string[];
  curation: Curation[];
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
  // Set apart: the server saying it has no copy of a code system or value set, which is not a fault in the summary
  const unchecked = check.result?.issues.filter((i) => i.terminology) ?? [];
  const warnings = check.result?.issues.filter((i) => i.severity === 'warning' && !i.terminology) ?? [];
  const info = check.result?.issues.filter((i) => i.severity === 'information' && !i.terminology) ?? [];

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

      <Choose curation={data.data.curation} onSaved={() => { setCheck({}); setNonce(nonce + 1); }} />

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
          {unchecked.length > 0 && (
            <IssueList title={`${unchecked.length} code${unchecked.length === 1 ? '' : 's'} the server could not check (terminology not loaded)`} issues={unchecked}
              note="This is expected and is not a fault in the summary. Your FHIR server has no copy of the code systems and value sets these codes come from (such as LOINC, SNOMED CT-AU and the Australian value sets), so it can't look them up." />
          )}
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

function IssueList({ title, issues, open, note }: { title: string; issues: Issue[]; open?: boolean; note?: string }) {
  return (
    <details open={open}>
      <summary>{title}</summary>
      {note && <p className="muted small">{note}</p>}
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

/**
 * What goes in: every entry the summary could hold, ticked if it is in. The usual rules choose first (status, how recent,
 * routine or not); the person can tick back anything they left out and untick anything they put in. Saved for next time.
 */
function Choose({ curation, onSaved }: { curation: Curation[]; onSaved: () => void }) {
  const start = useMemo(() => new Map(curation.flatMap((s) => s.items.map((i) => [i.ref, i.included] as const))), [curation]);
  const [want, setWant] = useState(start);
  useEffect(() => setWant(start), [start]);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const items = curation.flatMap((s) => s.items);
  const changed = items.filter((i) => want.get(i.ref) !== i.included).length;
  const yours = items.filter((i) => i.yours).length;

  const save = async (reset: boolean) => {
    setSaving(true);
    setError('');
    // A choice is kept only where it differs from the usual rules
    const include = reset ? [] : items.filter((i) => i.rule && want.get(i.ref)).map((i) => i.ref);
    const exclude = reset ? [] : items.filter((i) => !i.rule && !want.get(i.ref)).map((i) => i.ref);
    try {
      const r = await fetch('/api/summary/choices', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ include, exclude }) });
      if (!r.ok) throw new Error((await r.json().catch(() => ({}))).error ?? `HTTP ${r.status}`);
      onSaved();
    } catch (e) { setError(`Your choices weren't saved: ${(e as Error).message}`); }
    setSaving(false);
  };
  if (!items.length) return null;

  return (
    <div className="card">
      <details className="fold">
        <summary><h2>Choose what goes in</h2></summary>
        <p className="small">A patient summary holds what matters now, not your whole history. These usual rules choose first:
          current problems, allergies and medicines, plus medicines stopped in the last few months; the latest result of each test from the last year;
          the latest flu vaccine and every other dose; major procedures however old, routine ones only if recent; and past problems, except short illnesses
          that ended years ago. Untick anything you'd rather leave out, or tick something the rules left out. Your choices are kept for next time.</p>
        {curation.map((s) => {
          const inCount = s.items.filter((i) => want.get(i.ref)).length;
          return (
            <details key={s.key}>
              <summary>{s.title}: {inCount} in{s.items.length > inCount ? `, ${s.items.length - inCount} left out` : ''}</summary>
              <table className="list">
                <tbody>
                  {s.items.map((i) => (
                    <tr key={i.ref}>
                      <td style={{ width: 28 }}>
                        <input type="checkbox" aria-label={`Include ${i.label}`} checked={!!want.get(i.ref)} disabled={saving}
                          onChange={(e) => setWant((w) => new Map(w).set(i.ref, e.target.checked))} />
                      </td>
                      <td className="small">
                        {i.label}{i.when && <span className="muted"> · {i.when}</span>}
                        {i.yours && <span className="tag rec">your choice</span>}
                        {i.rule && <div className="muted">{i.rule}</div>}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </details>
          );
        })}
        <p>
          <button type="button" className="btn" disabled={saving || changed === 0} onClick={() => save(false)}>
            {saving ? 'Making the summary again…' : changed ? `Save ${changed} change${changed === 1 ? '' : 's'} and make again` : 'No changes'}
          </button>{' '}
          {yours > 0 && <button type="button" className="btn ghost" disabled={saving} onClick={() => save(true)}>Go back to the usual rules</button>}
        </p>
        {error && <p className="err small">{error}</p>}
      </details>
    </div>
  );
}
