import { href } from './router';
import { useRef, useState } from 'react';
import { clearCache, read, save, searchAll } from './fhir';
import { fmtDate } from './data';
import { useLoad } from './useLoad';
import { localOffset } from './site';

/** Turn a file's bytes into the base64 text a record stores. */
export function toBase64(buf: Uint8Array): string {
  let bin = '';
  for (let i = 0; i < buf.length; i += 0x8000) bin += String.fromCharCode(...buf.subarray(i, i + 0x8000));
  return btoa(bin);
}

export async function patientRef(): Promise<string> {
  const b = await fetch('/api/fhir/Patient?_count=1&_elements=name').then((r) => r.json()) as fhir4.Bundle;
  return `Patient/${b.entry?.[0]?.resource?.id}`;
}

/** A stored file is a document of its own that points at the records it belongs to. */
export function fileRecord(o: { subject: string; title: string; date: string; kind: string; fileName: string; contentType: string; data: string; from?: string; targets: string[]; inboxId?: string }): fhir4.DocumentReference {
  return {
    resourceType: 'DocumentReference', status: 'current',
    ...(o.inboxId ? { identifier: [{ system: 'urn:x-health-portal:inbox', value: o.inboxId }] } : {}),
    type: { text: o.kind }, subject: { reference: o.subject }, date: `${o.date.slice(0, 10)}T00:00:00${localOffset()}`,
    ...(o.from?.trim() ? { author: [{ display: o.from.trim() }] } : {}),
    description: o.title,
    content: [{ attachment: { contentType: o.contentType, title: o.fileName, data: o.data } }],
    ...(o.targets.length ? { context: { related: o.targets.map((reference) => ({ reference })) } } : {}),
  };
}

const MAX = 15 * 1024 * 1024;

/** Files (PDFs or photos) kept with one record: a scan, a report or a single result. */
export function Files({ target, date, kind, name }: { target: string; date?: string; kind: string; name?: string }) {
  const [nonce, setNonce] = useState(0);
  const [msg, setMsg] = useState('');
  const [busy, setBusy] = useState(false);
  const [open, setOpen] = useState<string | null>(null);
  const pick = useRef<HTMLInputElement>(null);
  const data = useLoad(async () => (await searchAll<fhir4.DocumentReference>('DocumentReference', { related: target, _elements: 'status,description,date,type,context' }))
    .filter((d) => d.status === 'current'), [target, nonce]);

  async function attach(files: FileList | null) {
    if (!files?.length) return;
    setBusy(true);
    try {
      const subject = await patientRef();
      for (const f of [...files]) {
        if (f.size > MAX) throw new Error(`${f.name} is larger than 15 MB`);
        setMsg(`Saving ${f.name}…`);
        const data = toBase64(new Uint8Array(await f.arrayBuffer()));
        await save(fileRecord({ subject, title: name ? `${name}: original report` : f.name.replace(/\.[A-Za-z0-9]{2,5}$/, ''), date: date || new Date().toISOString(), kind, fileName: storedName(date ?? '', name ?? '', f.name), contentType: f.type || 'application/pdf', data, targets: [target] }), 'Attached a file');
      }
      clearCache(); setMsg('Saved.'); setNonce((n) => n + 1);
    } catch (e) { setMsg(`Not saved: ${(e as Error).message}`); }
    setBusy(false); if (pick.current) pick.current.value = '';
  }

  async function remove(id: string) {
    if (!confirm('Take this file off this record? It is kept in the history, not destroyed.')) return;
    try {
      const fresh = await read<fhir4.DocumentReference>('DocumentReference', id);
      fresh.status = 'entered-in-error';
      await save(fresh, 'Removed an attached file');
      clearCache(); setMsg('Removed.'); setNonce((n) => n + 1);
    } catch (e) { setMsg(`Not removed: ${(e as Error).message}`); }
  }

  const list = data.data ?? [];
  return (
    <section className="card">
      <div className="chart-head">
        <h2>Attached files <span className="muted small">{list.length || ''}</span></h2>
        <button type="button" className="btn ghost small" disabled={busy} onClick={() => pick.current?.click()}>Attach a PDF or photo</button>
        <input ref={pick} type="file" accept="application/pdf,image/*" multiple hidden onChange={(e) => attach(e.target.files)} />
      </div>
      {data.error && <p className="err small">{data.error}</p>}
      {data.data && list.length === 0 && <p className="muted small">No file is attached yet. You can attach the original PDF here, or choose this record when you file a document from your phone.</p>}
      {list.length > 0 && (
        <div className="files">
          {list.map((d) => (
            <div className="file" key={d.id}>
              <div className="file-row">
                <span><b>{d.description ?? 'File'}</b> <span className="small muted">{fmtDate(d.date)}</span></span>
                <span className="file-acts">
                  <button type="button" className="btn small" onClick={() => setOpen(open === d.id ? null : d.id!)}>{open === d.id ? 'Hide file' : 'Show file'}</button>
                  <a className="btn ghost small" href={href('/file', { id: String(d.id) })}>Open on its own page</a>
                  <button type="button" className="btn ghost small" onClick={() => remove(d.id!)}>Remove</button>
                </span>
              </div>
              {open === d.id && <>
                <iframe className="pdf" src={`/api/file/${d.id}`} title={d.description ?? 'Attached file'} />
                <button type="button" className="btn small" onClick={() => setOpen(null)}>✕ Close file</button>
              </>}
            </div>
          ))}
        </div>
      )}
      {msg && <p className="small muted">{msg}</p>}
    </section>
  );
}

/** Stored files are named the same way everywhere: the date, then the name of the test or scan. */
export function storedName(date: string, title: string, original: string): string {
  const ext = /\.([A-Za-z0-9]{2,5})$/.exec(original)?.[1]?.toLowerCase() ?? 'pdf';
  const clean = title.replace(/^\d{4}-\d{2}-\d{2}\s+/, '').replace(/[\u0000-\u001f\/:*?"<>|\\]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 120);
  return /^\d{4}-\d{2}-\d{2}/.test(date) && clean ? `${date.slice(0, 10)} ${clean}.${ext}` : original;
}
