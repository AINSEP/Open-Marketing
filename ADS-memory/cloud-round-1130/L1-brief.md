CODEX CLOUD VARIANT of build job L1 (experiment: the same brief runs locally too; a blind reviewer compares). Base commit 175bbfc78df3 on branch om/cleanup-1025.
Differences from the local run: (1) here you MAY run the tests and typecheck for the packages you touch (package-scoped, not the whole monorepo), and should fix what they show; (2) the approved brief is inlined at the end of this file instead of read from ADS-memory/.local-artifacts, which isn't in git; (3) /Users/la/... paths (Tovu, Jini source, OSS docs) don't exist here, so use the installed node_modules for Jini. Commit your work on this task's branch when done. Everything else in the brief applies unchanged.

BUILD job L1 for Open Marketing (repo /Users/la/Programming/Open-Marketing). Build ONLY the section "Job L1: core per-account lane (M). Wave 1" of ADS-memory/.local-artifacts/codex-runs/2026-11-30-ad-limits-plan/approved-plan.md. Read that whole file first: its 'Verified facts', 'Cut' and 'Run order' sections bind you too. The reviewer-approved brief wins over 2026-11-30-ad-limits-plan/plan.md, which is background only.

Other build jobs run in parallel in the same checkout. Edit only the files your section lists. If you need any other file, stop and report it under NEEDS.

Owner answers (2026-11-30, coordinator applying the recommended defaults):
- The first live ad is created PAUSED by OM. The owner switches it on and off in Meta Ads Manager. Job M5 is NOT built.
- If a deploy fails partway, OM lists the leftover paused objects by ID for the owner to archive. Automatic reuse is deferred.
- Deferred: the Google daily-operations counter, status snapshots in the DB, the ad-to-recipe index and Meta batch writes.
- The old sandbox-only metrics tables may be dropped instead of migrated.


Progress: keep progress.md in ADS-memory/.local-artifacts/codex-runs/2026-11-30-build-L1/ and update it after every finished item. If it already exists, this is a retry: continue from the first unfinished item and never redo or revert finished ones.
End: run ONE package-scoped typecheck for each package you touched, with nice -n 15, sending output to a log in your job dir and reading only its tail. One re-run is allowed after fixes. NO tests, om:check, builds or installs. Tests are WRITTEN, not run.
Final report (also your last message): CHANGED FILES, TESTS WRITTEN, CONTRACTS, MIGRATIONS, TYPECHECK RESULT, DISPUTED, DEFERRED, NEEDS, net lines added and removed.

=== Binding context (ctx-1130.md) ===
# Context for every Open Marketing Codex job, 2026-11-30 (binding)

## Repo and state
- Repo: /Users/la/Programming/Open-Marketing. Branch `om/cleanup-1025` at 175bbfc7. Uncommitted owner files (`ADS-memory/todos.md`, `ADS-memory/reports/2026-11-16-competitive-recon/`) must never be touched.
- Engineering contract: `development/COMMON.md`.
- Architecture: `ADS-memory/reports/2026-10-01-om-target-architecture-v2.md`.
- Entry rules: `AGENTS.md`.
- The plan the owner approved: `ADS-memory/reports/2026-11-16-competitive-recon/09-feature-list-and-decisions.md`. Read the "Feature list", "Cheapest first steps" and "Owner decisions" sections.
- Meta facts and known gotchas:
  - `OSS-Marketing-Repos/docs/2026-11-16-meta-ads-path-architecture.md` (absolute: /Users/la/Programming/OSS-Marketing-Repos/docs/), read with its "[Fable review]" corrections
  - `content/agent-plugins/meta-ads/skills/meta-ads/SKILL.md`
  - `ADS-memory/.local-artifacts/codex-runs/HANDOFF-2026-11-06-b8.md`, which covers the sandbox campaign proof and the open bugs
- Jini: OM uses PUBLISHED @jini-ai/* (mostly 0.6.23). Verify APIs in `node_modules/.pnpm/@jini-ai+<pkg>@<ver>/`. Capability map: /Users/la/Programming/Jini/CAPABILITIES.md.

## Load and safety rules (owner)
- The machine is shared, and load is high.
- NEVER call index_repository or any codebase-memory indexing tool. Find code with rg and by reading files.
- NO tests, builds, om:check, watch modes or installs on this machine. Tests are written, not run. At most one package-scoped typecheck, at the end of a BUILD run only.
- Reading and searching /Users/la/Programming/Tovu and /Users/la/Programming/Jini is allowed. Never write, build, install or run anything there.
- If Jini already publishes a mechanism, reuse it. If Jini or Tovu has it but it is unpublished, write "JINI ASK: <what>" instead of copying it.
- No vendor spend and no live vendor calls. Never echo tokens or secrets in errors, logs or reports.
- Don't commit, stage, stash, reset or revert anything.
- Write scratch files only inside your job directory.
- Keep logs quiet: send command output to a file in your job dir and read only its tail.

## Owner's standing engineering rules (restate in every plan)
- Feature-slice modules, with `index.ts` as the only public API.
- Modular and reversible above all.
- Dependency injection through ports. No module singletons and no append-only registries.
- Function arguments are `fn(required, optional?)` objects, never positional scalars.
- Cyclomatic and cognitive complexity of at most 10.
- Easy to test: in-memory port doubles, plus a regression test for each bug fix.
- No functions inside `.tsx` bodies; put them in hooks or rules files.
- Library-first, and the rule of two: no abstraction until there's a second user.
- Design from the user's ease first, and don't over-gate.
- ONE general approval rule for external tools. Spend actions still need an exact approval card.
- Agent plugins are self-contained. **Core never names a vendor**: no vendor IDs, URLs, headers or prices in apps/*, features or packages/contracts. Vendor code lives in `content/agent-plugins/<vendor>`.
- Prefer skills and plugins. Slices hold only durable state and policy.
- Defaults ON. Consent-first tracking.
- Import Jini plugins, never fork them.
- pnpm lockfile is frozen only.

## NO OVER-ENGINEERING (a Claude reviewer trims every plan before anything is built)
- Build only what the job lists. Don't add an option, port, layer or helper that has only one caller.
- Search first. Find an existing mechanism (in other plugins, packages/contracts, Jini or Tovu) and extend or reuse it. Name what you reused.
- Verify each finding is real against the current code. Todos and audits go stale. List anything that's already fixed under DISPUTED, with file:line evidence.
- Report what you deliberately left out.

=== development/COMMON.md (verbatim) ===
OM ENGINEERING CONTRACT

1. Feature slices live in top-level features/<name> workspace packages.
   External imports use ONLY @open-marketing/<name>, resolving to index.ts.
   No relative-to-index, alias, deep, dynamic, test or type-only bypass.
   Default feature-to-feature dependency is none; use caller-owned ports.
   Only safety and measure may import canonical policy gates.
   Relocation changes a folder and workspace glob, never consumer imports.

2. Replaceability is the primary architecture constraint.
   Keep core independent of vendor, driver, framework and transport.
   Preserve approved public contracts and mechanical replacement seams.

3. Inject all I/O and app-specific configuration:
   DB, fetch, clock, filesystem, MCP, secrets, logger, IDs and processes.
   One composition root per app; modules never construct dependencies.
   No hidden singleton or global runtime registry.
   Registry instances support unregister/reset/dispose.

4. Owned functions/factories/methods have at most two object parameters:
   fn(requiredArgsObject, optionalArgsObject?).
   Required dependencies/config belong in the first object.
   Foreign callback ABIs use narrow documented, tested wrappers.

5. Cognitive complexity <=10 and max nesting depth <=3 are ERRORS.
   sonarjs/cognitive-complexity is configured at 10.
   All first-party .ts/.tsx/.mts/.cts/.js/.jsx/.mjs/.cjs are covered.
   Cyclomatic complexity and NLOC are measured/reported, NEVER gated.
   A 14-arm exhaustive discriminated-union switch with never default passes.
   No warning downgrade, inline disable, extension escape or hidden source.

6. Separate decisions from effects; fail closed on irreversible actions.
   Module-boundary failures are explicit typed values.
   B1: every port's in-memory double and real adapter pass ONE shared suite.
   Tests live in module-level tests/, outside src/.
   Bug fixes require demonstrated red/green regression evidence.

7. React rule: no functions in .tsx component bodies.
   Inline JSX arrows, nested callbacks and effect functions count.
   Extract handlers/effects/derived logic into hooks/rules modules.
   Canonical rule: AI-Dev-Shop/framework/operations/react-skill-operations.md.

8. Library-first, simplicity and rule-of-two.
   No speculative abstraction or framework.
   Name a real second consumer or concrete replacement/test adapter.

9. Parse at boundaries.
   B3: schema-validate HTTP, MCP results, manifests, CLI and environment.
   Third-party output is tainted until validated.
   Bound inputs, batches, payloads, timeouts, retries and buffers.

10. One server-owned external-tool policy.
    Admitted read-only calls run; other calls use the generic exact card.
    Ad spend: exact confirmation for EVERY call, no budget envelope,
    no reallocation authority, no Always allow or chat-wide spend waiver.
    Destructive calls retain exact confirmation.
    Generation within the daily allowance uses normal write grants,
    including Always allow; default allowance is $10/day.
    Over-allowance or unknown-cost generation needs explicit spend approval,
    with no Always allow or chat-wide waiver.
    Halt allows only typed backend pause/stop calls after local halt.
    Conversions are typed server jobs under a narrow measurement grant,
    with dispatch-time consent recheck and egress audit.
    Plugins cannot weaken policy. Every dispatch rechecks current authority.
    Owner-approved amendment (2026-10-12): bounded unattended workflows
    (journeys, broadcasts, audience syncs, offline imports) run under a
    ServiceGrant approved ONCE on an exact versioned definition with caps.
    Consent and caps are rechecked at EVERY dispatch. Ad spend remains
    exact confirmation per call. Paid-sending (for example SMS) has a
    default allowance of $5/day through safety's allowance mechanism.
    Owner-approved amendment (2026-11-16, cut-only spend mandate):
    once the owner approves a SpendMandate on an exact ad-account scope,
    calls that only REDUCE spend run without a per-call card:
    pause or stop an ad, ad set or campaign; lower a budget or cap;
    pace down. Anything that adds spend keeps exact confirmation per call:
    activate or resume, new ads going live, raising a budget or cap,
    and moving money between objects (no reallocation authority).
    Only the owner grants or revokes a mandate, never an agent or plugin.
    Every dispatch rechecks it, and each mandated call is audited and
    reported to the owner.

11. Server owns vendor credentials, plugin/MCP configuration, safety,
    database and durable workers.
    Agent is a separate process; it talks only to server OM MCP/HTTP.
    No vendor credential/config, product DB, direct vendor egress,
    unrestricted shell or vendor tool exists in the agent.
    Production ad writes/conversions require always-on server.
    Desktop-only/local ad-account mode is sandbox or read-only.
    Vendor SDKs/codecs/OAuth/MCP/backend code stay in their Agent Plugin.
    Extension namespace: io.github.ainsep.openmarketing.

12. B2: external writes use stable idempotency keys and ONE jobs outbox.
    Domain intent and enqueue commit atomically.
    Unknown non-idempotent outcomes reconcile; never blindly retry.
    B4: irreversible actions fail closed; errors are explicit boundary values.
    B5: ledgers and audit append; corrections append linked records.
    B6: one composition root per app; no dependency construction in modules.
    B7: injected clock; no hidden time reads.
    B8: propagate run/correlation/trace IDs through logs, jobs and egress.

13. Simplicity rules (owner-adopted 2026-10-28):
    Every required factory dependency has a current read or effect;
    remove unused requirements through the integrator.
    Keep every required double and shared suite, but reuse structural
    doubles; a typed fixture function may implement a function-shaped port.
    A test adapter justifies a seam only when it enables a distinct
    behavior or fault scenario.
    Before accepting integration, identify the running implementation and
    retire any superseded implementation of the same responsibility.
    Business ports remain caller-owned; identical SQL/session/observer
    protocols reuse canonical pure contracts.
    Judge helpers by reduced caller knowledge and deleted branching;
    moving branches between functions is not simplification.
    Each shim names its replacement trigger; dependency upgrades
    explicitly re-evaluate that trigger.

DELIVERY
- Use Codex gpt-6.1-sol, high reasoning.
- Start from the preserve-only OM tree; no Open Design compatibility runtime.
- Preserve unrelated dirty/untracked work; do not reset it.
- Read OM/Tovu/Jini as needed; no sibling source dependency.
- Jini registry releases or documented removable local shims only.
- Root manifests, lockfile, contracts and composition have one integrator.
- Never edit another active job's files; report NEEDS.
- Never apply a live migration without its explicitly assigned operation.
- Run corepack pnpm om:check and matching package tests/builds/contracts.
- User-facing capabilities close HTTP + studio + om CLI together.
- No live spend/destructive provider effect/live migration in automated tests.
- Report CHANGED FILES, TESTS, CONTRACTS, MIGRATIONS, RISKS, NEEDS, HANDOFF.

=== COORDINATOR ADDENDUM (retry, 2026-11-30) ===
NEEDS granted. Use the second option: derive the refresh identity inside apps/server/src/composition/reporting.ts, which already receives the injected clock. Make syncId optional on its enqueue input; when it's absent, derive it there as sha256 of [pluginId, connectionId, accountId, days.start, days.end, floor(now / 5 min)]. Keep the change minimal, and add the test there.
Scope rule for small adjacent edits: you may make a minimal edit to a file outside your list if it's needed for a listed item and is NOT in another wave-1 job's list. M1 owns content/agent-plugins/meta-ads/**. L2 owns features/measure/**, apps/server/tests/boot.test.ts and apps/server/tests/ingress-worker.test.ts. Record each such edit in progress.md and in your report. Continue from progress.md.

=== INLINED: approved-plan.md for this job (read the whole file; build only your section) ===
# Ad API pacing and store-once metrics: approved build brief (Claude review, 2026-11-30)

Source: `plan.md` in this folder, trimmed from 7 jobs, 4 migrations, a persisted pacer and recipe/object-state slices down to 3 jobs and 1 migration.
Every dispatch brief contains: the job's section below, `../ctx-1130.md` (binding: no local tests, builds or indexing; tests are written, not run), `development/COMMON.md` verbatim, and the owner rules from ctx. The run order is shared with `../2026-11-30-meta-step1-plan/approved-plan.md`.
Build only what is listed. If a listed change turns out to be wrong against the code, stop and report NEEDS.

## Verified facts (reviewer spot-checks)
- **One choke point.** Every plugin capability, tool and deploy call gets the host-guarded fetch from `pluginDependencies` (`apps/server/src/composition/agent-plugin-backends.ts:552-557`). It also passes `clock`, `observer` and `wait`.
- **Meta.** The dispatch wrapper and `ad-image.ts` (multipart upload) both decode replies through `graphResponse` (`P/src/instagram-fetch.ts`, near its end). That gives one place to read usage headers. Here P = `content/agent-plugins/meta-ads/io.github.ainsep.openmarketing`. The OAuth exchange uses a separate host fetch; it is owner-started and rare, so it isn't paced.
- **Google.** `G/src/transport.ts` (G = `content/agent-plugins/google-ads/io.github.ainsep.openmarketing`) turns every non-2xx reply into `unavailable` (`restRequest`). It has no backoff.
- **X/Yandex.** They parse limit headers or map 429, but never retry or pace. Nothing to share, and plugins never import each other.
- **Measure stores duplicates.**
  - It appends one batch per syncId (`features/measure/migrations/0003_metrics.sql`; `src/adapters/sql-metrics.ts:53-66`).
  - Reads pick the latest batch per day, so the same days are stored again with every re-sync.
  - Reads also filter by `connection_id`, so a reconnect starts a new series.
- **A schedule already exists.**
  - Alerts run every 15 minutes and enqueue one campaign-grain metrics sync per account (`composition/alerts.ts:82-93`). They also make one live status read per account (`:120`).
  - `workers.ts:102` treats `limit_exceeded` as permanent.
- **Agent reads.**
  - `om_measure_results` reads the DB, and `om_measure_refresh` enqueues a sync (`om-tools.ts:994-1001`).
  - The refresh takes a caller-supplied syncId, so repeats never coalesce. Studio sends a fresh ID every time (`apps/studio/src/pages/measure/model/measure.hooks.ts:29`).
  - Plugin read capabilities, including `report.metrics.v1`, are also exposed to the agent as live tools (`agent-plugin-backends.ts:348-380`, `assistantCapability`).
- **Reuse.** Jini's published `TurnLock` (`@jini-ai/db/kernel`), already used by `composition/subject-lane.ts`, which is the pattern to copy (bounded keys, idle cleanup). Jini http-kit's `rate-limit` is a fixed-window ingress counter, not an outbound lane, so it isn't used.
- **Not verified by the reviewer:** the plan's claim that Google developer tokens were sunset on 2026-09-09 and quota is now per Cloud project. It doesn't matter after the cuts below.

## Job L1: core per-account lane (M). Wave 1
Files (exclusive):
- `apps/server/src/composition/egress-lane.ts` (new)
- `apps/server/src/composition/agent-plugin-backends.ts` (`pluginDependencies`, `Dependencies`, `assistantCapability` only)
- `apps/server/src/composition/index.ts` (construct and inject one lane)
- `apps/server/src/composition/workers.ts`
- `apps/server/src/om-tools.ts` (`reportingDefinitions` only)
- `packages/contracts/src/capabilities/index.ts` (the `PluginCapabilityDependencies` type)
- `apps/studio/src/pages/measure/model/measure.hooks.ts`
- Tests: `apps/server/tests/egress-lane.test.ts` (new), plus updates to the existing reporting/worker/agent-plugin-backends tests

1. **`createEgressLane(required: { clock, wait })` → `{ run, defer }`.**
   - Key = `JSON.stringify([ownerId, workspaceId, pluginId, accountId ?? connectionId])`.
   - Per key: one request in flight (`TurnLock`), at least 1 s between request starts, at most 16 waiters (more → `limit_exceeded`), at most 1024 keys, and idle keys are removed.
   - **Cooldown** (`defer({ key, untilMs })`):
     - Reads fail fast with retryable `limit_exceeded` and the message "The ad platform asked OM to wait until <time>".
     - Writes are still serialized and spaced but are never held by a cooldown. They are rare and owner-approved, and Meta's throttles apply per use case.
   - A 429 reply with a valid `Retry-After` sets the cooldown when the plugin didn't. This is a standard HTTP header, not a vendor one.
   - Waiting is cancellable. The lane keeps nothing on disk, and its code contains no vendor names.
   - It never takes the safety account lock, and the safety lock is never acquired while the lane is held.
2. **Wire the lane into plugins.** `pluginDependencies` wraps `guardedFetch(required)` in `lane.run`, deriving key and read/write from the Execution's connection and contribution effects. It also adds `pace: { defer({ untilMs }) }`, bound to that key.
   - The contracts gain an optional `pace?: { defer(required: { untilMs: number }): void }` on `PluginCapabilityDependencies`. It's optional so other plugins still compile. This one port has two users on day one: Meta and Google.
3. **Agents read metrics from the DB.** `assistantCapability` stops exposing `report.metrics.v1` as an agent tool. The worker still calls it through `invokeCapability`. `campaign.status.v1` stays a live read, now paced.
4. **Workers.** `measure.sync_metrics` treats `limit_exceeded` as transient. The existing bounded retry applies, and the next 15-minute slot enqueues a new sync anyway.
5. **Refresh coalescing.** Remove `syncId` from the `om_measure_refresh` input. The server derives it as sha256 of `[pluginId, connectionId, accountId, days.start, days.end, floor(now / 5 min)]`, so repeats within 5 minutes coalesce through the outbox idempotency key. Studio stops sending `syncId`.

Tests to write for L1:
- Concurrent same-key calls run one at a time. Different keys run in parallel.
- Request starts are at least 1 s apart, checked with a fake clock and wait.
- The 17th waiter gets `limit_exceeded`. Cancelling while waiting releases the slot. Idle keys are removed.
- Cooldown blocks reads but not writes. `Retry-After` on a 429 sets a cooldown. `pace.defer` applies to its own key only.
- The agent catalog no longer lists the metrics capability, but the worker sync still calls it.
- `limit_exceeded` jobs are classed transient.
- A refresh repeated within 5 minutes returns the existing job, and a new slot creates a new one.
- Studio's refresh call sends no `syncId`.

## Job L2: store metrics once (M). Wave 1
Files (exclusive):
- `features/measure/migrations/0006_metrics_partition.sql` (new)
- `features/measure/src/adapters/sql-metrics.ts`, `features/measure/src/adapters/memory-metrics.ts`
- `features/measure/src/reporting/metrics.ts` (port and day-split helper, next to `metricPartition`)
- `features/measure/src/reporting/campaign-results.ts` (where `periodReach` comes from)
- `apps/server/src/composition/migrations.ts` (one manifest entry)
- `features/measure/tests/contract/metrics.test.ts`, plus the existing metrics/reporting tests

1. **Migration 0006.**
   - Create `measure_metrics_partition`:
     - primary key: `scope_key, plugin_id, account_id, grain, day`
     - other columns: `sync_id`, `previous_sync_id`, `connection_id` (provenance only), `retrieved_at` (INTEGER), `complete` (INTEGER), `batch_json` (that day's sub-batch)
   - Create `measure_metrics_reach`:
     - primary key: `scope_key, plugin_id, account_id, grain, day_start, day_end`
     - other columns: `sync_id`, `retrieved_at`, `reach_json`
   - Drop `measure_metrics_day` and `measure_metrics_batch`. Only sandbox data exists, and the next sync refills them (Q2).
   - Portable SQL only: no JSON functions, no `REPLACE`.
2. **`append`.**
   - Split the batch into one sub-batch per day, with `reach` omitted and `days = [day, day + 1)`.
   - Upsert each day with `ON CONFLICT DO UPDATE ... WHERE excluded.retrieved_at > retrieved_at AND (excluded.complete = 1 OR <table>.complete = 0)`, setting `previous_sync_id` to the replaced row's sync ID.
   - Upsert reach by its exact window.
   - Return `stored`, or `existing` when nothing changed. The outbox already rejects a syncId reused with different arguments, so drop the repo-level `request_json` check.
3. **`readDays`, `observedCampaigns` and reach.**
   - `readDays` selects partitions directly by scope, plugin, account, grain and day range. `connectionId` is no longer part of the key.
   - `observedCampaigns` reads partitions from the last 31 days.
   - `periodReach` is read from the reach table through one new port method, `readReach`. Its one caller replaces the current behavior.
   - The memory adapter mirrors all of this and passes the same shared suite.

Tests to write for L2 (one shared suite for memory and SQL):
- Re-syncing a day leaves one row, and the newer data wins. An older `retrievedAt` never overwrites.
- An incomplete batch never overwrites a complete day.
- A reconnect with a new `connectionId` updates the same row.
- A multi-day batch becomes per-day rows. Values are overwritten, never added.
- Reach is upserted by exact window. `observedCampaigns` still works.
- Timezone and day boundaries hold. The migration SQL is portable.

## Job L3: plugin header and backoff handling (S–M). Wave 2, after L1 (the contract) and after M1 (which may touch `instagram-fetch.ts`)
Files (exclusive):
- `P/src/instagram-fetch.ts` (`graphResponse` and its callers), `P/src/ad-image.ts`, `P/tests/pacing.test.ts` (new)
- `G/src/transport.ts`, `G/tests/pacing.test.ts` (new)
- If a Google manifest test fingerprints `transport.ts`, also G's `capabilities.json` and `plugin.json`. Meta fingerprinted files are untouched.

1. **Meta: `graphResponse` reads the usage headers on success AND error replies.**
   - Headers: `X-Business-Use-Case-Usage` (percentages; `estimated_time_to_regain_access` is in **minutes**), `X-Ad-Account-Usage` (`acc_id_util_pct`; `reset_time_duration` is in **seconds**), `X-App-Usage`.
   - Bound each header to 8 KiB. Malformed or missing headers are ignored and never reset pressure.
   - Highest usage 50–74% → `pace.defer` 10 s. Usage of 75% or more → defer until the latest of regain/reset, with at least 5 minutes.
   - Graph throttle errors (codes 4, 17, 32, 613, 80000–80014) → `limit_exceeded` plus a defer (regain time, or 15 minutes).
   - Write creates are never retried. Thresholds are plugin constants, and code comments cite the Meta rate-limit doc URL from plan.md.
2. **Google.** On HTTP 429 or a `RESOURCE_EXHAUSTED` error body: parse `QuotaErrorDetails.retryDelay` or `RetryInfo` (a "12s"-style duration; default 60 s, cap 24 h), call `pace.defer`, and return `limit_exceeded` instead of `unavailable`. Mutates are never retried.

Tests to write for L3:
- Meta: header fixtures at 49/50/75/100%; minutes versus seconds; absent and malformed headers; the throttle codes; the upload path also defers; a create is not retried.
- Google: 429 and `RESOURCE_EXHAUSTED` with and without a delay; a malformed delay is ignored; mutates are not retried; Data Manager errors are unchanged.

## Cut (one line each)
- **Persisted cooldown/quota state and its jobs migration.** A restart costs at most one extra call, and the vendor signals again.
- **Jobs `notBefore` and provider-delay plumbing.** The lane fails fast, and each 15-minute slot re-enqueues anyway.
- **App/project group lanes, and Google rolling-24h weighted quota with tier budgets.** OM's schedule makes about 192 Google operations per account per day (2 per 15-minute slot), against 2,880 (Explorer) or 15,000 (Basic). Backoff on `RESOURCE_EXHAUSTED` covers the rest (Q1).
- **Object-state projection tables.** Status stays a live read, now paced; alerts already read it every 15 minutes (Q1).
- **Ad-to-recipe link table and recipe changes in the creative/campaigns slices.** The link can already be recovered from the deploy job (`plan.ad.assetId` plus `receipt.references.ad`) and the creative's stored request JSON. Add an index when a reader exists (Q1).
- **Meta batch API.** Writes are rare.
- **Staging tables and cursor continuation; nightly 30-day restatement job; backfill migration.** Existing bounded readers fail closed above 5,000 rows.
- **Breakdown dimension.** No breakdowns exist in the contracts.
- **Service-only metadata for every read/discovery tool.** Only metrics are hidden; setup reads stay live and paced.
- **New Studio UI, and a pacer package in `features/jobs`.** The lane is a composition concern, like `subject-lane`.

## Overlap with Meta Step 1
- M1 owns SKILL.md, so the "results come from OM's DB" line is written there. M1 also owns the Meta manifests.
- L3 runs after M1 because both may touch `instagram-fetch.ts`.
- M2 runs after L1 because both edit `agent-plugin-backends.ts`, in different functions.
- No job edits `serve.ts` except M2.

## Run order (both plans)
- **Wave 1:** M1, L1 and L2 in parallel.
- **Wave 2:** M2 and L3 in parallel.
- **Then:** one Codex Cloud test run.

## Owner questions
- **Q1.** Is it OK to defer these four: a Google daily-operations counter, status snapshots stored in the DB, an index from ad to recipe, and Meta batch writes? Each has no current need at OM's call volume, or no reader yet.
- **Q2.** Is it OK to drop the old metrics tables, which hold sandbox data only, rather than migrating them? The next scheduled sync refills the new table.
