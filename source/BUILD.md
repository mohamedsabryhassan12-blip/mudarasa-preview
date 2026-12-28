# A17 مُداراسة — source and build

This archive is the complete source of the live site at
https://mohamedsabryhassan12-blip.github.io/mudarasa-app/ (public repo `mudarasa-app`).

## What is in it

```
app/                     the source tree, exactly as built
  index.html             page template (the build inlines the CSS and the app JS into it)
  manifest.webmanifest   PWA manifest
  sw.js                  service-worker template with __A17_SHELL__ / __A17_DEFERRED__ / __A17_VERSION__ placeholders
  fonts.css              @font-face rules; the build copies only the woff2 files it references
  assets/                app.js, boot.js, i18n.js, text.js, extract.js, bidi.js, ocr.js, generate.js,
                         render.js, export.js, mindmap.js, storage.js, local.js, providers.js, camera.js,
                         styles.css, perf.css
  vendor/                pdf.js + pdf worker, mammoth, jszip, fontkit, jscanify, bidi, Noto Sans Arabic
  fonts/                 woff2 subsets (Amiri, IBM Plex Sans Arabic)
  icons/                 app icons
build/build_bundle.js    the build script (Node, no dependencies)
build-report.json        the report the live build produced (file hashes + version)
```

Nothing else is needed: the build script uses only Node's standard library (fs, path, crypto).

## How to reproduce the live build

```bash
tar -xzf a17-source-<date>.tar.gz
cd <extracted>
node build/build_bundle.js --src ./app --out ./dist --flat
```

`--flat` is required. Without it the build emits nested folders (`assets/`, `fonts/`, `vendor/`,
`icons/`) for a normal static host; with it everything lands in one folder with rewritten names,
which is what the GitHub Pages repo uses, because the GitHub web uploader cannot create folders.

The build prints the version stamp and the file count, and fails loudly if a file the page
references is missing.

## The expected result

```
built <out> version 5bab70e9a1f1
files 28 total 4013433 bytes
```

`dist/index.html` must hash to:

```
ab6b11b407ffb565929a0b75e27b0eed94e8b82dd0b49c613efb9607b3c88e91
```

That is the sha256 of the live page today, byte for byte. The 28 files plus the index make the 29
files in the public repo; `README.md` in the repo is GitHub's own, not part of the build.

If your rebuild does not produce that hash, the cause is almost always one of:
- building without `--flat`
- a different Node version changing how the version stamp is derived (it is a hash of the output
  contents, so any content change moves it)
- an edited file in `app/` — the build is deterministic from these sources

## What the build does, in order

1. Reads `app/index.html`, inlines `fonts.css`, `styles.css`, `perf.css` and the module graph rooted
   at `app/assets/app.js`, concatenating the modules into one classic script in dependency order
   (lazy modules stay as separate files and are imported at run time).
2. Computes the CSP `script-src`/`style-src` hashes from those exact inline bytes and writes the
   meta tag into the output `index.html`.
3. Copies the woff2 files `fonts.css` references, the vendor files the page loads, the icons and
   the manifest, renaming them for the flat layout.
4. Stamps `sw.js` with the version and the precache list derived from the output contents.
5. Writes `build-report.json` with every output file's size and sha256.

## Manual steps the script cannot do

- Upload to the GitHub Pages repo. The web uploader takes one file per commit and cannot create
  folders, which is why the build is flat. `index.html` goes last, so the old page keeps working
  until the new one is fully in place.
- Verify after upload: fetch the live URL and compare its sha256 to the hash above. Do not trust a
  commit message, and do not trust `raw.githubusercontent.com` (it served a stale 404 for a file
  that was already committed).

## Notes for whoever maintains this next

- The OCR path is user-triggered on purpose: the button «النص طالع بحروف مقلوبة؟ اقرأه صور» appears
  only for PDFs. An automatic switch was measured and rejected — OCR of page one scored 0.1908
  against a 0.1877 text layer on the broken-font lecture, a difference too small to threshold on.
- Known extraction limits at this build: lam-alef in the Word 2010 PDF still reads «العالمات» for
  «العلامات», and the OCR title is the first line of the page (the university header), which is
  correct behaviour, not a bug.
- `test/corpus/lectures/` (not in this archive) holds the user's real lecture files and the
  `real-lectures.mjs` gate; ask for the artifact repository if you need to re-run it.

## Accepted build — 26 Dec 2026

This archive is the tree after the five repair patches were integrated and gated.
It rebuilds:

```
built <out> version 9772bf35e593
files 35 total 17566677 bytes
dist/index.html  sha256 bb079df437cdd1ee42a98c22954d5709ad554f8af3bf7adaa42e7de838d9c1c5
```

Changes from the version above that matter to whoever builds this next:

- `app/vendor/tesseract/` is gone (22 MB of dead weight; the OCR engine now ships as
  `app/vendor/ocr-*` and is addressed by `app/assets/ocr.js`).
- `app/vendor/DejaVuSans.ttf` is new: the PDF writer embeds two faces (Arabic + Latin).
- `build/build_bundle.js` now derives the service-worker engine list from what the build
  actually shipped, and stamps the version after `sw.js` is written so the stamp identifies
  the build.
- The offline warm is deliberately narrow: Arabic OCR data plus the SIMD core. The English
  data and the non-SIMD core ship but are cached on first use, not on the first visit.
- `app/assets/local.js` no longer exists as a separate file; it is imported by `generate.js`.
