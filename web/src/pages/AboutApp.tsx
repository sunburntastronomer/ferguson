import { SITE } from '../site';

const X = ({ href, children }: { href: string; children: React.ReactNode }) => <a href={href} target="_blank" rel="noreferrer">{children}</a>;

const SOFTWARE: [name: string, what: string, licence: string, url: string][] = [
  ['HAPI FHIR 9', 'The health record server that holds every record', 'Apache 2.0', 'https://hapifhir.io'],
  ['PostgreSQL 16', 'The database underneath the server', 'PostgreSQL Licence', 'https://www.postgresql.org'],
  ['Node.js 24', 'Runs the portal and the loading scripts', 'MIT', 'https://nodejs.org'],
  ['Fastify 5', 'The portal\'s web server, which guards every read and write', 'MIT', 'https://fastify.dev'],
  ['React 19', 'The screens', 'MIT', 'https://react.dev'],
  ['Apache ECharts 6', 'The charts and the heatmap', 'Apache 2.0', 'https://echarts.apache.org'],
  ['Anthropic SDK and Zod', 'Sends a shared document to Claude to be read, when an API key has been saved', 'MIT', 'https://github.com/anthropics/anthropic-sdk-typescript'],
  ['unpdf and PDF.js','Reads the text of a shared PDF to fill in its title, date, kind and provider', 'MIT and Apache 2.0', 'https://github.com/unjs/unpdf'],
  ['TypeScript 5', 'The language the screens are written in', 'Apache 2.0', 'https://www.typescriptlang.org'],
  ['Vite 7', 'Builds the screens', 'MIT', 'https://vite.dev'],
  ['Docker Engine', 'Runs the server, database and portal in containers', 'Apache 2.0 (Docker Desktop itself is not open source)', 'https://www.docker.com'],
  ['Alpine Linux', 'The small Linux inside the portal\'s container', 'Open source, mostly MIT and GPL', 'https://alpinelinux.org'],
  ['GnuPG', 'Encrypts the off-site backups', 'GPL 3', 'https://gnupg.org'],
  ['Tailscale and WireGuard', 'The private link between your phone and the computer Ferguson runs on, if you set one up', 'Client BSD 3-Clause, WireGuard GPL 2; the coordination service is not open source', 'https://tailscale.com'],
];

const STANDARDS: [name: string, what: string, url: string][] = [
  ['HL7 FHIR R4 and AU Core', 'The format every record is stored in, with the Australian profiles', 'https://hl7.org.au/fhir/core/'],
  ['LOINC', 'Codes that identify each pathology test. From Regenstrief Institute, free under the LOINC licence', 'https://loinc.org'],
  ['SNOMED CT-AU and the Australian Medicines Terminology', 'Codes for conditions and medicines. Published by the Australian Digital Health Agency; looked up through CSIRO\'s Ontoserver', 'https://www.healthterminologies.gov.au'],
  ['Pathology Tests Explained', 'The "More on ptex.au" links from each test. Descriptions here are our own; the links go to theirs', 'https://www.ptex.au'],
];


export function AboutApp() {
  return (
    <>
      <h1>About Ferguson</h1>
      <section className="card about-app">
        <p><b>Ferguson is your own health record, kept on your own computer.</b> It brings together decades of results, letters, medicines and device readings so you can see the whole picture, follow a result over years, notice patterns between treatments and how you feel, and walk into an appointment with the facts to hand.</p>
        <p className="muted small">It is a record and a set of charts, not medical advice. The evidence-based bands on some charts are drafts for discussion with your doctors.</p>
      </section>

      <section className="card">
        <h2>Why it is called Ferguson</h2>
        <p>The name honours <b>Dr Tom Ferguson</b> (1943 to 2006), an American physician who spent his career arguing that people can and should take an informed, active part in their own care.</p>
        <p>From 1975 he published <i>Medical Self-Care</i>, written for patients instead of doctors. As the internet arrived he studied how people used it to understand their own health, and he coined the word <b>e-patient</b> for people who are equipped, enabled, empowered and engaged in their health decisions.</p>
        <p>He was writing <i>e-Patients: How They Can Help Us Heal Healthcare</i> when he died in 2006. His colleagues finished it in 2007, and it became the founding text of participatory medicine: the idea that a patient holding their own information is a partner in their care and a resource for it.</p>
        <p>This app is that idea put to work for one person: your whole record in your own hands, so you can see it, question it and bring it to the conversation.</p>
        <p className="small"><X href="https://en.wikipedia.org/wiki/Thomas_William_Ferguson">More about Tom Ferguson</X> · <X href="https://jopm.jmir.org/2026/1/e97659">The e-Patients white paper</X></p>
      </section>

      <section className="card">
        <h2>Who made it</h2>
        {SITE.madeBy.map((p, i) => <p key={i}>{p}</p>)}
      </section>

      <section className="card">
        <h2>Where the data comes from</h2>
        <table className="list"><tbody>
          {SITE.sources.map(([n, w]) => <tr key={n}><td className="nowrap"><b>{n}</b></td><td>{w}</td></tr>)}
        </tbody></table>
      </section>

      <section className="card">
        <h2>Where it is kept</h2>
        <p>Everything lives on {SITE.hostName}. Nothing is held by a cloud health service. If you set up remote access, your phone reaches it over a private Tailscale link that only your own login can use. Backups can run every night, with an encrypted copy going to {SITE.offsiteName} so a lost or broken computer does not lose the record.</p>
        <p className="muted small">Only the names of tests, medicines and conditions are ever sent out, to public code look-up services, and never anything that identifies you.</p>
      </section>

      <section className="card">
        <h2>Software it is built on</h2>
        <p className="muted small">Nearly all of it is open source, made and given away by people we will never meet. Thank you to them.</p>
        <table className="list">
          <thead><tr><th>Software</th><th>What it does here</th><th>Licence</th></tr></thead>
          <tbody>
            {SOFTWARE.map(([n, w, l, u]) => <tr key={n}><td className="nowrap"><X href={u}>{n}</X></td><td>{w}</td><td className="small muted">{l}</td></tr>)}
          </tbody>
        </table>
        <p className="muted small">Also used: @fastify/static, @vitejs/plugin-react and the @types packages for FHIR and React (all MIT).</p>
      </section>

      <section className="card">
        <h2>Standards and reference sources</h2>
        <table className="list"><tbody>
          {STANDARDS.map(([n, w, u]) => <tr key={n}><td><X href={u}>{n}</X></td><td>{w}</td></tr>)}
        </tbody></table>
      </section>
    </>
  );
}
