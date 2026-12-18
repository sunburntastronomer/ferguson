# Security

Ferguson holds a person's health record, so problems that could expose or change that record matter more than anything else here. Thank you for taking the time to report one.

## Reporting a problem

**Please do not open a public issue for a security problem.** A public issue tells everyone about it before people running Ferguson have a fix.

Report it privately through GitHub:

1. Open the repository's **Security** tab.
2. Choose **Report a vulnerability**.
3. Describe what you found.

Only the maintainer can see the report.

## What to include

- What the problem is, and what someone could do with it.
- The steps to reproduce it, ideally against the demo or the test copy (see the README), which hold only made-up data.
- The version or commit you looked at, and anything about your setup that matters (operating system, browser, how you reach the portal).
- A suggested fix, if you have one.

**Never include real health data**: no real results, names, identifiers or screenshots of a real record. Use the made-up patient.

## What is in scope

- The portal's server and web app (`server/`, `web/`), including the guard in front of the FHIR server.
- The deployment files and backup scripts (`deploy/`), the demo and the test copy (`demo/`, `testbed/`).
- The importers (`importers/`).

Problems in HAPI FHIR, PostgreSQL, Docker, Tailscale or other software Ferguson relies on belong with those projects, but do say if Ferguson's settings make one of them worse.

## What to expect

Ferguson is looked after by one person in their spare time. You should have an acknowledgement within a week. Fixes are made privately, released, and then described in a published advisory, with credit to you unless you would prefer not to be named.

Only the latest version on the `main` branch is supported. If you run Ferguson, update to it to get security fixes.

## If you run Ferguson

Keep it reachable only from your own computer and your own private network, as the setup guide describes. It is not designed to be put on the public internet.
