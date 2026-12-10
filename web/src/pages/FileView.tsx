import { searchAll } from '../fhir';
import { fmtDate } from '../data';
import { useLoad } from '../useLoad';
import { goBack } from '../nav';

/** Files the portal makes or holds outside the record that may be shown here: the patient summary PDF and documents waiting to be filed. */
const OTHER = /^\/api\/(summary\/pdf|inbox\/[A-Za-z0-9._-]{1,80}\/file)$/;

/** Where Close goes when the page was opened directly, with nowhere to go back to. */
const fallbackFor = (src?: string) => (src?.startsWith('/api/summary/') ? '#/summary' : src?.startsWith('/api/inbox/') ? '#/import' : '#/');

/**
 * A PDF or photo shown inside the app, with a Close button that returns to the page it was opened from.
 * Files are never opened in a new tab or as a bare link: a home-screen app on the iPhone shows those with no way back.
 */
export function FileView({ id, src, title }: { id?: string; src?: string; title?: string }) {
  const stored = !!id;
  const d = useLoad(async () => (stored ? (await searchAll<fhir4.DocumentReference>('DocumentReference', { _id: id!, _elements: 'description,date,type' }))[0] : undefined), [id]);
  const url = stored ? `/api/file/${id}` : src && OTHER.test(src) ? src : null;
  const name = (stored ? d.data?.description : title) ?? 'Stored file';
  const close = () => goBack(fallbackFor(src));
  return (
    <>
      <div className="toolbar file-view-bar">
        <h1>{name}</h1>
        {stored && <span className="muted small">{fmtDate(d.data?.date)}</span>}
        <button type="button" className="btn" onClick={close} aria-label="Close this file and go back">✕ Close</button>
      </div>
      {url
        ? <iframe className="pdf tall" src={url} title={name} />
        : <p className="muted">There is no file at this address.</p>}
    </>
  );
}

