PLAN ALREADY APPROVED: IMPLEMENT

# Codex Cloud job `ins-j2b-stripe-sales`: Stripe sales provider plugin (Open Marketing, 2026-12-10)

Environment: Codex Cloud "Open-Marketing AINSEP". Model: GPT-6.2 Sol High. The plan stage is finished, and a Claude reviewer and a Gemini 4 Neon schema pass approved the plan below. Do not re-plan or widen the scope: implement it.

## Job card
- **Branch:** `om/ins-j2b-stripe-sales-1210`. Create it from the latest `main` of AINSEP/Open-Marketing. Fetch first, and ask for network escalation if the fetch is blocked.
- **Depends on (earlier queue entries that must be on main; if one was skipped or failed, log NEEDS and skip this entry):** j0-integrator (`sales.summary.v1` contract with `readFloor` effects) and ins-j1-results merged.
- **You own:** `content/agent-plugins/stripe-sales/**` only (new plugin). Core never names the vendor.
- **Migrations:** none.
- **Append-only shared files:** `apps/server/src/om-tools/index.ts`, `apps/server/src/composition/migrations.ts` (your reserved entries only), your own keys in `*-i18n.ts`, your own entries in `om-tools/input-examples.ts` / `inbound/route-parity.ts`, and your own rows in the om-playbook `routing-map.md`, if it exists on main.
- **Files owned by other queue entries** (table below): earlier entries are already merged, so you may touch their files when your section needs it; list each one in the report. Don't build a later entry's work.

## Approved plan section

(Context only: these contracts are already on main from Job 0. Do not change `packages/contracts`. Report NEEDS if a contract is wrong.)

## 0. SCHEMA AND CONTRACT ITEMS: FINAL after the Gemini Neon pass

Contract changes in `packages/contracts` (items 1, 7, 9 and 10) land in **Job 0**. Items 9 and 10 passed their Gemini Neon review (`gemini-910.md`), so Job 0 is cleared. Migrations use the versions reserved in DISPATCH.

1. **One inbox capability contract**, replacing PLAN's separate `reviews.*` and `inbox.*`.
   - `inbox.list.v1` (read):
     - input `{ kinds: ('comment'|'message'|'review')[], unrepliedOnly?, postRef?, pageToken?, limit? 1..50 }`
     - each item: `{ itemId, kind, authorName, text ≤4000, receivedAt, rating?: int 1..5, postRef?, postExcerpt? ≤200, replied, permalink?, visibility: 'public'|'private' }`
   - `inbox.reply.v1`: static `requiredEffects: ['post', 'send']` (`capabilities/index.ts:96`); the card names which one applies (public item = post, private = send). Input `{ operationId: idSchema, itemId, text 1..4000 }` (operationId for idempotency) → `{ itemId, replyRef, repliedAt }`.
   - Gemini fixes: `receivedAt` / `repliedAt` use `epochSchema`; `permalink` is an `https` URL (`capabilities/index.ts:120`); the list result has `.max(50)` items; allowlist `inbox.reply.v1` in `apps/server/src/composition/agent-plugin-backends.ts:62,484`.
   - The `pageToken` and `itemId` are bound to workspace, connection and account. The host refuses a token or item from another connection.
   - Only declare these contracts once a provider uses them. Google Business Profile reviews are the first.
2. **Post-to-campaign link.** Today `organic-schedules.ts:178-182` drops `postId`. When a publish succeeds, persist the remote `postId` and the `campaignId` it was published for.
   - **Gemini picked option b:** nullable `post_id TEXT` and `campaign_id TEXT` columns on `server_organic_schedule`, plus an index on `(owner_id, workspace_id, post_id)`. One server migration.
   - Add optional `campaignId` to `scheduleInput` (`organic-schedule-types.ts:14`). Persist `post_id` when the publish completes, not only in `withReviewStatus` during `list()`.
   - Unknown items show "Not linked"; a message with no post shows "Not applicable".
3. **Results read model (no new capability contracts).**
   - `web-events.visitSummary({ context, window })` → `{ partial: boolean, rows: [{ channel, detail?, visitors }] }`.
   - Channel comes only from the stored UTM fields. With no UTM the channel is "Not tagged", never "Direct", because the collector stores no referrer.
   - Visitors are distinct visitors, counted with `COALESCE(web_visit.subject_id, anonymous_id)` so a bound session is not counted twice.
   - The scan is capped at 50,000 rows; past that, `partial` is true.
   - `resultsOverview` DTO: visitors, leads, sales and cost per customer (CAC). CAC is omitted unless spend and new customers share the same account scope, period and currency, and spend is complete.
   - **Money (Gemini):** `resultsOverview` carries `spendMicros`, `cacMicros` and `currency` as `micros` strings, matching `campaignResults` (`packages/contracts/src/metrics/index.ts:6,40`) and alerts. Measure `Money` (`minorUnits`) converts in exactly one currency-exponent-aware helper (JPY 0 decimals, USD 2).
4. **`server_saved_copy` table**, trimmed from PLAN §2:
   - `copy_id` PK within owner and workspace; `title` 1..200; `body` 1..8000; `source_message_id` nullable; `created_at` and `updated_at` as `BIGINT` epoch ms.
   - A partial `UNIQUE INDEX (owner_id, workspace_id, source_message_id) WHERE source_message_id IS NOT NULL`.
   - The upsert on either key and the 2,000-row cap run in one transaction.
   - `om_copy_save` upserts: the same `copy_id` or `source_message_id` overwrites the title and body. So there is no rename tool.
   - Rows are capped at 2,000 per workspace.
   - Server-owned, like `server_email_draft` (Gemini agreed).
5. **Privacy list ports, plus index-only migrations.**
   - `PrivacyService.list({ context, limit, cursor? })` uses a keyset on `requested_at`. `PolicyService.listEvidence({ context, kinds, limit, cursor? })` uses a keyset on `recorded_at`.
   - The PLAN's `created_at` and `updated_at` column names were wrong.
   - New indexes:
     - `policy_evidence (owner_id, workspace_id, recorded_at, id)`
     - `privacy_request (owner_id, workspace_id, requested_at, request_id)`
     - `web_event (owner_id, workspace_id, occurred_at, event_id)`
   - Gemini agreed the column sets match the DDL. Each index migration lives in its owning feature (policy, privacy, web-events), with canonical keyset cursors and `limit 1..100`.
   - Note for later: the existing `INTEGER` epoch-ms columns (`0001_privacy.sql:7`, `0001_web_events.sql:14`) need `BIGINT` before any Postgres cutover. Not in this work.
6. **Opt-out = channel suppression, behind an exact card.**
   - `om_privacy_record_optout` appends `suppression` evidence `{ start: now, end: Number.MAX_SAFE_INTEGER, channel }` and needs `exactApproval: true`. There is **no `scope`**: `suppressionSchema` (`features/policy/src/validation.ts:12`) is strict, and `end` is required (`gates.ts:48-49`).
   - It never writes `withdrawal`: the current policy makes a withdrawal permanent (`gates.ts:16-42`, `projection.ts:35-49`).
7. **Shared approval review copy** (`reviewTitle` / `reviewFacts`, top-level on `confirmationCardSchema` and `EffectRequest`). This is the same item as ai-guide item 3 and missing-features item 7. It lands **once in Job 0**; tools here only add `reviewCopy(args)` builders.
   - Reply cards here supply: verified account, item excerpt, exact reply text, and "Public reply" or "Private message".
8. **Later wave only, review when scheduled:** weekly report emailing (see §2, J8).
9. **`traffic.summary.v1` (owner add, 2026-12-10). FINAL after the Gemini Neon pass (`gemini-910.md`).**
   - **Effects:** `requiredEffects: readFloor` (`["read"]`), not `[]`. Empty effects would drop it from `CallableCapabilityId` (`packages/contracts/src/capabilities/index.ts:73,127-129`) and from `assistantCapability` (`apps/server/src/composition/agent-plugin-backends.ts:433-436`). With `readFloor` both admit it automatically.
     - **Do not** add it to `assistantWriteCapabilities` (`agent-plugin-backends.ts:62`).
     - If assistant reads must go through `om_results_overview`, filter the raw `vendor_*` tools in `definitions()` (`agent-plugin-backends.ts:159-160`), as `report.metrics.v1` does.
   - **Input:** `{ window, limit? 1..50 }`. `window` is `timeWindowSchema` (`packages/contracts/src/values/index.ts:36`), refined to `end - start <= 366 * 86400000`, as in `metrics/index.ts:53-54`.
   - **Output:**
     ```
     { complete: boolean,
       truncated?: boolean,
       timezone,        // validTimezone, metrics/index.ts:67
       observedAt,      // epochSchema, capabilities/index.ts:39
       totals: { visitors: int>=0, sessions?: int>=0, conversions?: int>=0 },
       rows: [ { channel 1..80, detail? 1..200, visitors: int>=0, sessions?: int>=0, conversions?: int>=0 } ]
     }
     ```
     - `rows` has at most 50 entries, unique `(channel, detail)` (refine as in `capabilities/index.ts:52`), ordered by `visitors` descending.
     - `totals.visitors` is the provider's distinct count. Never sum rows: distinct visitors don't add up across channels or past the row cap.
   - `channel` and `detail` are the provider's labels in plain words. "Direct" is allowed here, because the provider has referrer data. With the manifest display name, this keeps vendors out of core (Gemini agreed).
   - The result is bound to workspace, connection and account. There is one result per bound `(connectionId, accountId)`, matching `PluginCapability` (`capabilities/index.ts:133-135`) and `boundAccount` (`agent-plugin-backends.ts:462,1479`).
10. **`sales.summary.v1` (owner add, 2026-12-10). FINAL after the same Gemini pass.**
    - Effects, window, `timezone`, `observedAt`, `complete` / `truncated`, binding and allowlist all work as in item 9.
    - **Output:**
      ```
      { complete, truncated?, timezone, observedAt,
        totals: [ { currency,          // moneySchema.shape.currency, values/index.ts:35
                    grossMicros,       // nonnegative micros string
                    refundsMicros,     // nonnegative micros string
                    netMicros,         // SIGNED micros string /^(-?[1-9]\d{0,37}|0)$/
                    orders: int>=0,
                    refunds?: int>=0,
                    newCustomers?: int>=0 } ]
      }
      ```
      - `totals` has at most 20 rows, and currencies are unique (refine).
      - Refine `BigInt(grossMicros) - BigInt(refundsMicros) === BigInt(netMicros)`. The existing `metrics/index.ts:6` micros are nonnegative only, and refunds can exceed gross within a window.
      - `newCustomers` sits in each currency row, so CAC (item 3) is computed per matching currency.
    - The provider converts its minor units with the currency-exponent rule (item 3). Core never converts between currencies.
11. **Provider plugin runtime (Gemini).** `PluginCapabilityDependencies` (`capabilities/index.ts:152-170`) supplies only a guarded `fetch` / `pace.fetch`, under a 30-second deadline (`agent-plugin-backends.ts:479`).
    - So J2a and J2b call the vendor REST API, or a vendor **HTTP** MCP endpoint over `pace.fetch`. Never a stdio MCP server.
    - Bound the paging (Stripe especially) within the deadline, and set `complete: false` / `truncated: true` when capped.

## 1. Decisions applied (final)

**Placement**
- INSIGHTS → Measure tabs: **Results** (first, the default), **Reviews**, Campaign results, Tracking setup. The Results empty state links to Tracking setup.
- Reviews is provider-neutral. Google Business Profile comes first, through the GBP plugin; other sites use the browser playbook. The plugin manifest supplies the provider names and connection copy.
- `/inbox` (AUDIENCE) keeps two tabs: **Comments** and **Messages**.

**Results v1**
- OM's own web-events and measure data come first.
- **Provider sections (owner, 2026-12-10: GA4 and Stripe are no longer deferred).**
  - For each connected plugin that provides `traffic.summary.v1` or `sales.summary.v1`, Results shows one extra block titled with that plugin's manifest display name. Core picks the plugin by capability, never by vendor name.
  - With none connected, the page says nothing about these providers; the Tracking setup tab lists them as connectable.
  - CAC may use provider sales only under the same rule as item 3: same scope, period and currency, and the data is complete.
- **Plugins:** `content/agent-plugins/google-analytics` (GA4, provides `traffic.summary.v1`) and `content/agent-plugins/stripe-sales` (provides `sales.summary.v1`).
  - Each one calls the vendor REST API, or the vendor's official **HTTP** MCP endpoint over `pace.fetch` where that covers the reads. Never a stdio MCP server (item 11). The job records which, with evidence.
  - Both connect through the existing credentials/integrations flow (`integrations_request_connection`, a sealed key in `features/credentials`, the card).
  - Stripe takes a restricted read-only key.
  - GA4 uses the read-only analytics scope. If the existing Google connection can't carry that scope, the job reports NEEDS rather than building a new sign-in.
- **Jini check (done 2026-12-10):** `@jini-ai/agent-plugins/stripe` provides only `payments` (`providerPlugin: payments-stripe`), and `@jini-ai/commerce` has status and checkout, with no sales reads. So OM builds `stripe-sales`. It is a possible Jini upstream later (rule of two); that is noted in the Jini asks in `development/queue-1210/QUEUE.md`.

**Social inbox v1**
- No Meta App Review. Facebook and Instagram comments and messages go through the browser playbook (instructions only), with the existing `posting.accountRef` check and an `om_browser_commit` card.
- The tabs show "The assistant checks this in your browser" plus a **Check my comments** or **Check my messages** button that prompts the chat. Provider items render through `inbox.list.v1` once a plugin provides them.
- Do not automatically copy private messages into saved text or logs.

**Replies**
- Each reply needs an exact card through `prepareExactReview` (`apps/server/src/om-tools/prepare-review.ts`).
- The card re-reads the item and refuses if it is gone or the account differs. It shows the verified account, the item, the exact text, and public or private.
- Approval is bound to the target and text and rechecked at dispatch. API writes use the existing outbox and idempotency key.
- The plugin dispatcher must explicitly allow `inbox.reply.v1`. Declaring the effect alone does not expose the call.
- For a browser reply where the account can't be verified, hand off to the owner.

**Reports**
- The self-email card stays (Q2).
- Weekly report emailing is new work, not reuse:
  - `email.ts` rejects `weekly_report`;
  - the job runs on Tuesdays and covers one account;
  - reservations allow one email per notice.
- All of it moves to the later wave (J8).

**Privacy**
- Opt-out is recorded as a channel suppression behind `exactApproval` (item 6).
- Status words for deletion requests:

  | Status | Shown as |
  |---|---|
  | `plan` | "Planning" |
  | `externalRemoval` | "Removing from connected accounts" |
  | `purgeLocal` | "Deleting here" |
  | `attest` + pending | "Finishing up" |
  | `status: complete` | "Done" (and only this) |
  | `failed` | "Couldn't finish" plus one next step |

- Fix the column names and add the indexes (item 5).

**Saved text**
- Save and Copy only: a Save icon button on assistant messages through `renderMessageActions`, passed straight to `ChatPane` in `apps/studio/src/widgets/om-chat/assistant-dock.tsx`. No Jini change is needed.
- Creative → **Saved text** tab: a list with **Copy**.
- AI tools: `om_copy_save` (upsert, no card) and `om_copy_list` (read, optional `query`).
- Cut: Delete, Use in chat, rename, tags, folders, FTS.

**Cut or park**
- J9 review ask: it stays a playbook prompt.
- J10 canvas spike: parked until public hosting beyond `/f/:slug` is decided.
- Meta comments provider (J5).
- Inbox cache.
- Read/unread state.
- Report enrichment.
- The Results rating summary (Reviews is now a sibling tab).

## 2. Jobs and waves

The shared Job 0 in `development/queue-1210/QUEUE.md` replaces this plan's J0. It touches contracts, nav, `tabsByPage`, `SectionPages.tsx`, `Shell.tsx` and the migration version table. Each job then appends only its own reserved line to `migrations.ts`.

| Wave | Job | Content | Depends on |
|---|---|---|---|
| 0 | **Job 0 (shared integrator)** | Tabs: measure `results`/`reviews`, creative `saved-text`, activity `privacy`, `/inbox` `comments\|messages`. Move `/inbox` out of Soon. The `inbox.*` contract (item 1). Migration version table. | none (goes first) |
| 1 | **J1 Results** | `visitSummary` + index; `resultsOverview`; `om_results_overview` (read); Results tab with empty states and **Try again**; provider blocks read by capability (`traffic.summary.v1` / `sales.summary.v1`), proven with a fixture provider | J0 |
| 1 | **J3 GBP reviews** | The GBP plugin implements `inbox.list.v1` (kind review) and `inbox.reply.v1`, with fixture HTTP tests | J0 |
| 1 | **J4 Reviews tab + inbox page + reply tools** | `om-tools/inbox.ts`: `om_inbox_list`, `om_inbox_reply` via `prepareExactReview`. Reviews tab, `/inbox` Comments/Messages page (browser buttons), post→campaign persistence (item 2), browser playbook section | J0 (J3 for the live provider) |
| 1 | **J6 Saved text** | Migration, `om_copy_save`/`om_copy_list`, Save button, Creative tab | J0 |
| 1b | **J2a GA4** | `content/agent-plugins/google-analytics`: `traffic.summary.v1` (GA4 Data API REST, or an official HTTP MCP endpoint over `pace.fetch`; never stdio), connection through the existing flow, fixture tests | J0 (contract), J1 merged |
| 1b | **J2b Stripe sales** | `content/agent-plugins/stripe-sales`: `sales.summary.v1` (Stripe REST, or an official HTTP MCP endpoint over `pace.fetch`; never stdio; restricted read-only key; paging bounded within 30 s), fixture tests | J0 (contract), J1 merged |
| 2 | **J7 Privacy tab** | List ports, index migrations, `om_privacy_list`, `om_privacy_record_optout` (suppression + card), status words | J0, F2 merged |
| 3 (later) | **J8 Reports + weekly email** | `/reports` list and detail with print; a new `weekly_report` email path, workspace-wide aggregation and a resendable reservation; Monday default-on toggle. Schedule only after F3/F4/F5 land. | F3, F4, F5 |

**Guide map:** each job adds its guide-map lines and playbook references in the same commit as its tools, which the AI-guide drift test requires. J11 is folded into each job.

**Collisions**
- J4 changes `apps/server/src/composition/organic-schedules.ts`. Job 0 hands that file to J4 explicitly; nobody else touches it.
- None of these jobs touches the om/campaign-edit-1210 files. Campaign data is read through a caller-owned port.

**Your job: J2b Stripe sales.** Build `content/agent-plugins/stripe-sales`, which provides `sales.summary.v1` (item 10).
- Jini's `@jini-ai/agent-plugins/stripe` is payments-provider wiring only, with no sales reads, so this plugin is OM's. Jini's `stripe` plugin keeps its name and stays payments-only. Do not fork or change it.
- Runtime (item 11): plugin capabilities get only a guarded `fetch` / `pace.fetch` under a 30-second deadline, so no stdio MCP server. Call the Stripe REST API over `pace.fetch`, or Stripe's official **HTTP** MCP endpoint if it covers the reads (payments and refunds for a window, per currency, and new customers). Record which in the report, with evidence.
- Bound the paging well inside the 30-second deadline; when capped, return what you have with `complete: false` / `truncated: true`.
- Output per item 10: one row per currency (at most 20, unique); `netMicros` is SIGNED and equals `grossMicros - refundsMicros` exactly (BigInt); `newCustomers` sits in each currency row; `timezone` is the Stripe account timezone; `observedAt`. One result per bound `(connectionId, accountId)`.
- Do not add the capability to `assistantWriteCapabilities`.
- The connection takes a restricted read-only key through the existing credentials card. The key is sealed in `features/credentials` and never appears in the transcript.
- Convert minor units to micros strings with the currency-exponent rule (item 3).

## 3. Tests

Write each test first, run them in Codex Cloud only, and confirm each fails on current code.

**Results (J1)**
- E2E: four numbers, a "Not tagged" row with no "Direct", the partial notice when the scan is capped, CAC hidden when the currency or period differs, every empty state.
- Unit: distinct visitor counting; channel from UTM only.

**Reviews and inbox (J3/J4)**
- E2E: Reply shows a card with the account, excerpt, exact text and "Public reply". Approving calls once; declining calls zero times. An account mismatch refuses in plain words.
- Plugin: GBP list and reply mapping with fixture HTTP.
- AI task: "Reply to my latest Google review" ends with a card and nothing posted before approval.
- AI task: "Check my Instagram comments" uses the browser, and the account check runs before any reply.
- Unit: a published post is linked to its campaign, and the item is tagged.

**Provider plugins (J2a/J2b, with J1 for the host side)**
- Plugin fixture tests (HTTP or MCP fixtures): GA4 maps source and medium rows to plain channels; Stripe totals per currency in micros strings: signed net when refunds exceed gross, `newCustomers` per currency, and `complete: false` / `truncated: true` when paging is capped within the 30-second deadline. GA4 `totals.visitors` comes from the provider, not a sum of rows.
- The key or token never appears in the transcript or in logs, and the connection goes through the existing card.
- Core test: a fixture provider shows up in Results under its manifest name, and no vendor name appears in core code.
- AI task: "How many sales did I make last week?" with a fixture sales provider connected answers from `sales.summary.v1`, with no card (read-only).

**Saved text (J6)**
- E2E: Save from chat, the text appears in Saved text, Copy works.
- Unit: saving the same message twice leaves one row (upsert); the 2,000-row cap.

**Privacy (J7)**
- E2E: three sections, empty states, no `{` rendered.
- AI task: "Stop emailing jo@example.com" shows a card and then records a channel suppression, not a withdrawal.
- Unit: erasure shows "Done" only at `complete`; keyset paging on `recorded_at` and `requested_at`.

(Tests: yours are the Stripe parts of Provider plugins (J2a/J2b).)

## How to run this job (implementation stage)

1. **Tests first (IRON RULE).**
   - For each feature or fix in your section, first write the AI-task / E2E / unit test listed under Tests.
   - Run it **in this Codex Cloud task** and record that it fails on current code for the right reason (failed-before evidence).
   - Then implement, and re-run it until it passes.
   - Never run tests on the owner's machine.
2. **Jini first.**
   - Before building any UI or feature, check the installed `node_modules/@jini-ai/*` (0.7.12 after Job 0) exports and Jini `CAPABILITIES.md`, and reuse what exists.
   - "Check Jini first (section above)" in the rules means this step.
   - In the report, name each Jini export you used and where you verified it.
3. **Bugs you hit.**
   - Use 5 Whys, each why backed by evidence (log, tool call, file:line). "The model erred" is never a root.
   - End with Root + Layer (app/Jini/template).
   - Every fix commit carries a `Root: …` line.
   - The shared bug inbox path in the rules is on the owner's machine and not reachable from Cloud. Put the drafted inbox entry (with the 5 Whys field) in your report under HANDOFF.
4. **No codebase-memory-mcp or other indexing.** Use `rg` and direct reads.
5. **Before the final push,** rebase on the latest `main` and resolve conflicts only in the append-only files. If the routing-map drift test is on main, add rows for your tools.
6. **Push to your branch only.**
   - Within 5 minutes, confirm that runs exist for the pushed SHA. If they don't, start them with `gh workflow run <tests|desktop-build|e2e>.yml --repo AINSEP/Open-Marketing --ref <branch>`.
   - Wait until **all three workflows (`tests`, `desktop-build`, `e2e`) are green** on the head SHA. Fix any failures, with 5 Whys.
   - Then follow the runner steps at the top of `development/queue-1210/QUEUE.md`: rebase if needed and re-verify; fast-forward `main` (never force-push); append your report to `development/queue-1210/LOG.md`.
7. **Report when done** (append it to `development/queue-1210/LOG.md`), in this order:
   - **CHANGED FILES**
   - **TESTS** (file:line, failed-before evidence, passing run)
   - **CONTRACTS**
   - **MIGRATIONS** (version, path; never applied to a live DB)
   - **RISKS**
   - **NEEDS**
   - **HANDOFF**, including the CI run URLs for the green SHA and any drafted bug-inbox entries
   - **NET LINES** (added minus removed, excluding tests and lockfile)

## Job ownership and migration table (for reference; scope guide only)

## Files each job owns

All jobs share some files, but only append to them:
- `apps/server/src/om-tools/index.ts`: catalog registration;
- `apps/server/src/composition/migrations.ts`: each job's own reserved entries;
- `*-i18n.ts` catalogs: each job's own keys;
- `apps/server/src/om-tools/input-examples.ts` and `apps/server/src/inbound/route-parity.ts`: each job's own entries;
- `content/agent-plugins/om-playbook/skills/om-playbook/references/routing-map.md`: each job's own rows, once ai-guide-1 has merged.

Before its final push, each job rebases on `ainsep/main`. If the routing-map drift test is on main by then, the job adds rows for its own tools. For any other file, it reports NEEDS rather than editing.

| Job | Owns |
|---|---|
| j0-integrator | Jini bump: the `@jini-ai/*` versions in every `package.json`, `pnpm-lock.yaml` and `.pnpmfile.cjs` if needed. `packages/contracts/**` (every contract item in the three plans' §0). `apps/server/src/om-tools/om-tool-types.ts` (`reviewCopy`) and `makeCard`. The Studio approval card in `apps/studio/src/features/approve/**`. Nav and tabs in `tabsByPage`, `SectionPages.tsx`, `Shell.tsx`, `page-navigation.ts` and `page-tab-handles.ts`, with an empty-state shell per new tab. The migrations.ts comment table. `apps/server/src/composition/agent-plugin-backends.ts` (inbox allowlist). |
| ai-guide-1 | `content/agent-plugins/om-playbook/**` (routing-map, SKILL.md, references); `apps/agent/src/runtime/model.ts`; guide freezing in `apps/server/src/runs.ts`; `apps/server/src/om-tools/addons.ts` and `apps/server/src/addon-tools.ts` (Always on, plus the `integrations_disconnect` `reviewCopy`); `apps/server/src/om-tools/projection-invalidation.ts`, the SSE part of `apps/server/src/inbound/frontend.ts` and `apps/studio/src/features/chat-run/model/watch.ts`; the new `om_page_refresh` in its own file; navigation description copy (G1); the drift test. |
| ai-guide-2 | `apps/server/src/composition/agent.ts` (G7 cancelled); `apps/server/src/conversations.ts` and `apps/server/src/om-tools/assistant.ts` (fork seed, `om_conversations_get` params); the Studio chat fork wiring; `features/credentials/**` (`site-login.` prefix); `apps/server/src/integration-connection-card.ts` (ingress masking); the browser fill by handle in `features/browser`; `reviewCopy` for `brand.ts`, `creative.ts`, `workspace.ts` and `campaigns.ts`. |
| mf-a | `features/leads/**`, `features/contacts/**` and `features/audit/**`; `apps/server/src/om-tools/{lead-*.ts,contacts.ts,activity.ts,safety.ts}`; the Studio Leads page, the Activity panel and a new Dashboard HaltControl widget file; "daily limit" copy (F6). |
| mf-b | `features/media-library/**`; `apps/server/src/om-tools/media.ts`; `apps/server/src/alerts/**`; Jini mail composition (a new `apps/server/src/composition/mail.ts` plus one registration line); `content/agent-plugins/resend-email` (retired); the Studio media folders UI and the email settings surface. |
| ins-j1-results | `features/web-events/**`; `features/measure/**` (`resultsOverview`); `apps/server/src/om-tools/measure.ts`; the Measure Results tab component, including provider blocks read by capability (`traffic.summary.v1` / `sales.summary.v1`) through a fixture provider. |
| ins-j3-gbp | `content/agent-plugins/google-business-profile/**` only. |
| ins-j2a-google-analytics | `content/agent-plugins/google-analytics/**` only (new plugin). |
| ins-j2b-stripe-sales | `content/agent-plugins/stripe-sales/**` only (new plugin). |
| ins-j4-inbox | `apps/server/src/composition/organic-schedules.ts` and `organic-schedule-types.ts` (handed over by j0); the new `apps/server/src/om-tools/inbox.ts`; `apps/server/src/om-tools/organic-posts.ts`; the Measure Reviews tab component, the `/inbox` page and the browser playbook section. The playbook section is the one om-playbook file it may touch, and only after ai-guide-1 merges; otherwise NEEDS. |
| mf-c | `content/agent-plugins/{google-ads,linkedin-ads,meta-ads}/**`; the new `apps/server/src/om-tools/campaign-controls.ts`; the Pause/Resume button on the campaign detail page (a new component plus `.hooks.ts`); F8 wiring in `om-tools/safety.ts` (after mf-a). |
| ins-j6-saved-text | The saved copy store in `apps/server` (a new `saved-copy*.ts`); `om_copy_save` / `om_copy_list`; the chat message Save action; the Creative Saved text tab component. |
| ins-j7-privacy | `features/privacy/**` and `features/policy/**` (list ports and indexes); the new `om_privacy_list` and `om_privacy_record_optout`; the Activity Privacy tab component. |

## Migration versions in this queue

The manifest ends at v37 (server local 11) before entry 1. The reserved versions follow queue order: v38 (entry 4), v39 (7), v40 (9), v41-v43 (10), v44 (12), v45-v46 (13). The applied history must be an ordered prefix (`apps/server/src/platform/jini-compat/db/src/migrations.ts:24-27,75`).

If an entry with migrations is skipped:
- the next migration entry takes the lowest unused number(s);
- every later one shifts down to match;
- the skipped entry gets numbers after the highest merged version when it is retried.

Never renumber anything already on main. Each entry appends only its own lines to `apps/server/src/composition/migrations.ts`.

## Owner rules (cite by number in the plan where they bind a decision)
Full contract, repeated UNCHANGED from development/COMMON.md (applies in full):

```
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
```

Job-run rules, repeated unchanged from ADS-memory/.local-artifacts/codex-runs/2026-12-03-day/RULES.md:

```
# Rules for every Codex job in this run (repeat; the owner wants code that is EASY TO CHANGE LATER)
Engineering contract: development/COMMON.md applies in full.
Changeability first:
- One reason to change per file. Keep a file under about 300 lines. Code lives next to the feature it serves.
- No copy-paste. Extract a shared helper once, in the narrowest home that serves every caller.
- No speculative options, flags, layers or frameworks. Build the smallest design that meets the brief.
- Clear, literal names. A reader should find where a behaviour lives from its name.
- Single source of truth: the tool catalog (policy, ownerOnly, sideEffects) decides approval. Never duplicate a rule in Studio.
- Tests check behaviour through public entry points, not internals. A refactor should not force test rewrites.
- Prefer deleting code to adding it. Report the net line count.
Owner rules:
- No functions in .tsx bodies (handlers go in hooks/rules files).
- Cognitive complexity ≤10, max-depth 3.
- fn(required, optional?) object arguments.
- Features import only public @open-marketing/<name> packages.
- Core never names or branches on a vendor (vendors live in content/agent-plugins).
- Spend, post and send always produce a server approval card.
- Reuse before writing: /Users/la/Programming/Jini/CAPABILITIES.md (verify against the published dist in node_modules).
JINI FIRST (owner iron rule, 2026-12-03): before building any UI, control, dialog, hook or service, check what Jini ships (Jini/CAPABILITIES.md, the installed @jini-ai/* exports, and how Tovu uses them). Use it. Build in OM only when Jini has nothing, and justify that in the plan.

DEFAULTS ON (owner 2026-11-14, restated angrily 2026-12-03: "Most of the stuff should be defaulted to approved… The user is not going to know what it doesn't know"): everything ships enabled and approved, with working defaults. Never ship off-by-default, unapproved or unselected states that make a feature unusable until the user discovers a setting. Never ask the user for something OM can find itself (file paths, installed apps). Only OM approval cards for spend, post and send stay.

HARD RULES:
- Run NOTHING heavy on this machine (owner, 2026-12-03: "do it in the cloud"). No test suites, no typecheck (tsc / pnpm typecheck), no eslint, no boundaries/parity/i18n scripts, no builds. Cloud CI runs all of them. Just edit the code carefully and list in result.md what CI should catch.
- No installs. No indexing (no codebase-memory/CBM).
- Never write to the Tovu, Jini or AINSEP trees.
- Don't commit.

## REUSE BEFORE BUILDING (owner 2026-12-04, after a media job hand-built video support that Jini 0.7.5 already ships)
- The coordinator runs `ADS-memory/scripts/reuse-check.sh "<keywords>"` before EVERY brief that builds UI, a feature or an integration, asks tovu-22 when anything matches, and pastes both into the brief.
- Check the LATEST Jini (npm latest + the Jini source tree), not only the installed version. If Jini or Tovu has it: import it (upgrade Jini if needed) or copy Tovu's pattern. Never hand-roll.
- Codex: if you find yourself writing UI, upload, media, search, chat, OAuth, sharing or settings code, stop and check @jini-ai/* exports first. If Jini has it, use it and say so in result.md.

## IRON RULE: EVERY BUG GETS A REPRODUCING TEST FIRST (owner 2026-12-05)
- Any bug, whether AI behavior, end-to-end, UI or server: FIRST write a test that reproduces it (an AI task scenario or an E2E scenario under development/e2e/scenarios, or the closest unit or integration test when it isn't user-flow level). It must fail on the current code for the right reason. THEN fix. THEN the same test passes in cloud CI.
- result.md names the test (file:line) and says it failed before the fix. No test = not fixed. A fix that only edits an existing test's expectation needs the owner's rule cited.

## COPIES (owner 2026-12-05): keep at most 2 OM checkouts (main + wt-ui). A merge job removes each worktree it merged (`git worktree remove`, `git branch -d`) before it finishes.

- Browser work (owner, 2026-12-07): when the steps are known up front, batch serial browser calls in one browser_batch call (AINSEP or Claude in Chrome); only break out to check a result before branching.
- CI (2026-12-07): after every push, confirm runs exist for the new SHA within 5 min; if not, `gh workflow run <tests|desktop-build|e2e>.yml --repo AINSEP/Open-Marketing --ref <branch>`.
- Run Studio in a Chrome tab (`corepack pnpm dev`), not the desktop app, unless the check is desktop-specific.
- 5 Whys (owner, 2026-12-08): root-cause every AI-test failure, repeat or cross-app bug with 5 Whys, each why backed by evidence (log, tool call, file:line); "the model erred" is never a root. End with Root + Layer (app/Jini/template); fix Jini/shared causes once upstream. Fix commit carries a `Root: …` line; bug-inbox entries carry the 5 Whys field. Full rule: /Users/la/Programming/Jini/ADS-memory/shared-lessons/ai-app-template.md §12b; new bugs go to /Users/la/Programming/Jini/ADS-memory/shared-lessons/inbox.md.
```

Owner rules to cite explicitly, in addition to the above:
- Feature slices (features/campaigns owns campaign logic; Studio and server import only `@open-marketing/campaigns`); DI everywhere, composition root only in apps; `fn(required, optional?)` object arguments; cognitive complexity <=10, depth <=3; no functions in .tsx bodies (handlers/effects in `.hooks.ts` / `.rules.ts`).
- ONE approval rule: server-owned policy via the tool catalog; Studio shows the existing card, never its own.
- No hard-coded vendors in core: campaigns code never names Meta/Google/etc.; vendor behavior stays in content/agent-plugins.
- Defaults on: no new off-by-default switch or consent gate; only spend/post/send/delete cards stay.
- Tooltips only when needed (icon-only buttons or genuinely extra info; never repeat visible text).
- Novice UX (grading target: user with IQ 80-85; hypercritical): plain words, big obvious buttons, visible status, one primary action per screen, clear "why" on every refusal, no jargon (say "daily limit", not "cap"; "paused" explained once).
- IRON RULE: every bug AND feature gets a reproducing AI/E2E test FIRST (AI task scenario or E2E scenario under development/e2e/scenarios, or closest unit/integration test), written to fail on current code for the right reason, then the implementation. Tests run ONLY in Codex Cloud, never locally; the plan lists them and which fail today.
- B1: every port's in-memory double and real adapter pass ONE shared suite (memory-repo + SQL adapter under features/campaigns).
- 5 Whys + `Root:` line in the future fix commit; bug-inbox entry format in /Users/la/Programming/Jini/ADS-memory/shared-lessons/inbox.md (do not write it now; draft the entry text in the plan).
- Check Jini first (section above).
- Reduce, don't add: prefer deleting code; report estimated net line count. Files under ~300 lines.
