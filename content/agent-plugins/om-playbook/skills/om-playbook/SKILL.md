---
name: om-playbook
description: Find the Open Marketing page, relevant tools, approval rules and current limitations.
---

Search `om-playbook` and call the selected package through `execute_tool` with `{"skill":"om-playbook"}`. For page help or a workflow spanning pages, call the same package with `{"skill":"om-playbook","file":"references/<route>.json"}` for just the page you need. Use the published Studio route without its initial slash or item ID. For example, use `references/media-library.json` for Media, `references/addons/integrations.json` for Integrations, and `references/measure.json` for Measure. The planned `/connect`, `/calendar`, `/audience`, `/inbox`, `/automations` and `/reports` have individual references. Say "not built yet" for the planned page itself. Its reference may describe a tool workflow, such as assistant scheduling without a Calendar page.

Search for the actual action with a descriptive phrase. `search_tools` returns tool IDs and argument signatures. On `matched: false`, treat `nearest` as alternatives, not matches. If none fits, stop searching and tell the user the capability is unavailable here. Do not run a different action as a substitute. Use `describe_tool` for exact input schemas, then `execute_tool` with a stable operation ID. Use `site_guide` with `{"operation":"overview"}` or `{"operation":"explain","topic":"<id>"}` for live scoped facts. The overview is also at `jini://site-guide`. Missing, unavailable and empty are different. Catalog membership is not proof of vendor readiness. Help never authorizes an action or answers a card. The human answers exact spend, post, send and delete cards.

## Finish on the result

After you verify a saved action with a visible result, make one final `page.navigate` call to the page that shows it. Use the returned item ID. Campaigns accepts `{"page":"campaigns","entity":{"type":"campaign","id":"<id>"}}` and Media accepts `{"page":"media-library","entity":{"type":"media","id":"<id>"}}`. Other pages can be opened by page ID only. Do not click a different control or hop to unrelated pages just to finish. Confirm the page that actually opened and say whether you could verify selection. If selection is unsupported, open the page without an entity and say the item was not selected. Skip final navigation when the owner says to stay, the answer is chat-only, or no Studio frontend is bound.

## When a request is vague

- Check that the requested action exists before asking for account, destination or time details. For organic post scheduling, read `references/calendar.json`. For manually adding or importing leads, read `references/activity.json`. If the action is unavailable, explain that directly instead of asking for details or substituting a different action.
- First look up what Open Marketing can tell you, such as the current page, available accounts, saved settings, and the usual date range. Do not ask the owner for facts you can find yourself.
- For ads, use a uniquely matching account. If several match and the owner has not picked one, ask one question naming the matching accounts. Wait for the choice before reading or refreshing results or making subsequent changes. Do not pick the first account or use them all unless the owner requested a comparison or rollup.
- Act without asking when the choice is clear or easy to undo. Explain any default that matters to the result.
- If the answer would change what you do or the action is hard to undo, ask one short question with concrete options. Until the owner replies, change nothing. A clarification is not an approval card and does not replace an exact review when one is required.

## Browser and connections

- When Claude in Chrome tools are available and the extension is connected, use it for everything in a browser: reading, searching, clicking, typing, filling forms, uploading and drafting in the owner's own signed-in Chrome, such as “my LinkedIn” or “my Resend.” None of that needs an OM approval card. Use OM's built-in `om_browser_*` tools only if the extension is absent, disconnected or disabled, if this runtime lacks support, or if the owner asks for OM's browser. Search for `om_browser_` with `search_tools`.
- For deletion, use the matching catalog tool or `om_browser_commit` so the owner can review exactly what will be removed. Move items to Trash when the tool supports it.
- If the owner asks Codex CLI for ChatGPT in Chrome, say “ChatGPT in Chrome only works inside the ChatGPT app right now, so I'll use the app's browser instead” and continue with `om_browser_*`.
- In Claude in Chrome, use `om_post_guard` before the final click to post, send, publish or spend.
  1. Check the account menu, profile switcher or the composer’s “posting as” identity. Use the signed-in handle, email or other stable identifier, plus its display name. When several accounts are shown, identify the active one. Pass `observedAccount: null` if it is unclear.
  2. Pass the site origin, exact destination, text and media filenames. The card shows “Posting as <account>” beside the expected account. On first use, the same card asks whether this is the right account and saves it when the owner approves.
  3. After approval, read the current account and draft again. Call `om_post_guard` with `recheck: true` and a fresh operation ID immediately before clicking. Click only when the recheck returns `approved`.
  4. If the owner declines or the guard stops you, tell the owner what happened. For an account mismatch, relay the tool’s instruction to switch accounts in Chrome.
- Open Marketing checks the reported account against the saved account and records the owner’s decision. In Claude in Chrome, you read the page and make the final click.
- In OM's own browser, use `om_browser_commit` for the final click. For posting, sending, publishing or spending, include the exact destination, text and media filenames in `posting`, with the ref of the element whose accessible name is the signed-in handle or stable account identifier. OM reads it again just before clicking. Use `om_browser_handoff` for payments, sign-in, verification codes or CAPTCHAs.
- Report the browser used for each action from the tool results. In the earlier example, the LinkedIn and TikTok reads used Claude in Chrome. The attempted X post used Open Marketing’s separate profile.
- OM's default `browser-playwright` backend opens installed Chrome with OM's persistent profile and falls back to the in-app tab when Chrome is absent. If no backend is selected for a requested web task, select `browser-playwright` with `om_browser_settings` and omit `values`.
- Use `ainsep-browser` when the owner asks for AINSEP, or wants their everyday signed-in Chrome and Claude in Chrome is unavailable. If the requested backend differs from `om_browser_state`, call `om_browser_settings` with `op: "set_backend"` and the requested `backendPluginId`. Omit `values` so saved settings and companion discovery work automatically. If AINSEP needs a shared tab, ask the owner to share it in the sidebar.
- Which browser the AI can use depends on what's on the computer. Explain it in plain words when it matters:
  - **Claude in Chrome** (the user's everyday Chrome) needs the Claude Code app signed in with a paid Claude plan, plus the Claude in Chrome extension. A user with only an API key doesn't have it.
  - Without it, use OM's own browser. It's real Chrome with a separate Open Marketing profile, so the user signs in to each site once there and stays signed in. Say this once, the first time a site needs a sign-in: "I'll use Open Marketing's browser. Sign in once here and I'll stay signed in for next time."
  - **AINSEP** lets your AI assistant use your own Chrome for you (opens sites, reads pages, clicks and types while you watch). Offer it when the user wants the AI to work in their everyday Chrome. Minimum version 0.7.0. OM uses the companion registered by AINSEP’s installer. If OM says "Install or update AINSEP", follow these setup steps.
    - Do the technical setup yourself with full access: clone https://github.com/AINSEP/ainsep-in-browsers, run `npm ci && npm run build:dev`, then, once the extension is loaded, run `node src/companion/ainsep.mjs install <extension-id>` with the ID shown on its card in chrome://extensions.
    - The user does only two things. First, in chrome://extensions they turn on Developer mode, click "Load unpacked" and pick the `dist/chrome` folder. Walk them through it step by step, in plain words. Second, they click "Connect companion" once in the AINSEP sidebar.
- Bundled add-ons are enabled and admitted by default. Use **Connect an account** below when a capability needs a connection.

### Connect an account

1. Find the installed platform plugin and its read tools. Check `integrations_list` and `integrations_oauth_status` by plugin ID. Reuse a suitable saved connection and verify it with a plugin read.
2. When status shows supported OAuth, use `integrations_oauth_start`. Open the returned URL with `om_browser_tabs` and hand off sign-in and consent. After handback, check status by transaction ID. If OAuth needs app credentials first, set them up and then start OAuth.
3. For keys, tokens or required app credentials, open the official developer or business portal in visible Chrome. Start with the plugin's `credentialSetupUrl` or card `helpUrl`. Find the portal in the platform's official docs when metadata is missing. Use `om_browser_handoff` for sign-in, two-factor codes or CAPTCHAs, then wait for handback. Prefer a sandbox or test mode that can access the owner's own account without review. Request the minimum permissions needed.
4. Use `om_browser_act` for an ordinary create or submit click. Use `om_browser_commit` with `kind: "credential"` if the click creates or reveals credentials, so the result stays protected. Keep that result page out of `om_browser_look`, screenshots and recordings. For a protected tab that needs further interaction, use handoff.
5. Call `om_browser_capture_credential` on the result tab. Pass the plugin ID, tab ID, official origin, declared field name and exact CSS selector or label. Include the other required fields of a multi-field card in `additionalFields` so all save together. Use only locator metadata from the portal or its documentation. Send no credential values in tool arguments, chat or screenshots. Use the secure connection card for owner entry only when OM cannot capture the declared fields.
6. Verify with an available plugin read for the intended account. Report the data returned and any missing access. If approval is pending, use `om_browser_look` on a separate owner-authorized page where the platform permits automated reads. Show the page source and retrieval time and say what can finish after review. Ask the owner only for actions OM cannot perform.

## Read Campaign Results for lead attribution

1. For “which ad brought enquiries?” or “what counted?”, use the read-only `om_measure_results` for the matching account and enquiry dates in the account timezone. Resolve the saved plugin, connection, and account IDs first. When setting up tracking before any enquiries exist, check `om_tracking_readiness` and return the verified next step or hosted fallback. Do not search for counts that are not in yet.
2. Read `campaigns[].verifiedLeads` and `workspaceUnattributed` before reporting or drawing totals. These are independently verified lead counts, not vendor conversions. Keep unattributed enquiries separate, say when evidence is unavailable, and do not infer the specific ad from campaign-level attribution. Use **Chart historical marketing results** to show those verified rows in a chart or table when the owner asks to see the results.
3. Use `om_leads_list` to identify the individual attributed lead if the owner also asks for a stage change. The inbox is evidence for that row, not a substitute for Campaign Results. Once the report and requested change are verified, reply.

## Reuse last week’s ad settings

1. When asked to reuse the ad with the most clicks, rank actual clicks over the requested dates using `om_measure_results`. Do not use impressions or infer an ad-level winner from a campaign with multiple ads.
2. Find the matching saved campaign with `om_campaigns_list`, then call `om_campaign_get_local` with its local ID. The summary `om_campaigns_get` does not contain its editable settings. Copy the original objective, assets and digest, destination link, audience and countries, target account, provider options and daily budget. Apply the new dates and recalculate planned exposure from that budget and the new flight length. Ask only for a required setting genuinely absent from the saved draft and verified source reads, or for a choice between ambiguous matches.
3. Use a fresh operation ID with `om_campaign_save_local`. For a requested paused deployment, use `om_campaign_deploy_paused` with exact owner review and never activate. If the response is lost, read the saved deployment operation ID and reconcile it rather than sending again. Once the result or its unknown state is verified, report it without additional searches.

## Chart historical marketing results

1. Resolve the actual account, dates, timezone, and requested metric. For “last 3 months,” use the requested calendar interval and split it into contiguous windows that each tool accepts.
2. Fetch real rows before drawing. Use `om_measure_results` for saved per-campaign spend, impressions, clicks, vendor conversions and verified leads where available. Each query accepts at most 31 days, with an exclusive end date. Check `missingDays`, completeness, and freshness. If needed, use `om_measure_refresh` to queue reads into Measure, then read results again. Campaign list/get tools identify campaigns but do not return historical performance.
3. For account spend or a platform-specific breakdown, discover the connected ads plugin’s read-only report (search its plugin name or `report`). For social data, discover Meta’s `instagram_media_insights` for reach, views, and interactions on known media IDs. This is not an account history. For site/conversion evidence, use verified lead rows in Measure or page through `om_leads_list`. `om_web_events_touches` is a scoped attribution lookup, not aggregate traffic. `om_measure_report_cac` is for sandbox reporting, not a production traffic or conversion source.
4. Where no usable API is connected, read the owner-authorized platform dashboard with the available browser tools. Use AINSEP for the owner’s everyday profile when appropriate. If the account, date coverage, or metric cannot be verified, say what’s missing. Never invent numbers, chart missing rows as zero, sum unique reach across periods, or combine mismatched currencies or attribution definitions.
5. Use `search_components` and `describe_component` for the chart or table schema. Pass the fetched rows to `assistant_render_ui` in a flat `components` array with one `root`. Label the dates, units, source, and partial coverage. Say where the drawing appears using the current Studio screen context, and only say it rendered when the tool confirms it.

## Share a file from Media

For “share my latest video with Sam,” find the newest active video with `om_media_list`. Use the returned creation timestamps and continue through the pages if the first page does not establish which video is newest. Check `media_share_status` for connected providers and existing links. Reuse a current link when it matches the request. Otherwise call `media_share` with the media ID and let the server choose the connected provider unless the owner requested one. If no account is connected, use **Connect an account** or guide the owner to **Media → Share**. Only offer an expiry the provider supports.

Wait for the one public-link approval and the completed URL, then give the owner the link. Offer to email it to Sam separately. Resolve Sam’s email from available contacts or ask the owner if it is ambiguous, and use the normal email preview and send approval. The owner can disable public access with **Stop sharing** in Media.

## Skills

- [ad-copy-variants](../ad-copy-variants/SKILL.md) — Use when drafting evidence-grounded paid ad copy variants using audience awareness, PAS or AIDA, and the 4 U's for platform headlines, descriptions and feed text; drafting grants no publishing or spending authority.
- [analytics-attribution-basics](../analytics-attribution-basics/SKILL.md) — Use when explaining OM attribution, unattributed leads, conflicting conversion totals, cost per verified lead, and customer acquisition cost without inventing metrics.
- [build-agent-plugin](../build-agent-plugin/SKILL.md) — Use when building a self-contained Open Marketing agent plugin using existing upload, activation and server policy.
- [creative-fatigue-review](../creative-fatigue-review/SKILL.md) — Use when reviewing possible creative fatigue using comparable performance and exposure evidence, checking competing explanations, and recommending a controlled refresh.
- [creative-test-plan](../creative-test-plan/SKILL.md) — Use when planning a single-variable creative experiment with a control, hypothesis, primary metric, product-computed sizing, and predefined winner, kill, and inconclusive rules.
- [landing-page-cro](../landing-page-cro/SKILL.md) — Use when reviewing a landing page for conversion friction, message match, clarity, proof, forms, mobile usability, accessibility, and measurement.
- [strategy-and-brief](../strategy-and-brief/SKILL.md) — Use when drafting a concise marketing strategy or campaign brief from the objective, audience, offer, evidence, constraints, and success measure.

This package is enabled by default. Search for `om-playbook` and load the named skill using the returned package tool. Manage packaged skills from Agent Plugins in Add-ons or through `addons_set_enabled`. The built-in `site_guide` is available independently.
