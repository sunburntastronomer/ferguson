# Feature guide

What each screen does. The menu is on the left; on a phone it is behind the menu button.

The pictures show a made-up patient, "Alex Example". Every name, date and value in them is invented. You can open the same demo yourself: see [Try it with made-up data](../README.md#try-it-with-made-up-data).

## Home
A summary of the record, with links into each part of it.

![Home](screens/home.png)

<img src="screens/phone-home.png" alt="Home on a phone" width="300">

## Patient summary
An **Australian Patient Summary**, made from the record whenever you open the page. It follows the HL7 Australia [AU Patient Summary 1.0.0](https://hl7.org.au/fhir/ps) standard: problems, allergies and medicines are always there, and immunisations, recent results, genomic results, recent imaging reports, procedures, vital signs and past problems are added when the record has them. Records still marked "to check" are left out.

A summary holds what matters now, not the whole history, so it follows the usual rules clinical systems use for one:

- **By status**: current problems, allergies and medicines. Resolved problems go under Past problems; ruled-out and mistaken entries never go in.
- **Recent medicines**: a medicine stopped in the last 6 months still goes in, under "Stopped recently", because it can still interact.
- **Results**: the latest result of each test from the last 12 months; imaging and other reports from the last 12 months; vital signs, the latest of each kind from the last 12 months. Genomic results always go in.
- **Immunisations**: every dose once, and only the latest flu vaccine.
- **Procedures**: major ones however old; routine ones (a blood test, a dressing, a check-up) only from the last 12 months.
- **Past problems**: all of them, except a short illness (90 days or less) that ended more than 5 years ago.

![Choose what goes in](screens/summary-choose.png)

**Choose what goes in** lists every entry the summary could hold, ticked if it is in, with the reason for anything the rules left out. Untick anything you'd rather leave out, or tick something back in, and the summary is made again. Your choices are kept for next time, until you choose "Go back to the usual rules". The numbers above can be changed in `site.json` (see [configuration](configuration.md)).

- **PDF**: download it, open it, or (on a phone) share it from the share sheet.
- **FHIR document**: the same summary as a FHIR R4 document Bundle that another clinical system can import. Show FHIR displays it on the page.
- **Check against AU PS** sends the document to your FHIR server to be checked against the AU PS profiles and lists anything that doesn't conform, with a link to the record to fix. Nothing is saved. Warnings that only say the server has no copy of a code system or value set (LOINC, SNOMED CT-AU and the Australian value sets are not loaded) are kept in their own closed group, because they are expected and are not faults in the summary.

Notes under the buttons say what is missing, such as an IHI or Medicare number, or allergies that have not been recorded. With no allergies recorded, the summary says there is no information about allergies. It never says "no known allergies", because only you can say that.

The summary is not stored in the record. It is made by you, from your own record, and says that it has not been reviewed by a clinician.

![Patient summary](screens/patient-summary.png)

## Pathology results
Every test, grouped into panels (iron studies, full blood count and so on), with the latest value, the lab's range and a small trend line. Results outside the range are red. Select tests to chart them together.

**A test's page** shows a chart over time with the lab range, or your own evidence-based bands if you have set them. Results still to be checked against their PDF are drawn as hollow diamonds. Below the chart are all values, each with its lab, its report and its PDF. "About" gives a plain-language description of the test.

![Pathology results](screens/pathology-results.png)

![A test's page, with its chart](screens/trend.png)

## Genomic tests
Genomic results are kept apart from pathology. For a pharmacogenomic report, the list shows one row per gene: the genotype, what it means, and the medicines the report flags (red for "consider alternatives", amber for "use with caution"). A panel at the top checks the medicines you take now against the report. Each gene's page shows what was tested and the report's full prescribing guidance with its references.

![Genomic tests](screens/genomic-tests.png)

![A gene's page](screens/gene.png)

## Diagnostic imaging
Scans and other reports, newest first, each with the report text and the original PDF.

![Diagnostic imaging](screens/diagnostic-imaging.png)

![A report's page](screens/report.png)

## Observations
Measurements that are not lab tests, such as blood pressure taken at a visit.

![Observations](screens/observations.png)

## Activity, sleep and vitals
Charts of resting heart rate, heart rate variability, sleep, blood oxygen, steps, weight and blood pressure from Apple Health; and ECG recordings. CPAP and overnight oximetry are on Medical devices.

![Activity, sleep and vitals](screens/activity.png)

## Medical devices
The machines and gadgets that treat or measure you, such as a CPAP machine, a watch, scales or a blood pressure cuff. Record each one with its name, kind, maker, model, serial number and whether it is still in use, and the name its readings come in under (such as "Watch" or "CPAP machine"); its readings are then shown with it: how many, over what dates, which measures and where their charts are. Devices that readings come from but that you have not recorded yet are listed with a **Record this device** link. The CPAP charts (AHI, pressure, pressure changes, hours of use, mask leak) and overnight oxygen from the ring oximeter are on this page, with the machines they came from.

Recording a device does not change the Patient summary: its Medical devices section is still made from the nightly CPAP data.

![Medical devices](screens/medical-devices.png)

## Care plan
Each current condition beside what is being done about it: medicines, devices, or the approach you have chosen.

![Care plan](screens/care-plan.png)

## Medications
What you take now, in the order you choose; planned and stopped medicines; a chart of prescription history; and every script and pharmacy supply grouped by medicine. Medicines covered by a pharmacogenomic report carry a badge.

![Medications](screens/medications.png)

## Allergies and intolerances
Allergies, adverse reactions and intolerances, grouped as current, no longer, and ruled out. Each shows whether it is an allergy or an intolerance, what it is to (a medicine, a food, something in the environment), the risk of a serious reaction, what happened and how bad it was, when it first and last happened, how sure it is and who recorded it. High-risk ones are marked and listed first.

Add one with **Add an allergy or intolerance**, or open any to change it; every change is checked against the AU Core profile and kept in the history. To bring them in from a health summary, discharge summary or letter, add the document on Documents to file: Claude reads any allergies listed there, shows which are already in your record, and adds only the ones you tick, as unconfirmed and marked "to check". The document is attached to each. A document that says "no known allergies" adds nothing; only you can record that. Current allergies go into the Patient summary; ruled-out, resolved and "to check" ones do not.

![Allergies and intolerances](screens/allergies.png)

## Timeline of visits
Consultations, letters and procedures in date order, searchable.

![Timeline of visits](screens/timeline.png)

## Illness heatmap
A calendar of weeks in which you were prescribed, for example, antibiotics or oral steroids, to show patterns over years.

![Illness heatmap](screens/illness-heatmap.png)

## Conditions and history
Conditions with their status and who diagnosed them, immunisations, current allergies (with a link to the full Allergies and intolerances page), procedures and family history.

![Conditions and history](screens/conditions.png)

## Doctors and clinics
Everyone named in the record, with what they are linked to.

![Doctors and clinics](screens/doctors-and-clinics.png)

## Documents to file
Documents waiting to join the record. Each shows a suggested title, date, kind and provider read from the PDF. You can have it read by Claude into draft results, check them side by side with the PDF, and file it against a new or existing record. A document that matches an existing record updates it instead of making a duplicate.

![Documents to file](screens/documents-to-file.png)

## Import FHIR files
Records from another system that gives you FHIR rather than a PDF: a patient summary (such as an AU Patient Summary or IPS), a document, an export, a single record, or NDJSON with one record per line. Choose the file and Ferguson shows, before anything is saved:

- what is **new to your record**, grouped by kind and ticked;
- what is **already in your record**, with the record it matches, left out unless you tick it. Conditions, allergies, medicines and devices match on what they are, whatever the date, so a specialist's letter restating your history doesn't make a second condition. Results, visits, scripts and the like match on what they are, the day and, for results, the value. Clinicians and places match on name;
- what is **not imported** and why: the cover sheet of a summary, history from the sending system, a type Ferguson doesn't keep, anything the sender marked entered in error, or an instruction to delete.

Every Patient in the file stands for you: no second patient is made, and a file about someone else, or about two people, is stopped. Links between records in the file are kept; a link to a record you already have points at yours. The records you choose go in together, checked by the FHIR server against its profiles. If it refuses any of them, nothing is saved and each problem is shown against its record, with a button to leave that one out. Imported records are marked "to check" unless you say you have already checked them, and one Provenance record notes the file and your reason. Files are kept in the portal's data folder with what each one added.

![Import FHIR files](screens/fhir-import.png)

## Data to check
Everything that needs your decision, in collapsed sections with a count: questions raised while loading documents, conditions with no status, possible duplicates, suggested codes to accept or skip, records that fail their profile, and records read from a document that are still to be checked against it.

![Data to check](screens/data-to-check.png)

## Look up a code
Search SNOMED CT-AU, the Australian Medicines Terminology (AMT) and LOINC by name or code: conditions, procedures, allergy causes, medicines, lab tests, or everything. Choose a result to see its full name, other names, whether it is still in use, LOINC's parts (what is measured, specimen, scale, usual units) or, for SNOMED CT, what it is a kind of and what is more specific, and copy the code. Only the words you type are sent to the terminology server.

The same lookup opens from the **Look up a code** button under every code box on the edit pages (a result's or report's LOINC code, a condition's or allergy's SNOMED CT code, a medicine's AMT code). It starts with the record's name already searched, and **Use this code** fills in the box with the code and its proper name.

![Look up a code](screens/look-up-a-code.png)

## Editing and history
Any result, medicine, condition, immunisation, visit or report can be opened and edited, including its LOINC, SNOMED CT or AMT code. Every save is checked against the record's profile, asks for an optional reason, and adds a version. Earlier versions are listed beside the form and can be restored. "Mark as entered in error" hides a record without destroying it.

## Stored files
A PDF or photo can be attached to any record and opens inside the app. Results from one PDF all link to that one file.

## Search
Searches results, reports, medicines, conditions and documents together.

![Search](screens/search.png)

## Settings
Whether saving is on, when the last backups ran, the Claude document-reading key and this month's use.

![Settings](screens/settings.png)

## About Ferguson
Where the name comes from, where your data comes from and is kept, and the software and standards it is built on.

![About Ferguson](screens/about.png)
