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

## deps-security: NEEDS — 2026-12-11

- Branch `om/deps-security-1210`. Security fixes fast-forwarded to `main` at `38a12fb060d249df0a2a7c4350ff617ab9f7c868`.
- CHANGED FILES — 47 `package.json` files, `pnpm-workspace.yaml`, `pnpm-lock.yaml`, one Server test type, the Vitest mock compatibility check in the lint gate, and the CI web E2E job timeout. No application feature, contract, or migration changed.
- VERSIONS — Vitest 3.2.4 (parked 4.1.6), coverage-v8 3.2.4, and mocker 3.2.4 → 4.1.12. Vitest no longer uses tinypool 1.1.1. Vite 7.2.2 → 7.3.7, esbuild 0.25.12 (parked 0.28.0) → 0.28.1, affected Ajv 8.17.1 → 8.18.0, affected minimatch 9.x/10.x → 11.0.12, picomatch 4.0.3 → 4.0.4, tar 7.5.22 → 8.0.2, ExcelJS uuid 8.3.2 → 11.1.1 and unzipper 0.10.14 → 0.12.5. Parent upgrades for these fixes were tsx 4.20.6 → 4.22.3, dependency-cruiser 17.3.2 → 17.3.10, SonarJS 3.0.5 → 4.2.3, and TypeScript ESLint parser 8.48.1 → 8.73.0.
- ALERTS — GitHub reported 150 open before the merge. It refused access to the per-alert list (HTTP 403), so exact alert IDs and closure counts could not be confirmed. The npm registry audit fell from 59 findings to four, with no critical findings. That count is separate from Dependabot. Legacy `glob` and Jini's pinned Zod 3 were the two remaining packages from the supplied alert list. The registry also lists two unchanged findings outside that list, `body-parser` and `ws`.
- TESTS — Frozen install, `corepack pnpm om:check`, 119 lint-gate tests, and desktop tar/minimatch plus streaming XLSX checks passed in Cloud. [Tests](https://github.com/AINSEP/Open-Marketing/actions/runs/48736709572), [desktop-build](https://github.com/AINSEP/Open-Marketing/actions/runs/48736709537), and [E2E](https://github.com/AINSEP/Open-Marketing/actions/runs/48736709491) passed on the merged SHA.
- NEEDS — `zod` `GHSA-mrhx-c7xc-m3w5` stays at 3.25.76 for Jini UI, chat, and agentic as requested. `glob` `GHSA-c6wh-w8c3-cv3g` lost its coverage-tooling 10.5.0 path, but 7.2.3 remains under desktop packaging and ExcelJS paths. A blanket 14.x override would replace legacy callback APIs. GitHub alert numbers were unavailable.
- JINI ADD-ON — Unchanged at 0.7.11. npm publishes 0.7.14 for chat, core, agent-runtime, daemon, and protocol, but not for the other 21 declared Jini packages, whose latest version is 0.7.12. The Cloud-verified mixed-version candidate was not committed. The Zod 3 hook and filesystem access settings were untouched.
- NET LINES — +560/−1611 (net −1051). Net +23 excluding tests and the lockfile. This report is a separate docs-only commit.
