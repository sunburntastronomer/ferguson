import { useEffect, useState } from 'react';
import { ALL_KINDS, CodeFinder, type Kind } from '../Terminology';
import { href } from '../router';

/** Look up a code: search SNOMED CT-AU, AMT and LOINC by name or code. The search is kept in the address, so Back returns to it. */
export function Codes({ kind, q, code }: { kind?: string; q?: string; code?: string }) {
  const [server, setServer] = useState<string | null>(null);
  useEffect(() => { fetch('/api/terminology').then((r) => r.json()).then((x) => setServer(x.server), () => {}); }, []);
  const state = { kind: (ALL_KINDS.includes(kind as Kind) ? kind : 'condition') as Kind, q: q ?? '', code: code ?? '' };
  const remember = (change: Partial<typeof state>) => {
    Object.assign(state, change);
    const p: Record<string, string> = { kind: state.kind };
    if (state.q.trim()) p.q = state.q.trim();
    if (state.code) p.code = state.code;
    history.replaceState(history.state, '', href('/codes', p));
  };
  return (
    <>
      <div className="toolbar"><h1>Look up a code</h1></div>
      <section className="card">
        <p className="muted small" style={{ marginTop: 0 }}>
          Find the SNOMED CT-AU, Australian Medicines Terminology (AMT) or LOINC code for a condition, medicine, allergy or test.
          Type a name or paste a code, then choose a result to see what it means and where it sits.
          On edit pages, the <b>Look up a code</b> button beside a code box does the same and fills the box in.
        </p>
        <CodeFinder kind={state.kind} q={state.q} code={state.code || undefined} autoFocus
          onKind={(k) => remember({ kind: k, code: '' })} onQuery={(v) => remember({ q: v })} onCode={(c) => remember({ code: c ?? '' })} />
      </section>
      <p className="muted small">
        Only the words you type are sent, to {server ? <code>{server.replace(/^https?:\/\//, '')}</code> : 'the terminology server'}; nothing about you is.
        SNOMED CT-AU and AMT are published by the Australian Digital Health Agency; LOINC by Regenstrief Institute.
      </p>
    </>
  );
}
