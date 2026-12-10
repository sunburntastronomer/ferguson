import type { ReactNode } from 'react';
import { cached, searchAll } from '../fhir';
import { fmtDate, isDraft, isEnteredInError } from '../data';
import { useLoad } from '../useLoad';
import { href } from '../router';
import { loadFiles } from './Trend';

const GE = 'http://terminology.hl7.org/CodeSystem/v2-0074|GE';
const GX = 'urn:x-health-portal:genomics';
const LOINC = 'http://loinc.org';
type Obs = fhir4.Observation;

/** Genomic results: one record per gene, one per medicine the report gives guidance for, and the reports over them. */
export function loadGenomics() {
  return cached('genomics', async () => {
    const [obs, reports] = await Promise.all([
      searchAll<Obs>('Observation', { category: GE, _sort: 'date' }),
      searchAll<fhir4.DiagnosticReport>('DiagnosticReport', { category: GE }),
    ]);
    const live = obs.filter((o) => !isEnteredInError(o));
    const is = (o: Obs, code: string) => !!o.code?.coding?.some((c) => c.system === GX && c.code === code);
    return { genes: live.filter((o) => is(o, 'gene-result')), guidance: live.filter((o) => is(o, 'medicine-guidance')), reports: reports.filter((r) => !isEnteredInError(r)) };
  });
}

export interface Covered { drug: string; cls: string; guidance?: Obs }
/** Every medicine a pharmacogenomic report covers: the ones with guidance, plus those its overview table lists under standard precautions. */
export function loadCovered(): Promise<Covered[]> {
  return cached('genomics-covered', async () => {
    const { guidance, reports } = await loadGenomics();
    const out: Covered[] = guidance.map((g) => ({ drug: drugOf(g), cls: classOf(g), guidance: g }));
    for (const r of reports) {
      const data = r.presentedForm?.find((p) => p.contentType?.startsWith('text/markdown'))?.data;
      if (!data) continue;
      const md = new TextDecoder().decode(Uint8Array.from(atob(data), (c) => c.charCodeAt(0)));
      for (const line of md.split('\n')) {
        const cells = line.split('|').map((c) => c.trim());
        if (cells.length < 7 || cells[1] === 'Category' || cells[1].startsWith('---')) continue;
        for (const d of cells[3].split(/,| \/ /).map((x) => x.trim()).filter(Boolean)) if (!out.some((o) => o.drug.toLowerCase() === d.toLowerCase())) out.push({ drug: d, cls: 'Standard precautions' });
      }
    }
    return out;
  });
}
/** What you are taking now, as searchable text: the name you recorded plus the linked medicine's name and ingredients. */
export function loadTaking(): Promise<{ id: string; name: string; text: string }[]> {
  return cached('genomics-taking', async () => {
    const [st, meds] = await Promise.all([
      cached('medstatements', () => searchAll<fhir4.MedicationStatement>('MedicationStatement')),
      cached('medications', () => searchAll<fhir4.Medication>('Medication')),
    ]);
    const byId = new Map(meds.map((m) => [`Medication/${m.id}`, m]));
    return st.filter((s) => s.status === 'active').map((s) => {
      const m = s.medicationReference?.reference ? byId.get(s.medicationReference.reference) : undefined;
      const name = s.medicationCodeableConcept?.text ?? s.medicationReference?.display ?? '';
      return { id: s.id!, name, text: [name, m?.code?.text, ...(m?.ingredient ?? []).map((i) => i.itemCodeableConcept?.text)].filter(Boolean).join(' ').toLowerCase() };
    });
  });
}
export const takes = (text: string, drug: string) => new RegExp(`\\b${drug.toLowerCase().replace(/[.*+?^${}()|[\]\\]/g, '\\const comp = (o: Obs, code: string)')}\\b`).test(text);

const comp = (o: Obs, code: string) => o.component?.find((c) => c.code?.coding?.some((x) => x.code === code));
const compText = (o: Obs, code: string) => { const c = comp(o, code); return c?.valueString ?? c?.valueCodeableConcept?.text ?? ''; };
const geneOf = (o: Obs) => comp(o, '48018-6')?.valueCodeableConcept?.coding?.[0]?.display ?? o.code?.text ?? '';
const genotype = (o: Obs) => o.valueCodeableConcept?.text ?? o.valueString ?? '';
// The phenotype and the guidance action live in components; older records kept them as interpretation text
const phenotype = (o: Obs) => compText(o, 'phenotype') || (o.interpretation?.[0]?.text ?? '');
const drugOf = (o: Obs) => compText(o, '51963-7');
const classOf = (o: Obs) => compText(o, 'action') || (o.interpretation?.[0]?.text ?? '');
const isFor = (g: Obs, gene: Obs) => !!g.derivedFrom?.some((r) => r.reference === `Observation/${gene.id}`);

function Badge({ cls }: { cls: string }) {
  return <span className={`gx-badge ${/alternative/i.test(cls) ? 'alt' : 'caution'}`}>{cls}</span>;
}
const Draft = ({ r }: { r: fhir4.Resource }) => (isDraft(r) ? <span className="tag" title="Read from a document. Check it against the PDF.">to check</span> : null);

export function Genomics() {
  const data = useLoad(async () => ({ ...(await loadGenomics()), files: await loadFiles(), covered: await loadCovered(), taking: await loadTaking() }));
  if (data.loading) return <p className="muted">Loading…</p>;
  if (data.error) return <p className="err">{data.error}</p>;
  const { genes, guidance, reports, files, covered, taking } = data.data!;
  const mine = taking.flatMap((t) => covered.filter((c) => takes(t.text, c.drug)).map((c) => ({ t, c }))).sort((a, b) => Number(!a.c.guidance) - Number(!b.c.guidance));
  const iTake = (m: Obs) => taking.some((t) => takes(t.text, drugOf(m)));
  if (!genes.length) return <><div className="toolbar"><h1>Genomic tests</h1></div><p className="muted">No genomic tests are recorded.</p></>;

  // Group genes under the report that lists them; anything unlisted goes in a last group
  const groups = reports.map((r) => ({ r, ids: new Set((r.result ?? []).map((x) => x.reference)) }));
  const loose = genes.filter((g) => !groups.some((x) => x.ids.has(`Observation/${g.id}`)));

  const table = (list: Obs[]) => (
    <table className="list gx">
      <thead><tr><th>Gene</th><th>Genotype</th><th>What it means</th><th>Medicines affected</th><th></th></tr></thead>
      <tbody>
        {[...list].sort((a, b) => geneOf(a).localeCompare(geneOf(b))).map((g) => {
          const meds = guidance.filter((x) => isFor(x, g));
          return (
            <tr key={g.id}>
              <td className="nowrap"><a href={href('/gene', { id: g.id! })}><b>{geneOf(g)}</b></a> <Draft r={g} /></td>
              <td className="nowrap">{genotype(g)}</td>
              <td>{phenotype(g)}</td>
              <td>{meds.length === 0 ? <span className="muted small">None flagged; standard precautions</span>
                : meds.map((m) => <span key={m.id} className={`gx-med ${/alternative/i.test(classOf(m)) ? 'alt' : 'caution'} ${iTake(m) ? 'mine' : ''}`} title={`${classOf(m)}: ${m.valueString ?? ''}`}>{drugOf(m)}{iTake(m) && ' · you take this'}</span>)}</td>
              <td className="small right nowrap"><a href={href('/gene', { id: g.id! })}>Details</a></td>
            </tr>
          );
        })}
      </tbody>
    </table>
  );

  return (
    <>
      <div className="toolbar"><h1>Genomic tests</h1><span className="muted small">{genes.length} genes</span></div>
      <section className={`card ${mine.some((x) => x.c.guidance) ? 'gx-alert' : ''}`}>
        <h2>Medicines you take now <span className="muted small">{taking.length} recorded as taking now, checked against the report</span></h2>
        {mine.length === 0 ? <p className="small">None of the medicines you are recorded as taking now is covered by the report.</p> : (
          <table className="list"><tbody>
            {mine.map(({ t, c }) => (
              <tr key={t.id + c.drug}><td><b>{t.name}</b></td>
                <td>{c.guidance ? <Badge cls={c.cls} /> : <span className="gx-badge ok">Standard precautions</span>}</td>
                <td>{c.guidance ? <>{c.guidance.valueString}<div className="small">{(c.guidance.derivedFrom ?? []).map((d, i) => <span key={i}>{i ? ', ' : ''}<a href={href('/gene', { id: d.reference!.split('/')[1] })}>{d.display}</a></span>)}</div></> : <span className="muted small">The report lists this under standard precautions</span>}</td></tr>
            ))}
          </tbody></table>
        )}
        <p className="muted small">Matched by name against the medicines the report covers. A medicine not shown here was not assessed by the report.</p>
      </section>
      {groups.map(({ r, ids }) => {
        const mine = genes.filter((g) => ids.has(`Observation/${g.id}`));
        const meds = guidance.filter((g) => ids.has(`Observation/${g.id}`));
        const file = files.get(`DiagnosticReport/${r.id}`) ?? (mine[0] && files.get(`Observation/${mine[0].id}`));
        return (
          <section className="card" key={r.id}>
            <div className="chart-head">
              <h2>{r.code?.text} <Draft r={r} /></h2>
              <span className="muted small">Collected {fmtDate(r.effectiveDateTime)} · reported {fmtDate(r.issued)} · {r.performer?.[0]?.display}</span>
            </div>
            {r.conclusion && <p className="small">{r.conclusion}</p>}
            <p className="small"><a href={href('/doc', { t: 'DiagnosticReport', id: r.id! })}>Whole report as text</a>{file && <> · <a href={href('/file', { id: String(file) })}>PDF</a></>}</p>
            {table(mine)}
            <p className="muted small legend-note"><span className="gx-med alt">Medicine</span> the report recommends considering alternatives &nbsp; <span className="gx-med caution">Medicine</span> use with caution. Every other medicine the report covers falls under standard precautions.</p>
            {meds.length > 0 && (
              <details className="fold">
                <summary><b>Prescribing guidance by medicine</b> <span className="muted small">{meds.length}</span></summary>
                <table className="list"><tbody>
                  {meds.map((m) => (
                    <tr key={m.id}><td className="nowrap"><b>{drugOf(m)}</b></td><td><Badge cls={classOf(m)} /></td><td>{m.valueString}</td>
                      <td className="small">{(m.derivedFrom ?? []).map((d, i) => <span key={i}>{i ? ', ' : ''}<a href={href('/gene', { id: d.reference!.split('/')[1] })}>{d.display?.split(' ')[0]}</a></span>)}</td></tr>
                  ))}
                </tbody></table>
              </details>
            )}
          </section>
        );
      })}
      {loose.length > 0 && <section className="card"><h2>Other gene results</h2>{table(loose)}</section>}
      <p className="muted small">This is what the laboratory reported. Talk to your doctor or pharmacist before changing any medicine.</p>
    </>
  );
}

export function Gene({ id }: { id: string }) {
  const data = useLoad(async () => ({ ...(await loadGenomics()), files: await loadFiles(), taking: await loadTaking() }), [id]);
  if (data.loading) return <p className="muted">Loading…</p>;
  if (data.error) return <p className="err">{data.error}</p>;
  const { genes, guidance, reports, files, taking } = data.data!;
  const g = genes.find((x) => x.id === id);
  if (!g) return <p>No such gene result. <a href="#/genomics">Back to Genomic tests</a></p>;
  const meds = guidance.filter((x) => isFor(x, g));
  const report = reports.find((r) => r.result?.some((x) => x.reference === `Observation/${g.id}`));
  const file = files.get(`Observation/${g.id}`);
  const geneC = comp(g, '48018-6')?.valueCodeableConcept;
  const hgvs = comp(g, '48004-6')?.valueCodeableConcept;
  const phenLoinc = comp(g, 'phenotype')?.code?.coding?.find((c) => c.system === LOINC);
  const loinc = g.code?.coding?.find((c) => c.system === LOINC);
  const row = (label: string, value: ReactNode) => (value ? <tr><td className="muted">{label}</td><td>{value}</td></tr> : null);

  return (
    <>
      <div className="toolbar">
        <h1>{geneOf(g)} <span className="muted full-name h1-full">{geneC?.text?.replace(/^[^(]*\(|\)$/g, '')}</span> <Draft r={g} /></h1>
      </div>
      <section className="card">
        <div className="gx-result"><div><span className="muted small">Genotype</span><b>{genotype(g)}</b></div><div><span className="muted small">What it means</span><b>{phenotype(g)}</b></div></div>
        <table className="list facts">
          <tbody>
            {row('Reported as', g.code?.text)}
            {row('Variant found', hgvs?.text)}
            {row('Alleles or variant tested', compText(g, 'tested'))}
            {row('Reference transcript', compText(g, 'transcript'))}
            {row('Collected', `${fmtDate(g.effectiveDateTime)}${g.specimen?.display ? ` (${g.specimen.display})` : ''}`)}
            {row('Reported', fmtDate(g.issued))}
            {row('Laboratory', g.performer?.map((p) => p.display).filter(Boolean).join('; '))}
            {row('Method', g.method?.text)}
            {row('Report', report && <><a href={href('/doc', { t: 'DiagnosticReport', id: report.id! })}>{report.code?.text}</a>{file && <> · <a href={href('/file', { id: String(file) })}>PDF</a></>}</>)}
            {row('Codes', <span className="small">Gene {geneC?.coding?.[0]?.code} (HGNC){loinc && <> · result LOINC {loinc.code} {loinc.display}</>}{phenLoinc && <> · meaning LOINC {phenLoinc.code}</>}{hgvs?.coding?.[0] && <> · variant in HGVS</>}</span>)}
          </tbody>
        </table>
        {(g.note ?? []).map((n, i) => <p key={i} className="small muted">{n.text}</p>)}
        <p className="small"><a href={href('/edit', { t: 'Observation', id: g.id! })}>Edit</a> · <a href="#/genomics">All genomic tests</a></p>
      </section>

      <section className="card">
        <h2>Prescribing guidance in the report for this gene <span className="muted small">{meds.length}</span></h2>
        {meds.length === 0 && <p className="muted small">The report gives no specific guidance for this result. Medicines it assessed against this gene fall under standard precautions; the full table is in the whole report.</p>}
        {meds.map((m) => {
          const others = (m.derivedFrom ?? []).filter((d) => d.reference !== `Observation/${g.id}`);
          const [text, ...rest] = m.note ?? [];
          return (
            <div className={`gx-guidance ${taking.some((t) => takes(t.text, drugOf(m))) ? 'mine' : ''}`} key={m.id}>
              {taking.some((t) => takes(t.text, drugOf(m))) && <p className="gx-you">You take this medicine now</p>}
              <h3>{drugOf(m)} <Badge cls={classOf(m)} /> <span className="muted small">{compText(m, '93044-6').toLowerCase()}</span> <Draft r={m} /></h3>
              <p><b>{m.valueString}</b></p>
              {others.length > 0 && <p className="small">Also depends on {others.map((d, i) => <span key={i}>{i ? ', ' : ''}<a href={href('/gene', { id: d.reference!.split('/')[1] })}>{d.display}</a></span>)}</p>}
              <p className="pre">{text?.text}</p>
              {rest.map((n, i) => <p key={i} className="small muted pre">{n.text}</p>)}
            </div>
          );
        })}
      </section>
      <p className="muted small">This is what the laboratory reported, for adult patients. Talk to your doctor or pharmacist before changing any medicine.</p>
    </>
  );
}
