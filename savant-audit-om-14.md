# Audit 14 - Reports page out of "Soon": saved reports and CSV export

- Date: 2026-12-16
- Repository: Open Marketing (`/home/runner/work/Open-Marketing/Open-Marketing`, main `3410b783c`)
- Kind: audit / plan only. No source file was edited. No test, build or install was run.
- Scope: the Studio `/reports` route, the Measure reporting tools that feed it, saved-report persistence, CSV export, AI tools and docs.

## Verdict

The item is entirely unbuilt. There is no saved-report model, no CSV serializer, no export or saved-report tool, and `/reports` is still a Soon sketch. Measure does have real campaign-results reads (`om_measure_results`) and a sandbox-only CAC read (`om_measure_report_cac`), which is the only part of the task's evidence that already exists.

Four things block acceptance:

1. `/reports` is a placeholder route (F1).
2. Nothing persists a named Measure view (F2).
3. Nothing can produce a CSV (F3).
4. No AI tool exposes save/list/reopen/export (F4).

There are also three hazards that will bite the implementation if they are not designed for up front: the 63 KiB tool output envelope (F7), CSV formula injection from vendor/owner strings (F8), and the site-guide reference loader that silently breaks every guide topic if `/reports` is added without its required `summary` field (F13).

## Severity scale

- **Blocker**: required acceptance cannot be met without it.
- **High**: security or correctness issue, or silently wrong/unsafe behavior.
- **Medium**: integration, test or UX gap that will cause rework or a broken edge.
- **Low**: documentation, naming or polish.

## Findings

### F1 - `/reports` is a Soon placeholder, not a page - Blocker

Evidence:

- `packages/contracts/src/api/index.ts:14` - `/reports` is inside `plannedNavigationTargetSchema`.
- `apps/studio/src/pages/planned/model/sketches.ts:11` - `/reports` maps to the `report` skeleton sketch.
- `apps/studio/src/shared/navigation/index.ts:185` - `SOON_TARGETS` spreads `plannedNavigationTargetSchema.options`, so Reports is greyed with a Soon tag.
- `apps/studio/src/app/shell/Shell.tsx:57` - the route renders `PlannedPage`.
- `apps/studio/tests/planned-pages.test.ts:19` - the test pins `/reports` as one of "the five planned pages".

Impact: an owner who clicks Reports gets a sketch and "This page is not open yet."

Fix direction: promote `/reports` to a literal Studio route, remove it from the planned enum and sketch record, render a real page, and split the planned-pages test.

### F2 - No saved-report model, store or tool exists - Blocker

Evidence:

- `apps/server/migrations/` has 11 migrations; none creates a saved-report table (grep for `saved_report`, `savedReport`, `report_save` returns nothing outside this audit).
- `features/measure/src/ports.ts:1-98` - no saved-report port. The measure repo is about conversions, attribution and platform snapshots.
- `apps/server/src/om-tools/feature-services.ts:40-41` - `reporting` exposes only `results`, `enqueue`, optional `preflight` and `defaultAccount`.
- `apps/server/src/om-tools/reporting.ts:41-52` - only `om_measure_results`, `om_measure_account_default` and `om_measure_refresh` are defined.

The established pattern for owner-authored product intent is a server-owned table plus a composition module, e.g. `apps/server/migrations/0011_email_drafts.sql:1-10` and `apps/server/src/composition/email-drafts.ts:25-106`. Saved copy is planned the same way ("Server-owned, like `server_email_draft`", `development/queue-1210/briefs/ins-j6-saved-text.md`).

Impact: no named report can be saved, listed or reopened.

### F3 - No CSV export path exists - Blocker

Evidence:

- `apps/server/src/om-tools/reporting.ts:17` - `const reportActions = { export: false, ... }`.
- `apps/server/src/om-tools/reporting.ts:21` - the strict output schema pins `export: z.literal(false)`.
- `apps/server/src/om-tools/reporting.ts:29` - the capability text promises that reading results "does not ... export ... a report".
- The only CSV-related dependency is the parser `csv-parse` (`package.json:36`); there is no writer, and no `csv`/`export` tool exists in `apps/server/src/om-tools/`.
- `apps/studio/src/pages/measure/` has no export control; the only persisted UI state is a refresh receipt (`apps/studio/src/pages/measure/model/measure.hooks.ts:32,129`).

Impact: acceptance "export CSV" is unmet.

### F4 - No AI tools for save/list/reopen/export - High

Evidence:

- `apps/server/src/om-tools/reporting.ts:41-52` - no `om_reports_*` tool.
- `content/agent-plugins/om-playbook/skills/om-playbook/references/reports.json:6` - `"tools": []`.
- `content/agent-plugins/om-playbook/skills/om-playbook/references/reports.json:4-5` - status is `"not built yet"` and the explanation tells the assistant not to claim a report was saved.
- `content/agent-plugins/om-playbook/skills/om-playbook/SKILL.md:6` - `/reports` is listed as a planned page and the assistant is told to say "not built yet".

Impact: the assistant cannot save, list, reopen or export a report, and its own instructions currently forbid claiming it can.

### F5 - A Measure view is ephemeral; there is no save control - High

Evidence:

- `apps/studio/src/pages/measure/ui/MeasurePage.tsx:18-27` - the form (connection, account, start, end) plus Load/Refresh/Check status.
- `apps/studio/src/pages/measure/model/measure.hooks.ts:40-41` - form/follow-up are component state.
- `apps/studio/src/pages/measure/model/measure.hooks.ts:32,129,222` - only a refresh receipt and its query are kept in `localStorage`, and only to restore the form after a refresh.

Impact: the exact view an owner builds disappears on navigation; there is nothing to name.

### F6 - The results view is private to MeasurePage, so a Reports page cannot reuse it - High

Evidence:

- `apps/studio/src/pages/measure/ui/MeasurePage.tsx:42-66` - `Results` is a local, non-exported function.
- `apps/studio/src/pages/measure/ui/MeasurePage.tsx:68-75` - row rendering is local too.
- `apps/studio/src/pages/measure/model/measure.hooks.ts:60-70` - `resultsDisplay` is local and non-exported.

Impact: a second page either duplicates the table and display rules (drift, double i18n work) or must first extract a shared view. Duplication is the likely accidental outcome.

### F7 - The 63 KiB tool envelope cannot carry a full CSV export - High

Evidence:

- `apps/server/src/om-tool-schema.ts:17-21` - `toolOutputMaxBytes = 64512`; every tool output is refined through `fitsToolOutput`.
- `apps/server/src/om-tools/invocation.ts:9-11` - the tool output schema is `boundedJsonSchema` plus that refinement.
- `packages/contracts/src/api/index.ts:113-116` - `boundedJsonSchema` is at most 64 KiB serialized.
- `features/measure/src/reporting/campaign-results.ts:14` - a result may contain up to 5,000 campaign rows.
- `packages/contracts/src/metrics/index.ts:6,39-42` - metric values are strings up to 38 digits, and IDs are up to 256 characters (`packages/contracts/src/values/index.ts:3`).

A campaign row is a few hundred bytes of JSON; 5,000 rows are well over a megabyte. Even a compact CSV row (campaign ID + five metrics + leads) is tens of bytes, so a worst-case 256-character ID with 38-digit metrics is roughly 700 bytes. The envelope holds on the order of 100-1,000 rows depending on ID size. This also means `om_measure_results` itself cannot return a large account's report (a few hundred campaigns already approach 63 KiB), before any export work.

Impact: "export CSV" cannot mean "return the whole file" through the tool transport. The plan must choose bounded-but-explicit output, cursor pages, or a byte-download route (F15). Silent truncation is not acceptable.

### F8 - CSV formula injection is unhandled and unplanned - High (security)

Evidence:

- `packages/contracts/src/values/index.ts:3` - `idSchema` is only `z.string().min(1).max(256)`; it permits `=`, `+`, `-`, `@`, tab, CR, quotes, commas and newlines.
- `packages/contracts/src/values/index.ts:148` - `campaignKeySchema.vendorCampaignId` uses that schema, so vendor campaign IDs are tainted strings.
- Saved-report names are owner input and will be at least as free-form.
- There is no CSV writer that could already handle this (F3).

RFC 4180 quoting alone does not stop spreadsheet formula execution. A cell beginning with `=`, `+`, `-`, `@`, tab or CR (and, in some spreadsheets, after leading whitespace) can run as a formula when the file is opened. The serializer must neutralize those cells in addition to quoting, and the tests must use hostile IDs such as `=HYPERLINK("http://x","y")`, `+1`, `-1+2`, `@SUM(A1)`, a leading tab and a CR-prefixed value.

Impact: an exported file opened in Excel/Sheets could execute a formula supplied by a vendor's campaign ID. This is a stored-to-export injection path.

### F9 - New read tools are not in the Studio's READ_POST list - High

Evidence:

- `apps/studio/src/shared/api/http.ts:245` - only `om_measure_results` and `om_chart_providers_list` are sent as `READ_POST`.
- `apps/studio/src/shared/api/http.ts:96-106` - for a `READ_POST` interruption the message is "Loading saved results timed out"; for anything else the interrupted call is treated as a write with "outcome unknown".

Impact: if `om_reports_list`, `om_reports_get` or `om_reports_export` are called as ordinary POST, a timeout tells the owner the outcome is unknown (write semantics) and may push them to re-check a write that never happened. Add every read-only reports tool to that list (or derive the list from a single read-name constant).

### F10 - Saved reports must be workspace-scoped, revisioned and capped - High

Evidence (the pattern to reuse):

- `apps/server/src/composition/email-drafts.ts:25` - `scopeValues` carries `ownerId` and `workspaceId` into every statement.
- `apps/server/src/composition/email-drafts.ts:8` - revision-bearing key.
- `apps/server/src/composition/email-drafts.ts:44-49` - update is `WHERE ... revision=$6` with the prior revision, returning a conflict when stale.
- `apps/server/src/composition/email-drafts.ts:73-79` - keyset list with `limit + 1` and a cursor.

Impact if skipped: a report saved in one workspace could be read or overwritten in another (the SQL scope is the only isolation), and two tabs could silently overwrite each other. Also cap rows per workspace (the saved-copy plan uses 2,000) so the list and table stay bounded.

### F11 - Reopen semantics are unresolved (stale dates, revoked connection) - Medium

Evidence:

- `packages/contracts/src/metrics/index.ts:53-54` - a reporting window is two exact ISO dates, at most 366 days (Measure further limits it to 31, `features/measure/src/reporting/metrics.ts:9`).
- `features/measure/src/reporting/metrics.ts:112-115` - results match on day range, plugin, account and grain; `connectionId` is provenance, not identity.
- `apps/studio/src/pages/measure/model/measure.hooks.ts:222-229` - the form is restored from a stored receipt only for a visible connection.

A saved report that stores exact dates will show an old period when reopened next month. Because results ignore `connectionId`, a report can still read persisted metrics after a reconnect, but a Refresh needs a live admitted connection (`apps/server/src/composition/reporting.ts:103-108`). The page must distinguish "reopen saved results" from "refresh", show the saved period explicitly, and offer edit/update/delete when the connection is gone. Relative windows ("last 7 days") would silently change the meaning of a saved report and should be an explicit owner decision, not a default.

### F12 - Sample mode has no handlers for the new tools - Medium

Evidence:

- `apps/studio/src/shared/api/sample.ts:241-252` - `tool` handles a few known names and otherwise returns `invalid()`; the action map at `:235-239` only contains addon actions.
- `apps/studio/tests/support/studio.ts:31` - the shell test host uses `createSampleStudioApi`.

Impact: the Reports page in sample mode would show a failure for every saved-report or export call. Add deterministic sample handlers (empty saved list, a fixture saved report, a small CSV) or an explicit sample-mode empty state.

### F13 - The reports help reference is not wired, and wiring it naively breaks the whole site guide - Medium

Evidence:

- `apps/server/src/site-guide-references.ts:4-25` - `siteGuideRoutes` has 17 topics and no `reports` entry.
- `apps/server/src/site-guide-references.ts:25` - each reference must have `summary`.
- `content/agent-plugins/om-playbook/skills/om-playbook/references/reports.json:1-8` - the file has no `summary` field (it has `status` and `approval` instead).
- `apps/server/src/site-guide-references.ts:31-41` - all requested topics are read in one `Promise.all`; one parse failure returns `undefined` for the whole catalog.
- `apps/server/tests/site-guide.test.ts:123,133` - the tests pin 17 topics.

Impact: adding `"reports": "reports"` without first adding `summary` makes every site-guide topic unavailable, not just Reports. The test count also has to move to 18.

### F14 - i18n and FSD rules constrain where the Reports page can live - Medium

Evidence:

- `apps/studio/tests/pages-i18n.test.ts:40-49` - dictionaries are keyed by source folder; `measure` is `pages/measure`, and there is no `reports` entry.
- `apps/studio/tests/pages-i18n.test.ts:113-119` - every dictionary must have exactly the non-English locales and identical keys/placeholders.
- `development/scripts/boundaries.mjs:50-58` - a `pages/reports` slice cannot import `pages/measure` (same layer, different slice); `:69` - the Studio cannot import `@open-marketing/measure` at all (type-only imports included).
- `apps/studio/src/pages/measure/model/measure.hooks.ts:14-15` - the Studio already re-declares the Measure query schema locally because it cannot import it.

Impact: a separate `pages/reports` slice would have to duplicate the query schema, results schema, display projection and the results table, plus a full new dictionary for all 21 non-English locales. Keeping the Reports UI in the `pages/measure` slice reuses all of it. That is an architecture choice the plan must make explicitly.

### F15 - No HTTP byte-download route is planned for a full CSV - Medium (owner decision)

Evidence:

- `apps/server/src/inbound/route-parity.ts:81-84` - byte downloads are an explicit exempt category (media, charts, Calendar, credential assets, run documents).
- `apps/server/src/inbound/route-parity.ts:36-37` - the exact mounted route set is extracted and every route must be classified.
- `apps/server/src/inbound/media.ts:80-85` - the existing pattern for an owner-only byte response with `content-disposition`.
- `apps/server/migrations` / `apps/server/src/composition/migrations.ts:24-43` - integrations are appended to a global manifest, one owner.

Impact: if the owner wants a guaranteed-complete CSV download in the Studio, it needs a new owner route, a route-parity exemption and a Studio download helper. If a bounded tool is enough, no route is needed but large reports cannot be exported in full (F7).

### F16 - "Saved report" already means persisted Measure results - Low (naming)

Evidence:

- `apps/studio/src/pages/measure/ui/MeasurePage.tsx:45` - the results table heading is "Saved results".
- `apps/studio/tests/pages.ctests-1201.test.ts:199` - a test calls the results payload "a saved report" ("refuses a saved report returned for a different account").
- `apps/studio/tests/measure.tdd-1201.test.ts:116` - "loads the saved report on explicit retry".

Impact: the new feature also calls its named definition "saved report". Recommend naming the table "Campaign results" (the tab already says that) and reserving "Saved report" for the named definition. Otherwise the UI and tests will be ambiguous.

### F17 - The CAC report is a sandbox fixture, not a production report source - Medium

Evidence:

- `apps/server/src/om-tools/measure.ts:28-32` - capability text is "CAC reporting (local sandbox-account fixtures)" and the output is tagged `dataSource: 'sandbox_fixture'`.
- Measure's CAC path divides one platform snapshot by OM-attributed conversions (`features/measure/src/reporting/report.ts:8-24`) and its README calls HTTP/studio/CLI surfaces deferred (`features/measure/README.md:109`).

Impact: the Reports page and its saved reports should be built on `om_measure_results`, not on the sandbox CAC tool, and must not present fixture CAC as real. Including CAC would need its own real adapter and an owner decision.

### F18 - Reports route copy promises sharing that this item does not build - Low

Evidence:

- `apps/studio/src/shared/navigation/index.ts:137` - description "Shareable summaries built from Measure."
- `apps/server/src/om-tools/reporting.ts:17` - `share: false` (and `schedule: false`).

Impact: after the page ships, "Shareable" over-promises. This item's acceptance is save/list/reopen/export only. Either change the copy to "Saved summaries built from Measure." or keep sharing explicitly out of scope and say so in the page.

### F19 - Measure docs still say the studio/HTTP surfaces are deferred - Low

Evidence:

- `features/measure/README.md:107-109` - "HTTP/studio/CLI surfaces ... are deferred."
- `features/measure/HANDOFF.md` - handoff is a historical measure lane, not this work.

Impact: docs will contradict the shipped page. Update when the feature lands.

### F20 - The saved-results fast path is inconsistent with new report tools - Medium

Evidence:

- `apps/server/src/composition/index.ts:535-536` - `om_measure_results` is served directly even while plugin discovery is in flight, because it only needs persisted data.
- `apps/server/src/om-tools/index.ts:37-40` - the same special case inside the catalog builder.

Saved report list/get/save/delete and export also need only persisted data (export re-runs `reporting.results`, which is local SQL). If they are not in the fast path, the Reports page can hang on unrelated MCP discovery while Load works. Group them under one fast-path name set.

### F21 - No export evidence or observability is planned - Medium

Evidence:

- `features/measure/src/reporting/metrics.ts:51-59` - the existing reporting boundary emits an observer event with operation, outcome and correlation/trace/run IDs.
- `apps/server/src/composition/reporting.ts:139-141` - the weekly seed observes its outcome without payloads.
- `features/measure/migrations/0001_measure.sql:44-51` - the egress audit table exists for conversion delivery, not for owner reads.

Impact: an export of lead and spend data should leave a redacted observer event (report ID, row count, byte count, outcome; never the CSV). Saved-report create/update/delete should be observable too. Do not put the CSV or campaign data in the event.

### F22 - Stored saved-report JSON must be re-validated on read - Medium

Evidence:

- `apps/server/src/composition/email-drafts.ts:20-23` - a stored payload is parsed with its zod schema before use.
- `features/measure/src/reporting/campaign-results.ts:12-18` - the results/query shapes are strict.
- `development/COMMON.md` rule 9 - parse at boundaries; third-party/stored output is tainted until validated.
- `apps/server/src/om-tools/service-definition.ts:20-22` - the tool boundary re-parses every input.

Impact: a saved query read from SQL must be parsed with `campaignResultsQuerySchema` before it is used to read metrics or build a CSV; never pass raw `JSON.parse` output into the reporting service. Same for the tool output.

## 5 Whys

1. Why can't the Reports page save or export a Measure view? There is no saved-report store, no CSV serializer and no tool for either.
2. Why is there no store or tool? Measure's reporting work stopped at read-only campaign results; its public surface explicitly defers HTTP/studio/CLI and product-intent tables were never assigned to Reports (`features/measure/README.md:107-109`, `apps/server/src/om-tools/reporting.ts:17-21`).
3. Why was Reports admitted without them? The route was added as a navigation placeholder (a sketch and a Soon label) so the sidebar could be complete before the work existed (`packages/contracts/src/api/index.ts:14`, `apps/studio/src/pages/planned/ui/PlannedPage.tsx:12-18`).
4. Why did the placeholder survive? Nothing requires a Soon page to have an owning contract, backlog item or data model; the playbook simply says "not built yet" (`content/agent-plugins/om-playbook/skills/om-playbook/SKILL.md:6`).
5. Why does that matter for this item? The first real work therefore has to invent the persistence, export format, AI surface and page at once, against a tool envelope (63 KiB) that cannot carry the export it is asked for.

**Root:** a navigation-only placeholder was admitted for Reports before any owning contract existed for saved views or exports, so Measure's read-only reporting surface has no writable product-intent store, no serialization format and no AI tools to build the page on.

## Fix plan

Nine small units. Each is independently shippable, and each starts with a reproducing test (owner rule). `Root:` text for the commits: the line above, shortened to one sentence.

### U1 - Promote `/reports` to a real route (contracts + Studio routing)

Goal: Reports stops being a planned page; the route renders a real component.

Files:

- `packages/contracts/src/api/index.ts` - remove `/reports` from `plannedNavigationTargetSchema` (`:14`), add `z.literal("/reports")` to the `studioNavigationTargetSchema` union (`:17`).
- `apps/studio/src/pages/planned/model/sketches.ts` - remove the `/reports` key (`:11`); `SKETCH_LAYOUT` is a `Record<PlannedNavigationTarget, ...>`, so the typecheck forces this.
- `apps/studio/src/shared/navigation/index.ts` - no target-list edit needed (`:164` keeps `/reports`), but `SOON_TARGETS` (`:185`) now excludes it automatically.
- `apps/studio/src/app/shell/Shell.tsx` - add an explicit `shell.target === "/reports"` render (`:57` is the placeholder render).
- `apps/studio/src/pages/measure/index.ts` - export the new page (U6).

Tests (red first):

- `apps/studio/tests/planned-pages.test.ts:14-25` - drop `/reports` from `pages` and rename the "five planned pages" test to four.
- `packages/contracts/tests/assistant.test.ts:37` - `/reports` still parses (no change expected, but run it).
- `apps/studio/tests/navigation.test.ts:76` - the sidebar target list is unchanged.
- New: a Shell test asserting `#/reports` shows a real heading and no Soon note.

Acceptance: F1.

### U2 - Extract the shared results view inside the measure slice

Goal: one table/display implementation for Measure and Reports.

Files:

- `apps/studio/src/pages/measure/ui/MeasurePage.tsx:42-75` - move `Results`, `ResultRow`, `renderObservation` into e.g. `apps/studio/src/pages/measure/ui/MeasureResults.tsx`.
- `apps/studio/src/pages/measure/model/measure.hooks.ts:60-70` - move `resultsDisplay` (and its `Copy`/schema types) into e.g. `model/results-display.ts`.
- Export both from `apps/studio/src/pages/measure/index.ts`.
- Keep the component tree and aria labels identical so existing tests stay meaningful.

Tests:

- Existing `apps/studio/tests/measure.test.ts` and `measure.tdd-1201.test.ts` must pass unchanged (proves no behavior drift).
- New focused test that Measure and Reports render the same table for the same payload.

Acceptance: F6, and it is a prerequisite for U6.

### U3 - Saved-report store and tools (server)

Goal: a named Measure view is persisted, listed, read, renamed/updated and deleted in workspace scope.

Files:

- Migration: `apps/server/migrations/0012_saved_reports.sql` (name/number assigned by the integrator; do not renumber, see `apps/server/src/composition/migrations.ts:24-43`). Proposed shape:

  ```sql
  CREATE TABLE server_saved_report (
    owner_id TEXT NOT NULL,
    workspace_id TEXT NOT NULL,
    report_id TEXT NOT NULL,
    revision INTEGER NOT NULL CHECK(revision > 0),
    name TEXT NOT NULL,
    query_json TEXT NOT NULL CHECK(json_valid(query_json) AND length(CAST(query_json AS BLOB)) <= 4096),
    created_at BIGINT NOT NULL CHECK(created_at >= 0),
    updated_at BIGINT NOT NULL CHECK(updated_at >= 0),
    PRIMARY KEY(owner_id, workspace_id, report_id),
    UNIQUE(owner_id, workspace_id, name)
  );
  CREATE INDEX server_saved_report_list ON server_saved_report(owner_id, workspace_id, report_id);
  ```

- `apps/server/src/composition/saved-reports.ts` - `bindSavedReports({ unit, clock, ids, observer })` with `save`, `list`, `get`, `remove`; follows `email-drafts.ts:25-80` (scope values, revision update, keyset list) and caps rows per workspace.
- `apps/server/src/om-tools/reports.ts` - `om_reports_save`, `om_reports_list`, `om_reports_get`, `om_reports_delete`; strict zod schemas; read tools are `policy: 'read'`, save/delete are `policy: 'write'` with `sideEffects: 'local-record'`.
- Wire `apps/server/src/om-tools/feature-services.ts:40-41`, `apps/server/src/om-tools/index.ts:12-29`, `apps/server/src/composition/index.ts:505-520`, and the migration manifest.
- Validate the stored query with `campaignResultsQuerySchema` on write and on read (`features/measure/src/reporting/metrics.ts:12`).

Tests (red first, new `apps/server/tests/saved-reports.test.ts`):

- Save then get returns the exact query and a revision.
- Update with the prior revision succeeds; a stale revision is `conflict`, not an overwrite.
- Duplicate name is `conflict`; a foreign workspace sees an empty list and `forbidden` on get/update/delete.
- List is keyset-paged and bounded; the per-workspace cap returns `limit_exceeded`.
- A tampered `query_json` is rejected on read, never passed to reporting.
- Restart (close/reopen the SQLite fixture) preserves rows, following `p1-reporting-runtime.test.ts:80-120`.

Acceptance: save, list, reopen (definition), AI tools.

### U4 - CSV serializer (pure)

Goal: one tested, safe CSV representation of `CampaignResults`.

Files:

- `apps/server/src/composition/report-csv.ts` (or `features/measure/src/reporting/csv.ts`; see decision D2). Pure function `campaignResultsCsv({ results, maxBytes })`.
- Rules: fixed header; CRLF; always quote; double embedded quotes; neutralize formula-leading cells (including after leading whitespace); distinguish `null` (`unavailable`) from absent (empty) from `"0"`; never call `Number()` on micros; include currency/timezone and coverage columns; stop on a row boundary and return `truncated: true` (or fail with `limit_exceeded`, decision D1); never emit a partial row.

Tests (red first, new `apps/server/tests/report-csv.test.ts`):

- Hostile IDs: `=HYPERLINK(...)`, `+1`, `-1+2`, `@SUM(A1)`, leading tab, CR, embedded quote/comma/newline, Unicode.
- Empty results -> header only, `rows: 0`, complete.
- `null` vs absent vs `"0"`.
- 38-digit metric strings survive byte-for-byte.
- Byte budget boundary: the last full row fits; the next does not; `truncated` is explicit.
- No formula cell appears unescaped in the output.

Acceptance: export CSV (data layer).

### U5 - Export tool with evidence

Goal: the AI (and the page) can export a saved report as CSV through one tool.

Files:

- `apps/server/src/om-tools/reports.ts` - `om_reports_export` input `{ reportId }`; read the saved report, re-run `reporting.results` with the exact stored query, serialize (U4).
- Output envelope: `{ reportId, revision, query, rows, csv, complete, truncated, currency, timezone, generatedAt }`; validate with a strict schema before returning.
- `apps/server/src/composition/saved-reports.ts` - bind the export to `reporting.results` and `observer`; emit `server.reports.export` with report ID, rows, bytes and outcome (never the CSV).
- Fast path: extend the `om_measure_results` special case (`apps/server/src/composition/index.ts:535-536`, `apps/server/src/om-tools/index.ts:37-40`) with the saved-report tool names so the page does not wait for MCP discovery.
- On truncation return an explicit message telling the owner to narrow the period or use the Studio download (if U7 lands).

Tests:

- Export uses the stored query exactly and rejects a results payload for a different query (mirror `apps/studio/src/pages/measure/model/measure.hooks.ts:33-35`).
- A foreign/missing report is `forbidden`/`not_implemented`, never empty success.
- Results failure propagates; no CSV is returned on failure.
- Output is under `fitsToolOutput`; truncation is explicit.
- Observer receives no CSV/campaign text.

Acceptance: export CSV, AI tools.

### U6 - Reports page and Measure save control (Studio)

Goal: the owner can save a view by name, see saved reports, reopen one and export it.

Files (all inside the measure slice to reuse U2 and the local schemas, F14):

- `apps/studio/src/pages/measure/ui/ReportsPage.tsx` and `apps/studio/src/pages/measure/model/reports.hooks.ts`.
- Page: saved-report list (name, plugin/account, period, revision), selected report results (U2), buttons Export CSV / Open in Measure / Rename / Delete, empty and error states.
- `#reports?report=<id>` via `useHashSelection` (`apps/studio/src/shared/navigation/hash-selection.hooks.ts:9-14`) for selection; `<a href="#measure?report=<id>">` for "Open in Measure".
- `apps/studio/src/pages/measure/ui/MeasurePage.tsx` - add a "Save as report" control next to Load/Refresh, with a bounded name input; on `#measure?report=<id>` read `om_reports_get` and prefill the form (do not auto-refresh).
- `apps/studio/src/shared/api/http.ts:245` - add the new read tool names to the READ_POST set.
- `apps/studio/src/shared/api/sample.ts:241-252` - sample handlers (empty list, one fixture report, a small CSV).
- `apps/studio/src/styles.css` - reuse `.measure-*` classes; add only what the list needs.
- `apps/studio/src/pages/measure/measure-i18n.ts` - every new literal key in all 21 non-English locales (22 with English) (the pages-i18n test enforces exact key/placeholder parity, `apps/studio/tests/pages-i18n.test.ts:113-119`).

Tests (red first, `apps/studio/tests/reports.test.ts` plus additions to `measure.test.ts`):

- Save a valid view, then list shows it; a stale save shows the conflict message.
- Reopen loads results only for the exact saved query; a mismatched payload is refused (reuse the regression style at `pages.ctests-1201.test.ts:199-209`).
- Export calls the export tool and triggers a download of the returned CSV (stub `URL.createObjectURL`).
- Empty list, tool unavailable, missing connection and sample mode each show a distinct, honest state.
- No Soon note; the page is reachable from the sidebar.

Acceptance: all four bullets.

### U7 - Full CSV download for the Studio (optional, owner decision D1)

Goal: guarantee a complete CSV even when it exceeds the tool envelope.

Files:

- Owner byte route, e.g. `GET /api/reports/:id/export.csv` in `apps/server/src/inbound/owner.ts` (and `apps/server/src/cli/http.ts:28-77` if it joins the route table).
- `apps/server/src/inbound/route-parity.ts:81-84` - classify it as `bytes-download` with a clear detail; no tool binding is required for exempt byte routes.
- `apps/studio/src/shared/ui/` - a small download helper.
- Reuse the U4 serializer; one results read per request; `content-disposition` filename from the sanitized report name (pattern: `apps/server/src/inbound/media.ts:80-85`).

Tests: owner-only auth; foreign report 404/403; content type and disposition; exact bytes equal the serializer output; route parity passes.

If declined: keep the U5 bounded export and state the row limit in the UI. Do not silently truncate.

### U8 - AI guide, playbook and docs

Goal: the assistant knows how to use the tools; the help catalog tells the truth.

Files:

- `content/agent-plugins/om-playbook/skills/om-playbook/references/reports.json` - add required `summary`, change status, list the new tools, rewrite the explanation (no "not built yet", no share claim).
- `apps/server/src/site-guide-references.ts:4-25` - add `"reports": "reports"`; this requires the `summary` first (F13).
- `apps/server/tests/site-guide.test.ts:123,133` - 17 -> 18 topics.
- `content/agent-plugins/om-playbook/skills/om-playbook/SKILL.md:6` - remove `/reports` from the planned list; add a short "Save and export a report" workflow next to "Read Campaign Results" (`:55-59`).
- `content/agent-plugins/om-playbook/skills/om-playbook/references/measure.json` - keep it accurate; add `om_measure_results`/`om_measure_refresh` if the reference is meant to be exhaustive (currently it is not).
- `apps/server/src/om-tools/input-examples.ts` - examples for the new tools.
- `features/measure/README.md:107-109` - update the deferred-surface sentence when the page ships.

Tests: `apps/server/tests/site-guide.test.ts`, `apps/server/tests/bundled-skill-content.test.ts`, and any playbook reference test.

### U9 - Verification

- `corepack pnpm om:check` (lint, boundaries, all typechecks).
- `corepack pnpm --filter @open-marketing/measure test`
- `corepack pnpm --filter @open-marketing/studio test`
- `corepack pnpm --filter @open-marketing/server test`
- Targeted files only while iterating, per the hard rules.

## Acceptance mapping

| Acceptance | Units |
| --- | --- |
| Save a Measure view as a named report | U3, U6 |
| List and reopen saved reports | U3, U6 |
| Export CSV | U4, U5, (U7) |
| AI tools for the same | U3, U5, U8 |
| Tests | every unit's red-first list |

## Owner decisions

- **D1 - Full export delivery.** Bounded tool only (simple, but large reports truncate), cursor pages (complete but repeated reads can mix restatements), or a byte-download route (complete and consistent, more surface). Recommendation: U5 bounded tool for the AI plus U7 byte route for the Studio. Do not silently truncate in any option.
- **D2 - CSV schema.** Recommendation: raw values, one header row, columns `Campaign, Spend (micros), Currency, Impressions, Clicks, Platform conversions, OM verified leads, Lead source, Coverage, Missing days`; period and report name go in the filename/envelope; `null` -> `unavailable`, absent -> empty. Alternative: localized display values (rejected: lossy and locale-dependent).
- **D3 - Saved window semantics.** Recommendation: store the exact days (a view is a view), show them prominently, and let the owner edit and update. Relative windows are a later feature and need their own decision.
- **D4 - Name uniqueness.** Recommendation: trimmed 1-120 characters, unique per workspace, `conflict` on duplicate. No silent overwrite by name.
- **D5 - Page placement.** Recommendation: `apps/studio/src/pages/measure/` (same slice) because of F14. A separate `pages/reports` slice needs duplicated schemas/table plus a full dictionary.
- **D6 - Save entry point.** Recommendation: save from Measure (where the view is built), manage from Reports.
- **D7 - Share/schedule.** Explicitly out of scope for this item (`apps/server/src/om-tools/reporting.ts:17`); keep the claims false and fix the route copy (F18).
- **D8 - Delete semantics.** Recommendation: hard delete of the named definition with `expectedRevision`; it is owner-authored preference data, not audit evidence. Emit an observer event.

## Non-goals

- Sharing or scheduling reports.
- Live CAC reporting (the current CAC tool is a sandbox fixture, F17).
- Browser-data import.
- Any new vendor integration or vendor name in core.
- Reworking `om_measure_results`' envelope limit beyond what export needs.

## Verification status

- Read-only source inspection only: `grep`/`nl` over the checkout.
- No test, typecheck, build, lint or install was run: this checkout has no `node_modules`, and the runner has Node 22.23.5 while the repository pins 24.2.0 (`.node-version`, `package.json:7-10`). Every behavioral claim above is a code-reading claim; the plan's red-first tests are what will prove them.
- No source file was modified. The only file written is this audit.
