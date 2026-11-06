# BUILD BRIEF: Higgsfield image from chat (trim of higgsfield-plan.md, checked against 66ebb64f)
Read ADS-memory/cloud-round-1105/RULES.md and development/COMMON.md §10, §13. Rules: feature slices, index.ts only; DI through ports; fn(required, optional?); cognitive complexity <=10, nesting <=3; library-first, rule-of-two; one approval rule; no vendors in core; vendor code stays in the plugin; regression test per bug fix. No migration, no dependency change, no live vendor call in tests.
SPENDS AND CALLS A VENDOR only after the build, by the owner: first sign-in registers a real OAuth client at Higgsfield; each approved image spends the owner's credits.
Plan estimated 700-1,200 lines through the typed creative path. Tovu's working route is smaller: hosted MCP tools, a card, poll, import by URL (Tovu GUIDANCE/SKILL; first-hand asset 2026-09-09). This brief is about 150 production lines. BLOCKED on owner decision 1.
## Verdicts
| # | Plan item | Verdict | Why (code) |
|---|---|---|---|
| 1 | Plugin oauth.json | KEEP | addons.ts:141 reads only that path; plugin has only oauth-discovery.json |
| 2 | Extend OAuth boundary | KEEP, smaller | integration-oauth-contracts.ts:20 forces client_secret_post with PKCE. jini-oauth-common.ts:73 fails with no saved client. `registerOAuthClientDynamically` is exported by @jini-ai/oauth 0.6.19 (index.d.ts:17). Skip runtime discovery: endpoints are declared, and allowedAuthorizationOrigins comes from them (composition/index.ts:564) |
| 3 | Sign-in from chat | KEEP | integrations_oauth_start exists (addon-tools.ts:44, pluginId only). integrations_request_connection refuses `oauth` cards (card.ts:68), so the skill must name the start tool |
| 4 | Plugin src/host.ts | CUT | Federation already transports MCP calls with server-side credentials (addon-federation.ts:88) |
| 5 | Generalize creative composition | CUT | No second consumer. Sandbox path stays as is |
| 6 | Durable Jini store, poll, cost adapters | DEFER | Needed for unattended polling and priced allowance. Waits on real pricing. Unknown outcome already refuses retry (addon-federation.ts:222) |
| 7 | Byte import in creative.ts | CUT | URL import exists (service.ts:29, om_media_import at om-tools.ts:863). See gap D |
| 8 | Admission last | KEEP, changed | Only the plugin flag matters on this path (admittedBinding, addon-federation.ts:127). Fingerprints are not consulted; dispatch compares fresh schemas (:228) |
| - | Video, batches, reference images | DEFER | Agree with the plan |
| - | Full chat-to-Media integration suite in plan | KEEP, smaller | See Tests |
## What the plan missed
- A. **No bearer token would be sent.** provision never sets credentialConnectionId (external-mcp.ts:79), and addon-federation.ts:97, :289 send a token only if it is set. Result: 401.
- B. **Every tool gets one policy.** discoveredDefinitions (addon-federation.ts:183) applies plugin-wide effects, and riskHints in plugin.json are read by nothing in the server (grep). With capabilities.json declaring generation, models_explore and job_status would also be blocked at :200. plugin.json's hint `spend` is also not an effect toolPolicy knows; `ad_spend` and `generation` are.
- C. **Safety cannot dispatch unknown cost.** state.ts:94 assesses unknown as exact_spend, but repository.ts:53 then refuses "No enforceable USD upper bound". COMMON §10 says unknown cost is allowed with explicit approval. Higgsfield charges credits, and no reviewed USD price exists. Plan's "unknown stays blocked" means the goal cannot be reached without price evidence.
- D. **Agent cannot call the import.** assetImportRequest requires expectedDigest (types.ts:22; import-adapter.ts:60, :72, :78), which the agent cannot know for a CDN URL.
- E. **Capabilities shape.** plugin.json:51 is an object; agent-plugin-backends.ts:349, :1104 parse an array and would throw. om-playbook, anthropic and google also use `{}`, so whether this path reaches them is unverified.
- F. **Stale tools after sign-in.** Discovery failure is cached until reload (addon-federation.ts:164), so tools stay "unavailable" after sign-in.
## Build, in this order
1. **Plugin oauth.json** (namespace folder): provider with authorization and token endpoints from Tovu's 2026-09-10 research, usesPkce true, clientAuth none, scopes openid email offline_access, resource, registrationEndpoint.
2. **OAuth boundary:** integration-oauth-contracts.ts gains one schema variant for a public PKCE client with `registrationEndpoint`. In integration-oauth-vendors.ts authorize, if the variant has no saved client, or the saved client's redirect differs (the local port can change; Tovu keeps registeredRedirectUri for this, external-mcp-oauth.ts:305), register once through the Jini function with guarded HTTP and store it in the existing sealed `oauth-client.<plugin>` record. Keep the standard exchange path. Generic: any hosted MCP plugin can use it; no plugin ID in core. Confirm the resolved provider passes `resource` (jini-oauth.ts:49).
3. **Credential at dispatch:** at addon-federation.ts:97 and :289, when a plugin row's server declares oauth, resolve the plugin's saved connection through integrations.list. This survives reconnect (small-fixes-trim item 3). Replace the static field only for plugin rows.
4. **After sign-in:** on OAuth completion, reload that plugin's bindings through the existing store (setPluginEnabled does saveRow and reload). Enable the plugin as the token card does.
5. **Per-tool policy:** discoveredDefinitions reads the admitted manifest's `servers.<id>.riskHints[tool]`; absent stays plugin effects, then write. Plugin hints become `generate_image: ["write","generation"]`, reads as they are. `jobs_wait` and other undeclared tools stay write.
6. **Generation card (owner decision 1):** at addon-federation.ts:200, a tool with policy `generation` from an admitted plugin no longer gets unavailableReason; it runs like a write through jobs.dispatch (:212) with `ownerOnly: true` so om-tools.ts:384 gives no Always allow. Card must say the action uses account credits and the cost is unknown. `ad_spend` and internal stay blocked. Check the om-tools.ts:341 financial branch is not entered, without changing it.
7. **Import:** expectedDigest becomes optional in assetImportRequestSchema (media-library). Absent: fetch, compute, dedupe by computed digest. Present: same as today. Keep the guarded fetch and provenance.
8. **Manifest:** plugin.json `capabilities: []`, `admitted: true`, keep `enabled: false` until sign-in. Rewrite credential card `label` and `intro` (:18), which say sign-in is unwired. Update package.test.ts and leave the unused typed src in place (owner decision 3).
9. **Skill, SKILL.md (69 lines):** the whole flow: integrations_oauth_start and hand over the link; integrations_oauth_status; search generate_image, models_explore for the account; one image; owner approves the card; job_status until done; om_media_import with the CDN URL and rights provenance; Media is not done until import succeeds. Never resubmit on unknown. One model, one image.
## Tests
Synthetic transports only, cloud only.
- integration-oauth-vendors.test.ts: public client registers once; reuses it; re-registers on changed redirect; registration failure is secret-free; replay and scope mismatch refused.
- addon-federation.test.ts: bearer sent from the saved connection, none when disconnected; reconnect uses the new one; hints give read versus generation; generation shows a card with no Always allow; denial makes zero calls; undeclared tool stays write; `ad_spend` stays blocked; unadmitted plugin skips discovery; tools appear after reload. Update the case pinning generation as unavailable.
- media-library tests: import without digest; dedupe; digest mismatch still refused.
- One server test with a fake MCP: start, callback, card, generate, job_status, import, asset exists.
- Plugin package.test.ts. Existing plugin typed tests stay as they are.
## Overlaps
- Instagram job (binding-trim.md) changes agent-plugin-backends.ts:1093. This path does not use that gate: federation is separate, so no collision. Do not edit that file. Build after it merges only if rebasing composition/index.ts conflicts.
- COMMON §10: generation under the allowance is untouched; this path is the unknown-cost branch and never counts against the $10/day.
- integration-connection-card.ts (small-fixes-trim items 2, 3) is not touched here, but step 3 relies on its reconnect result. Build small fixes first.
- Contracts: none, unless media's schema is re-exported there.
## Owner decisions
1. **Unknown-cost generation by card.** Options: (a) card on every image, cost shown as unknown, not counted in the allowance, cap is the prepaid credit balance; (b) give a reviewed USD price per model, then build the deferred typed path with allowance tracking, 700+ lines. Recommend (a) now. It opens the gate at addon-federation.ts:200, which the plan wanted kept, and matches §10 wording but not repository.ts:53, so it is your call.
2. **Pre-approve the first real test:** sign-in creates a real client registration; one image spends credits. Recommend you do both yourself after the build.
3. **Unused typed plugin code** (about 900 lines of src, written and never run per HANDOFF). Recommend keeping it until you pick the priced path, then retire or wire it (§13).
## Could not verify
- Whether Higgsfield still accepts this registration, a localhost redirect, or a client not named in its `potential_clients` hint. Endpoint facts are from 2026-09-10; the first owner sign-in is the test. If refused, stop and report; device code is unresolved upstream.
- Current tool names and result shapes: unpublished; Tovu's list dates from September. Skill must discover live.
- Credit cost per image; provenance fields for om_media_import; whether card text has a slot for the credits line; whether an MCP result returns usable URLs under the import guard.
- Live behavior of all of this: no tests run, no vendor call made.

## Owner decisions, 2026-11-06
Decision 1: a card on every image, cost shown as unknown, not counted in the allowance. Decision 2: the owner approves the first real image after the build, driven through OM's chat. Decision 3: keep the unused plugin code for now. The Meta paused path is proven on the tip of this branch; don't change it.
