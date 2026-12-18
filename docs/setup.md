# Setting up Ferguson on your own computer

These steps were written from one working installation on Windows 11 with Docker Desktop. The containers themselves run anywhere Docker does; the backup scripts are PowerShell.

## 1. What you need

- A computer that stays on, with about 4 GB of memory to spare and a few GB of disk.
- Docker (Docker Desktop on Windows or macOS, Docker Engine on Linux) and Git.
- Optional: Tailscale for phone access, GnuPG for encrypted off-site backups (it comes with Git for Windows), and an Anthropic API key if you want shared documents read for you.

## 2. Start it

```sh
git clone <this repository> ferguson
cd ferguson/deploy
cp .env.example .env
```

Edit `.env` and set `DB_PASSWORD` to a long random password. Then:

```sh
docker compose up -d
```

The first start takes a few minutes while the FHIR server downloads the Australian profiles and creates its tables. Open http://localhost:8090. The dot at the bottom left turns green when the server is answering.

## 3. Create your patient record

Ferguson holds one person. Create that person once (change the details first):

```sh
curl -X POST http://localhost:8090/api/fhir/Patient \
  -H "content-type: application/fhir+json" \
  -H "x-portal-reason: First%20set-up" \
  -d '{"resourceType":"Patient","name":[{"text":"Alex Example","family":"Example","given":["Alex"]}],"gender":"unknown","birthDate":"1970-01-01"}'
```

## 4. Make it yours

Copy `config.example/site.json` to `config/site.json` and edit it: what you call the computer, where off-site backups go, your devices, and the lists on the About page. Copy any other file from `config.example/` into `config/` to change it, such as `panels.json` (how tests are grouped) or `optimal-ranges.json` (the bands on charts). Files in `config/` are yours and are ignored by Git. See [configuration.md](configuration.md).

## 5. Put data in

- **Type it in.** Medications and Conditions have "Record" buttons, and any result has "Add a result".
- **Share documents.** On *Documents to file*, add a PDF or photo, check the suggested title, date and provider, and file it against a record. With an API key saved on Settings, Ferguson can send the document to Claude to be read into draft results, which you then check.
- **Apple Health.** Export from the Health app, unzip, then run the two scripts in `importers/` (each has its instructions at the top, and each does a dry run unless you add `--apply`).
- **Apple Health, kept up to date.** The iPhone app Health Auto Export (paid tier) can post new readings to Ferguson on a schedule. Settings in Ferguson shows the URL and the `Authorization` header to enter under Automations, REST API. Choose JSON, Health Metrics (step count, resting heart rate, heart rate variability, blood oxygen saturation, respiratory rate, sleep analysis, weight, body fat percentage, VO2 max, blood pressure) and Workouts if wanted, Summarize Data off, date range Previous 7 Days. Readings that arrive again are matched to what is stored and updated, never added twice, using the same identifiers as the export loader. A day cut short at the start of the window never lowers a stored total. The last 10 bodies received are kept in the data folder under `health-auto-export/payloads`.
- **SleepHQ.** `importers/sleephq-load.mjs` loads nightly summaries you have saved from SleepHQ as JSON.
- **Anything else.** Ferguson speaks FHIR R4. A script can POST records to `http://localhost:8090/api/fhir/<Type>` with an `x-portal-reason` header. Validate first with `<Type>/$validate`.

Everything loaded by a script or read from a document is marked "to check" until you clear it.

## 6. Back it up

Run `deploy/backup.ps1` once by hand and check `deploy/backups/backup.log` says OK. Then schedule it nightly with Windows Task Scheduler.

For an encrypted off-site copy, put a long passphrase in `deploy/secrets/backup-passphrase.txt`, set the `FERGUSON_OFFSITE_DIR` environment variable to a folder that syncs somewhere else, and run it again. **Keep a copy of the passphrase somewhere other than this computer.** Practise a restore before you depend on it; the commands are at the top of `backup-offsite.ps1`.

## 7. Reach it from your phone (optional)

1. Install Tailscale on the computer and the phone, signed in to the same account.
2. On the computer, serve the portal to your tailnet over HTTPS: `tailscale serve --bg 8090` (check Tailscale's current documentation for the exact command).
3. Add your Tailscale login to `TAILSCALE_LOGINS` in `.env` and run `docker compose up -d`.
4. Open the Tailscale address on the phone and add it to the home screen.

To share a document from an iPhone, make a Shortcut that accepts files from the share sheet and sends them with *Get Contents of URL* as a POST to `https://<your tailscale name>/api/inbox`, with the file as the request body.

## 8. Patient summary profiles (optional)

The Patient summary page works without this. To have *Check against AU PS* check the summary against the AU Patient Summary profiles, the FHIR server needs the `hl7.fhir.au.ps` 1.0.0 package. It is listed in `deploy/hapi/application.yaml` with the International Patient Summary package `hl7.fhir.uv.ips` 2.0.1 that it is built on. HAPI does not fetch that one by itself, and without it the check fails. If your copy of that file is older, add both the `au_ps` and `uv_ips` entries beside `au_core`. Then restart the FHIR server with `docker compose restart fhir`. It downloads the packages, so it needs internet access and takes a little longer to start that time. Take a backup first.

## 9. Updating

```sh
git pull
cd deploy && docker compose build portal && docker compose up -d portal
```

Take a backup first.

## If something goes wrong

- **Grey or red dot:** `docker compose ps`, then `docker compose logs fhir`. The FHIR server needs a minute or two after a restart.
- **"This health portal is private":** you are coming in remotely with a login that is not in `TAILSCALE_LOGINS`.
- **A save is refused:** the message names the field. The FHIR server checks every record against its profile.
