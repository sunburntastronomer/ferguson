import { useMemo } from 'react';
import { useSticky } from '../nav';
import { fmtDate, fmtValue, latest, loadPanels, loadTests, refLabel, type Test } from '../data';
import { useLoad } from '../useLoad';
import { href } from '../router';
import { Sparkline } from '../Sparkline';

export function Results({ obs = false }: { obs?: boolean }) {
  const data = useLoad(async () => ({ tests: await loadTests(), panels: await loadPanels() }));
  const [q, setQ] = useSticky(obs ? 'obs:q' : 'results:q', '');
  const [picked, setPicked] = useSticky<string[]>(obs ? 'obs:picked' : 'results:picked', []);
  const [sort, setSort] = useSticky<'group' | 'recent'>('results:sort', 'group');

  const groups = useMemo(() => {
    if (!data.data) return [];
    const ql = q.trim().toLowerCase();
    const shown = data.data.tests.filter((t) => (t.panel === 'Vital signs') === obs).filter((t) => !ql || t.name.toLowerCase().includes(ql) || t.full?.toLowerCase().includes(ql) || t.loinc?.includes(ql));
    if (sort === 'recent') {
      // One list, newest result first; tests from the same day stay in their panels' order
      const rank = new Map(data.data.panels.panels.map((p, i) => [p.name, i]));
      const list = [...shown].sort((a, b) => latest(b).date.slice(0, 10).localeCompare(latest(a).date.slice(0, 10)) || (rank.get(a.panel) ?? 99) - (rank.get(b.panel) ?? 99) || a.name.localeCompare(b.name));
      return list.length ? [{ name: 'Most recent first', tests: list }] : [];
    }
    const order = [...data.data.panels.panels.map((p) => p.name), 'Other'];
    return order.map((name) => ({ name, tests: shown.filter((t) => t.panel === name) })).filter((g) => g.tests.length);
  }, [data.data, q, sort, obs]);

  const toggle = (k: string) => setPicked((p) => (p.includes(k) ? p.filter((x) => x !== k) : [...p, k]));

  return (
    <>
      <div className="toolbar">
        <h1>{obs ? 'Observations' : 'Pathology results'}</h1>
        <input type="search" placeholder={obs ? 'Find a measurement' : 'Find a test'} value={q} onChange={(e) => setQ(e.target.value)} />
        <div className="seg">
          <button className={sort === 'group' ? 'on' : ''} onClick={() => setSort('group')}>By group</button>
          <button className={sort === 'recent' ? 'on' : ''} onClick={() => setSort('recent')}>Most recent first</button>
        </div>
        <a className={`btn ${picked.length ? '' : 'disabled'}`} href={picked.length ? href('/trend', { k: picked }) : undefined}>
          Compare {picked.length || ''} selected
        </a>
        {!obs && <a className="btn ghost" href="#/labreports">Written pathology reports</a>}
        <button className="btn ghost" disabled title="Comes with editing, later in phase 1">Add result</button>
      </div>
      {obs && <p className="muted small">Measurements taken at appointments, such as blood pressure and weight. Readings from your watch, scales and CPAP are on <a href="#/activity">Activity, sleep and vitals</a>.</p>}
      {data.loading && <p className="muted">Loading results…</p>}
      {data.error && <p className="err">{data.error}</p>}
      {groups.map((g) => (
        <section className="card" key={g.name}>
          <h2>{g.name} <span className="muted small">{g.tests.length} tests</span></h2>
          <table className="list results">
            <thead>
              <tr><th></th><th>Test</th>{sort === 'recent' && <th>Group</th>}<th>Trend</th><th className="right">Latest</th><th>{obs ? 'Range' : 'Lab range'}</th><th>Date</th><th className="right">Results</th></tr>
            </thead>
            <tbody>
              {g.tests.map((t) => <Row key={t.key} t={t} group={sort === 'recent'} checked={picked.includes(t.key)} onToggle={() => toggle(t.key)} />)}
            </tbody>
          </table>
        </section>
      ))}
    </>
  );
}

function Row({ t, checked, onToggle, group }: { t: Test; checked: boolean; onToggle: () => void; group?: boolean }) {
  const p = latest(t);
  const multi = t.points.some((x) => x.series);
  const lastDate = p.date;
  const lastSet = multi ? t.points.filter((x) => x.date === lastDate) : [p];
  return (
    <tr>
      <td><input type="checkbox" checked={checked} onChange={onToggle} aria-label={`Select ${t.name}`} /></td>
      <td><a href={href('/trend', { k: t.key })}>{t.name}</a>{!t.loinc && <span className="tag" title="No LOINC code: goes on the Data to check list">no LOINC</span>}</td>
      {group && <td className="small muted">{t.panel}</td>}
      <td><Sparkline points={t.points} /></td>
      <td className={`right ${lastSet.map(fmtValue).join('').length < 18 ? 'nowrap' : 'small'}`}>
        {lastSet.map((x, i) => (
          <span key={i}>{i ? ' / ' : ''}<b className={x.flag ? 'bad' : ''}>{fmtValue(x)}</b></span>
        ))} <span className="muted">{p.unit}</span>
      </td>
      <td className="muted">{multi ? '' : refLabel(p)}</td>
      <td className="nowrap">{fmtDate(p.date)}</td>
      <td className="right muted">{new Set(t.points.map((x) => x.id)).size}</td>
    </tr>
  );
}
