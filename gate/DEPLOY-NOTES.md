# A17 preview deploy — attempt log (26 Dec 2026)

Target: https://mohamedsabryhassan12-blip.github.io/mudarasa-preview/
Repo: mohamedsabryhassan12-blip/mudarasa-preview (public, Pages from `main`, no branch protection, no rulesets)

## What is published right now

Baseline build only: index.html sha256 ab6b11b4… (byte-identical to the live mudarasa-app page).
Also present from the 06:35 single-file commit: `vendor-DejaVuSans.ttf`.
Still present and needing one deletion commit: `local.js` (inlined into generate.js since patch 1;
the web uploader cannot delete, so it needs a delete-file commit).

## Attempts

| time  | lease saving browser? | files in commit | result |
|-------|----------------------|-----------------|--------|
| 02:46→02:53 | yes | 29 (initial) | **SUCCESS** — repo created, Pages enabled, baseline published |
| 03:01 | yes | 5 (changed) | empty HTTP 400 |
| 03:03 | yes (fresh tab) | 2 | empty HTTP 400 |
| 03:19 | yes | 5 | empty HTTP 400 |
| 03:37 | yes | 12, branch+PR route | empty HTTP 400 |
| 06:32 | yes | 12 | empty HTTP 400 |
| 06:35 | yes | 1 (vendor-DejaVuSans.ttf) | **SUCCESS** |
| 06:36 | yes | 1 new file (ocr-ara) | empty HTTP 400 |
| 06:36 | yes | 1 overwrite (build-report.json) | empty HTTP 400 |
| 06:38 | yes | 10 after 95 s quiet | empty HTTP 400 |
| 09:54→09:55 | **no** (saving browser held by another agent) | 13 | empty HTTP 400 |

## What the log says

- The saving-browser variable does NOT explain it: both successes were on the saving browser,
  and four failures were too.
- Route does not explain it: direct commit and branch+PR both fail the same way.
- Content does not explain it: single new file, single overwrite, and multi-file all fail;
  one single new file succeeded.
- The 400 carries **no response body** (Chrome shows its own error page), so the request is
  rejected before the application answers — the shape of a secondary rate limit.
- Both successes followed a long quiet period (02:46 first use of the day; 06:35 after ~3 h of
  no writes). Every burst fails, and each refused attempt probably extends the window.

## Next attempt (tomorrow)

1. One commit, all changed files, on a fresh page, with nothing else writing to the account
   that hour. Prefer the saving browser when it is free, but do not wait for it.
2. Verify on the URL afterwards: index hashes to bb079df4… AND the new assets return 200
   (`vendor-ocr-ara.traineddata.gz`, `vendor-DejaVuSans.ttf`). A commit that serves half the
   files is worse than a refusal.
3. If it refuses again, the fallback is a git push with a token that has write on
   `mudarasa-preview`. The vault entry we hold is named for `mudarasa-app` and fine-grained
   tokens are per-repo, so it probably does not cover the preview.
