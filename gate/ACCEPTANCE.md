# A17 acceptance test — the first screen a student opens

Two layers, in this order:

1. **Acceptance (this one).** `e2e.js` drives the DEPLOYED build on a 390x844 phone viewport:
   upload → extract → generate in no-key mode → export PDF. `accept.js` judges the result the
   way a student would meet it. A patch that improves a metric and leaves this wrong does not pass.
2. **Regression net.** `gate.js` runs the six fixtures through the app's modules and compares
   counts. Cheap, catches breakage, decides nothing on its own.

## What the acceptance run checks

| check | rule | why |
|---|---|---|
| opened | extraction pane appears, no error | the file must not dead-end |
| title | not page furniture (page N, institute, university, watermark), not OCR noise, >= 6 chars | «Doctor Hypo 1» is a watermark, not a book |
| summary | first 320 chars contain a real sentence end, and does not open with a bullet or a fragment | «●– MagnesiumHypomagnesemia…» is not a summary |
| blanks | every card has a blank, a content-word answer, an explanation; no answer or option is an app label or a list number | «أOpen بBlood» is not a question |
| readable | under 20% of tokens look like OCR noise | 23,318 characters of noise is not a lecture |

Warnings (reported, not fatal): options in a different script from the answer.

## Baseline, 26 Dec 2026, deployed preview (version 9772bf35e593)

| file | verdict | what fails |
|---|---|---|
| f5 elderly-nursing DOCX | **PASS** | warning only: one card mixes English distractors into an Arabic answer |
| f1 PowerPoint lecture | FAIL | summary opens with «●– MagnesiumHypomagnesemia…» |
| f3 terminology book | FAIL | title is the watermark «Doctor Hypo 1»; summary opens mid-sentence; options include app labels «Open», «Blood» |
| f4 scanned book | FAIL | 41% of tokens are OCR noise |

Known limit of the checker: title-noise detection is a proxy. f4's title «الدييمعجرن» passes it;
the document still fails on readability, so the file is caught, but not at the title.

## Running it

```
node e2e.js https://mohamedsabryhassan12-blip.github.io/mudarasa-preview/ <fixture> <label>
node accept.js <label> [<label>...]      # prints PASS/FAIL and writes e2e/acceptance.json
```
