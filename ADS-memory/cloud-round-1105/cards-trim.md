# Trim: cards and gaps plan, 2026-11-05

Read-only review of source and installed packages. Nothing was run except one local script that measured a built form's size. S = apps/server/src, U = apps/studio/src, P = content/agent-plugins.

## Verdict: APPROVED WITH CUTS

The direction is right: Jini secret card, existing sealed store, Meta token as the first target. The plan is not buildable as written, because its core assumption fails: **a parked card call does not survive OM's runtime.** It also leaves out the files that carry the card to the browser. Use the job list below in place of C1-C8.

## Runtime answer: does a surface get from tool to browser and back?

No. Six breaks, each with a small fix. One piece already works: the agent can wait on a pending operation without any change.

| # | Break | Evidence | Smallest fix |
|---|---|---|---|
| 1 | A held call dies at 15s. The agent callback has a 15s deadline; the disconnect aborts the request signal, which aborts the card's signal, so the exchange reports `abandoned`. | apps/agent/src/om-client/index.ts:85; S/inbound/om.ts:86 ("never holds the card here"); S/om-tools.ts:441 awaits invoke; S/inbound/http.ts:188-190; S/om-tools.ts:123 | Add one dispatcher branch for a human-interaction definition: run `invoke` detached with no request signal and return `pending` with no cardId. |
| 2 | No MCP-UI emitter. `invoke` has no emitSurface; the only frame is strict A2UI. | S/om-tool-types.ts:74; S/inbound/frontend.ts:172 | Add `frontend.surface()`: enqueue a bound `{type:'mcp-ui',runId,frontendSessionId,resource}` frame, supplied as emitSurface. A built form measured about 32 KiB, under the 64 KiB cap. |
| 3 | The browser rejects the frame. An unknown frame goes to `onError`, which starts the reconnect retry. Session state and slots are A2UI-only. No MCP-UI renderer is registered and no sandbox proxy exists. | U/features/chat-run/model/page-actions.ts:96-97,127-133,108-110; U/features/chat-run/model/session.ts:336; U/widgets/om-chat/OMChatPane.hooks.ts:156,196-199 | Add the frame schema, session state (newest per URI), an ext slot and `registerMcpUiSurfaceRenderer({registry,...})`. |
| 4 | No answer route. | S/inbound/frontend.ts:190-197 | Add one POST in `handle` (already owner-only) that calls `deliver`. |
| 5 | Stream lifetime kills the run. The stream closes 5 min after attach, not after run start, then voids and cancels bound runs. A card opened at minute 4 gets 1 minute. **This also affects ordinary chat today.** | S/inbound/frontend.ts:249,153,74-77; S/composition/index.ts:368 | Re-arm the lifetime while a live binding exists. About 3 lines. |
| 6 | Desktop blocks iframes and links: `frame-src 'none'`, `script-src 'self'`, non-same-origin requests and frame navigations cancelled, every popup denied. | apps/desktop/src/electron-host.ts:22,81-83,94,101 | See decision D1. Browser needs no change. |

What already works once break 1 is fixed. All with no agent edit:
- `execute_tool` returning pending with no card is valid (packages/contracts/src/api/index.ts:124).
- The agent polls once a second to the run deadline, tolerates a null card, and returns the completed output to the model (apps/agent/src/runtime/om-tools.ts:30-31,55-71,88).
- Cancel aborts the card through `markInterrupted` (S/om-tools.ts:257).
- Both model and CLI turns share this path (apps/agent/src/runtime/model.ts:133-136).

Remaining hard limit: run 5 min (S/runs.ts:127), operation 5 min (S/om-tools.ts:579), exchange idle 5 min (daemon default). See D2.

## Wrong or missing claims

1. C1-C2 "published engine + small adapter" is not enough without breaks 1-5. C8's list omits frontend.ts, page-actions.ts, session.ts, contracts, electron-host.ts and om-client.
2. "ONE approval: no generic card" has no mechanism. Any write policy reaches `present` (S/om-tools.ts:442-443). The break 1 branch must also skip it. Do not relabel the tool as read.
3. "Enable through the owner action" is not assigned to any job, and `addons_set_enabled` would add a second card. A disabled plugin exposes no tools (S/composition/addons.ts:153). The save closure must enable it.
4. "Preserve deliberate disablement" cannot be done today: the activation row has no actor (S/composition/addons.ts:567). See D3.
5. C4 does not reach the owner's workspace. Manifest `enabled` is recorded only if absent, and earlier state wins (S/composition/addons.ts:414,364).
6. "Refresh tool discovery" is not needed. The catalog is re-read per call (S/om-tools.ts:237-240) and the agent holds only three meta-tools.
7. `probeCredentialConnection` exists in integrations 0.6.19, but that package is not an apps/server dependency and C8 does not add it. Not needed: the plugin read is the verification.
8. Accidental-paste redaction is promised (plan:69) with no job, and OM has no use of it today (no `redactUserText`, `guardUserText` or `onSecretRedacted` in apps/studio or apps/server). See J2.
9. Part B rank 7 "S/M for existing paths" is too low. `instagram_publish_post` needs an account binding (S/composition/agent-plugin-backends.ts:1094), and no binding tool exists (S/om-tool-coverage.ts "Account binding"). So posting depends on rank 3.
10. Plan:148 "run tests" conflicts with the owner's no-local-tests rule. Briefs must say cloud only, and no indexing.
11. C3 risk the plan does not name: flipping top-level `admitted` also opens the campaign and conversion checks that read only `state.admitted` (S/composition/agent-plugin-backends.ts:718,899). Production writes still refuse in non-sandbox mode (:730 area), but J3 must show that these paths still refuse.

Jini exports at installed versions, all confirmed present: `defineSecretCardTool`, `buildOutcomeSurface`, `createSurfaceExchangeStore`, `askThenReport`, `McpUiSurfaceCard`, `mcpUiSurfaceSlotKey`, `registerMcpUiSurfaceRenderer`, `createMcpUiToolCaller`, `buildSandboxProxyDataUrl`, `buildIsolatedSandboxProxyHtml`, `probeCredentialConnection`. `@jini-ai/daemon` is not in apps/server yet; add it by hand-editing the importer, then `install --offline --frozen-lockfile`.

Part B file:line claims spot-checked: correct or within a few lines (owner.ts:137, navigation:89, campaigns.ts:149, agent-plugin-backends:642/730, composition:396, addon-federation:200, GBP plugin:23, addon-tools:94/117).

## Typed-answer rule

Neither plan.md nor prompt.md mentions it. **The brief does not say so; J1 must carry this rule verbatim:**

> The answer route only delivers. It requires a non-empty string `params.__exchangeId`. It refuses any body without one and any body containing `__typedAnswer`, with or without an id. It never calls `findTypedAnswerTarget` and never executes a tool. It calls `deliver({exchangeId, params, principalId: scope.ownerId}, {toolId: toolName, channel: 'mcp-ui'})`. Set the card's `ctx.principal.id` to `scope.ownerId`, not the agent id, or real answers fail as binding-mismatch.

Required test: `{toolName, params:{__typedAnswer:'x', token:'attacker'}}` with one open card returns a refusal, and the card stays open and unsaved. Also repeat Tovu's safe-path gap as a Jini note; do not fix it here.

## Final job list

**J1 server card (replaces C1 and C8's server half), 90m.** Files:
- S/integration-connection-card.ts + (tool `integrations_request_connection({pluginId,target})`, strict metadata-only input)
- S/inbound/frontend.ts (`surface()`, answer POST, lifetime re-arm)
- S/om-tools.ts, S/om-tool-types.ts (human-interaction branch)
- S/om-tool-coverage.ts (row)
- S/composition/index.ts (store, mount)
- packages/contracts/src/agent/index.ts, packages/contracts/src/index.ts (frame schema)
- apps/agent/src/om-client/index.ts:64 (one sentence: ask through this tool, never ask for secrets in chat)
- apps/server/package.json, pnpm-lock.yaml
- apps/server/tests/integration-connection-card.test.ts +

Behaviour: save calls existing `integrations.connect` or `setOAuthClient`, enables the plugin, and returns only status plus connectionId. No-frontend fails closed. Result says "saved, unverified" and the model then calls the read; never claim connected before that read succeeds. Support saveKinds api-key, app-credentials and oauth-client; refuse plugin-secret with a pointer to Integrations until a plugin needs it.

Tests to keep: secret absent from events, operation snapshot, result and logs; cancel, expiry and abort; typed-answer refusal; wrong-owner refusal; no generic card appears; ad-spend tools still get exact cards.

**J2 studio card (replaces C2 and C8's mount), 60m.** Files:
- U/features/chat-run/model/page-actions.ts (accept frame)
- U/features/chat-run/model/session.ts (state, never persisted)
- U/widgets/om-chat/OMChatPane.hooks.ts (slot, renderer, caller path)
- apps/studio/tests/integration-mcp-ui.test.ts +

Use `buildSandboxProxyDataUrl(window origin)`. Wire chat redaction before send, plus server-side redaction at run start in the owner ask path (confirm exact export and owner.ts line in the brief; `dist/core/user-text-redaction.d.ts` exists). Test that a pasted token never reaches the prompt.

**J3 plugins (merges C3, C4), 30m.** Files:
- P/meta-ads/plugin.json, P/meta-ads/io.github.ainsep.openmarketing/capabilities.json
- P/om-playbook/plugin.json, P/seo/plugin.json, P/email-lifecycle/plugin.json
- P/meta-ads/io.github.ainsep.openmarketing/tests/connection-card.test.ts +

Meta: add one api-key card; set top-level admitted and `instagram.accounts.v1` admitted in both files; all others stay false. Test that every other capability is still refused (claim 11).
Skills: `enabled:true` on the three instruction packages; `admitted` stays false, because loading checks only `enabled` (S/addon-tools.ts:101).

**J4 OAuth (C5), 60m, after J1-J2 accepted.** Extend S/integration-connection-card.ts; add apps/server/tests/integration-oauth-card.test.ts +. Standard Google flow; call `integrations.startOAuth` directly so the Connect card is the one approval. Same URI goes connect, then sign-in link, then outcome. Add a desktop open-external port only if D1 includes desktop.

**J5 page copy (C6-lite), 30m.** Files: U/widgets/workspace-canvas/ui/WorkspaceCanvas.hooks.ts, U/shared/navigation/index.ts, one test. Extend the existing `emptyStates` table to creative, measure, connections, plugins and settings; remove Creative's `soon` flag.

## Cuts

- S/inbound/integration-card-answers.ts: frontend.ts already is the owner-only browser relay.
- U/features/connect-integration/*: about 20 lines belong in the existing chat-run and om-chat seams.
- S/integration-oauth-card.ts: extend the one card file; split only if lint requires it.
- C8 as a separate job: it left C1-C7 as dead code until mounted.
- P/om-playbook/skills/connect-and-continue: a skill must be discovered before it can help; the tool description and one prompt sentence do this. The owner's skill preference still holds for vendor how-to.
- Probe and integrations dependency: the plugin read is the verification.
- "Refresh discovery" step: already live on every call.
- Surface restore and recovery: answers are not retained; a reload voids the run honestly.
- Overflow wrapper and pending-card focus helper: later Jini asks, not needed for the goal.
- C6 full data loading: 90m for a real read layer; J5 removes the visible error first.
- C7 media seam: useless until production deployment metadata exists (agent-plugin-backends:646-647).

Kept: local declaration-to-SecretCardForm mapper. It is a shim; name its trigger per COMMON §13 (Jini `ui/mcp-ui/credential-card` ships). File Jini asks for credential-card and connection-card; neither blocks.

## Order and overlaps

Live chat job holds (dirty): U/features/chat-run/model/page-actions.ts, U/widgets/om-chat/*, U/composition/index.ts, apps/agent/src/runtime/cli.ts and tests.

1. Now, no overlap: J3, J5.
2. J1 after the chat job confirms it has released S/inbound/frontend.ts, S/om-tools.ts and S/composition/index.ts. None is dirty yet, but they are "chat parts of apps/server".
3. J2 after chat handoff and J1's frame schema. It overlaps the live job on page-actions.ts and OMChatPane.hooks.ts.
4. Accept in a browser, then J4.

J1, J2 and J4 touch nothing in J3 or J5. J1 is the only integrator for contracts, lockfile and composition.

## Card goal vs Part B

Needed for the card: J1, J2, J3 Meta part. OAuth next: J4. Everything else in Part B can wait.

Cheapest high-value fixes for the owner to see first:
1. **Stream lifetime (break 5):** ordinary chat runs can be voided at a random point today. 3 lines; included in J1, and could ship earlier.
2. **Skills on (J3):** "make a marketing plan" works with no vendor. One-time enable needed on the existing workspace (D4).
3. **"Domain details unavailable" and Creative SOON (J5):** the most visible broken-looking pages; about 6 lines.
4. **Account binding tool (rank 3, M):** the next real wall after connecting. Every non-connection-only vendor call, including Instagram posting, fails without it. Small next job after the card.
5. **Stale todo:** correct the Instagram and GBP entries. Doc edit only, after the live job releases ADS-memory/todos.md.

## Owner decisions

- **D1 Desktop or browser first?** The data: proxy needs no server route in a browser. Desktop needs CSP, request-filter and frame-navigation changes (electron-host.ts:22,81-83,101), and frame CSP inheritance may block the inline proxy script. Recommend: accept in the browser today, then a small desktop job (same-origin proxy route with its own CSP, exempted by path). If the owner only uses desktop, that job joins J2. Fallback if it fails: a native React card posting to the existing owner routes.
- **D2 Card wait limit?** Five minutes is fine with a token in hand and tight otherwise. Recommend: keep 5 min today with an honest expiry and retry; raise the three constants to 15 min only if the first run feels short.
- **D3 Does submitting a card turn the plugin on?** Recommend yes, and say so on the card. The human is asking for this plugin, and OM cannot tell default-off from deliberately-off without a new column.
- **D4 Existing workspace skills:** recommend one enable through Add-ons, no migration, since a migration would override real disables.
- **D5 Meta token:** does the owner have a Meta user token with page scopes? If not, the live test waits on that, and a short-lived Graph Explorer token may expire. Recommend confirming before J3's live test; no code changes either way.

## Not verified (budget stop; put in briefs as checks)

- CLI hosts' own MCP tool-call timeout during a held `awaitOperation`. It may cut the wait short, as it would for approval cards today. No timeout setting found in agent-runtime dist. Must be exercised with Codex and Claude Code.
- How Jini's frontend bridge treats an unknown frame after OM's check accepts it.
- How Studio displays a pending `tool_result` with no card.
- Whether other Meta contributions have no capability envelope and so open on admission.
- Whether existing tests assert Meta or skills are off (catalog-composition, boot, addons tests).

## Update from coordinator, 2026-11-05
Owner approved Jini moves (via tovu-23, OM's Jini contact): card callback core to daemon/http, ui/mcp-ui/sign-in-card, hosted sign-in wait + handoff to integrations/api-connections. Built after the secret-card security fix; unpublished, version to come; 0.6.22 won't have them. J1: do not copy Tovu's route; write only the small delivery-only route under the typed-answer rule, and name its replacement trigger per COMMON §13 (Jini's callback core ships). J4: use the Jini sign-in pieces if published by then; otherwise reassess before writing a copy.
