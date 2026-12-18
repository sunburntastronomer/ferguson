# Configuration

There are two places to set things. Neither is ever committed.

## `deploy/.env`: how the containers run

| Setting | Default | What it does |
|---|---|---|
| `DB_PASSWORD` | none, required | Password for the database behind the FHIR server |
| `PORTAL_WRITES` | `true` | `false` makes the portal read-only |
| `TAILSCALE_LOGINS` | empty | Tailscale logins allowed in remotely, comma separated. Empty means localhost only |
| `CLAUDE_MONTHLY_CAP_USD` | `10` | Spending limit per calendar month for reading documents with Claude |
| `TERMINOLOGY_BASE` | `https://tx.ontoserver.csiro.au/fhir` | FHIR terminology server used by Look up a code. It must hold SNOMED CT-AU (with AMT) and LOINC. Point it at your own Ontoserver if you have one |

The portal also understands `CLAUDE_MODEL`, `CLAUDE_PRICE_IN`, `CLAUDE_PRICE_OUT` (US dollars per million tokens, used for the cap), `CLAUDE_KEY_FILE`, `BACKUP_LOG`, `CONFIG_DIR`, `DATA_DIR` and `PORT`. Add them under `portal: environment:` in the compose file if you need them.

The Anthropic API key is not an environment variable. Save it on the Settings screen, or as `deploy/secrets/anthropic-api-key.txt`. It is never shown again after saving.

Backup scripts read `FERGUSON_OFFSITE_DIR`, `FERGUSON_PASSFILE` and `FERGUSON_GPG` from the environment.

## `config/*.json`: how the app looks and behaves

Each file is optional. If it is missing, the copy in `config.example/` is used. Files are read on every request, so a change shows on the next page load.

| File | What it controls |
|---|---|
| `site.json` | Words for your installation: `hostName` (what you call the computer), `timeZone` (an IANA name such as `Australia/Brisbane`, used for the date on a patient summary; default `Australia/Sydney`), `offsiteName`, `backupNote`, `cpapDevice`, `oximeterDevice`, `madeBy` and `sources` for the About page, `commonProviders` (labs and hospitals near you, used to recognise the provider on a shared PDF), and `summary`, which changes how much the Patient summary holds: `resultsMonths`, `reportsMonths` and `vitalsMonths` (default 12), `stoppedMedicineMonths` (6), `routineProcedureMonths` (12), `shortIllnessDays` (90) and `pastIllnessYears` (5). `summary.custodian` names the organisation that keeps the record, shown as the summary's custodian: `name`, and optionally `hpio` (16 digits) and `abn` (11 digits). Leave it out when you keep the record yourself, and the summary says "Personal health record of [your name], kept by them in Ferguson" |
| `panels.json` | How tests are grouped on Pathology results, by LOINC code or name |
| `test-names.json` | Full names shown beside abbreviations, and tests to treat as the same |
| `test-info.json` | The plain-language "About" text for each test |
| `optimal-ranges.json` | Evidence-based bands drawn on trend charts. The example is one person's reading of the literature for iron, vitamin D and B12: review it with your own doctor |
| `illness.json` | Which medicine classes the Illness heatmap counts |
| `loinc-suggestions.json` | Suggested LOINC codes for your tests that have none, for you to accept on Data to check |
| `code-suggestions.json` | Suggested SNOMED CT codes for your conditions and medicines |

The two suggestion files describe your own record, which is why the examples are empty.
