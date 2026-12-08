# Architecture and deployment

## The parts

```
 phone ──(Tailscale Serve, optional)──┐
                                      ▼
 browser ──► portal :8090 ──guard──► HAPI FHIR :8080 ──► PostgreSQL
              │  React app             R4, AU Base + AU Core
              │  Fastify service
              ├─ config/      your settings (JSON, read live)
              ├─ data/        inbox, audit log, Data to check list
              └─ secrets/     optional Anthropic API key
```

All three run as Docker containers on one computer and publish their ports on `127.0.0.1` only.

**FHIR server.** HAPI FHIR 9 in R4 mode with the HL7 Australia AU Base 6.0.0 and AU Core 2.0.0 implementation guides installed. Request validation is on, multiple delete and expunge are off. This is the master copy of the record.

**Database.** PostgreSQL 16 in a named Docker volume.

**Portal.** One image holding a Fastify service and the built React app. The service:

- forwards FHIR calls from the app to HAPI through an allow-list (`server/guard.js`). Only the listed resource types are reachable, whole-system searches and cascade or expunge parameters are refused, and DELETE is never allowed;
- adds a Provenance record and an audit log line for every write, using the reason the person typed;
- serves stored files (`/api/file/<id>`) from DocumentReference records;
- receives documents shared from a phone (`/api/inbox`), reads the PDF's own text to suggest a title, date and provider, and holds each one until the person files it;
- optionally sends a waiting document to Claude (Anthropic's API) to be read into draft results, within a monthly spending cap. This only happens if you save an API key;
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

Do not publish the ports on a public address or put the portal behind a proxy that does not authenticate.

## Backups

`deploy/backup.ps1` takes a `pg_dump` of the database, verifies it, and keeps the last 14. If `FERGUSON_OFFSITE_DIR` is set it also writes a GnuPG-encrypted copy there and proves it decrypts to the same bytes. The portal reads the backup log to show the last run on Settings.

## What leaves the computer

- Names of tests, medicines and conditions, to public terminology servers, when codes are looked up.
- A whole shared document, to Anthropic's API, only if you save an API key and choose to have documents read.
- Nothing else.
