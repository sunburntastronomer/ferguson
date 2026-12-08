import { searchAll } from '../fhir';
import { fmtDate } from '../data';
import { useLoad } from '../useLoad';

/** A stored PDF or photo shown inside the app, so Back always works (a home-screen app has no browser Back). */
export function FileView({ id }: { id: string }) {
  const d = useLoad(async () => (await searchAll<fhir4.DocumentReference>('DocumentReference', { _id: id, _elements: 'description,date,type' }))[0], [id]);
  return (
    <>
      <div className="toolbar"><h1>{d.data?.description ?? 'Stored file'}</h1><span className="muted small">{fmtDate(d.data?.date)}</span></div>
      <iframe className="pdf tall" src={`/api/file/${id}`} title={d.data?.description ?? 'Stored file'} />
    </>
  );
}
