# Ferguson - A self-hosted patient health record

**Your own health record, kept on your own computer.**

Ferguson brings a lifetime of pathology results, imaging reports, letters, medicines, immunisations and device readings into one place that you control. You can follow a result over years, see patterns between treatments and how you feel, and walk into an appointment with the facts to hand.

It is named for Dr Tom Ferguson (1943 to 2006), who coined the word *e-patient* for people who are equipped, enabled, empowered and engaged in their own care.

Ferguson is a record and a set of charts. **It is not medical advice and not a medical device.**

![The Home screen, showing a made-up patient](docs/screens/home.png)

*Made-up data. There is a picture of every screen in the [feature guide](docs/features.md).*

## What it does

- **Pathology results** grouped into panels, with a trend chart for every test, lab ranges, and optional evidence-based bands that you define.
- **Genomic tests** as their own type: one summary per gene, the report's prescribing guidance, and a check against the medicines you take now.
- **Diagnostic imaging** and other reports, each with its original PDF.
- **Medications**: what you take now, every script and pharmacy supply, and a prescription history chart.
- **Conditions, immunisations, family history, a timeline of visits, doctors and clinics.**
- **Patient summary**: an Australian Patient Summary (HL7 AU PS) of the whole record, as a PDF to share and as a FHIR document another clinical system can import.
- **Activity, sleep and vitals** from Apple Health, and CPAP and oximetry nights from SleepHQ.
- **Documents to file**: share a PDF or photo from your phone, have it read (optionally by Claude), check it, then add it to the record.
- **Import FHIR files**: bring in a patient summary, export or other FHIR file, see what is new and what you already have, and add only what you choose.
- **Data to check**: everything uncertain is listed for you to decide. Nothing is silently guessed.
- **Every change is kept** with its date and reason. Nothing is ever deleted.

See [docs/features.md](docs/features.md) for each screen.

## How it is built

Three containers on one computer, listening on localhost only:

| Part | What it is |
|---|---|
| FHIR server | [HAPI FHIR](https://hapifhir.io) 9, R4, with the Australian AU Base and AU Core profiles |
| Database | PostgreSQL 16 |
| Portal | A Fastify service that guards every read and write, serving a React app |

Your phone can reach it over a private [Tailscale](https://tailscale.com) link. See [docs/architecture.md](docs/architecture.md).

## Getting started

You need Docker and about 4 GB of free memory. Then:

```sh
git clone <this repository>
cd ferguson/deploy
cp .env.example .env        # then edit .env and set DB_PASSWORD
docker compose up -d
```

Open http://localhost:8090. The full walk-through, including creating your patient record, backups and phone access, is in [docs/setup.md](docs/setup.md). Settings are described in [docs/configuration.md](docs/configuration.md).

## Try it with made-up data

To look around before installing anything properly, start the demo. It holds one invented patient in memory, needs no database, cannot save anything and forgets everything when stopped.

```sh
git clone <this repository>
cd ferguson
docker compose -f demo/docker-compose.yml up --build
```

Open http://localhost:8091. The patient is built by `demo/seed.mjs`, and `demo/screenshots.mjs` retakes the pictures in the feature guide. Never put a real record in the demo: it has none of the safeguards of the real FHIR server.

### A test copy with a real FHIR server

The demo is quick, but its FHIR server is a stand-in that checks nothing. To try a change against the real thing, start the test copy. It runs the same HAPI FHIR server, database and portal as a real setup, loaded with the same invented patient, under its own name and volumes so it cannot touch a real record.

```sh
docker compose -f testbed/docker-compose.yml up -d --build
docker compose -f testbed/docker-compose.yml logs -f seed    # watch the made-up patient load
```

Open http://localhost:8092. The first start takes several minutes while the FHIR server installs the Australian profiles. It needs about 3 GB of memory. `down` stops it and keeps its data; `down -v` wipes it so the next start loads it afresh. Never put a real record in it.

## Things to know before you rely on it

- It was built for one person's record and has been used by one person. Expect rough edges.
- It follows Australian conventions: AU Core profiles, SNOMED CT-AU and the Australian Medicines Terminology, and My Health Record documents. Other countries will need changes.
- There is no login on the computer it runs on. Anyone who can use that computer can open it. Remote access is limited to the Tailscale logins you list.
- The backup scripts are PowerShell, written for Windows.

## Who made it

Ferguson was conceived by David O'Driscoll, who set its direction and decided how every part should work. It was designed and written with Claude, the AI assistant made by Anthropic.

## Contributing

See [CONTRIBUTING.md](CONTRIBUTING.md). The one rule above all others: **never commit health data**, yours or anyone else's.

## Security

Found a security problem? Please report it privately, not in a public issue. [SECURITY.md](SECURITY.md) says how.

## Licence

Apache License 2.0. See [LICENSE](LICENSE).
