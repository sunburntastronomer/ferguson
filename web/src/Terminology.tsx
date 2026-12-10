import { useEffect, useRef, useState } from 'react';

// Finding SNOMED CT-AU, AMT and LOINC codes. Used on its own page (Look up a code) and inside edit pages,
// where picking a code fills in the code box. Only the words typed are sent to the terminology server.

export const SCT = 'http://snomed.info/sct';
export const LOINC = 'http://loinc.org';

export type Kind = 'condition' | 'procedure' | 'substance' | 'medicine' | 'snomed' | 'loinc-lab' | 'loinc';
export const KIND_LABEL: Record<Kind, string> = {
  condition: 'Conditions', procedure: 'Procedures', substance: 'Allergy causes', medicine: 'Medicines (AMT)',
  snomed: 'All SNOMED CT-AU', 'loinc-lab': 'Lab tests (LOINC)', loinc: 'All LOINC',
};
const KIND_HELP: Record<Kind, string> = {
  condition: 'Diagnoses, symptoms and findings, from SNOMED CT-AU',
  procedure: 'Operations, scans and other procedures, from SNOMED CT-AU',
  substance: 'Substances and other causes of allergies and intolerances, from the Australian value set used by AU Core',
  medicine: 'Australian medicines by ingredient, strength, form and brand, from the Australian Medicines Terminology',
  snomed: 'Everything in SNOMED CT-AU, including AMT',
  'loinc-lab': 'Laboratory tests, from LOINC',
  loinc: 'Everything in LOINC: lab tests, clinical measurements, surveys and documents',
};
export const ALL_KINDS = Object.keys(KIND_LABEL) as Kind[];
export const systemOf = (k: Kind) => (k.startsWith('loinc') ? LOINC : SCT);
export const systemName = (s: string) => (s === LOINC ? 'LOINC' : 'SNOMED CT-AU');

export interface Hit { code: string; display: string; inactive?: boolean }
export interface Picked { system: string; code: string; display: string }
interface Results { total: number; items: Hit[]; version?: string }
interface Detail {
  system: string; code: string; display: string; version?: string; inactive: boolean;
  synonyms: { text: string; use: string }[]; properties: Record<string, string>;
  parents?: Hit[]; children?: Hit[];
}

async function getJson<T>(url: string): Promise<T> {
  const r = await fetch(url);
  const body = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(body.error ?? `HTTP ${r.status}`);
  return body as T;
}
export const searchCodes = (kind: Kind, q: string, count = 25) =>
  getJson<Results>(`/api/terminology/search?${new URLSearchParams({ kind, q, count: String(count) })}`);
export const lookupCode = (system: string, code: string) =>
  getJson<Detail>(`/api/terminology/lookup?${new URLSearchParams({ system: system === LOINC ? 'loinc' : 'snomed', code })}`);

const LOINC_LABEL: Record<string, string> = {
  LONG_COMMON_NAME: 'Full name', SHORTNAME: 'Short name', COMPONENT: 'What is measured', PROPERTY: 'Kind of quantity',
  TIME_ASPCT: 'Timing', SYSTEM: 'Specimen or body system', SCALE_TYP: 'Scale', METHOD_TYP: 'Method', CLASS: 'Class',
  STATUS: 'Status', EXAMPLE_UCUM_UNITS: 'Usual units', EXAMPLE_UNITS: 'Example units', ORDER_OBS: 'Order or result',
};

/** Code, name and whether it is still current, with everything above and below it for SNOMED CT. */
export function CodeDetail({ system, code, onPick, onOpen }: { system: string; code: string; onPick?: (p: Picked) => void; onOpen: (code: string) => void }) {
  const [d, setD] = useState<Detail | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  // On a phone the detail sits above the list, so bring it into view
  useEffect(() => { if (d && window.innerWidth <= 760) box.current?.scrollIntoView({ block: 'nearest', behavior: 'smooth' }); }, [d]);
  useEffect(() => {
    let live = true;
    setD(null); setErr(null); setCopied(false);
    lookupCode(system, code).then((x) => live && setD(x), (e) => live && setErr(String(e.message ?? e)));
    return () => { live = false; };
  }, [system, code]);
  if (err) return <div className="tx-detail"><p className="err">{err}</p></div>;
  if (!d) return <div className="tx-detail"><p className="muted">Looking up {code}…</p></div>;
  const list = (title: string, items?: Hit[]) => items && items.length > 0 && (
    <div className="tx-near"><div className="muted small">{title}</div>
      {items.map((h) => <button key={h.code} type="button" className="linkish" onClick={() => onOpen(h.code)}>{h.display} <span className="muted">{h.code}</span></button>)}
    </div>
  );
  const copy = () => { void navigator.clipboard?.writeText(d.code).then(() => setCopied(true), () => {}); };
  return (
    <div className="tx-detail" ref={box}>
      <h3>{d.display}{d.inactive && <span className="tag">no longer in use</span>}</h3>
      <p className="small"><b className="mono">{d.code}</b> <span className="muted">· {systemName(d.system)}{d.version ? `, ${d.version.replace(/^.*\/version\//, 'release ')}` : ''}</span></p>
      {d.inactive && <p className="small warn">This code has been retired. Choose a current one if you can.</p>}
      <div className="actions">
        {onPick && !d.inactive && <button type="button" className="btn small" onClick={() => onPick({ system: d.system, code: d.code, display: d.display })}>Use this code</button>}
        <button type="button" className="btn ghost small" onClick={copy}>{copied ? 'Copied' : 'Copy the code'}</button>
      </div>
      {Object.keys(d.properties).length > 0 && (
        <table className="list facts small"><tbody>
          {Object.entries(d.properties).filter(([k]) => LOINC_LABEL[k]).map(([k, v]) => <tr key={k}><td className="muted">{LOINC_LABEL[k]}</td><td>{String(v)}</td></tr>)}
        </tbody></table>
      )}
      {d.synonyms.length > 0 && (
        <div className="small"><span className="muted">Other names: </span>{d.synonyms.map((s) => s.text).join(' · ')}</div>
      )}
      {list('Is a kind of', d.parents)}
      {list(`More specific${(d.children?.length ?? 0) >= 30 ? ' (first 30)' : ''}`, d.children)}
    </div>
  );
}

/** Search box and results. `kinds` limits what can be searched; picking calls onPick (edit pages) or just shows the detail. */
export function CodeFinder({ kinds = ALL_KINDS, kind: startKind, q: startQ = '', code: startCode, onPick, onKind, onQuery, onCode, autoFocus }: {
  kinds?: Kind[]; kind?: Kind; q?: string; code?: string; onPick?: (p: Picked) => void;
  onKind?: (k: Kind) => void; onQuery?: (q: string) => void; onCode?: (c: string | null) => void; autoFocus?: boolean;
}) {
  const [kind, setKind] = useState<Kind>(startKind && kinds.includes(startKind) ? startKind : kinds[0]);
  const [q, setQ] = useState(startQ);
  const [res, setRes] = useState<Results | null>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [open, setOpen] = useState<string | null>(startCode ?? null);
  const seq = useRef(0);

  useEffect(() => {
    const words = q.trim();
    if (words.length < 2) { setRes(null); setErr(null); return; }
    const n = ++seq.current;
    const t = setTimeout(() => {
      setBusy(true);
      searchCodes(kind, words).then(
        (r) => { if (n === seq.current) { setRes(r); setErr(null); } },
        (e) => { if (n === seq.current) { setRes(null); setErr(String(e.message ?? e)); } },
      ).finally(() => { if (n === seq.current) setBusy(false); });
    }, 300);
    return () => clearTimeout(t);
  }, [q, kind]);

  const show = (c: string | null) => { setOpen(c); onCode?.(c); };
  const system = systemOf(kind);
  return (
    <div className="tx">
      {kinds.length > 1 && (
        <div className="chips" role="group" aria-label="What to search">
          {kinds.map((k) => <button key={k} type="button" className={`chip ${k === kind ? 'on' : ''}`} onClick={() => { setKind(k); onKind?.(k); show(null); }}>{KIND_LABEL[k]}</button>)}
        </div>
      )}
      <input type="search" className="tx-q" value={q} autoFocus={autoFocus} aria-label={`Search ${KIND_LABEL[kind]}`}
        placeholder={system === LOINC ? 'Such as ferritin, or a code such as 2276-4' : kind === 'medicine' ? 'Such as telmisartan 40 mg' : 'Such as asthma, or a code'}
        onChange={(e) => { setQ(e.target.value); onQuery?.(e.target.value); }}
        onKeyDown={(e) => { if (e.key === 'Enter') e.preventDefault(); }} />
      <div className="muted small">{KIND_HELP[kind]}.{busy ? ' Searching…' : res ? ` ${res.total > res.items.length ? `First ${res.items.length} of ${res.total}` : `${res.total} found`}.` : ''}</div>
      {err && <p className="err small">{err}</p>}
      <div className={`tx-body ${open ? 'with-detail' : ''}`}>
        {res && res.items.length > 0 && (
          <table className="list tx-list"><tbody>
            {res.items.map((h) => (
              <tr key={h.code} className={open === h.code ? 'on' : ''} onClick={() => show(h.code)}>
                <td><button type="button" className="linkish" onClick={(e) => { e.stopPropagation(); show(h.code); }}>{h.display}</button>{h.inactive && <span className="tag">retired</span>}</td>
                <td className="mono small nowrap right">{h.code}</td>
              </tr>
            ))}
          </tbody></table>
        )}
        {res && res.items.length === 0 && <p className="muted small">Nothing found. Try fewer or different words{system === LOINC ? ', or All LOINC' : kind !== 'snomed' ? ', or All SNOMED CT-AU' : ''}.</p>}
        {open && <CodeDetail system={system} code={open} onPick={onPick} onOpen={show} />}
      </div>
    </div>
  );
}
