import { useEffect, useState } from 'react';
import { onRoute } from './nav';

/** Hash routes: #/results, #/trend?k=loinc:2276-4 */
export function useRoute(): { path: string; params: URLSearchParams } {
  const parse = () => {
    const h = location.hash.replace(/^#/, '') || '/';
    const [path, q] = h.split('?');
    return { path, params: new URLSearchParams(q ?? '') };
  };
  const [route, setRoute] = useState(parse);
  useEffect(() => {
    const on = () => { setRoute(parse()); onRoute(); };
    window.addEventListener('hashchange', on);
    return () => window.removeEventListener('hashchange', on);
  }, []);
  return route;
}

export function href(path: string, params?: Record<string, string | string[]>): string {
  const q = new URLSearchParams();
  for (const [k, v] of Object.entries(params ?? {})) {
    for (const x of Array.isArray(v) ? v : [v]) q.append(k, x);
  }
  const s = q.toString();
  return `#${path}${s ? `?${s}` : ''}`;
}
