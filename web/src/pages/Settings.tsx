import { SITE } from '../site';
import { getConfig } from '../fhir';
import { type OptimalRange } from '../data';
import { useLoad } from '../useLoad';
import { useState } from 'react';

interface Reader { ready: boolean; keyEndsWith: string | null; cap: number; spent: number; reads: number }
/** The key Ferguson uses to send documents to Claude. It can be saved or removed here, never seen again. */
function ClaudeKey() {
  const [nonce, setNonce] = useState(0);
  const [key, setKey] = useState('');
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState('');
  const st = useLoad(() => fetch('/api/reader').then((r) => r.json() as Promise<Reader>), [nonce]);
  async function send(remove: boolean) {
    if (remove && !confirm('Remove the saved key? New documents will no longer be read by Claude.')) return;
    setBusy(true); setMsg('');
    try {
      const r = await fetch('/api/reader/key', { method: 'POST', headers: { 'content-type': 'text/plain', ...(remove ? { 'x-key-action': 'remove' } : {}) }, body: remove ? '' : key });
      const b = await r.json().catch(() => null);
      if (!r.ok) setMsg(b?.error ?? 'Not saved.');
      else { setKey(''); setMsg(remove ? 'Key removed.' : b.accepted ? 'Key saved, and Anthropic accepted it.' : 'Key saved. It could not be checked with Anthropic just now, so the first document will show whether it works.'); }
    } catch { setMsg('Not saved: the server did not answer.'); }
    setBusy(false); setNonce((n) => n + 1);
  }
  const d = st.data;
  return (
    <section className="card">
      <h2>Reading documents with Claude</h2>
      <table className="list facts"><tbody>
        <tr><td>API key</td><td>{!d ? 'Checking…' : d.ready ? <>Saved, ending in <b>{d.keyEndsWith}</b></> : <span className="bad">None saved, so documents are not read</span>}</td></tr>
        {d && <tr><td>This month</td><td>{d.reads} {d.reads === 1 ? 'document' : 'documents'} read, about US${d.spent.toFixed(2)} of a US${d.cap} limit</td></tr>}
      </tbody></table>
      <form className="key-form" onSubmit={(e) => { e.preventDefault(); if (key.trim()) send(false); }}>
        <input type="password" autoComplete="off" autoCapitalize="off" autoCorrect="off" spellCheck={false} placeholder={d?.ready ? 'Paste a new key to replace it' : 'Paste your Anthropic API key'} aria-label="Anthropic API key" value={key} onChange={(e) => setKey(e.target.value)} disabled={busy} />
        <button type="submit" className="btn small" disabled={busy || !key.trim()}>{busy ? 'Saving…' : d?.ready ? 'Replace key' : 'Save key'}</button>
        {d?.ready && <button type="button" className="btn ghost small" disabled={busy} onClick={() => send(true)}>Remove key</button>}
      </form>
      {msg && <p className="small">{msg}</p>}
      <p className="muted small">The key is kept in a file on {SITE.hostName}. Once saved it is never shown again, here or anywhere else: only its last four characters. With a key saved, each document you share is sent whole to Anthropic's service to be read.</p>
    </section>
  );
}

interface HaePush { at: string; from: string | null; to: string | null; received: number; added: number; updated: number; unchanged: number; kept: number; notStored: Record<string, number> }
interface Hae { path: string; header: string; token: string; pushes: HaePush[] }
/** Where the Health Auto Export app on the iPhone sends Apple Health readings, and what the last pushes did. */
function HealthAutoExport() {
  const st = useLoad(() => fetch('/api/health-auto-export').then((r) => r.json() as Promise<Hae>));
  const [show, setShow] = useState(false);
  const [copied, setCopied] = useState('');
  const d = st.data;
  const url = d ? `${location.origin}${d.path}` : '';
  const copy = (what: string, text: string) => navigator.clipboard?.writeText(text).then(() => setCopied(what), () => setCopied(''));
  const last = d?.pushes[0];
  return (
    <section className="card">
      <h2>Apple Health sync (Health Auto Export)</h2>
      {!d ? <p className="muted">{st.error ?? 'Checking…'}</p> : <>
        <table className="list facts"><tbody>
          <tr><td>URL</td><td><code>{url}</code> <button type="button" className="btn ghost small" onClick={() => copy('URL', url)}>Copy</button></td></tr>
          <tr><td>Header key</td><td><code>{d.header}</code></td></tr>
          <tr><td>Header value</td><td>{show ? <code>Bearer {d.token}</code> : <span className="muted">hidden</span>}{' '}
            <button type="button" className="btn ghost small" onClick={() => setShow((s) => !s)}>{show ? 'Hide' : 'Show'}</button>{' '}
            <button type="button" className="btn ghost small" onClick={() => copy('header value', `Bearer ${d.token}`)}>Copy</button></td></tr>
          <tr><td>Last push</td><td>{last ? <>{when(last.at)}<div className="muted small">{last.received} readings for {last.from} to {last.to}: {last.added} added, {last.updated} updated, {last.unchanged} already there{last.kept ? `, ${last.kept} left as stored` : ''}</div></> : <span className="muted">None yet</span>}</td></tr>
        </tbody></table>
        {copied && <p className="small">Copied the {copied}.</p>}
        <p className="muted small">In Health Auto Export: Automations, REST API, paste the URL, add a header with this key and value, choose Health Metrics (and Workouts if wanted), format JSON, Summarize Data off, date range Previous 7 Days. Readings already in the record are updated, never added twice. Only the URL works from your Tailscale devices; the token stops anything else on them from writing.</p>
      </>}
    </section>
  );
}

interface BackupLine { time: string; result: string; file: string; size: string; detail: string }
interface Status {
  writes: boolean; connectorWrites: boolean; remote?: boolean;
  backup: { local: BackupLine | null; offsite: BackupLine | null; lastFailure: BackupLine | null; entries: number };
}
interface Illness { groups: { name: string; include: string[]; exclude: string[]; excludeProduct?: string[] }[] }

function when(t?: string): string {
  if (!t) return 'never';
  const d = new Date(t);
  const hours = (Date.now() - d.getTime()) / 36e5;
  const ago = hours < 1 ? 'less than an hour ago' : hours < 48 ? `${Math.round(hours)} hours ago` : `${Math.round(hours / 24)} days ago`;
  return `${d.toLocaleString('en-AU', { dateStyle: 'medium', timeStyle: 'short' })} (${ago})`;
}
const stale = (t?: string) => !t || Date.now() - new Date(t).getTime() > 36 * 36e5;

function zoneText(z: OptimalRange['zones'][number]): string {
  return z.from != null && z.to != null ? `${z.from} to ${z.to}` : z.from != null ? `${z.from} and above` : `below ${z.to}`;
}

export function Settings() {
  const data = useLoad(async () => ({
    status: await fetch('/api/status').then((r) => r.json() as Promise<Status>),
    health: await fetch('/api/health').then((r) => r.json()),
    optimal: await getConfig<{ _note?: string; ranges: OptimalRange[] }>('optimal-ranges'),
    illness: await getConfig<Illness>('illness'),
  }));
  if (data.loading) return <p className="muted">Loading…</p>;
  if (data.error) return <p className="err">{data.error}</p>;
  const { status, health, optimal, illness } = data.data!;
  const b = status.backup;
  const failedLater = b.lastFailure && b.local && b.lastFailure.time > b.local.time;

  return (
    <>
      <h1>Settings</h1>

      <div className="grid">
        <section className="card">
          <h2>Backups</h2>
          <table className="list facts"><tbody>
            <tr><td>On {SITE.hostName}</td><td className={stale(b.local?.time) ? 'bad' : ''}>{when(b.local?.time)}<div className="muted small">{b.local ? `${b.local.file}, ${b.local.size}` : 'No backup recorded yet'}</div></td></tr>
            <tr><td>Encrypted copy in {SITE.offsiteName}</td><td className={stale(b.offsite?.time) ? 'bad' : ''}>{when(b.offsite?.time)}<div className="muted small">{b.offsite ? `${b.offsite.file}, ${b.offsite.size}, ${b.offsite.detail ?? ''}` : 'No off-site copy recorded yet'}</div></td></tr>
            {failedLater && <tr><td>Last problem</td><td className="bad">{when(b.lastFailure!.time)}<div className="small">{b.lastFailure!.result} {b.lastFailure!.file}</div></td></tr>}
          </tbody></table>
          <p className="muted small">
            {SITE.backupNote}{' '}
            The off-site copy can only be opened with the passphrase, so keep a copy of that somewhere other than {SITE.hostName}.
          </p>
        </section>

        <section className="card">
          <h2>Server</h2>
          <table className="list facts"><tbody>
            <tr><td>Ferguson version</td><td>{health.version ?? 'Unknown'}</td></tr>
            <tr><td>FHIR server</td><td>{health.fhir === 'ok' ? `Answering (HAPI ${health.fhirVersion}, ${health.ms} ms)` : <span className="bad">{health.fhir}</span>}</td></tr>
            <tr><td>Saving from these screens</td><td>{status.writes ? 'On' : 'Off (read-only)'}</td></tr>
            <tr><td>Saving through Claude</td><td>{status.connectorWrites ? 'On' : 'Off'}<div className="muted small">Comes with the connector in phase 3. Deleting is never allowed.</div></td></tr>
            <tr><td>Reachable from</td><td>{status.remote ? `On ${SITE.hostName}, and from Tailscale logins you have allowed` : `On ${SITE.hostName} only`}</td></tr>
          </tbody></table>
        </section>
      </div>

      <ClaudeKey />

      <HealthAutoExport />

      <section className="card">
        <h2>Evidence-based zones <span className="muted small">{optimal.ranges.length} tests</span></h2>
        <p className="muted small">
          The coloured bands on trend charts. They are your reading of the research, not part of the medical record, and tests without an entry show the lab range only.
          They live in the file portal\config\optimal-ranges.json; ask Claude to change them, or edit the file and restart the portal.
        </p>
        {optimal.ranges.map((r) => (
          <details key={r.name}>
            <summary><b>{r.name}</b> <span className="muted small">{r.unit} · LOINC {r.loinc.join(', ')}</span></summary>
            {r.evidence && <p className="small">Strength of evidence: {r.evidence}</p>}
            <table className="list">
              <thead><tr><th>Range</th><th>Zone</th><th>Label and source</th></tr></thead>
              <tbody>
                {r.zones.map((z, i) => <tr key={i}><td className="nowrap">{zoneText(z)}</td><td><span className={`kind zone-${z.kind}`}>{z.kind}</span></td><td className="small">{z.label}</td></tr>)}
              </tbody>
            </table>
          </details>
        ))}
      </section>

      <section className="card">
        <h2>What the illness heatmap counts</h2>
        <table className="list">
          <thead><tr><th>Group</th><th>Medicine class contains</th><th>But not</th><th>Skip products named</th></tr></thead>
          <tbody>
            {illness.groups.map((g) => <tr key={g.name}><td>{g.name}</td><td>{g.include.join(', ')}</td><td>{g.exclude.join(', ') || '–'}</td><td>{g.excludeProduct?.join(', ') || '–'}</td></tr>)}
          </tbody>
        </table>
        <p className="muted small">Set in portal\config\illness.json.</p>
      </section>
    </>
  );
}
