import { useEffect, useState } from 'react';
import { useRoute } from './router';
import { Home } from './pages/Home';
import { Results } from './pages/Results';
import { Trend } from './pages/Trend';
import { Medications } from './pages/Medications';
import { Timeline } from './pages/Timeline';
import { Conditions } from './pages/Conditions';
import { Heatmap } from './pages/Heatmap';
import { DocumentView } from './pages/Document';
import { Search } from './pages/Search';
import { Edit } from './pages/Edit';
import { Quality } from './pages/Quality';
import { Settings } from './pages/Settings';
import { People } from './pages/People';
import { Activity } from './pages/Activity';
import { CarePlan } from './pages/CarePlan';
import { ImportReview } from './pages/ImportReview';
import { FhirImport } from './pages/FhirImport';
import { BackBar } from './nav';
import { AboutApp } from './pages/AboutApp';
import { Reports } from './pages/Reports';
import { Gene, Genomics } from './pages/Genomics';
import { Devices } from './pages/Devices';
import { FileView } from './pages/FileView';
import { Summary } from './pages/Summary';
import { Allergies } from './pages/Allergies';
import { Codes } from './pages/Codes';

const NAV: { path: string; label: string; ready: boolean }[] = [
  { path: '/', label: 'Home', ready: true },
  { path: '/summary', label: 'Patient summary', ready: true },
  { path: '/results', label: 'Pathology results', ready: true },
  { path: '/genomics', label: 'Genomic tests', ready: true },
  { path: '/reports', label: 'Diagnostic imaging', ready: true },
  { path: '/observations', label: 'Observations', ready: true },
  { path: '/activity', label: 'Activity, sleep and vitals', ready: true },
  { path: '/devices', label: 'Medical devices', ready: true },
  { path: '/care', label: 'Care plan', ready: true },
  { path: '/medications', label: 'Medications', ready: true },
  { path: '/allergies', label: 'Allergies and intolerances', ready: true },
  { path: '/timeline', label: 'Timeline of visits', ready: true },
  { path: '/heatmap', label: 'Illness heatmap', ready: true },
  { path: '/conditions', label: 'Conditions and history', ready: true },
  { path: '/people', label: 'Doctors and clinics', ready: true },
  { path: '/import', label: 'Documents to file', ready: true },
  { path: '/fhir-import', label: 'Import FHIR files', ready: true },
  { path: '/quality', label: 'Data to check', ready: true },
  { path: '/codes', label: 'Look up a code', ready: true },
  { path: '/settings', label: 'Settings', ready: true },
  { path: '/about', label: 'About Ferguson', ready: true },
];

interface Health { portal: string; version?: string; fhir: string; fhirVersion?: string; ms?: number; writes?: boolean; error?: string }

function useHealth() {
  const [h, setH] = useState<Health | null>(null);
  useEffect(() => {
    const check = () => fetch('/api/health').then((r) => r.json()).then(setH)
      .catch(() => setH({ portal: 'not answering', fhir: 'unknown' }));
    check();
    const t = setInterval(check, 60000);
    return () => clearInterval(t);
  }, []);
  return h;
}

export function App() {
  const { path, params } = useRoute();
  const health = useHealth();
  const down = health && (health.portal !== 'ok' || health.fhir !== 'ok');
  const [menuOpen, setMenuOpen] = useState(false);
  useEffect(() => setMenuOpen(false), [path]);
  const isActive = (p: string) => path === p || (p === '/results' && path === '/trend') || (p === '/timeline' && path === '/doc') || (p === '/genomics' && path === '/gene');
  const current = NAV.find((n) => isActive(n.path))?.label ?? (path === '/search' ? 'Search' : path === '/edit' || path === '/new' ? 'Edit' : 'Menu');

  let page;
  if (path === '/') page = <Home />;
  else if (path === '/results') page = <Results key="path" />;
  else if (path === '/trend') page = <Trend keys={params.getAll('k')} />;
  else if (path === '/activity') page = <Activity at={params.get('at') ?? undefined} />;
  else if (path === '/medications') page = <Medications />;
  else if (path === '/allergies') page = <Allergies />;
  else if (path === '/care') page = <CarePlan />;
  else if (path === '/summary') page = <Summary />;
  else if (path === '/import') page = <ImportReview />;
  else if (path === '/fhir-import') page = <FhirImport />;
  else if (path === '/timeline') page = <Timeline key={params.get('q') ?? ''} initialQ={params.get('q') ?? ''} />;
  else if (path === '/heatmap') page = <Heatmap />;
  else if (path === '/devices') page = <Devices at={params.get('at') ?? undefined} />;
  else if (path === '/doc') page = <DocumentView type={params.get('t') ?? ''} id={params.get('id') ?? ''} />;
  else if (path === '/search') page = <Search q={params.get('q') ?? ''} />;
  else if (path === '/conditions') page = <Conditions />;
  else if (path === '/quality') page = <Quality />;
  else if (path === '/settings') page = <Settings />;
  else if (path === '/codes') page = <Codes kind={params.get('kind') ?? undefined} q={params.get('q') ?? undefined} code={params.get('code') ?? undefined} />;
  else if (path === '/about') page = <AboutApp />;
  else if (path === '/observations') page = <Results key="obs" obs />;
  else if (path === '/file') page = <FileView id={params.get('id') ?? undefined} src={params.get('src') ?? undefined} title={params.get('title') ?? undefined} />;
  else if (path === '/genomics') page = <Genomics />;
  else if (path === '/gene') page = <Gene id={params.get('id') ?? ''} />;
  else if (path === '/reports') page = <Reports key="img" />;
  else if (path === '/labreports') page = <Reports key="lab" lab />;
  else if (path === '/people') page = <People key={params.get('q') ?? ''} initialQ={params.get('q') ?? ''} />;
  else if (path === '/edit') page = <Edit key={`${params.get('t')}/${params.get('id')}`} type={params.get('t') ?? ''} id={params.get('id') ?? ''} />;
  else if (path === '/new') page = <Edit key={`new/${params.get('t')}/${params.get('like')}`} type={params.get('t') ?? ''} like={params.get('like') ?? undefined} />;
  else {
    const item = NAV.find((n) => n.path === path);
    page = (
      <div className="card">
        <h1>{item?.label ?? 'Not found'}</h1>
        <p className="muted">{path === '/import' ? 'Documents to file comes with phase 3, when Claude can read new documents into the record for you to check.' : 'There is nothing at this address.'}</p>
      </div>
    );
  }

  return (
    <div className="shell">
      <nav className="side">
        <div className="brand"><img src="/icon.svg" alt="" width={28} height={28} /> Ferguson</div>
        <form className="side-search" onSubmit={(e) => {
          e.preventDefault();
          const v = String(new FormData(e.currentTarget).get('q') ?? '').trim();
          if (v) location.hash = `#/search?q=${encodeURIComponent(v)}`;
        }}>
          <input type="search" name="q" placeholder="Search everything" aria-label="Search the whole record"
            key={path === '/search' ? params.get('q') ?? '' : 'idle'} defaultValue={path === '/search' ? params.get('q') ?? '' : ''} />
        </form>
        <button type="button" className="menu-btn" aria-expanded={menuOpen} aria-controls="nav-links" onClick={() => setMenuOpen(!menuOpen)}>
          <span>{current}</span><span aria-hidden="true">{menuOpen ? '▴' : '▾'}</span>
        </button>
        <div id="nav-links" className={`nav-links ${menuOpen ? 'open' : ''}`} onClick={() => setMenuOpen(false)}>
        {NAV.map((n) => (
          <a key={n.path} href={`#${n.path}`}
            className={`${path === n.path || (n.path === '/results' && path === '/trend') || (n.path === '/timeline' && path === '/doc') || (n.path === '/genomics' && path === '/gene') ? 'active' : ''} ${n.ready ? '' : 'soon'}`}>
            {n.label}
          </a>
        ))}
        <div className="side-foot">
          {health ? (
            <span title={health.error ?? ''}>
              <span className={`dot ${down ? 'bad' : 'good'}`} /> Server {down ? 'not answering' : `ok · ${health.ms} ms`}
              <br />{health.writes ? 'Saving on' : 'Read-only'}
            </span>
          ) : 'Checking server…'}
        </div>
        </div>
      </nav>
      <main>
        {down && (
          <div className="banner">
            The FHIR server isn't answering ({health?.fhir}). Check Docker Desktop is running, then run
            <code> scripts\restart-portal.ps1</code>.
          </div>
        )}
        <BackBar key={location.hash} path={path} />
        {page}
      </main>
    </div>
  );
}
