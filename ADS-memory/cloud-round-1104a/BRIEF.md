# OM cloud round 1104a — VERIFY the Measure UI canary (branch om/cleanup-1025)

Sonnet only. No subagents. Change under test: the latest "Measure page UI" commit (Studio only: apps/studio/src/pages/{measure,tracking}, styles.css, shared/navigation, tests/navigation.test.ts) and the root `desktop` script in package.json.

## Hard caps
Stop new work at 25 min; write `ADS-memory/cloud-round-1104a/REPORT.txt` and push by 30 min. No live vendor calls. `pnpm install --frozen-lockfile` only; no lockfile or dependency changes. Node 24: `PATH=/opt/node24/bin:$PATH`. Build only what apps/studio tests and typecheck need (Studio's workspace dependency closure).

## Do
1. `corepack pnpm --filter @open-marketing/studio typecheck`.
2. Run apps/studio tests ONCE. Baseline: 329/329 passing on main (`ADS-memory/cloud-round-1029h`).
3. `corepack pnpm om:lint` and `corepack pnpm om:boundaries`. Baseline: lint 34 (all in higgsfield/charts/resend), 1 cycle, 0 boundary violations. Any finding in a file this change touched is a regression.
4. For every failure, decide: REGRESSION from this commit, or pre-existing/ENV. Fix ONLY regressions, with the smallest change that keeps the new UI. Never weaken a test to pass: if a test asserts behaviour (requests, payloads, consent, approval), the code is wrong; if it asserts an old label or layout the commit deliberately changed, update the test and list it. Max 2 loops each.

## Output
Branch `cloud/om-verify-1104a` from `om/cleanup-1025`; explicit-path commits, no co-author trailers; push; never push to main. `REPORT.txt`: test pass/fail counts, typecheck, lint and boundary counts vs baseline, each failure classified REGRESSION-fixed / REGRESSION-open / PRE-EXISTING / ENV with file:line, every test edit, time used. Raw output as `.txt` in `ADS-memory/cloud-round-1104a/out/`.
