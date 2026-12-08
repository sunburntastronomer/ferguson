/** Words and lists that differ from one installation to the next. Defaults here; your own go in config/site.json. */
export interface Site {
  hostName: string;        // what you call the computer Ferguson runs on, such as "the family server"
  offsiteName: string;     // where the encrypted backup copy goes, such as "the NAS"
  backupNote: string;      // one line on when backups run and how long they are kept
  cpapDevice: string;      // such as "ResMed AirSense 11"
  oximeterDevice: string;  // such as "Wellue O2 Ring"
  madeBy: string[];        // paragraphs for "Who made it" on the About page
  sources: [string, string][]; // "Where the data comes from" on the About page
}
export const SITE: Site = {
  hostName: 'this computer',
  offsiteName: 'your off-site folder',
  backupNote: 'Backups run when the backup script is scheduled; see the deployment guide.',
  cpapDevice: 'your CPAP machine',
  oximeterDevice: 'your oximeter',
  madeBy: ["Ferguson is an open-source project. It was conceived by David O'Driscoll, a patient who wanted his whole record in his own hands, and written with Claude, the AI assistant made by Anthropic."],
  sources: [
    ['Documents you share', 'PDFs and photos sent from the phone or added on Documents to file. Each waits for you to check it before it joins the record.'],
    ['What you enter', 'Anything you add or correct on these screens. Every change is kept with its date and reason, and earlier versions are never thrown away.'],
    ['Devices', 'Daily summaries from Apple Health and nightly CPAP and oximetry data from SleepHQ, when you load them.'],
  ],
};
export async function loadSite(): Promise<void> {
  try { const r = await fetch('/api/config/site'); if (r.ok) Object.assign(SITE, await r.json()); } catch { /* defaults stand */ }
}
/** The browser's own offset from UTC, as +10:00, for dates entered without a time. */
export function localOffset(d = new Date()): string {
  const m = -d.getTimezoneOffset(), a = Math.abs(m);
  return `${m < 0 ? '-' : '+'}${String(Math.floor(a / 60)).padStart(2, '0')}:${String(a % 60).padStart(2, '0')}`;
}
