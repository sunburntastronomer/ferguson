# Contributing to Ferguson

Thank you for helping. Ferguson holds the most private data a person has, so a few rules come first.

## Never commit health data

- No real results, letters, PDFs, screenshots of a real record, names of patients or clinicians, or identifiers.
- No secrets: API keys, passwords, passphrases, `.env` files.
- Your own settings live in `config/`, your data in `deploy/data/`, `deploy/backups/` and `deploy/secrets/`. All of these are ignored by Git. Keep it that way.
- Screenshots in issues and pull requests must come from made-up data.
- Before you push, read your own diff. If you find something private already pushed, tell the maintainer straight away: removing it needs the history rewritten.

## Security problems

Report them privately, never in a public issue or pull request. See [SECURITY.md](SECURITY.md).

## Design rules the code follows

- **The FHIR server is the master copy.** The portal keeps no health data of its own.
- **Nothing is deleted.** Records are marked entered-in-error or inactive, and every version is kept.
- **Every write goes through the portal's guard** (`server/guard.js`), carries a reason, and gets a Provenance record. Extend the allow-list deliberately, with a test in `server/guard.test.js`.
- **Never apply an uncertain code.** If a LOINC or SNOMED CT code is not certain, put it on Data to check for the person to accept.
- **Matching, not duplicating.** A document that matches an existing record updates it. Results from one PDF link to that one stored file.
- **Setup-specific words belong in `config/site.json`**, not in the code. Defaults live in `config.example/`.
- **Plain language** on every screen. Write for the patient, not the developer.
- Only the names of tests, medicines and conditions may be sent to public terminology servers. Never anything that identifies a person.

## Working on the code

```sh
npm ci && npm test             # the tests (Node's built-in runner)
cd deploy && docker compose build portal && docker compose up -d portal
```

To try a change against a real FHIR server holding only made-up data, use the test copy:

```sh
docker compose -f testbed/docker-compose.yml up -d --build     # http://localhost:8092
```

The screens are in `web/src/pages`, shared data loading in `web/src/data.ts`, and the server in `server/`. Config files under `config/` are read on each request, so editing one needs no rebuild.

## Checking the patient summary against AU PS

Use the demo patient (Alex Example) for every check. Never send a summary of a real record to any outside service.

1. **The tests.** `npm test` builds the demo patient's summary and checks its shape.
2. **The profile check.** On the test copy, open Patient summary and press *Check against AU PS*. The FHIR server checks the document against the AU PS 1.0.0 profiles. Expect no problems. The codes it could not look up are listed in their own closed group.
3. **The Inferno AU PS test kit**, when a change touches what goes into the summary. Download the demo summary's FHIR file from the test copy. At <https://inferno.hl7.org.au/test-kits/au-ps/> start the *AU PS 1.0.0* suite, choose the Bundle Resource method, paste the file and run the *AU PS Bundle Instance* group. The kit checks things the profile check does not, such as the Must Support elements and whether the Composition's subject, author, custodian and attester resolve. It keeps the pasted document in the session, and anyone with the session link can read it, which is one more reason to use only the demo patient. The kit can also be run on your own computer from <https://github.com/hl7au/au-ps-inferno>.

The kit's other groups (*Retrieve Capability Statement*, *Retrieve AU PS Bundle* and *Generate AU PS using IPS $summary*) are out of scope. They need a FHIR server the kit can reach, and a Ferguson install is deliberately not reachable from the internet. Ferguson also builds the summary on request at `/api/summary/fhir` and has no `Patient/$summary` operation.

## Pull requests

Keep each one to a single change, say what you tested, and describe anything a person upgrading must do.

Every pull request is checked automatically (`.github/workflows/ci.yml`): the tests run, the web app is type checked and built, and the portal image is built. Nothing is deployed. If you add a dependency, commit the updated `package-lock.json` with it.

## Versions and releases

Ferguson has a version number, `major.minor.patch`. It is in `package.json`, and a running copy reports it on `/api/health` and on the Settings screen under Server. While the number starts with 0, a minor step may include a change that needs action when upgrading; the release notes say so.

A release is made by hand, when something worth deploying has been merged:

1. In a pull request, set the new number with `npm version <number> --no-git-tag-version` in the top folder and again in `web/`. A test fails if the two disagree.
2. After it is merged, tag that commit `v<number>` and push the tag.
3. Publish a GitHub Release from the tag with a few lines on what changed and anything a person upgrading must do.

To run a particular release, check out its tag before building.
