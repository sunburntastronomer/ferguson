import { useEffect, useState } from 'react';

// Remembers where you were: each step in the browser's history gets a number, its scroll position is kept,
// and the list you opened a detail page from is kept so Back, Previous and Next can work from it.
const DETAIL = ['/trend', '/doc', '/edit', '/file', '/gene'];
const LABEL: Record<string, string> = {
  '/': 'Home', '/summary': 'Patient summary', '/results': 'Pathology results', '/reports': 'Diagnostic imaging', '/observations': 'Observations', '/labreports': 'Written pathology reports', '/activity': 'Activity, sleep and vitals', '/care': 'Care plan', '/medications': 'Medications', '/allergies': 'Allergies and intolerances',
  '/timeline': 'Timeline of visits', '/heatmap': 'Illness heatmap', '/conditions': 'Conditions and history', '/people': 'Doctors and clinics',
  '/devices': 'Medical devices', '/import': 'Documents to file', '/fhir-import': 'Import FHIR files', '/quality': 'Data to check', '/codes': 'Look up a code', '/search': 'Search', '/settings': 'Settings', '/about': 'About Ferguson', '/trend': 'the chart',
};
const pathOf = (hash: string) => (hash.replace(/^#/, '') || '/').split('?')[0];
const norm = (hash: string) => { try { return decodeURIComponent(hash.replace(/^#/, '') || '/').replace(/\+/g, ' '); } catch { return hash; } };
const ss = {
  get<T>(k: string, d: T): T { try { const v = sessionStorage.getItem(k); return v == null ? d : JSON.parse(v) as T; } catch { return d; } },
  set(k: string, v: unknown) { try { sessionStorage.setItem(k, JSON.stringify(v)); } catch { /* storage full or off */ } },
};

let current = 0;
function stamp(): { idx: number; fresh: boolean } {
  const idx = (history.state as { idx?: number } | null)?.idx;
  if (typeof idx === 'number') return { idx, fresh: false };
  const next = ss.get('nav:top', -1) + 1;
  ss.set('nav:top', next);
  history.replaceState({ idx: next }, '');
  return { idx: next, fresh: true };
}
let stopRestore = () => {};
function restore(y: number) {
  stopRestore();
  const t0 = Date.now();
  const give = () => { clearInterval(timer); for (const e of ['wheel', 'touchstart', 'keydown']) window.removeEventListener(e, give); };
  // The page fills in as its data arrives, so keep trying until it is tall enough or the person takes over
  const timer = setInterval(() => {
    window.scrollTo(0, y);
    if (Math.abs(window.scrollY - y) < 3 || Date.now() - t0 > 5000) give();
  }, 80);
  for (const e of ['wheel', 'touchstart', 'keydown']) window.addEventListener(e, give, { passive: true });
  stopRestore = give;
}

/** Call once at start-up. */
export function startNav() {
  if ('scrollRestoration' in history) history.scrollRestoration = 'manual';
  current = stamp().idx;
  let t: number | undefined;
  window.addEventListener('scroll', () => {
    const idx = current;
    clearTimeout(t);
    t = window.setTimeout(() => { if (idx === current) ss.set(`nav:y:${idx}`, window.scrollY); }, 120);
  }, { passive: true });
  // Also note the position at the moment of leaving, in case the last scroll was not caught
  const noteNow = () => ss.set(`nav:y:${current}`, window.scrollY);
  document.addEventListener('click', noteNow, true);
  window.addEventListener('pagehide', noteNow);
  // Opening a detail page from a list: remember the list's links of that kind, in the order shown
  document.addEventListener('click', (e) => {
    const a = (e.target as Element | null)?.closest?.('main a[href^="#/"]');
    if (!a) return;
    const to = pathOf(a.getAttribute('href')!);
    if (!DETAIL.includes(to) || DETAIL.includes(pathOf(location.hash))) return;
    const items = [...new Set([...document.querySelectorAll('main a[href^="#/"]')].map((x) => x.getAttribute('href')!).filter((h) => pathOf(h) === to))];
    ss.set('nav:seq', { from: location.hash || '#/', items });
  }, true);
}
/** Called by the router on every change of page. */
export function onRoute() {
  const { idx, fresh } = stamp();
  current = idx;
  if (fresh) { stopRestore(); window.scrollTo(0, 0); } else restore(ss.get(`nav:y:${idx}`, 0));
}

/** Like useState, but the value survives going to another page and coming back (until the tab is closed). */
export function useSticky<T>(key: string, initial: T): [T, (v: T | ((p: T) => T)) => void] {
  const [v, setV] = useState<T>(() => ss.get(`sticky:${key}`, initial));
  useEffect(() => { ss.set(`sticky:${key}`, v); }, [key, v]);
  return [v, setV];
}

/** Leave this page for the one you came from, or for `fallback` when it was opened directly (a link, a bookmark). */
export function goBack(fallback: string) {
  const idx = (history.state as { idx?: number } | null)?.idx ?? 0;
  if (idx > 0) history.back(); else location.hash = fallback;
}

/** Back to where you were, and Previous / Next through the list you came from. Shown above detail pages. */
export function BackBar({ path }: { path: string }) {
  if (!DETAIL.includes(path) && path !== '/new') return null;
  const seq = ss.get<{ from: string; items: string[] } | null>('nav:seq', null);
  const here = norm(location.hash);
  const i = seq ? seq.items.findIndex((h) => norm(h) === here) : -1;
  const fallback = path === '/trend' ? '#/results' : path === '/doc' ? '#/timeline' : '#/';
  const from = i >= 0 ? LABEL[pathOf(seq!.from)] : undefined;
  const go = (h: string) => location.replace(h); // replaces this step, so Back still returns to the list
  return (
    <div className="backbar">
      <button type="button" className="btn ghost small" onClick={() => goBack(fallback)}>‹ Back{from ? ` to ${from}` : ''}</button>
      {i >= 0 && seq!.items.length > 1 && (
        <span className="backbar-step">
          <button type="button" className="btn ghost small" disabled={i === 0} onClick={() => go(seq!.items[i - 1])}>‹ Previous</button>
          <span className="muted small">{i + 1} of {seq!.items.length}</span>
          <button type="button" className="btn ghost small" disabled={i === seq!.items.length - 1} onClick={() => go(seq!.items[i + 1])}>Next ›</button>
        </span>
      )}
    </div>
  );
}
