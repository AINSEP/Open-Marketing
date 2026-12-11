# Queue 1210 log

Each entry appends its report here (see QUEUE.md runner step 7).

## 1: NEEDS — j0-integrator

- Branch: `om/j0-integrator-1210` (parked at `fa444980`). Merged SHA: none.
- CI for parked SHA (not a merge gate): [tests](https://github.com/AINSEP/Open-Marketing/actions/runs/48681186557), [desktop-build](https://github.com/AINSEP/Open-Marketing/actions/runs/48681186379), [e2e](https://github.com/AINSEP/Open-Marketing/actions/runs/48681186522).
- CHANGED FILES: branch only — `packages/contracts/tests/queue1210.test.ts`, `apps/studio/tests/approval-ui.test.ts`, `apps/studio/tests/queue1210-navigation.test.ts`. Main gets this report only.
- TESTS: In Codex Cloud, the nine contract tests and one tab navigation test failed because the new fields, capabilities and tabs are absent. After building the baseline workspace dependencies, both new approval render cases failed as expected at `approval-ui.test.ts:166-167`: the legacy card rendered JSON and the card with review copy was rejected. No green run claimed.
- CONTRACTS: No changes merged. In particular, `inbox.list.v1`, `inbox.reply.v1`, `traffic.summary.v1` and `sales.summary.v1` remain unshipped.
- MIGRATIONS: None written or applied.
- RISKS: Implementing against unreleased Jini source would break the frozen registry build and leave entry 3 without its required Jini hook.
- NEEDS: Which published Jini release should replace the mandatory 0.7.12 pin, or should the release/brief be corrected to defer the fork prerequisite? The exact blocker is `@jini-ai/chat@0.7.12` → `dist/react/features/chat-pane/types.d.ts` and the corresponding runtime dist. The registry tarball matches its SHA-512 integrity and contains zero `onForkFromMessage` references. npm lists 0.7.12 as latest and not 0.7.14. The 0.7.12 tarballs do contain the CMS/Admin folder types, Resend plugin, User Management mail tools and Integrations custom-credentials exports.
- HANDOFF: Resume entry 1 from the parked red tests after aligning the brief with a published release. Rebase from latest main and verify all three workflows on the implementation SHA.
- NET LINES: 0, excluding tests and lockfile.

## 2: SKIPPED (blocked by #1) — ai-guide-1

- Branch and merged SHA: none. CI run URLs: none.
- CHANGED FILES: none beyond this report.
- TESTS: Not run.
- CONTRACTS: None.
- MIGRATIONS: None written or applied.
- RISKS: The prerequisite is not on main.
- NEEDS: None for this entry beyond its queue dependencies.
- HANDOFF: Reconsider once the blocked prerequisites (#1) are DONE.
- NET LINES: 0, excluding tests and lockfile.

## 3: SKIPPED (blocked by #1) — ai-guide-2

- Branch and merged SHA: none. CI run URLs: none.
- CHANGED FILES: none beyond this report.
- TESTS: Not run.
- CONTRACTS: None.
- MIGRATIONS: None written or applied.
- RISKS: The prerequisite is not on main.
- NEEDS: None for this entry beyond its queue dependencies.
- HANDOFF: Reconsider once the blocked prerequisites (#1) are DONE.
- NET LINES: 0, excluding tests and lockfile.

## 4: SKIPPED (blocked by #1) — ins-j1-results

- Branch and merged SHA: none. CI run URLs: none.
- CHANGED FILES: none beyond this report.
- TESTS: Not run.
- CONTRACTS: None.
- MIGRATIONS: None written or applied.
- RISKS: The prerequisite is not on main.
- NEEDS: None for this entry beyond its queue dependencies.
- HANDOFF: Reconsider once the blocked prerequisites (#1) are DONE.
- NET LINES: 0, excluding tests and lockfile.

## 5: SKIPPED (blocked by #1) — ins-j2a-google-analytics

- Branch and merged SHA: none. CI run URLs: none.
- CHANGED FILES: none beyond this report.
- TESTS: Not run.
- CONTRACTS: None.
- MIGRATIONS: None written or applied.
- RISKS: The prerequisite is not on main.
- NEEDS: None for this entry beyond its queue dependencies.
- HANDOFF: Reconsider once the blocked prerequisites (#1, #4) are DONE.
- NET LINES: 0, excluding tests and lockfile.

## 6: SKIPPED (blocked by #1) — ins-j2b-stripe-sales

- Branch and merged SHA: none. CI run URLs: none.
- CHANGED FILES: none beyond this report.
- TESTS: Not run.
- CONTRACTS: None.
- MIGRATIONS: None written or applied.
- RISKS: The prerequisite is not on main.
- NEEDS: None for this entry beyond its queue dependencies.
- HANDOFF: Reconsider once the blocked prerequisites (#1, #4) are DONE.
- NET LINES: 0, excluding tests and lockfile.

## 7: SKIPPED (blocked by #1) — mf-a

- Branch and merged SHA: none. CI run URLs: none.
- CHANGED FILES: none beyond this report.
- TESTS: Not run.
- CONTRACTS: None.
- MIGRATIONS: None written or applied.
- RISKS: The prerequisite is not on main.
- NEEDS: None for this entry beyond its queue dependencies.
- HANDOFF: Reconsider once the blocked prerequisites (#1) are DONE.
- NET LINES: 0, excluding tests and lockfile.

## 8: SKIPPED (blocked by #1) — ins-j3-gbp

- Branch and merged SHA: none. CI run URLs: none.
- CHANGED FILES: none beyond this report.
- TESTS: Not run.
- CONTRACTS: None.
- MIGRATIONS: None written or applied.
- RISKS: The prerequisite is not on main.
- NEEDS: None for this entry beyond its queue dependencies.
- HANDOFF: Reconsider once the blocked prerequisites (#1) are DONE.
- NET LINES: 0, excluding tests and lockfile.

## 9: SKIPPED (blocked by #1) — ins-j4-inbox

- Branch and merged SHA: none. CI run URLs: none.
- CHANGED FILES: none beyond this report.
- TESTS: Not run.
- CONTRACTS: None.
- MIGRATIONS: None written or applied.
- RISKS: The prerequisite is not on main.
- NEEDS: None for this entry beyond its queue dependencies.
- HANDOFF: Reconsider once the blocked prerequisites (#1, #8) are DONE.
- NET LINES: 0, excluding tests and lockfile.

## 10: SKIPPED (blocked by #1) — mf-b

- Branch and merged SHA: none. CI run URLs: none.
- CHANGED FILES: none beyond this report.
- TESTS: Not run.
- CONTRACTS: None.
- MIGRATIONS: None written or applied.
- RISKS: The prerequisite is not on main.
- NEEDS: None for this entry beyond its queue dependencies.
- HANDOFF: Reconsider once the blocked prerequisites (#1) are DONE.
- NET LINES: 0, excluding tests and lockfile.

## 11: SKIPPED (blocked by #1) — mf-c

- Branch and merged SHA: none. CI run URLs: none.
- CHANGED FILES: none beyond this report.
- TESTS: Not run.
- CONTRACTS: None.
- MIGRATIONS: None written or applied.
- RISKS: The prerequisite is not on main.
- NEEDS: None for this entry beyond its queue dependencies.
- HANDOFF: Reconsider once the blocked prerequisites (#1, #7) are DONE.
- NET LINES: 0, excluding tests and lockfile.

## 12: SKIPPED (blocked by #1) — ins-j6-saved-text

- Branch and merged SHA: none. CI run URLs: none.
- CHANGED FILES: none beyond this report.
- TESTS: Not run.
- CONTRACTS: None.
- MIGRATIONS: None written or applied.
- RISKS: The prerequisite is not on main.
- NEEDS: None for this entry beyond its queue dependencies.
- HANDOFF: Reconsider once the blocked prerequisites (#1, #3) are DONE.
- NET LINES: 0, excluding tests and lockfile.

## 13: SKIPPED (blocked by #1) — ins-j7-privacy

- Branch and merged SHA: none. CI run URLs: none.
- CHANGED FILES: none beyond this report.
- TESTS: Not run.
- CONTRACTS: None.
- MIGRATIONS: None written or applied.
- RISKS: The prerequisite is not on main.
- NEEDS: None for this entry beyond its queue dependencies.
- HANDOFF: Reconsider once the blocked prerequisites (#1, #7) are DONE.
- NET LINES: 0, excluding tests and lockfile.

## RESET (2026-12-10, coordinator)

The entry 1 blocker (the fork prop missing from published Jini 0.7.12) is resolved by the CORRECTION in QUEUE.md and the j0 and ai-guide-2 briefs: bump to 0.7.12 and defer fork. The entry 1 NEEDS and the entry 2–13 SKIPPED lines above are void. Resume at entry 1 from the parked branch `om/j0-integrator-1210`, then continue in order. Dependency checks ignore everything above this line.
