import { useEffect, useRef } from 'react';
import * as echarts from 'echarts';

export function EChart({ option, height = 360, onClick }: {
  option: echarts.EChartsOption; height?: number | string; onClick?: (p: echarts.ECElementEvent) => void;
}) {
  const el = useRef<HTMLDivElement>(null);
  const chart = useRef<echarts.ECharts | null>(null);

  useEffect(() => {
    chart.current = echarts.init(el.current!, undefined, { renderer: 'canvas' });
    const ro = new ResizeObserver(() => chart.current?.resize());
    ro.observe(el.current!);
    return () => { ro.disconnect(); chart.current?.dispose(); };
  }, []);

  useEffect(() => { chart.current?.setOption(option, true); }, [option]);

  useEffect(() => {
    if (!onClick || !chart.current) return;
    chart.current.on('click', onClick);
    return () => { chart.current?.off('click', onClick); };
  }, [onClick]);

  return <div ref={el} style={{ width: '100%', height }} />;
}
