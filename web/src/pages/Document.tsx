import { useEffect, useMemo, useState } from 'react';
import { read } from '../fhir';
import { fmtDate, fmtValue, isDraft, loadTests, refLabel } from '../data';
import { useLoad } from '../useLoad';
import { href } from '../router';
import { Markdown, decodeBase64Utf8 } from '../Markdown';
import type { EChartsOption } from 'echarts';
import { EChart } from '../EChart';
import { Files } from '../Files';
import { goBack } from '../nav';

function text(cc?: fhir4.CodeableConcept) { return cc?.text ?? cc?.coding?.[0]?.display ?? ''; }

export function docHref(type: string, id: string) { return href('/doc', { t: type, id }); }

export function DocumentView({ type, id }: { type: string; id: string }) {
  const ok = type === 'DocumentReference' || type === 'DiagnosticReport';
  const data = useLoad(async () => {
    if (!ok) throw new Error('Not a document');
    const res = await read<fhir4.DocumentReference | fhir4.DiagnosticReport>(type, id);
    const tests = res.resourceType === 'DiagnosticReport' ? await loadTests() : [];
    const enc = res.resourceType === 'DocumentReference' && res.context?.encounter?.[0]?.reference
      ? await read<fhir4.Encounter>('Encounter', res.context.encounter[0].reference.split('/')[1]).catch(() => undefined)
      : undefined;
    return { res, tests, enc };
  }, [type, id]);

  if (data.loading) return <p className="muted">Loading document…</p>;
  if (data.error) return <p className="err">{data.error}</p>;
  const { res, tests, enc } = data.data!;

  const isReport = res.resourceType === 'DiagnosticReport';
  const rep = res as fhir4.DiagnosticReport, doc = res as fhir4.DocumentReference;
  const attachments: fhir4.Attachment[] = isReport ? rep.presentedForm ?? [] : (doc.content ?? []).map((c) => c.attachment);
  const title = isReport ? text(rep.code) : doc.description ?? attachments[0]?.title ?? text(doc.type);
  const date = isReport ? rep.effectiveDateTime ?? rep.effectivePeriod?.start : doc.context?.period?.start ?? doc.date;
  const who = isReport ? rep.performer?.map((p) => p.display).filter(Boolean).join(', ') : doc.author?.map((a) => a.display).filter(Boolean).join(', ');

  // Results taken from this report, with links to their trends
  const resultIds = new Set((rep.result ?? []).map((r) => r.reference?.split('/')[1]));
  const results = isReport ? tests.flatMap((t) => t.points.filter((p) => resultIds.has(p.id)).map((p) => ({ t, p }))) : [];

  return (
    <>
      <div className="toolbar">
        <h1>{title}{isDraft(res) && <span className="tag" title="Read from a shared document. Check it against the attached PDF.">to check</span>}</h1>
      </div>
      <section className="card">
        <table className="list facts">
          <tbody>
            <tr><td className="muted">Date</td><td>{fmtDate(date)}</td></tr>
            <tr><td className="muted">Type</td><td>{isReport ? 'Diagnostic report' : text(doc.type)}</td></tr>
            {isReport && <tr><td className="muted">LOINC code</td><td>{(() => { const c = rep.code?.coding?.find((x) => x.system === 'http://loinc.org'); return c ? <>{c.code} <span className="muted">{c.display}</span></> : <span className="muted">None</span>; })()} <a className="small" href={href('/edit', { t: 'DiagnosticReport', id: rep.id! })}>Edit</a></td></tr>}
            {who && <tr><td className="muted">{isReport ? 'Lab or provider' : 'Author'}</td><td>{who}</td></tr>}
            {enc && <tr><td className="muted">Visit</td><td>{fmtDate(enc.period?.start)} · {enc.participant?.[0]?.individual?.display} <span className="muted">{enc.serviceType?.text}</span></td></tr>}
            {!isReport && (doc.context?.related ?? []).length > 0 && <tr><td className="muted">Attached to</td><td>{doc.context!.related!.map((r, i) => { const [t, rid] = (r.reference ?? '').split('/'); return <span key={i}>{i ? ', ' : ''}<a href={t === 'Observation' ? href('/edit', { t, id: rid }) : href('/doc', { t, id: rid })}>{t === 'Observation' ? (doc.context!.related!.length > 1 ? `result ${i + 1}` : 'a result') : 'a report'}</a></span>; })}</td></tr>}
            {isReport && rep.conclusion && <tr><td className="muted">Summary</td><td>{rep.conclusion}</td></tr>}
          </tbody>
        </table>
      </section>

      {results.length > 0 && (
        <section className="card">
          <h2>Results from this report <span className="muted small">{results.length}</span></h2>
          <table className="list">
            <thead><tr><th>Test</th><th className="right">Value</th><th>Lab range</th></tr></thead>
            <tbody>
              {results.map(({ t, p }, i) => (
                <tr key={i}>
                  <td><a href={href('/trend', { k: t.key })}>{t.name}</a>{p.series ? ` (${p.series})` : ''}</td>
                  <td className="right nowrap"><b className={p.flag ? 'bad' : ''}>{fmtValue(p)}</b> {p.unit}</td>
                  <td className="muted">{refLabel(p)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </section>
      )}

      {isReport && <Files target={`DiagnosticReport/${id}`} name={title} date={date} kind={/x-ray|\bct\b|\bmri\b|ultrasound|scan|doppler|echo|ecg|sleep/i.test(title) ? 'Imaging report' : 'Pathology report'} />}
      {attachments.length === 0 && <section className="card"><p className="muted">No original text or file is stored with this record.</p></section>}
      {attachments.map((a, i) => <AttachmentView key={i} a={a} />)}
    </>
  );
}

function AttachmentView({ a }: { a: fhir4.Attachment }) {
  const type = (a.contentType ?? '').split(';')[0].trim();
  const [raw, setRaw] = useState(false);
  const textBody = useMemo(() => (a.data && type.startsWith('text/') ? decodeBase64Utf8(a.data) : null), [a.data, type]);
  const [blobUrl, setBlobUrl] = useState<string | null>(null);

  useEffect(() => {
    if (!a.data || type.startsWith('text/')) return;
    const bin = atob(a.data);
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    const url = URL.createObjectURL(new Blob([bytes], { type }));
    setBlobUrl(url);
    return () => URL.revokeObjectURL(url);
  }, [a.data, type]);

  return (
    <section className="card">
      <div className="chart-head">
        <h2>{type === 'text/csv' ? 'ECG trace' : `Original ${type === 'application/pdf' ? 'PDF' : 'text'}`}</h2>
        <span className="muted small">{a.title}</span>
        {type === 'application/pdf' && blobUrl && (
          <button type="button" className="btn ghost small" onClick={() => goBack('#/timeline')}>✕ Close</button>
        )}
        {textBody != null && type === 'text/markdown' && (
          <a href="#" className="small" onClick={(e) => { e.preventDefault(); setRaw(!raw); }}>{raw ? 'Show formatted' : 'Show as written'}</a>
        )}
      </div>
      {textBody != null
        ? (type === 'text/csv' ? <EcgView csv={textBody} /> : type === 'text/markdown' && !raw ? <Markdown source={textBody} /> : <pre className="plain">{textBody}</pre>)
        : blobUrl
          ? (type === 'application/pdf'
              ? <iframe className="pdf" src={blobUrl} title={a.title ?? 'Document'} />
              : type.startsWith('image/') ? <img src={blobUrl} alt={a.title ?? ''} style={{ maxWidth: '100%' }} />
              : <a className="btn" href={blobUrl} download={a.title ?? 'document'}>Download file</a>)
          : <p className="muted">This attachment has no stored content.</p>}
    </section>
  );
}

/** An Apple Watch ECG export: a short header, then one voltage sample per line. */
function EcgView({ csv }: { csv: string }) {
  const { head, option, seconds } = useMemo(() => {
    const lines = csv.split(/\r?\n/);
    const head: Record<string, string> = {};
    let i = 0;
    for (; i < lines.length && i < 40; i++) {
      if (/^-?\d+([.,]\d+)?$/.test(lines[i].trim())) break;
      const k = lines[i].indexOf(',');
      if (k > 0) head[lines[i].slice(0, k)] = lines[i].slice(k + 1).replace(/^"|"$/g, '');
    }
    const rate = parseFloat(head['Sample Rate'] ?? '') || 512;
    const data: [number, number][] = [];
    for (let n = 0; i < lines.length; i++) {
      const v = parseFloat(lines[i].replace(',', '.'));
      if (Number.isFinite(v)) { data.push([n / rate, v / 1000]); n++; }
    }
    const seconds = data.length / rate;
    const option: EChartsOption = {
      animation: false,
      grid: { left: 48, right: 16, top: 16, bottom: 56 },
      tooltip: { trigger: 'axis', valueFormatter: (v: any) => `${Number(v).toFixed(2)} mV` },
      xAxis: { type: 'value', min: 0, max: Math.ceil(seconds), name: 'seconds', nameLocation: 'middle', nameGap: 22, minorTick: { show: true }, splitLine: { lineStyle: { color: '#fde2e2' } } },
      yAxis: { type: 'value', name: 'mV', scale: true, splitLine: { lineStyle: { color: '#fde2e2' } } },
      dataZoom: [{ type: 'inside', startValue: 0, endValue: 10 }, { type: 'slider', height: 18, bottom: 6, startValue: 0, endValue: 10 }],
      series: [{ type: 'line', data, showSymbol: false, sampling: 'lttb', lineStyle: { width: 1, color: '#b91c1c' } }],
    };
    return { head, option, seconds };
  }, [csv]);
  return (
    <>
      <table className="list facts">
        <tbody>
          <tr><td className="muted">Watch's classification</td><td><b>{head.Classification || 'None given'}</b></td></tr>
          {head.Symptoms && <tr><td className="muted">Symptoms noted</td><td>{head.Symptoms}</td></tr>}
          <tr><td className="muted">Recorded</td><td>{head['Recorded Date']} · {Math.round(seconds)} seconds · {head.Lead} · {head.Device}</td></tr>
        </tbody>
      </table>
      <EChart option={option} height={300} />
      <p className="muted small">The first 10 seconds are shown. Drag the bar under the chart to move along the recording or widen the view. The classification is the Watch's own and is not a diagnosis.</p>
    </>
  );
}
