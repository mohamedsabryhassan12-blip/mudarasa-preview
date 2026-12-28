# A17 «مُداراسة» — clear branch

This branch is the **recovery copy**: the source that builds the app, the tools that test it,
and the archive of the accepted state. Nothing here is generated except `archives/`.

`main` is what the browser serves. This branch is what a person needs to rebuild it.

## What is here

```
source/          the complete source tree — app/, build/build_bundle.js, BUILD.md, build-report.json
gate/            the two test layers
  gate.js        regression net: six fixtures through the app's modules, counts compared
  harness.html   the page gate.js drives
  e2e.js         acceptance: drives the DEPLOYED build on a 390x844 phone viewport
  accept.js      judges the first screen a student opens (title, summary, blanks, readability)
  measure.js     first-load weight and time on a throttled connection
  ACCEPTANCE.md  the rules, the baseline and how to run both layers
  DEPLOY-NOTES.md  what the GitHub web uploader refused and what worked instead
  results/       every gate run (one folder per stage) and the acceptance runs
archives/        a17-accepted-2026-12-26-r2.tar.gz — the accepted tree, verified to rebuild
HISTORY.txt      the patch-by-patch commit list
```

## Rebuild the app

```bash
cd source
node build/build_bundle.js --src ./app --out ./dist --flat
```

Expected, byte for byte:

```
built version 9772bf35e593
files 35 total 17,566,677 bytes
dist/index.html  sha256 bb079df437cdd1ee42a98c22954d5709ad554f8af3bf7adaa42e7de838d9c1c5
```

`--flat` is required: the GitHub Pages repo takes one folder, so the build renames every asset
to a flat name and rewrites the references.

## Run the tests

```bash
cd gate
npm i puppeteer-core@23            # the only dependency, and it is not vendored
node gate.js --app ../source/app --label myrun        # regression net
node e2e.js https://<deployed-url>/ <fixture> myrun   # acceptance, needs a deployed build
node accept.js myrun                                  # PASS/FAIL on what a student sees
```

The six fixtures are **not** in this repository: they are the owner's own lecture files.
`ACCEPTANCE.md` names them so they can be re-collected from his Drive; they never go in a
public repo.

## Known limits of this state

- One Latin+Latin fusion survives on the PowerPoint lecture: «MagnesiumHypomagnesemia».
- The Arabic↔Arabic glue rule fires zero times on real files (documented, not fixed).
- Nested DOCX list items stay inside their parent block.
- Lam-alef is untouched.
- A designed, coloured, diagram-heavy scan (the 37-page book) still yields an index rather than a
  summary: two preprocessing attempts were measured and neither improved it. The app should say
  so honestly rather than generate a summary from noise — see `gate/ACCEPTANCE.md`.
