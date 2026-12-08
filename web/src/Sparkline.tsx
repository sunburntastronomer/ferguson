import type { Point } from './data';

/** Tiny SVG trend line; red dots for results outside the lab range. */
export function Sparkline({ points, width = 120, height = 28 }: { points: Point[]; width?: number; height?: number }) {
  const pts = points.filter((p) => p.value != null && !p.series);
  if (pts.length < 2) return <svg width={width} height={height} aria-hidden />;
  const ts = pts.map((p) => Date.parse(p.date));
  const vs = pts.map((p) => p.value!);
  const t0 = Math.min(...ts), t1 = Math.max(...ts);
  const v0 = Math.min(...vs), v1 = Math.max(...vs);
  const x = (t: number) => 3 + ((t - t0) / (t1 - t0 || 1)) * (width - 6);
  const y = (v: number) => height - 3 - ((v - v0) / (v1 - v0 || 1)) * (height - 6);
  const d = pts.map((p, i) => `${i ? 'L' : 'M'}${x(ts[i]).toFixed(1)},${y(vs[i]).toFixed(1)}`).join('');
  return (
    <svg width={width} height={height} aria-hidden>
      <path d={d} fill="none" stroke="var(--accent)" strokeWidth={1.5} />
      {pts.map((p, i) => p.flag ? <circle key={i} cx={x(ts[i])} cy={y(vs[i])} r={2.5} fill="var(--bad)" /> : null)}
    </svg>
  );
}
