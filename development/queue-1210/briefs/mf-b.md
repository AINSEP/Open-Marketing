PLAN ALREADY APPROVED: IMPLEMENT

# Codex Cloud job `mf-b`: media folders, spend alert, email through Jini mail (Open Marketing, 2026-12-10)

Environment: Codex Cloud "Open-Marketing AINSEP". Model: GPT-6.2 Sol High. The plan stage is finished, and a Claude reviewer and a Gemini 4 Neon schema pass approved the plan below. Do not re-plan or widen the scope: implement it.

## Job card
- **Branch:** `om/mf-b-1210`. Create it from the latest `main` of AINSEP/Open-Marketing. Fetch first, and ask for network escalation if the fetch is blocked.
- **Depends on (earlier queue entries that must be on main; if one was skipped or failed, log NEEDS and skip this entry):** j0-integrator merged (Jini 0.7.12 with `@jini-ai/user-management` installed).
- **You own:** see the mf-b row below, plus `reviewCopy` builders for every tool in your files.
- **Migrations:** v41: server local 13 `apps/server/migrations/0013_media_folders.sql` (the `media_folder` table + nullable `folder_id` column and index on `server_media_record`). v42: server local 14 `0014_spend_alerts.sql`. v43: server local 15 `0015_jini_mail.sql` (all four Jini mail tables).
- **Append-only shared files:** `apps/server/src/om-tools/index.ts`, `apps/server/src/composition/migrations.ts` (your reserved entries only), your own keys in `*-i18n.ts`, your own entries in `om-tools/input-examples.ts` / `inbound/route-parity.ts`, and your own rows in the om-playbook `routing-map.md`, if it exists on main.
- **Files owned by other queue entries** (table below): earlier entries are already merged, so you may touch their files when your section needs it; list each one in the report. Don't build a later entry's work.

## Approved plan section

(Context only: these contracts are already on main from Job 0. Do not change `packages/contracts`. Report NEEDS if a contract is wrong.)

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

## 1. Build jobs

Jobs A and B stay out of the files that om/campaign-edit-1210 owns:
- `features/campaigns`
- `apps/server/src/om-tools/campaigns.ts`
- `WorkspaceCanvas.tsx` and its hooks
- `CampaignSafetyCanvas.tsx`

Any Dashboard change goes in its own widget file. If it collides, report NEEDS. (Job C runs after om/campaign-edit-1210 has merged to main. It may then add the Pause/Resume button to the campaign detail page; see Job C.)

### Job B: after Job 0's Jini bump (F1, F4, F5)

Job 0 (the integrator) does the single Jini bump, 0.7.11 → 0.7.12, before this job starts. The bump covers cms/admin (folders), `@jini-ai/agent-plugins` (`resend`) and the newly added `@jini-ai/user-management` (mail tools). The lockfile is frozen and edited by hand.

- **F1 Media folders.** Use Jini cms/media `createMediaFolders` with the admin `MediaFoldersPort`, and bind them to the OM migration. Tools:
  - `om_media_folders_list`
  - `om_media_folder_create`
  - `om_media_folder_rename`
  - `om_media_folder_delete`, which only works on an empty folder, or moves the folder's items to "No folder" behind an exact card
  - `om_media_move`

  Use the Jini FolderBar. Its i18n gap is an ask to Jini; see §4.
- **F4 Spend alert.** One alert amount per ad account. The existing alerts job evaluates it. The alert is in-app only, with plain copy: "You spent $X today on <account>. Your alert is $Y." When spend data is missing, say so plainly; never stay silent. Tools: `om_spend_alert_get` (read-only) and `om_spend_alert_set`, which goes through a normal write card. It is not a spend action.
- **F5 Email.** Follow `F5-TOVU-EMAIL-SHAPE.md`.
  - Import `@jini-ai/platform/mail` (with `/sql`) and the `@jini-ai/user-management` mail tools as they are:
    - `mail_list_providers`
    - `mail_get_readiness`
    - `mail_list_activity`
    - `mail_set_provider`
    - `mail_configure_provider`
    - `mail_send_test`
  - Bind them to OM approval cards, `features/credentials` and the one ledger/suppression migration.
  - Use `@jini-ai/agent-plugins/resend` as the provider plugin.
  - Sending an OM email draft goes through the Jini delivery wrapper, with an exact send card.
  - When no provider is ready, say so plainly and offer the browser route (AINSEP or Claude in Chrome) as the one next step.
  - Newsletter is out of scope.
  - Retire `content/agent-plugins/resend-email` and any OM-built send path (rule 13, retire superseded implementations).

## 3. Tests

Write each test first, run them in Codex Cloud only, and confirm each fails on current code.

- **Lead delete:** an AI task "delete this lead" shows an exact card. The lead leaves the inbox, and Restore brings it back. A stale `inbox_revision` is refused.
- **Lead edit:** editing the name and notes survives a reload. Email and phone are not editable there.
- **Activity:** shows the newest first, and "Load more" pages correctly. The B1 shared suite covers both the memory double and SQL.
- **Wording:** no "monthly" anywhere, and the limit copy says "daily limit".
- **Halt:** the Dashboard Halt button shows the exact card, and the account list shows plain names.
- **Duplicates (F9):** two leads with the same email appear as a pair with the reason "Same email". Merge shows the exact card, and declining it changes nothing. AI task: "merge my duplicate leads" ends at a card.
- **Pause/resume (Job C):**
  - Fixture plugin tests: pause and resume readback for google-ads and linkedin-ads.
  - Server: pause picks the plugin by capability, and a fixture vendor name never appears in core.
  - A pause covered by a mandate skips the card; resume always shows a card.
  - E2E: the detail-page Pause button, then the card, then "Paused".
  - Halt: "Stop all ad spending" dispatches pause to each live campaign and reports confirmed and unconfirmed counts.
  - AI task: "pause my Google campaign" ends at a card.
- **Media folders:**
  - create, rename and move;
  - deleting a non-empty folder needs the card;
  - the folder round-trips through the Jini port (B1 shared suite).
- **Spend alert:** crossing the amount produces one in-app notice. Missing spend data produces the plain "no data" notice.
- **Email:**
  - With no provider, the AI says so and offers the browser route.
  - With the provider configured through the card, the key never appears in the transcript.
  - Sending a draft shows an exact card, and a suppressed address is refused.

## 2. What I cut from the Codex plan, and why

| Cut | Why |
|---|---|
| F5's OM-built draft outbox, worker, `om_email_draft_send`, `om_email_delivery_get`, and its rejection of Jini `mail_send_test` | The owner override says to import Jini mail and not fork it. Jini already ships the ledger, suppression, readiness and the provider plugin. |
| F1 legacy-name mapping and full downgrade translation | No legacy folder data exists to migrate (Gemini agreed). |
| F2/F7 email and phone overrides, plus edit-form seeding from legacy fields | Contacts owns identifiers (feature-slice ownership). A second copy would drift. |
| `om_leads_edit_view` tool | The existing read already returns the fields, so a duplicate read path isn't needed. |
| F3 destination links on each activity line | Plain lines meet the brief. Links can come later. |
| F4 currency-conversion edge machinery | No conversion at all: each rule is in its account's currency. The missing-data and no-conversion rules stay. |
| F6 monthly-limit work | The owner wants daily wording only. |
| F8 new halt service paths | The existing service is reused; only the button and a list tool are added. |

Estimated net lines:

| Job | Codex estimate | After trimming |
|---|---|---|
| A | +850 to 1,150 | about +600 to 800 |
| B | +1,050 to 1,450 | about +500 to 700 (Jini mail replaces the OM mail stack, and the old plugin is deleted) |

Report the actual net lines.

## 4. Jini asks (the coordinator sends these; the job does not)

- The FolderBar i18n draft from Codex.
- Confirm that the published versions match what this plan names:
  - `@jini-ai/user-management` mail exports;
  - `@jini-ai/agent-plugins/resend`;
  - cms/admin 0.7.12.

(Tests: yours are Media folders, Spend alert and Email. The Jini asks are the coordinator's, not yours.)

## Appendix: F5-TOVU-EMAIL-SHAPE.md (owner override for F5; follow it)

# F5 override for plan review (owner 2026-12-10)
Owner: email goes through a provider plugin the way Tovu does it, with AINSEP / Claude in Chrome as the fallback. When the Codex plan returns, the reviewer rewrites F5 to this shape and drops any OM-built mail stack.

Tovu's shape, read-only research on 12-10:
- **Provider plugin:** `@jini-ai/agent-plugins/resend` (Jini `packages/agent-plugins/resend/`).
  - It declares `provides: ["outbound-mail"]`.
  - Its adapter is `adapters/resend.mjs`, whose `send(message, opts)` takes an injected HTTP client.
  - Tovu bundles it at `apps/website/src/features/agent-plugins/bundled-catalog.ts:47`.
- **Mail contract:** `@jini-ai/platform/mail` (+ `/sql`). It covers provider resolution, the purpose gate, the delivery wrapper, sender identity, the ledger, suppression and feedback.
- **Tools:** from `@jini-ai/user-management` mail (`packages/user-management/src/mail/status/`).
  - Approval-carded: `mail_set_provider`, `mail_configure_provider` (hands the key to the host's `credential_save` form, so the key never goes through chat), `mail_send_test`.
  - Read-only: `mail_list_providers`, `mail_get_readiness`, `mail_list_activity`.
- **Newsletter tools:** from `@jini-ai/user-management/newsletter`. They are out of F5 scope unless the owner asks.
- **Tovu-only host pieces:** `approvalToolHandler` bindings, permissions, the credential vault, the mail ledger migrations, and the `/hooks/mail/:providerId` webhook mount.

What OM needs:
- Import the Jini mail contract and tools; do not fork them.
- Bind OM's approval cards, the credential store (credentials.key), and the ledger/suppression tables (one migration, flagged for the Gemini review).
- Swap OM's existing `resend-email` plugin to the Jini plugin, or add `email.send.v1` to it.
- Use OM email drafts as the message source.
- When no provider is ready, the AI says so in plain words and offers the browser route.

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
