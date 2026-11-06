# BUILD BRIEF: small backend fixes (trim of backend-plan.md, checked against 09f8ee98)
Read ADS-memory/cloud-round-1105/RULES.md and development/COMMON.md §13. Rules: feature slices, index.ts only; DI through ports; fn(required, optional?); cognitive complexity <=10, nesting <=3; no functions in .tsx bodies; library-first, rule-of-two; one approval rule; no vendors in core; regression test per bug fix. Spends nothing, calls no vendor, no migration, no contract change.
Plan estimated 60-115 lines for items 1-5 plus 400+ for the rest. This brief is about 30 lines including tests.

## Verdicts
| # | Plan item | Verdict | Why (code) |
|---|---|---|---|
| 1 | Grant list checks row ID | KEEP, smaller | Real: sql-grants.ts:27 selects no grant_id; test exempts it at links-grants-boundaries.test.ts:113,122. Needed before any code resolves authority from a list. sql-fixture.ts needs no change; skip the pagination test |
| 2 | 0555 test cleanup | ALREADY DONE | catalog-composition.test.ts:159,:534 and integration-credential-cards.test.ts:131 use removeStateRoot (597cb355). No raw rm left in those files |
| 3 | Startup test timeout | KEEP | om-tools.test.ts:689 still has `}, 30000)`; vitest.config.ts:4 gives 60000 |
| 4 | Pacing cancel gap | KEEP, smaller | Real: alerts.ts:195,:222 drop silently; the loop only observes on its next pass, so a cancel on the last account records nothing. A few lines, not 30-60 |
| 5 | Composer typed not_found | CUT | Adds a shared error code and touches 6 files to replace one string match (message-composer.hooks.ts:52,:91). Worst case on drift is a vaguer status line, and sending is off in both desktop modes (agent-plugin-backends.ts:142) |
| 6 | Rehash per binding | DEFER | Real (agent-plugin-backends.ts:245, :559) but bounded at 100 and one owner has a few bindings. Waits on a measured slow composer load |
| 7 | Monthly pacing, over 100 campaigns | DEFER | Real (rules.ts:133 month null; alerts.ts:116, :239). No pacing matters while launch is blocked and everything is paused. Waits on activation being admitted |
| 8 | Weekly failed read | CUT | Agree with the plan: jobs.ts:78 and workers.ts:106 keep typed failure and retry; weekly-report.test.ts:187 proves it. A notice is a product idea nobody asked for |
| 9 | Coverage gate | DEFER | Real (package.json has no gate; COVERAGE.md §6). Vitest writes no coverage on failing runs (COVERAGE.md §0), and suites are not green. Waits on a green cloud run. When built: use vitest `coverage.thresholds` per package (coverage-v8 is already pinned at package.json:39), not a new coverage.mjs aggregator |

## Build, in this order
### A. features/measure/src/adapters/sql-grants.ts (list only)
- Line 27: `SELECT grant_id,grant_json,revoked_at ...`.
- Parse rows with `storedGrantSchema.extend({ grant_id: idSchema })`; call decodeGrant with only grant_json and revoked_at, since its schema is strict.
- If `grant.grantId !== row.grant_id`, fail with the same message as line 76 ("Stored measurement grant binding mismatch", forbidden).
- Test, features/measure/tests/links-grants-boundaries.test.ts: remove the `listRejects` flag and the comment at :122; every bad row now fails list. Red first on the mismatched-ID row.

### B. apps/server/tests/om-tools.test.ts:689
Remove `, 30000`. Keep every assertion. If it still fails at 60 s, report which boot step is slow; do not raise the timeout.

### C. apps/server/src/composition/alerts.ts (collectEvidence, lifetimeEvidence)
- Observe cancellation once, after the loop: replace the in-loop `evidenceGap` at about :240 with a plain `break`, stop before starting another account when aborted, and add one `if (aborted) evidenceGap({ code: 'cancelled' })` after the loop.
- lifetimeEvidence catch (:202): if the signal is aborted, return [] without recording `unavailable`.
- collectEvidence is near the complexity limit (about 9 by hand). Extract a small per-account helper if the lint says so; do not add an inline disable.
- Tests, apps/server/tests/p1-alerts.test.ts, next to the case at :303: cancel during the last account's lifetime read gives outcomes exactly `['cancelled']` with status and daily evidence kept and lifetime evidence dropped; a throw caused by cancel during refresh gives `['cancelled']`, never `unavailable`.

## Tests and delivery
Cloud only (features/measure, apps/server, om:check). Show red then green for A and C. Report net lines.

## Overlaps
- Item A comes before conversions delivery (conversions-trim.md defers it, so nothing blocks).
- No shared files with binding-trim.md or conversions-trim.md. Merge with the withdrawal job in conversions-trim.md to save credits.
- apps/server/tests/agent-plugin-backends.test.ts is untouched here.

## Owner decisions
None needed to build. Item 9, when its time comes: recommend no blanket exclusions, only named process entries (main.ts, serve.ts).

## Could not verify
Whether the om-tools test passes at 60 s, or how many cleanup failures remain: I ran no tests. Latest numbers need the next cloud run.
