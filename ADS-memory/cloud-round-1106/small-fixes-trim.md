# BUILD BRIEF: small fixes (trim of small-fixes-plan.md, checked against 66ebb64f)
Read ADS-memory/cloud-round-1105/RULES.md and development/COMMON.md §13. Rules: feature slices, index.ts only; DI through ports; fn(required, optional?); cognitive complexity <=10, nesting <=3; no functions in .tsx bodies; library-first, rule-of-two; one approval rule; no vendors in core; regression test per bug fix. Spends nothing, calls no vendor, no migration, no dependency change. One contract edit (item 9) and one route addition (item 5); this job is their integrator.
Plan estimated 325-595 production lines. This brief is about 250. First rebase om/cloud-small-1106 onto 66ebb64f.
## Verdicts
| # | Plan item | Verdict | Why (code) |
|---|---|---|---|
| 1 | Send during startup check | KEEP, changed | Plan missed the cause. Pending discovery makes the runtime unavailable (cli-runtimes.ts:43), runs.ts:110 refuses with `unavailable`, and http.ts:89-90 rewrites any POST `unavailable` into "Write response unavailable; outcome unknown". Wait and send: no send-only disable found in Jini ChatPane/useComposer types, and `disabled` also blocks typing |
| 2 | Card failure reason | KEEP | integration-connection-card.ts:61 and :91 hide the reason |
| 3 | Reconnect after disconnect | KEEP, smaller | card.ts:56 uses target as ID; token.ts:47, memory-repo.ts:72, sql.ts storeSql and ports.ts:4 keep revocation terminal. Keep that. Mint a new ID only when needed |
| 4 | Too many tool calls | KEEP, changed | om-client/index.ts:64 forces search, describe, execute, then site_guide overview and explain. Plan's "text only" misses om-tools.ts:83: the whole query is one literal substring, so a multi-word search finds nothing |
| 5 | History search and rename | KEEP, smaller | ChatStore already has search and manual rename (@jini-ai/chat store/ports.d.ts:57, :62). No new SQL or provenance code |
| 6 | Connect an account in + menu | KEEP | ChatAttachments.tsx:12 has one item; OMChatPane.hooks.ts:117 hides it once add-ons exist. Jini has `ComposerPlusItem` (slots.d.ts:65) |
| 7 | Skill source and description | ALREADY DONE | PackagePages.tsx expanded row shows description and Source. Tovu SkillRow.tsx:25 shows GitHub + commit or Uploaded, which needs GitHub install (out of scope). Retry when that exists |
| 8 | Agent tags | KEEP, wider | Selector at composition/index.ts:66 confirmed. grep counts 0 tags in MeasurePage, TrackingPage, and also LeadsPage, SectionPages, MessageComposer, which the plan skipped |
| - | "Resolve Jini mismatch" first step | CUT | apps/studio resolved chat package is 0.6.23 here. Re-check in the cloud tree; report only if it differs |
| 9 | NEW: run and session cost for CLI chats | KEEP | cli.ts:67 drops usage; runs.ts:282 and model-usage.ts:62 skip non-model runs; usage.ts:14 shows only `estimated` and never passes a total |
## Build, in this order
### 1. features/chat-run/model/session.ts, runs.ts:110
- In `start`, beside `settingsSettled()` at about :325, add `runtimeSettled()`: while settings report `discoveryPending`, re-read `api.settings` every 1 s up to 20 s, honoring input.signal and disposal. Notice: "Checking your AI tools. Your message will send when ready." Inject timers through required.runtime.
- Still pending or not ready: use the existing refusal path (secureFailure, :295), which keeps the draft. Never retry a POST. runs.ts:110: return a definite code (`conflict`), so http.ts stops calling a clear refusal "outcome unknown". Check callers of this code first.
- Tests, apps/studio/tests/session.test.ts: deferred discovery makes zero start calls then exactly one; timeout keeps the draft and shows a reason; settings-save wait intact. Server test: refusal keeps its message.
### 2 and 3. apps/server/src/integration-connection-card.ts
- Replace the throw at :61 with a small code-to-text table (conflict, forbidden, invalid_input, unavailable, cancelled). Never forward exception text. Zod errors from connectionValues map to "A field is missing or invalid". Keep the :63 partial-success text.
- Carry the reason to `outcome` at :91 through a local set in the handler closure. Check Jini's failed-run shape first; if it carries the error, use that.
- saveConnection chooses the ID: a saved row of this plugin named target or `target.*` is replaced; no row at target uses target; otherwise `target + '.' + ids.next({})`. Use integrations.list with pluginId (as integrations.ts:255). Add `ids` and `list` to Dependencies; both call sites at composition/index.ts:424, :436 get one word each. Token paste inherits this.
- Tests, integration-connection-card.test.ts: each failure code with a sentinel secret absent from card, result and error; save, disconnect, same card, save gives a new ID; old ID stays unreadable; a second save replaces instead of minting; foreign plugin still refused. features/credentials/tests/token.test.ts unchanged except a pin that revoked stays refused.
- Must check: an old account binding under a reconnected ID (features/workspaces/src/adapters/sql-store.ts:47). If binding conflicts, report NEEDS; do not widen this job.
### 9. Run and session cost
- Agent: cli.ts nativeEvent: add a `usage` branch beside text_delta with a strict bounded parse. Read the field names from @jini-ai/protocol RunAgentPayload. Take costUsd only if finite and >= 0. Add `onUsage` to CliTurnRunner input (model.ts:18) and keep the last value in the run.
- model.ts:108: put it on the terminal event's payload, also on `cancelled` if seen. Payload is already z.json (agent/index.ts:17), so no run-event contract change. Cost as micros string; do not infer it from tokens.
- Server: model-usage.ts: extend readUsage to CLI turns from om_assistant_events with strict parsing. Keep one query if under the complexity limit. Do not touch om_model_usage (line 1: no agent number establishes a charge) or the generation allowance. runs.ts:282: stop returning undefined for `cli` mode; sandbox still returns none. A turn with no reported cost keeps tokens and is unpriced. Session total sums known costs and is marked partial, since one Stop must not erase the total forever.
- Contract: packages/contracts/src/api/index.ts:23: costBasis gains `reported`.
- features/chat-run/model/usage.ts: show cost for `reported`, pass the session total the way Jini's usage line takes it (read MessageRow.usage.js and formatUsageCost; do not re-sum in OM).
- OMChatPane.hooks.ts:226: evidence text by basis. Reported: "Cost reported by the CLI". Unavailable: "Cost unknown". Estimated: unchanged. No vendor name, no made-up price.
Tests: agent fixture stream with a usage frame reaches the payload; malformed, negative and absent cost give no cost. conversations.test.ts: two CLI turns give run and total; a tokens-only runtime gives "unknown"; a mixed model and CLI chat. chat-parity.test.ts or session.test.ts for the line. cli.ts native resume is absent today (each run is a fresh CLI session), so cost is per run; note in a comment that resume must switch to cumulative snapshots.
### 4. Discovery
- om-client/index.ts:64: "search_tools returns full schemas; call execute_tool directly and use describe_tool only if a schema is missing." Limit site_guide to when the owner asks how OM works or what it can do. Keep every approval and secret sentence. Check the CLI path uses this same text.
- om-tools.ts:83: split the query on whitespace; every word must match. No ranking. Update the :616 describe text.
- card.ts:72: add "Pass the plugin ID as target if unsure; the refusal names the valid targets" (already true, :104).
- om-playbook SKILL.md:6: same wording. Tests: om-tools.test.ts multi-word search; bundled-skill-content.test.ts. Report whether any test pins the old prompt. Plan's 16-25 calls were not reproduced. The owner compares on the next live chat.
### 6. + menu
Prefer Jini's ComposerPlusItem if its prop serves both menu states; otherwise add one item to ChatAttachments and show the accessory with add-ons too. It opens `#/addons/agent-plugins` by existing navigation; no new credential form. Test in chat.test.ts: item present with and without add-ons and without attachments.
### 8. Tags
Add stable `data-agent-element` to main controls on Measure and Tracking (plan's lines) and to real gaps on Leads, Sections and MessageComposer; row identity for repeated fields. No credential field; do not widen the selector. Test through the configured selector in browser-tools.test.ts.
### 5. History (last; shares chat files with 6)
Replace the menu at OMChatPane.tsx:45 with Jini ConversationList. Server: rename and search through the ChatStore in conversations.ts, routes in cli/http.ts and inbound/owner.ts, Studio api and session. Assistant: `om_conversation_rename` (write) and an optional `query` on om_conversations_list (om-tools.ts:682). Update om-tool-coverage.ts. Tests per plan: scope, validation, failed rename, generated title never overwrites manual.
## Tests and delivery
Cloud only: apps/studio, apps/server, apps/agent, features/credentials, packages/contracts, om:check. Red then green for 1, 2, 3, 9. Small commits, no co-author trailers, never push main or om/cleanup-1025.
## Overlaps
Items 5, 6, 9 share OMChatPane.hooks.ts; 2, 3 share the card file. Other Studio chat jobs (om-ui-fixes) must not overlap; coordinator confirms before launch. composition/index.ts has two one-word edits. No shared file with higgsfield-trim.md except integration-oauth files (not touched here).
## Owner decisions
1. Item 1: wait and send instead of plan's visible hold. Recommend wait, which matches the settings-save fix.
2. Item 5: Jini's ConversationList requires onDelete. Recommend asking Jini to make it optional (reusable gap), no fake button; if that is slow, ship real delete with a confirm, since gaps.md already lists it.
3. Item 9: CLI-reported cost on a subscription login may not be a real bill (my belief, unverified). Recommend the wording "reported by the CLI", no extra disclaimer.
## Could not verify
- Jini failed-run payload, ComposerPlusItem prop name, Jini total prop, ChatStore.search match scope (titles or message text), and whether Leads and Sections hold real controls: read them first.
- Item 1's chain is from code, not a live run; the owner's real case may also include a stalled POST.
- The real Opus cost line needs one owner chat turn after the build (uses the owner's Claude login, no OM vendor spend).

## Added 2026-11-06 by the coordinator
Decisions: startup bug waits and sends; cost line wording is "reported by the CLI"; if Jini's history list requires onDelete, ship real delete with a confirm and list the optional prop as a Jini request.
New item, do it first: the running server can lose its database. Seen on 66ebb64f: 18 minutes after start every SQL-backed API answered 503 in under 20 ms ("Assistant storage unavailable" in apps/server/src/conversations.ts:55, "Campaign SQL unavailable" in features/campaigns/src/adapters/sql-repo.ts:174), job activity stopped at the 09:45:01 tick after measure.sync_metrics failed, quick_check was ok, disk had space, restart cleared it. Find how one failure can wedge the shared connection, for example a transaction left open, fix it, and add a regression test. Log the underlying error class without secrets instead of hiding it. Also explain why audit_entry holds 320 MB of a 518 MB database after a few days of desktop use, and fix it if the cause is small. Report it if it isn't.
