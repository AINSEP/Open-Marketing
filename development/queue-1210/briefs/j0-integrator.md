PLAN ALREADY APPROVED: IMPLEMENT

# Codex Cloud job `j0-integrator`: Jini 0.7.12 bump, shared contracts, tabs, migration table (Open Marketing, 2026-12-10)

> **CORRECTION (2026-12-10, coordinator; overrides anything below):** the published `@jini-ai/chat@0.7.12` does NOT contain `onForkFromMessage`. It is only in unreleased Jini source. Still bump every `@jini-ai/*` to the published **0.7.12**, which has the CMS/Admin media folders, the Resend plugin, the User Management mail tools and the Integrations custom-credentials exports. But **drop the fork prerequisite:** don't verify `onForkFromMessage` in Job 0, and in ai-guide-2 skip item 8 / Addendum C (fork) entirely. Fork is deferred until Jini publishes it. List it under NEEDS as a Jini ask, not as a blocker. Everything else in this brief is unchanged.


Environment: Codex Cloud "Open-Marketing AINSEP". Model: GPT-6.2 Sol High. The plan stage is finished, and a Claude reviewer and a Gemini 4 Neon schema pass approved the plan below. Do not re-plan or widen the scope: implement it.

## Job card
- **Branch:** `om/j0-integrator-1210`. Create it from the latest `main` of AINSEP/Open-Marketing. Fetch first, and ask for network escalation if the fetch is blocked.
- **Depends on (earlier queue entries that must be on main; if one was skipped or failed, log NEEDS and skip this entry):** campaign-edit (b2a089c95, already merged). Nothing else: this job goes first.
- **You own:** see the j0-integrator row in the table below.
- **Migrations:** none of its own. It writes the reserved-version comment table above `migrationManifest`.
- **Append-only shared files:** `apps/server/src/om-tools/index.ts`, `apps/server/src/composition/migrations.ts` (your reserved entries only), your own keys in `*-i18n.ts`, your own entries in `om-tools/input-examples.ts` / `inbound/route-parity.ts`, and your own rows in the om-playbook `routing-map.md`, if it exists on main.
- **Files owned by other queue entries** (table below): earlier entries are already merged, so you may touch their files when your section needs it; list each one in the report. Don't build a later entry's work.

## Approved plan section

## Shared items Job 0 lands once

- **Jini 0.7.11 → 0.7.12** for every `@jini-ai/*` package (`apps/server/package.json:22-41` and the other apps):
  - add `@jini-ai/user-management` (F5 mail tools) and `@jini-ai/integrations` (Addendum A secret forms);
  - `onForkFromMessage` is already in 0.7.12;
  - hand-edit the frozen lockfile, then `pnpm install --offline --frozen-lockfile` in Cloud. Never a non-frozen install.
- **Review copy:** top-level `reviewTitle` (1..100) and `reviewFacts` (at most 6 `{label 1..60, value 1..200}`) on `confirmationCardSchema` (`packages/contracts/src/api/index.ts:34`) and `EffectRequest`, frozen in `makeCard`.
  - The `OmToolDefinition.reviewCopy(args)` builder field avoids a clash with `review?: string`.
  - The Studio card renders the title and facts. Without them it falls back to `label: value` lines, never JSON.
- **The other contract items:**
  - `requiredGuide` (at most 6,144 bytes);
  - `AddonSummary.required`;
  - `cancelledPayloadSchema`;
  - the `browserActionSchema` fill by `credentialHandle`;
  - `inbox.list.v1` / `inbox.reply.v1` (static `requiredEffects ['post','send']`, `operationId`, `epochSchema`, https permalink, `.max(50)`, allowlist);
  - `traffic.summary.v1` / `sales.summary.v1` (insights items 9-11: `requiredEffects: readFloor`, never in `assistantWriteCapabilities`; bounded 366-day `timeWindowSchema`; output `timezone`, `observedAt`, `complete`/`truncated`; traffic `totals` with distinct visitors; signed `netMicros` with the gross-minus-refunds refine and `newCustomers` per currency row; one result per bound account);
  - the `cardSchema.saveKind` translation (`packages/contracts/src/addons/index.ts:189-190`).
- **Tabs:** measure `results` / `reviews`, creative `saved-text`, activity `privacy`, `/inbox` `comments|messages`. Move `/inbox` out of Soon. Each new tab gets a plain empty state until its owning job fills it.
- **The migration version table** above.

### Job 0 details
- **Jini bump:**
  - every `@jini-ai/*` dependency goes to 0.7.12 in every workspace `package.json`;
  - add `@jini-ai/user-management` and `@jini-ai/integrations` to `apps/server` (and to `apps/studio` only if Addendum A's secret-form UI needs it there);
  - hand-edit `pnpm-lock.yaml` (importers plus the package/snapshot entries, with the registry `integrity` values), then run `corepack pnpm install --offline --frozen-lockfile`;
  - never run a non-frozen install, since it re-resolves the mcp-ui zod peer;
  - the existing `.pnpmfile.cjs` gives Jini ui/agentic/chat zod 3; extend it only if a new Jini package needs the same;
  - verify that `onForkFromMessage`, cms/admin media folders, the `@jini-ai/agent-plugins/resend` plugin, `@jini-ai/user-management` mail tools and `@jini-ai/integrations` custom-credentials exist in the installed dist, and list them in the report.
  - For current chart plugins, update both plugin manifests when a shared pin changes. From the repository root, refresh the standalone lockfiles with the pinned pnpm version and review and commit both lockfile diffs.

    `--ignore-workspace` drops the release-age rule in `pnpm-workspace.yaml`, so pass it on each command and keep it in step with that file.

    ```sh
    corepack pnpm --dir content/plugins/charts-chartjs install --ignore-workspace --lockfile-only --config.minimum-release-age=20160 --config.minimum-release-age-exclude='@jini-ai/*'
    corepack pnpm --dir content/plugins/charts-echarts install --ignore-workspace --lockfile-only --config.minimum-release-age=20160 --config.minimum-release-age-exclude='@jini-ai/*'
    ```

- **Contracts:** only schema changes plus their schema tests. All fields are optional or additive, so current callers keep working. Consumers are built by the later jobs.
  - The `inbox.*` contracts are declared here because `packages/contracts` has one owner; `ins-j3-gbp` provides them right after.
- **Review copy end to end:**
  - the contract;
  - the `reviewCopy(args)` field on `OmToolDefinition`;
  - freezing in `makeCard`;
  - the Studio approval card rendering the title and facts, with the `label: value` fallback, never JSON.
  
  Add no per-tool builders; the feature jobs add them.
- **Tabs and nav:** register the new tabs and give each a plain empty-state component file that its owning job replaces. Move `/inbox` out of Soon. Keep the existing tab-handle and navigation tests green.
- **Tests first:**
  - contract strictness and round-trip tests for each new field and capability;
  - an approval-card render test (a card with `reviewFacts`, and a card with neither field) asserting no `{` is rendered;
  - a nav test for the new tabs.

### Schema items from the three plans (source of truth for the contracts)

## 0. SCHEMA AND CONTRACT ITEMS: FINAL after the Gemini Neon pass

Gemini 4 Neon reviewed these on 2026-12-10; the full text is the Gemini schema review (outside the repo; its results are folded in here). Every contract change in `packages/contracts` lands in **Job 0 (the integrator)**, listed in `development/queue-1210/QUEUE.md`. The build jobs below consume them.

1. **`assistantContextSchema.requiredGuide`.** Gemini changed this item.
   - It stays a field, at most 6,144 UTF-8 bytes, inside the existing 128 KiB context cap (`packages/contracts/src/api/index.ts:192`).
   - The server reads the guide from the plugin and freezes it on the run. The agent can't read it from disk, because `apps/agent` has neither `@jini-ai/agent-plugins` nor the project root.
2. **`addonSummarySchema.required: z.literal(true).optional()`** (`packages/contracts/src/addons/index.ts:13`). Gemini agreed. The server owns both the refusal and the "Always on" flag.
3. **Shared review copy.** Gemini changed this item. It lands **once**, in Job 0, for all three plans.
   - Add optional top-level `reviewTitle` (1..100) and `reviewFacts` (at most 6 `{label 1..60, value 1..200}`) to `confirmationCardSchema` (`api/index.ts:34`) and to `EffectRequest`, frozen in `makeCard`.
   - Do **not** put them inside `card.arguments`. That breaks `financialToolInput` (`apps/server/src/om-tools/dispatch-operation.ts:37-43`).
   - The builder field on `OmToolDefinition` is named `reviewCopy(args)`, so it does not collide with the existing `review?: string` (`om-tool-types.ts:82`).
4. **`om_contacts_merge` → `policy: 'destructive'`** (`apps/server/src/om-tools/contacts.ts:23`). Gemini agreed, and added `prepareReview` to freeze the resolved contact identities.
5. **Cancelled payload.** Gemini changed this item.
   - Add a typed `cancelledPayloadSchema` (`effectExposure?: 'none'|'started'|'unverified'`, `usage?`) in `packages/contracts/src/agent/index.ts:24`.
   - Handle `case 'cancelled'` in `validModelPayload` (`apps/server/src/composition/agent.ts:177-187`), which today rejects any payload on cancel.
   - Compute `effectExposure` on the server in `terminate()` (`agent.ts:264-265`).
6. **Site logins.** Gemini changed this item. **No migration.**
   - Reuse `om_credential_connection` with a new reserved `site-login.` prefix (`features/credentials/src/rules.ts:6`), excluded from the provider lists (`sql.ts:36-38`).
   - It seals `{origin, username, password}` under `om.site-login.v1:`.
   - Add a `credentialHandle` fill variant to `browserActionSchema` (`packages/contracts/src/browser/index.ts:83-99`). The browser fill enforces the exact tab origin.
   - Mask a pasted password **at ingress, before it is stored**, like `createTokenPaste` (`apps/server/src/integration-connection-card.ts:121`). Never rewrite stored history.
7. **Live refresh.** Gemini changed this item.
   - Extend the existing `projection-changed` SSE event (`apps/server/src/om-tools/projection-invalidation.ts:4-22`, `apps/server/src/inbound/frontend.ts:220-228`). Do not add `dataChanged` to strict tool outputs.
   - The fallback tool is **`om_page_refresh`**, taking `studioNavigationTargetSchema` (`api/index.ts:17`). It is not `page_refresh`, because `studioPageToolIds` (`api/index.ts:20-24`) is Jini-owned.
8. **Fork.** Gemini changed this item.
   - No new tool. Reuse `om_conversations_get` (`apps/server/src/om-tools/assistant.ts:23`), parameterized by `conversationId` + `limit 1..10` + `cursor?` (never `sessionId`), under the 64 KiB cap.
   - Store the fork seed as one opening message in `ai_chat_messages`: a summary of at most 2,000 chars plus a `sourceConversationId` link. There is no `ai_chats` migration.
   - `onForkFromMessage` is already in **Jini 0.7.12** (`Jini/packages/chat/src/react/features/chat-pane/types.ts:407`), so the single 0.7.12 bump in Job 0 covers it. There is no 0.7.14 wait.

Jini bump (Job 0): `@jini-ai/*` 0.7.11 → 0.7.12, adding `@jini-ai/integrations` for the Addendum A secret-form helpers. The frozen lockfile is hand-edited.

## 0. SCHEMA AND CONTRACT ITEMS: FINAL after the Gemini Neon pass

Gemini 4 Neon reviewed items 1-7 on 2026-12-10; the full text is in the Gemini schema review (outside the repo; its results are folded in here). Items 8 and 9 were added afterwards. They reuse existing contracts only (`om_contacts_merge`, `campaign.cut.v1`, `campaign.activate-exact.v1`) and add no new schema, so they need no second Gemini pass. Migration versions come from the table in `development/queue-1210/QUEUE.md`.

Gemini 4 Neon (High, plan mode) reviews each item below. Record its verdict next to the item.

1. **F1 media folders.** Gemini changed this item. Assets live as JSON rows in `server_media_record` (`apps/server/migrations/0004_media.sql:3`), not in an asset table. One **server** migration:
   - a `media_folder` table matching Jini 0.7.12 `FolderRepo` / `MediaFoldersPort` (`Jini/packages/cms/src/media/folders.ts:5-13`, `Jini/packages/admin/src/media/ports.ts:44-52`), with columns `folder_id`, `name`, `parent_id` (nullable; NULL for flat folders), `sort_order`, `created_at`, `trashed_at` and `revision`;
   - a nullable `folder_id TEXT` column plus an index on `server_media_record`. Do not use SQLite-only `json_extract`.

   Also:
   - relax `recordSchema.folderId` (`features/media-library/src/validation.ts:47`) to `idSchema.nullable().optional()`;
   - unassign a folder's items in the same transaction before Jini's empty-only trash (`folders.ts:99-101`);
   - no legacy-name mapping and no downgrade translation.
2. **F2/F7 lead columns, not an overlay.** Gemini changed this item. Add columns directly on `lead`, as in `features/leads/migrations/0002_manual_lead_profile.sql`:
   - `deleted_at BIGINT`
   - `display_name TEXT`
   - `notes TEXT`
   - `inbox_revision BIGINT NOT NULL DEFAULT 0`

   This means no LEFT JOIN, the deleted and inbox filters can be indexed, and `purgeSubject` (`features/leads/src/sql.ts:46`) clears the personal data atomically. `inbox_revision` stays separate from `lead_stage_event.revision`. There are no email or phone overrides.
3. **F3 activity read.** Gemini changed this item. No migration.
   - Read newest first with `sequence < cursorSequence ORDER BY sequence DESC`, using the existing `UNIQUE(owner_id, workspace_id, sequence)` (`features/audit/migrations/0001_audit.sql:15`).
   - Items are `{ receipt, entry }`, because `AuditEntry` has no `entryId` or `recordedAt`.
   - The earlier `(created_at, id)` claim was wrong.
4. **F4 `server_spend_alert_rule`.** Gemini changed this item, and it stays server-owned. Alerts are passive notices, not dispatch barriers, so they don't belong in safety.
   - The key is `(owner_id, workspace_id, plugin_id, account_id)`, with `threshold_micros TEXT` and `currency TEXT` (`apps/server/src/alerts/rules.ts:13-15`).
   - Exclude the new `spend_alert` notice variant from `readEmailNotice` / `emailText` (`apps/server/src/alerts/email.ts:80-103`).
5. **F5 Jini mail.** Gemini changed this item.
   - One OM migration holds every table that `@jini-ai/platform/mail/sql` queries: `mail_send_ledger`, `mail_suppression`, `mail_activity_attempts` and `mail_feedback_inbox`. Skip `mail_capture` unless test mode is on (`Jini/packages/platform/src/mail/sql/activity.repo.ts:52-94`).
   - Bridge Jini's `extensions.jini.saveKind: 'agent-plugin-token'` (`Jini/packages/agent-plugins/resend/plugin.json:167`) and its `credential_save` flow into OM `features/credentials` plus `integrations_request_connection`. This adds a `cardSchema.saveKind` translation in `packages/contracts/src/addons/index.ts:189-190`, which Job 0 lands.
   - Before a draft is sent, check OM `policy.sendability` **and** `mail_suppression`.
6. **F8 `om_halt_accounts_list`.** Gemini agreed.
   - It returns at most 100 items: `{ accountId, plainName, halted, remoteStatus, canHalt }`.
   - `remoteStatus` matches `HaltReceipt.remoteStatus` (`features/safety/src/types.ts:9`).
7. **Shared review copy.** Gemini agreed. The top-level `reviewTitle` / `reviewFacts` on `confirmationCardSchema` and `EffectRequest` land **once in Job 0**. This plan's tools only add `reviewCopy(args)` builders.
8. **F9 duplicate detection (no new store expected).** Duplicates are read-only candidate pairs, computed by `features/contacts` from data it already holds:
   - the same canonical email digest;
   - the same canonical phone digest;
   - the same normalized name plus email domain.

   The DTO is `{ leftId, rightId, reason: 'email'|'phone'|'name_domain', plain labels }`, capped at 50 pairs. Merge reuses `om_contacts_merge`, which the ai-guide G5 makes `destructive` with resolve-before-merge. Questions for Gemini: can identifier digests be compared without a new index? Does "not a duplicate" need storage? Recommendation: no storage in v1, and dismissal is cut.
9. **Job C pause/resume capability mapping.** Correction to the brief: `campaign.pause.v1` is **not** in the contracts registry (`packages/contracts/src/capabilities/index.ts:70-71`); only the linkedin-ads manifest declares it. The registered generic pause is **`campaign.cut.v1` with `action: "pause"`**, which has readback `{status: observed|unknown, configured}` (`index.ts:107-111`). meta-ads already implements it. The plan is to:
   - use `campaign.cut.v1` (pause) for Pause;
   - change linkedin-ads to declare `campaign.cut.v1` instead of the unregistered ID;
   - have google-ads add `campaign.cut.v1` and `campaign.activate-exact.v1` (plus `campaign.activation-evidence.v1`, which the activation path reads first).

   This means no new capability ID. Resume reuses the existing exact activation path (`apps/server/src/composition/campaign-activation.ts`, `campaign-activation-jobs.ts`, `definition.activationDispatch`). Final: `campaign.cut.v1` (`campaign.pause.v1` is not in the contracts registry, `packages/contracts/src/capabilities/index.ts:70-71`). Resume needs nothing beyond activate-exact plus activation-evidence. No new schema, so no second Gemini pass.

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
