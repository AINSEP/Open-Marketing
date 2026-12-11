PLAN ALREADY APPROVED: IMPLEMENT

# Codex Cloud job `ai-guide-1`: always-on guide, routing fixes, live refresh (Open Marketing, 2026-12-10)

Environment: Codex Cloud "Open-Marketing AINSEP". Model: GPT-6.2 Sol High. The plan stage is finished, and a Claude reviewer and a Gemini 4 Neon schema pass approved the plan below. Do not re-plan or widen the scope: implement it.

## Job card
- **Branch:** `om/ai-guide-1-1210`. Create it from the latest `main` of AINSEP/Open-Marketing. Fetch first, and ask for network escalation if the fetch is blocked.
- **Depends on (earlier queue entries that must be on main; if one was skipped or failed, log NEEDS and skip this entry):** j0-integrator merged.
- **You own:** see the ai-guide-1 row below.
- **Migrations:** none.
- **Append-only shared files:** `apps/server/src/om-tools/index.ts`, `apps/server/src/composition/migrations.ts` (your reserved entries only), your own keys in `*-i18n.ts`, your own entries in `om-tools/input-examples.ts` / `inbound/route-parity.ts`, and your own rows in the om-playbook `routing-map.md`, if it exists on main.
- **Files owned by other queue entries** (table below): earlier entries are already merged, so you may touch their files when your section needs it; list each one in the report. Don't build a later entry's work.

## Approved plan section

(Context only: these contracts are already on main from Job 0. Do not change `packages/contracts`. Report NEEDS if a contract is wrong.)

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

### Job 1: Always-on guide + routing fixes + live refresh

Collision check: this job does not touch features/campaigns, apps/server/src/om-tools/campaigns.ts, WorkspaceCanvas.tsx or CampaignSafetyCanvas.tsx. Those belong to om/campaign-edit-1210.

**Guide**
- Add `content/agent-plugins/om-playbook/skills/om-playbook/references/routing-map.md`. It holds about 30 rows of "user wants → page/tab → tool". Keep it to 4 KiB authored and 6 KiB framed.
- Read the guide from the shipped plugin package, then inject it twice:
  - as the `model.ts` 167-183 context block;
  - once as the CLI per-turn prefix.
- Refuse disable and uninstall for the om-playbook ID only. Studio shows "Always on".
- Reuse `resolveAgentPluginRefs` with deliveryMode `'inject'` from `@jini-ai/agent-plugins/lifecycle`.
- Shrink the fixed system prompt to 2 lines. Move each prompt patch to SKILL.md or a reference file, using the Codex patch-destination table unchanged.

**Drift test**
- Every route and tab in the map exists in `page-navigation.ts` / `page-tab-handles.ts`.
- Every tool name in the map exists in the catalog.

**G fixes**
- **G1:** the Creative navigation description names "Brand profile".
- **G5:** moved to missing-features Job A, which owns `apps/server/src/om-tools/contacts.ts` for F9. One owner per file.
- **G6:** email routes to Agent Plugins → Advanced, with plain "this does not send yet" copy. Dashboard is the direct route.
- **G8, missing-connection part only:** a dead run caused by a missing connection says what is missing and gives one next step.

**Addendum B, live refresh**
- After a write tool succeeds, the server emits the existing `projection-changed` SSE event with the page/tab scope (Gemini item 7).
- The Studio chat-run layer turns that into an invalidation through `@jini-ai/ui/fetch-query`, which OM already uses in `Overview.hooks.ts` and `media-upload.hooks.ts`. Map tool to page with the existing `bindings` table pattern in `apps/studio/src/features/chat-run/model/watch.ts`; don't build a second registry.
- Add a read-only `om_page_refresh({ target })` as the fallback tool (`studioNavigationTargetSchema`).
- AI test: while the Brand form is open, the AI changes the brand voice, and the form shows the new voice without a reload.

### Tests (Job 1)

**Job 1**
- Guide map present in every run's context (agent unit + AI task).
- Map ↔ catalog/routes drift test.
- AI task: "change my brand voice" opens Creative → Brand profile.
- Navigation list contains Brand (G1).
- (G5 tests move to missing-features Job A.)
- An email request routes to the Advanced plugin, with no-send copy (G6).
- A run that dies on a missing connection names the cause and gives one next step (G8 part).
- E2E: the Brand form updates live after an AI edit (addendum B).

## 2. What I cut from the Codex plan, and why

| Cut | Why |
|---|---|
| Error terminal-reason enum + D01 diagnosis (G8 full) | The root is still provisional. Under the iron rule, reproduce it first as a follow-up job, then fix. Only the missing-connection guidance has evidence now. |
| Startup install/repair of the bundled digest, forced `enabled` + `admitted` | Reading the guide from the shipped package removes the repair path (rule 13: delete branching, don't move it). |
| Separate CLI per-turn reservation/budget machinery | Prepend it once. Prompt size is bounded by the 6 KiB cap and the drift test. |
| Drift test coverage of federated/dynamic routes | Speculative; there is no second consumer yet (rule 8). Static route + tab + tool-name checks are enough. |
| Routing-map rows for placeholder/unbuilt routes | They would steer the AI to pages that don't work. Add them when the routes ship. |
| Conditional `progressLabel`, `cli-attempt` edits | Not needed by any G item or addendum item. |
| Terminal/CLI approval-text changes beyond reusing the same server summary | One source of truth: the CLI prints the server's `reviewTitle` / `reviewFacts`. |
| G3, G4 OM workarounds | Jini-layer roots. Fix them upstream once (Jini gap rule). |
| OM-built fork button | Jini 0.7.12 already ships `onForkFromMessage`; OM only wires the callback. |
| Gated-mutations (Codex had already rejected it) | Kept out. |

Target net lines:
- Job 1 is net negative, because the prompt shrinks and its patches move into plugin text.
- Job 2 is about +400-600 lines, mostly the sign-in card hooks and the review builders. Report the actual net.

## Appendix A: Codex plan, prompt-patch destinations and drift test (use unchanged)

Current prompt patches and their destinations

Paths below are relative to skills/om-playbook/.

Current patch in om-client/index.ts:118 | Destination
Studio inspection and live handles | SKILL.md, with the short route/tool rule in references/routing-map.md
Appearance, appearance-mode, select vs click | references/appearance.json
Discover the right package, load only its guidance, standalone skill only when selected | SKILL.md. Reuse Jini's exported command protocol in the host
Chart/table discovery, real rows, gaps are not zeros | SKILL.md historical results workflow and references/playground.json
Enquiry attribution and prior-ad reuse | Keep the two existing workflows in SKILL.md. references/measure.json and references/campaigns.json supply page detail
Account connections and private credential handling | SKILL.md connection workflow and references/addons/integrations.json. Keep the credential boundary in the fixed prompt
Search for the playbook and load a specific reference | references/routing-map.md states the on-demand recipe. Delete the instruction to search for the whole guide first
Navigate once after a verified result, skip when appropriate, verify selection | Keep one "Finish on the result" workflow in SKILL.md
Scoped live help, overview/resource pointer, catalog does not prove readiness | SKILL.md and the opening lines of references/routing-map.md
Bundled defaults, only ask for necessary human action | SKILL.md. Activation and admission remain host-owned
Native vs OM browser, Chrome fallback, everyday profile and backend selection | references/browser.json. Keep verified runtime availability in the CLI transport
om_browser_commit, om_post_guard, handoff for payments and sign-in, safe delete route | references/browser.json. Preserve the host's actual restrictions, including read-only native extension access
Exact approval, no self-approval, self-cancellation evidence, no unverified success | Fixed prompt keeps the invariant. SKILL.md and the map say how to report Stop/continue and what evidence is needed

Drift test. Compare the map's literal route/tab keys against ROUTES and studioPageTabs. Compare its tool names and bounded family selectors against the actual composed catalog, using the existing catalog evidence fixture. Every published OM command must map to a row, including a cross-cutting row for navigation and command discovery. Every exact name must resolve. Fail on a misspelled selector or a new uncovered command. Cover dynamic add-on/federated tools by actual source metadata and a named workflow, not by copying generated hashes into Markdown. Check owner and agent fixture views, no vendor dispatch, and both size caps. A new route or tool without coverage must make this test go red.

3. Five Whys and smallest fixes

Source paths below refer to the fetched commit. Stress observations are from the supplied brief. Where the trace is missing, the finding is a source-level failure path, not a claim about what happened in the live run.

G1 · Brand was open, but the assistant said it did not exist
The run could open and save Brand without a route called brand because the watch action explicitly binds om_brand_save_draft to Creative → Brand profile (apps/studio/src/features/chat-run/model/watch.ts:30–33).

## Appendix B: the `Root:` lines from the Codex plan's 5 Whys (use in your fix commits)

**G1 · Brand was open, but the assistant said it did not exist**
- Root: Creative navigation omitted the published Brand profile tab from discovery.

**G2 · The approval card showed JSON and hashes**
- Root: The exact approval renderer fell back to machine arguments when catalog review text was missing.

**G3 · Progress humanized raw tool names and hashes**
- Root: Tool progress had no host label channel distinct from the executable tool ID.

**G4 · The elapsed timer appeared stuck**
- Root: The activity anchor reset on non-work events instead of a real work transition.
- If the OM trace proves remounting instead, use Root: OM checkpoint turnover remounted the active activity line and reset its clock.

**G5 · A manual add was mistaken for a merge**
- Root: Merge discovery conflated lead capture with contact resolution, and the catalog did not require the documented exact merge review.

**G6 · The assistant wandered while looking for email or Dashboard**
- Root: Intent routing omitted the exact email tab, its no-send boundary, and the direct Dashboard destination.

**G7 · Stop warned about effects on a read-only run, then the assistant invented details**
- Root: The Stop notice ignored server dispatch evidence, and continuation treated no-result gaps as answerable.

**G8 · Generation died without a cause or a next step**
- Root: Runtime and server interruptions discarded the terminal discriminator before the chat could show a useful cause.
- Root: Image guidance did not stop at the verified connection prerequisite and give the matching setup step.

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
