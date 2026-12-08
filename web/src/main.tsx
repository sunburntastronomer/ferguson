import { createRoot } from 'react-dom/client';
import { App } from './App';
import './styles.css';
import { startNav } from './nav';
import { loadSite } from './site';

startNav();

void loadSite().then(() => createRoot(document.getElementById('root')!).render(<App />));

if ('serviceWorker' in navigator && location.hostname !== '') {
  navigator.serviceWorker.register('/sw.js').catch(() => { /* app still works without it */ });
}
