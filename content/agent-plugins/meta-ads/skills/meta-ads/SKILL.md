---
name: meta-ads
description: Discover Meta accounts and deploy reviewed paused traffic campaigns through server Open Marketing tools.
---

Use the server's generic Open Marketing campaign, measurement, connection and activity tools. This plugin is disabled by default. Account discovery, paused deployment and campaign status are admitted; activation, stop-only, organic publishing and conversions remain unadmitted. Installation grants no execution authority.

## Paused sandbox campaign sequence

The owner must start the server with `OM_CAMPAIGN_WRITES=paused`; otherwise vendor writes stay read-only. The flag permits paused deployment only. It does not identify sandbox accounts: have the owner check the spend card's account ID against Meta's sandbox Tools account. Never request or accept a token in chat; use the connection card or Add-ons page.

A Meta sandbox ad account needs its own access token, created where the sandbox account is made: App Dashboard > Use cases > Customize > Tools > Get Token. A real-account token cannot see the sandbox account and gets `(#200) Ad account owner has NOT grant ads_management or ads_read` even with those scopes. A sandbox token sees only the sandbox account. That token still can't create ads: the creative step is refused with `(#10)` subcode `1341012`, "No permission to access this profile", even with the Page associated on the sandbox row. Use a system user token instead. The owner adds a system user in Business Settings, assigns it the Page with Ads and Content access and the app with Develop access, grants it the sandbox account with the briefcase icon on the Tools page's sandbox row, then generates its token with `ads_management`, `ads_read`, `business_management`, `pages_manage_ads` and `pages_read_engagement`. This worked end to end on 2026-11-06. Only one Meta token is saved at a time; replacing it switches accounts, so every report must say which account the saved token reaches.

The app must be Live in Meta or the creative step is refused with `1885183`. For real accounts, Meta refuses the ad step with "No Payment Method" (`1359188`) until a payment method is on the account. The campaign and ad set already exist by then; each retry creates more paused objects. State this in the report.

1. If Meta isn't connected, call `integrations_request_connection` with target `meta-ads-token` and wait for the owner to fill the secure card. Browser sign-in isn't available yet, so don't offer it or ask for app credentials. Once connected, use `vendor_meta_ads_accounts_discover` (optional direct account ID), then `om_account_bind` for the returned account.
2. Use `om_media_list` to obtain the uploaded JPEG's asset ID and sha256. Keep bytes out of tool JSON.
3. Use `om_campaign_save_local`: traffic objective, one ad with `creativeId` set to that asset ID and `creativeDigest` to its sha256, explicit destination URL, discovered currency/timezone, and target `options.pageId` (plus optional `primaryText`/`headline`).
4. Use `om_campaign_deploy_paused` with the saved campaign ID. Require the existing fresh spend card, read its account and exact plan, and wait for Allow. Never call the vendor deploy tool directly or `om_campaign_create_paused`, which returns fixture evidence.
5. Report returned campaign, ad-set and ad IDs only after complete configured-PAUSED readback. Use `om_campaign_reconcile_deployment` for uncertainty and `campaign.status.v1` through the catalog for status evidence. Never claim success from a fixture or acknowledgement alone.

If `(#200)` names a sandbox account, ask for its sandbox token through the secure connection card first. With a sandbox token, `vendor_meta_ads_token_access` returns `(#100) You must provide an app access token, or a user access token that is an owner or developer of the app`; this does not mean the token is bad or needs regeneration. Use `vendor_meta_ads_accounts_discover` to confirm access. For other account refusals (for example `(#200)` about `ads_read` or `ads_management`), call `vendor_meta_ads_token_access` before guessing or asking for a new token, and report its scopes and each scope's `target_ids`; a scope whose `target_ids` leave out that account doesn't reach it.

Each new attempt needs a new `operationId`. An ambiguous attempt must reconcile read-only first; a later separately approved attempt can leave orphan paused objects, which must be stated in the reply. Never retry creation automatically. Messaging, activation, publishing and conversions are unavailable in this mode.

Create paused drafts, then require complete configured-status readback for the campaign, ad sets and ads. An acknowledgement alone does not prove PAUSED. Present activation as an exact reviewed operation; every entity activation, budget change or cap mutation needs its own exact spend approval. Ad spend offers no Always allow, chat-wide waiver, reusable budget envelope or automatic reallocation.

Daily budgets are averages. A campaign spending cap is cumulative. Neither establishes a hard daily ceiling. If the required platform control or its readback is unsupported or unverified, explain that the operation is unavailable and show the server's connect or evidence action.

Halt locally first. The server may then use a verified typed backend pause/stop mapping for existing entities. A halt exception cannot activate delivery, change budgets or invoke arbitrary updater fields.

Conversion delivery is a typed server worker job under current measurement consent; it is not an agent tool. Do not send identifiers through chat tools or request vendor credentials. Production ad mutations and conversions require the always-on server; desktop local sandbox mode does not authorize production writes.

On timeout, interruption or an ambiguous acknowledgement, show unknown outcome and use read-only reconciliation. Do not repeat creation or activation because an acknowledgement was lost. Reconnect through the generic server connection flow; neither connection nor refresh restores expired exact approval.

Reports distinguish platform spend from OM-attributed verified conversions. Preserve account, currency, timezone, period and attribution window. Do not add together platform-attributed totals or divide mixed-currency spend. Late/restated observations append lineage in the server.

Organic publishing remains unadmitted in this deployment. The following describes the parked workflow only; do not invoke it until separately admitted. For organic Instagram, use `instagram_accounts` to discover professional accounts linked to Facebook Pages. Ask for the intended account when ambiguous. The server handles token/scopes through Integrations; never request a token in chat. The four definitions are exported by the plugin for the assistant's ONE server catalog; they become available after composition/catalog integration and admission, not through a separate MCP server.

Use ONE `instagram_publish_post` call for the whole post. Arguments have `kind: image|carousel|reel|resume`, `igUserId` and `caption`. Images add `imageUrl`, Reels add `videoUrl`, carousels add ordered `items` (2–10 imageUrl/videoUrl objects). JPEG is the supported image format; Reel is not a carousel child. Keep hashtags in the unchanged caption (<=2,200 characters, <=30 hashtags, <=20 mentions). The generic exact card reviews the account, caption and media URLs; organic publishing is an ordinary write, not ad spend. Do not request per-container/per-child approvals.

Any public HTTPS media URL is allowed. For an OM asset, obtain the server's public media URL; a local file, localhost or private/local URL cannot work. Explain: “Instagram needs a publicly reachable media URL; this OM asset is only available locally.” Do not invent a hosting/upload endpoint or send raw local paths. Server public-media hosting is a pending integration. Never add scheduling fields: native scheduling is unsupported in this flow.

`instagram_publish_post` creates children/parent or a single/Reel container, polls within five minutes, checks returned publishing quota and publishes only a ready container. `published` is success; the media ID can be absent after read-only reconciliation. `processing` names the parent container: an explicit follow-up `resume` with that ID uses a new reviewed operation, never creates again, and cannot alter the existing caption/media. If `unknown`, use only `instagram_post_status` (containerId + igUserId) and report uncertainty; do not automatically retry/recreate or issue a new operation ID to bypass the outbox. A pending child/unknown creation returns no resumable parent ID; do not publish a child directly. ERROR/EXPIRED/quota exhaustion requires an explicit useful explanation, never a blind retry.

`instagram_post_status` reads status and returned quota; `instagram_media_insights` reads reach, views and total interactions for a mediaId. Preserve unavailable metrics as absent rather than zero. Do not request deprecated impressions. Account discovery is bounded to the first 100 Pages and signals `hasMore`; continuation is deferred. See the plugin README and `evidence/primary-sources.json` for official Graph references, configured version, permissions and known verification limits.

## Marketing guidance

This guidance is advisory; use only tools listed in the OM catalog; any launch, budget or spend change goes through OM's server approval.

### Structure

- Review whether the campaign objective, ad-set outcome and selected event
  describe the same business result. A traffic plan does not establish a sales signal.
- Ask what each ad set contributes before recommending consolidation;
  account history and usable conversion evidence may differ between campaigns.

### Targeting

- Review intended audiences and possible overlap between ad sets as questions
  for account evidence, without assuming overlap proves wasted spend.
- Keep audience planning separate from fields available in the OM catalog;
  check current Meta docs for targeting options and account eligibility.

### Creative

- Review how the creative renders in each selected placement in Meta's own
  previews; OM does not render vendor previews.
- Keep the offer recognisable from the ad to its destination; check current
  Meta docs for placement formats and media specifications.

### Budget/bidding

- Identify which campaign or ad-set setting owns the proposed allocation
  before assessing whether the budget can support the intended outcome.
- Check current Meta docs for bidding options. Ground budget advice in this
  account's outcome evidence; do not invent a universal threshold or bid rule.

### Measurement pitfalls

- Assess account delivery history, pixel/event-source history and conversion
  history separately. A new account does not establish a new event source,
  and valid raw events do not establish usable conversion history.
- Missing history leaves maturity unknown; it does not diagnose poor creative.
  Explain platform-attributed versus OM-attributed outcomes before judging sales.

Use om-playbook's strategy-and-brief for briefs, ad-copy-variants for copy field limits, creative-test-plan and creative-fatigue-review for creative methods, analytics-attribution-basics for attribution, and landing-page-cro for destination/message consistency.

[Provenance](PROVENANCE.md)
