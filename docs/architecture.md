# Architecture and deployment

## The parts

The two diagrams below are component diagrams in the UML style, written in Mermaid so GitHub draws them and anyone can edit them as text. Stereotypes in «guillemets» say what each box is, solid arrows are calls that always happen, and dotted arrows are optional or planned.

**Deployment: what runs where**

```mermaid
flowchart LR
  person(["Person<br/>browser or phone"])
  share(["Phone share sheet"])
  claude(["Claude connector<br/><i>planned</i>"])

  subgraph host["«node» Host computer, running Docker. Only the portal is published, on 127.0.0.1"]
    direction LR
    ts["«component»<br/><b>Tailscale Serve</b><br/><i>optional remote access</i>"]
    importers["«component»<br/><b>Importers</b><br/>Apple Health, SleepHQ"]
    portal["«component»<br/><b>Portal</b> :8090<br/>web app and guard service"]
    fhir["«component»<br/><b>HAPI FHIR server</b><br/>not published<br/>R4, AU Base, AU Core<br/>master copy of the record"]
    db[("«database»<br/><b>PostgreSQL 16</b>")]
    backup["«component»<br/><b>Backup scripts</b><br/>pg_dump, GnuPG"]
    folders[/"«artifact»<br/><b>Host folders</b><br/>config, data, secrets"/]
    backups[/"«artifact»<br/><b>backups</b><br/>14 nightly dumps"/]
  end

  anthropic(["«external»<br/>Anthropic API"])
  tx(["«external»<br/>Terminology server<br/>CSIRO Ontoserver"])
  offsite(["«external»<br/>Off-site folder"])

  person -- "HTTP on the host" --> portal
  person -. "HTTPS over the tailnet" .-> ts
  ts -- "adds Tailscale-User-Login" --> portal
  share -- "POST /api/inbox" --> portal
  claude -. "/api/fhir, no delete" .-> portal
  importers -- "/api/fhir" --> portal
  portal -- "FHIR REST, allow-listed" --> fhir
  fhir -- "JDBC" --> db
  portal --- folders
  portal -. "one shared document,<br/>only with an API key" .-> anthropic
  portal -. "words typed in<br/>Look up a code" .-> tx
  backup -- "pg_dump" --> db
  backup --> backups
  portal -- "reads backup log" --> backups
  backup -. "encrypted copy" .-> offsite
```

**Inside the portal**

```mermaid
flowchart LR
  web["«component»<br/><b>Web app</b><br/>React, TypeScript, ECharts<br/>runs in the browser"]

  subgraph svc["«component» Portal service (Node.js, Fastify)"]
    direction TB
    guard["«component»<br/><b>FHIR guard</b><br/>allow-list of record types,<br/>never DELETE"]
    prov["«component»<br/><b>Provenance and audit</b><br/>a reason for every write"]
    files["«component»<br/><b>File service</b><br/>stored PDFs and images"]
    inbox["«component»<br/><b>Inbox</b><br/>shared documents wait here;<br/>PDF text suggests title and date"]
    fimport["«component»<br/><b>FHIR file import</b><br/>compare, choose,<br/>one transaction"]
    reader["«component»<br/><b>Document reader</b><br/><i>optional, monthly spending cap</i>"]
    cfg["«component»<br/><b>Settings and status</b>"]
    term["«component»<br/><b>Terminology lookup</b><br/>SNOMED CT-AU, AMT, LOINC;<br/>answers kept a day"]
  end

  fhir["«component»<br/><b>HAPI FHIR server</b>"]
  anthropic(["«external»<br/>Anthropic API"])
  tx(["«external»<br/>Terminology server"])
  config[/"config/"/]
  data[/"data/<br/>inbox, audit log"/]
  secrets[/"secrets/<br/>API key"/]

  web -- "/api/fhir" --> guard
  web -- "/api/file" --> files
  web -- "/api/inbox" --> inbox
  web -- "/api/import/fhir" --> fimport
  fimport -- "transaction, Provenance" --> fhir
  fimport --> data
  web -- "/api/config<br/>/api/status" --> cfg
  guard -- "writes" --> prov
  guard -- "FHIR REST" --> fhir
  prov -- "Provenance" --> fhir
  prov -- "audit line" --> data
  files -- "DocumentReference" --> fhir
  inbox --> data
  inbox -- "if asked" --> reader
  reader --> secrets
  reader -. "HTTPS" .-> anthropic
  cfg --> config
  web -- "/api/terminology" --> term
  term -. "HTTPS, FHIR $expand and $lookup" .-> tx
```

All three run as Docker containers on one computer. Only the portal is published, on `127.0.0.1`; the FHIR server and the database are reachable only by the other containers, so every request to the record passes the portal's guard. Inside its container the portal listens on every interface (`0.0.0.0`), which Docker's port mapping needs; the `127.0.0.1:` prefix on the published port in the compose file is what keeps it off the network, so neither should be changed.

**FHIR server.** HAPI FHIR 9 in R4 mode with the HL7 Australia AU Base 6.0.0, AU Core 2.0.0 and AU Patient Summary 1.0.0 implementation guides installed, with the International Patient Summary 2.0.1 that AU PS builds on. Request validation is on, multiple delete and expunge are off. This is the master copy of the record.

**Database.** PostgreSQL 16 in a named Docker volume.

**Portal.** One image holding a Fastify service and the built React app. The service:

- forwards FHIR calls from the app to HAPI through an allow-list (`server/guard.js`). Only the listed resource types are reachable, whole-system searches and cascade or expunge parameters are refused, and DELETE is never allowed;
- adds a Provenance record and an audit log line for every write, using the reason the person typed;
- serves stored files (`/api/file/<id>`) from DocumentReference records;
- receives documents shared from a phone (`/api/inbox`), reads the PDF's own text to suggest a title, date and provider, and holds each one until the person files it;
- optionally sends a waiting document to Claude (Anthropic's API) to be read into draft results, within a monthly spending cap. This only happens if you save an API key;
- imports FHIR files (`/api/import/fhir`, in `server/fhir-import.js`): a Bundle, a single resource or NDJSON is compared with the record and shown as a plan; the records chosen are sent to HAPI as one transaction, so they all go in or none do, with one Provenance record for the import. Files and what each added are kept in `data/fhir-imports/`;
- builds an Australian Patient Summary on request (`/api/summary/*`, in `server/summary.js`): it reads the record, picks each section's entries, and returns a FHIR document Bundle, a PDF drawn from the same content, or the FHIR server's check of the Bundle against the AU PS profiles. Summaries are not stored;
- looks up SNOMED CT-AU, AMT and LOINC codes for the Look up a code page and the edit pages (`/api/terminology/*`, in `server/terminology.js`). It asks a FHIR terminology server (CSIRO's public Ontoserver at `tx.ontoserver.csiro.au` unless `TERMINOLOGY_BASE` says otherwise) with `ValueSet/$expand` and `CodeSystem/$lookup`, sending only the words or code typed, and keeps answers for a day;
- serves your settings from `config/`, falling back to `config.example/`.

## How records are modelled

| Thing | FHIR resource |
|---|---|
| Pathology result | Observation, category `laboratory`, LOINC code where certain |
| Genomic result | Observation, category `GE` as well, gene by HGNC id, variants in HGVS |
| Report | DiagnosticReport, with the text as `presentedForm` |
| Stored PDF or photo | DocumentReference, pointing at its records through `context.related` |
| Medicine you take | MedicationStatement |
| Script, pharmacy supply | MedicationRequest, MedicationDispense, sharing a Medication |
| Condition, immunisation, visit | Condition, Immunization, Encounter |
| Device readings | Observation, tagged `urn:x-health-portal:source` |

Records read from a document carry a `needs-review` tag until the person has checked them against the source.

## Remote access

The portal trusts requests from localhost. A request arriving through Tailscale Serve carries a `Tailscale-User-Login` header that Serve sets itself; the portal accepts it only if that login is listed in `TAILSCALE_LOGINS`. With the list empty, nobody remote gets in.

Because localhost is trusted, the portal checks where every change comes from. A request that would change anything (any method other than GET, HEAD or OPTIONS) is refused when its `Origin` or `Sec-Fetch-Site` header shows it was sent by a page on another website. Phone Shortcuts and the importers are not browser pages, send neither header, and pass. Bodies forwarded to the FHIR server must be FHIR JSON, and the portal writes the `Content-Type` it forwards itself.

Do not publish the ports on a public address or put the portal behind a proxy that does not authenticate.

## Backups

`deploy/backup.ps1` takes a `pg_dump` of the database, verifies it, and keeps the last 14. If `FERGUSON_OFFSITE_DIR` is set it also writes a GnuPG-encrypted copy there and proves it decrypts to the same bytes. The portal reads the backup log to show the last run on Settings.

## What leaves the computer

- The words or code you type into Look up a code (or the record's name, which the edit pages search for when you press Look up a code), to the terminology server. Nothing that identifies you.
- A whole shared document, to Anthropic's API, only if you save an API key and choose to have documents read.
- A patient summary, only where you send it yourself after downloading or sharing it.
- Nothing else.
