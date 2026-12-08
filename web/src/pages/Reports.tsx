import { useMemo } from 'react';
import { cached, searchAll } from '../fhir';
import { fmtDate, isDraft, isEnteredInError, GENETICS } from '../data';
import { useLoad } from '../useLoad';
import { useSticky } from '../nav';
import { href } from '../router';

// Kinds of report, tested in this order against the report's title
const KINDS: [name: string, test: RegExp][] = [
  ['Tissue samples (histopathology)', /histopath|biops/i],
  ['Microbiology', /microbiol|swab|culture|mcs/i],
  ['Heart tests', /echocardiogram|stress echo|ecg|holter/i],
  ['Sleep studies', /sleep study|polysomnograph/i],
  ['MRI', /\bmri\b/i],
  ['CT', /\bct\b/i],
  ['Nuclear medicine', /nuclear|scintigra|bone scan/i],
  ['Ultrasound', /ultrasound|doppler|elastograph/i],
  ['X-ray', /x-ray|xray|opg/i],
  ['Blood test reports', /blood test/i],
];
// Scans and other non-laboratory tests on one page; written laboratory reports on another, reached from Lab results
const IMAGING = ['X-ray', 'CT', 'MRI', 'Ultrasound', 'Nuclear medicine', 'Heart tests', 'Sleep studies', 'Other reports'];
const LAB = ['Tissue samples (histopathology)', 'Microbiology', 'Blood test reports'];
const kindOf = (title: string) => KINDS.find(([, re]) => re.test(title))?.[0] ?? 'Other reports';

interface Rep { id: string; title: string; date: string; who: string; kind: string; conclusion: string; draft: boolean }

/** Scans, scopes, tissue samples and other tests that come back as a written report instead of a number. */
export function Reports({ lab = false }: { lab?: boolean }) {
  const SHOW = lab ? LAB : IMAGING;
  const data = useLoad(() => cached('reports', async () => {
    const list = await searchAll<fhir4.DiagnosticReport>('DiagnosticReport', { 'category:not': GENETICS, _elements: 'code,status,effectiveDateTime,effectivePeriod,performer,resultsInterpreter,conclusion,meta' });
    return list.filter((r) => !isEnteredInError(r)).map<Rep>((r) => {
      const title = r.code?.text ?? r.code?.coding?.[0]?.display ?? 'Report';
      return { id: r.id!, title, date: r.effectiveDateTime ?? r.effectivePeriod?.start ?? '', kind: kindOf(title),
        who: [r.resultsInterpreter?.[0]?.display, r.performer?.[0]?.display].filter(Boolean).join(' · '), conclusion: r.conclusion ?? '', draft: isDraft(r) };
    });
  }));
  const [q, setQ] = useSticky(lab ? 'labreports:q' : 'reports:q', '');
  const [sort, setSort] = useSticky<'kind' | 'recent'>('reports:sort', 'kind');

  const groups = useMemo(() => {
    const ql = q.trim().toLowerCase();
    const shown = (data.data ?? []).filter((r) => SHOW.includes(r.kind)).filter((r) => !ql || `${r.title} ${r.who} ${r.conclusion}`.toLowerCase().includes(ql))
      .sort((a, b) => b.date.localeCompare(a.date));
    if (sort === 'recent') return shown.length ? [{ name: 'Most recent first', rows: shown }] : [];
    return SHOW.map((name) => ({ name, rows: shown.filter((r) => r.kind === name) })).filter((g) => g.rows.length);
  }, [data.data, q, sort, lab]);

  return (
    <>
      <div className="toolbar">
        <h1>{lab ? 'Written pathology reports' : 'Diagnostic imaging'}</h1>
        <input type="search" placeholder="Find a report" value={q} onChange={(e) => setQ(e.target.value)} />
        <div className="seg">
          <button className={sort === 'kind' ? 'on' : ''} onClick={() => setSort('kind')}>By kind</button>
          <button className={sort === 'recent' ? 'on' : ''} onClick={() => setSort('recent')}>Most recent first</button>
        </div>
      </div>
      {lab
        ? <p className="muted small">Pathology reports written in words: tissue samples, microbiology and the full text of blood test reports. The numbers and their charts are on <a href="#/results">Pathology results</a>.</p>
        : <p className="muted small">X-ray, CT, MRI, ultrasound and nuclear medicine, then heart tests and sleep studies. Open one to read the full report. Pathology tests are on <a href="#/results">Pathology results</a>.</p>}
      {data.loading && <p className="muted">Loading reports…</p>}
      {data.error && <p className="err">{data.error}</p>}
      {groups.map((g) => (
        <section className="card" key={g.name}>
          <h2>{g.name} <span className="muted small">{g.rows.length}</span></h2>
          <table className="list">
            <tbody>
              {g.rows.map((r) => (
                <tr key={r.id}>
                  <td className="nowrap small">{fmtDate(r.date)}</td>
                  <td><a href={href('/doc', { t: 'DiagnosticReport', id: r.id })}>{r.title}</a>{r.draft && <span className="tag" title="Read from a shared document. Check it against the attached PDF.">to check</span>}
                    {sort === 'recent' && <span className="muted small"> · {r.kind}</span>}
                    {r.conclusion && <div className="small muted clamp">{r.conclusion}</div>}</td>
                  <td className="small muted">{r.who}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </section>
      ))}
    </>
  );
}
