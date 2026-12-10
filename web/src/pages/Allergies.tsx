import { cached, searchAll } from '../fhir';
import { fmtDate, isDraft } from '../data';
import { useLoad } from '../useLoad';
import { href } from '../router';
import { loadFiles } from './Trend';
import { CRITICALITY, SEVERITY, categoryText, clinicalOf, isWrong, label, onsetOf, reactionsOf, textOf, verificationOf } from '../allergy';

const GROUPS: { label: string; note?: string; test: (a: fhir4.AllergyIntolerance) => boolean; open: boolean }[] = [
  { label: 'Current', test: (a) => verificationOf(a) !== 'refuted' && (clinicalOf(a) === 'active' || clinicalOf(a) === ''), open: true },
  { label: 'No longer, or resolved', test: (a) => verificationOf(a) !== 'refuted' && ['inactive', 'resolved'].includes(clinicalOf(a)), open: true },
  { label: 'Ruled out', note: 'Tested or reviewed and found not to be an allergy; kept so it is not recorded again', test: (a) => verificationOf(a) === 'refuted', open: false },
];

export const loadAllergies = () => cached('allergies', async () =>
  (await searchAll<fhir4.AllergyIntolerance>('AllergyIntolerance')).filter((a) => !isWrong(a)));

/** Allergies, adverse reactions and intolerances: what to avoid, what happened and how sure it is. */
export function Allergies() {
  const data = useLoad(async () => ({ list: await loadAllergies(), files: await loadFiles() }));
  if (data.loading) return <p className="muted">Loading…</p>;
  if (data.error) return <p className="err">{data.error}</p>;
  const { list, files } = data.data!;
  const sorted = [...list].sort((a, b) => Number(b.criticality === 'high') - Number(a.criticality === 'high') || textOf(a.code).localeCompare(textOf(b.code)));

  return (
    <>
      <div className="toolbar">
        <h1>Allergies and intolerances</h1>
        <a className="btn ghost" href={href('/new', { t: 'AllergyIntolerance' })}>Add an allergy or intolerance</a>
      </div>
      <p className="muted small">
        Allergies, adverse reactions to medicines and intolerances, with what happened and how sure it is. To bring them in from a
        health summary, discharge summary or letter, add the document on <a href="#/import">Documents to file</a>: what Claude reads
        there is shown for you to tick before anything is added, and it is marked "to check" until you have compared it with the document.
      </p>

      {list.length === 0 && (
        <section className="card">
          <p>No allergies or intolerances are recorded.</p>
          <p className="muted small">The Patient summary says there is no information about allergies, not that you have none, until some are recorded here.</p>
        </section>
      )}

      {GROUPS.map((g) => {
        const rows = sorted.filter(g.test);
        if (!rows.length) return null;
        return (
          <details className="card fold" key={g.label} open={g.open}>
              <summary><h2>{g.label} <span className="muted small">{rows.length}</span></h2></summary>
              {g.note && <p className="muted small">{g.note}</p>}
              <div className="cond-list">
                {rows.map((a) => {
                  const reactions = reactionsOf(a).filter((r) => r.what || r.description);
                  const who = a.asserter?.display ?? a.recorder?.display;
                  const ver = verificationOf(a);
                  const file = files.get(`AllergyIntolerance/${a.id}`);
                  const notes = (a.note ?? []).map((n) => n.text).filter(Boolean);
                  return (
                    <div className="cond" key={a.id}>
                      <div className="cond-head">
                        <span className="cond-name">
                          {textOf(a.code) || 'Substance not named'}
                          {a.criticality === 'high' && <span className="tag bad-tag">high risk</span>}
                          {ver === 'unconfirmed' && <span className="tag">unconfirmed</span>}
                          {isDraft(a) && <span className="tag" title="Read from a shared document. Check it against the document.">to check</span>}
                        </span>
                        <span className="small nowrap">{file && <><a href={href('/file', { id: file })}>PDF</a> · </>}<a href={href('/edit', { t: 'AllergyIntolerance', id: a.id! })}>Edit</a></span>
                      </div>
                      <div className="small muted">
                        {[a.type === 'intolerance' ? 'Intolerance' : a.type === 'allergy' ? 'Allergy' : '', categoryText(a),
                          a.criticality && a.criticality !== 'high' ? label(CRITICALITY, a.criticality) : '',
                          onsetOf(a) && `first ${/^\d{4}/.test(onsetOf(a)) ? fmtDate(onsetOf(a)) : onsetOf(a).toLowerCase()}`, a.lastOccurrence && `last ${fmtDate(a.lastOccurrence)}`,
                          ver === 'confirmed' ? 'confirmed' : '', who && `recorded by ${who}`].filter(Boolean).join(' · ')}
                      </div>
                      {reactions.map((r, i) => (
                        <div className="small" key={i}>
                          <span className="muted">Reaction:</span> {r.what || r.description}
                          {r.severity && <span className="muted"> · {label(SEVERITY, r.severity).toLowerCase()}</span>}
                          {r.when && <span className="muted"> · {fmtDate(r.when)}</span>}
                          {r.route && <span className="muted"> · {r.route}</span>}
                          {r.what && r.description && <div className="muted">{r.description}</div>}
                        </div>
                      ))}
                      {notes.length > 0 && (
                        <details><summary className="small">Notes</summary>{notes.map((n, i) => <p className="small cond-note" key={i}>{n}</p>)}</details>
                      )}
                    </div>
                  );
                })}
              </div>
          </details>
        );
      })}
    </>
  );
}
