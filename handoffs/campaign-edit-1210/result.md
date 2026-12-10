# Job 1 · Campaign detail and local edits

Base: `om/overnight-1130` at `81f4e5cb629f1f2356bcd8a375fd4b12712c281b`.
Handoff branch: `om/campaign-edit-1210`. No merge or provider mutation.

## Contracts as built

- S1. Local Draft and Paused accept 0–20 ads. Each supplied ad must contain an image, a link, or both. Supplied images must be distinct, owned, and match their digest. Drafts still require a target and cannot set a daily limit. Local Paused can omit targets. Shared launch v2 remains strict.
- S2. Optional nonnegative revision in the existing record JSON. Absent means 0. No migration, schema version bump, journal, or tombstone.
- S3. The shared repository port uses scoped update/delete CAS. SQLite updates only the campaign, revision, and a supplied daily limit patch. Draft-to-Paused increments revision, and creation identity stays unchanged. The memory adapter follows the same contract.
- S4. Campaign list publishes daily limit, schedule, and objective. Detail adds revision, readiness gaps, countries, ads, target account IDs, and saved local state. HTTP, MCP, CLI, and Studio use the pure schemas in `@open-marketing/campaign-wire`.
- S5. Runtime catalog commands `om_campaign_update`, `om_campaign_duplicate`, and `om_campaign_delete` return campaign ID, revision, and local state. Update and duplicate have no card. Delete requires one exact, irreversible owner card. CLI uses its existing tool transport.
- S6. The caller-owned deployment check fails closed. Pending and dispatching send operations are checked again on the same SQLite lease as CAS. Send review freezes campaign revision and settings, and execution rechecks both before enqueue and egress.

## Reuse and boundaries

COMMON §§1–4, 6–10 and 13 govern this slice. The feature owns the local decisions, the server owns the ports and the single approval policy, and Studio uses the shared wire schemas without importing the backend feature. Studio reuses the Jini admin-kit controls, ConfirmDialog (which owns the confirmation controller), dirty guard and serial writes, plus OM's existing tool-operation review. The installed Jini Entity datetime helpers round-trip UTC strings only and do not accept an IANA zone. The editor uses native date fields and Jini's zone-aware timestamp formatting, preserving exact epochs for untouched dates. The planned cuts are unchanged, including no provider controls, no new CLI subcommands, and no new migration.

Roll forward with the new reader and writer together. An older reader rejects records carrying the new revision or incomplete ads. Old pending send reviews without the new frozen revision must be requested again.

## Cloud test witnesses

- `features/campaigns/tests/save-local.test.ts` · “saves image-free Draft and local Paused without Media and keeps launch strict.” Red on local schema rejection, green with unchanged strict launch validation.
- `features/campaigns/tests/contract/port-suites.ts` · “updates and deletes neutral records by scoped revision without changing creation identity” and “promotes one local draft without overwriting its dates, cap, or other owners.” Red on missing CAS methods and promotion revision, green in SQL and memory.
- `apps/server/tests/campaign-launch.test.ts` · “refuses a reviewed deployment when only the stored local limit changes,” “catalog refuses update/delete without a card for a deployed campaign,” and “blocks edits and deletes while an exact send review is pending and records only its cancellation.”
- `apps/server/tests/owner-api.test.ts` · “projects only saved deployment evidence onto neutral campaign rows.” Red on absent summary settings, green on the shared HTTP and CLI projections.
- `apps/studio/tests/domain-pages.test.ts` · “distinguishes local pause, platform pause and active campaigns from snapshot rows.” Red on launch being offered on the list, green with a link and detail-only launch.
- `development/e2e/scenarios/campaign-detail-edit.json` · red at the missing campaign card. `campaign-incomplete-draft.json` · red at the first owner save with `invalid_input`.

Campaigns and focused Studio: 330 passed. Focused server: 19 passed. The full campaign-launch suite also passed all 33 and the CLI suite passed all 100. Typechecks for all three affected packages and changed-file ESLint passed. A broader server run hit boot smoke timeouts. Its two catalog regressions were fixed and rerun in the passing focused set.

Chromium final evidence: 61-campaign and 62-campaign passed. The edit case verified the same campaign ID at $5 and $8 with no edit card, Studio save and discard at mobile width, stale edit protection, a new local Paused copy, and one exact card per delete request. Cancel kept the copy and Allow removed it. The incomplete case verified both local states, the server-authored reason, zero cards, and zero deployment jobs.

Production code and playbook guidance net +707 lines, excluding tests, handoff notes, and package metadata.

## CI follow-up

The Studio localization pass found an obsolete empty-state key inherited by Media Sharing and six values that duplicated English without an exception. The campaign canvas test still looked for an article after the card became a single link. The architecture gate also rejected importing backend schemas from Studio and the CLI. Pure DTOs now live in the shared campaign-wire package. Local planning, storage, and the strict launch contract retain their existing rules.
