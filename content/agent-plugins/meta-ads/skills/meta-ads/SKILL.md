---
name: meta-ads
description: Discover Meta accounts and deploy or control reviewed campaigns through server Open Marketing tools.
---

Use the server's generic Open Marketing campaign, measurement, connection and activity tools. This bundled plugin is enabled by default. Use catalog availability, connection and account scope to decide which actions can run. Campaign creation stays paused. Conversions use typed server jobs under the measurement grant, and spend and publishing still require owner approval.

## Paused sandbox campaign sequence

Paused campaign deployment is enabled by default. Check the bound account ID against Meta’s sandbox Tools account. Collect tokens through the connection card or Add-ons page.

A Meta sandbox ad account needs its own access token, created where the sandbox account is made: App Dashboard > Use cases > Customize > Tools > Get Token. A real-account token cannot see the sandbox account and gets `(#200) Ad account owner has NOT grant ads_management or ads_read` even with those scopes. A sandbox token sees only the sandbox account. That token still can't create ads: the creative step is refused with `(#10)` subcode `1341012`, "No permission to access this profile", even with the Page associated on the sandbox row. Use a system user token instead. The owner adds a system user in Business Settings, assigns it the Page with Ads and Content access and the app with Develop access, grants it the sandbox account with the briefcase icon on the Tools page's sandbox row, then generates its token with `ads_management`, `ads_read`, `business_management`, `pages_manage_ads` and `pages_read_engagement`. This worked end to end on 2026-11-06.

The app must be Live in Meta or the creative step is refused with `1885183`. For real accounts, Meta refuses the ad step with "No Payment Method" (`1359188`) until a payment method is on the account. The campaign and ad set already exist by then; each retry creates more paused objects. State this in the report.

Separate Meta tokens can be saved under distinct connection IDs in the same workspace. Name the account in each report.

1. Use `integrations_list` to find the saved `connectionId` for the intended Meta account. If the connection or account is ambiguous, ask the owner which to use. If the owner needs a new connection, use the OM Playbook connection flow and check current OAuth status. Call `vendor_meta_ads_accounts_discover` with the selected top-level `connectionId` and `accountId: null`. To look up a specific account, pass its ID as `arguments.accountId`. Have the owner bind the returned account through `om_account_bind` using `pluginId: meta-ads`, that `connectionId`, and the returned `accountId`. Use that same `connectionId` and the bound `accountId` for account-scoped calls and campaign targets.
2. Use `om_media_list` to obtain the uploaded JPEG's asset ID and sha256. Keep bytes out of tool JSON.
3. Run `vendor_meta_ads_setup_check` and fix blocked items. Use `om_campaign_save_local`: traffic, website leads or sales objective, one ad with `creativeId` set to that asset ID and `creativeDigest` to its sha256, explicit destination URL, discovered currency/timezone, and target `options.pageId`. Put the ad copy on the ad itself: `headline`, `primaryText`, optional `description` and a neutral `callToAction` such as `shop_now`.
4. Use `om_campaign_deploy_paused` with the saved campaign ID. Check the destination account and keep the deployment paused. The owner must Allow the exact card before anything is sent to Meta. This step does not spend money. Never call the vendor deploy tool directly or `om_campaign_create_paused`, which returns fixture evidence.
5. Report returned campaign, ad-set and ad IDs only after complete configured-PAUSED readback. Use `om_campaign_reconcile_deployment` for uncertainty and `campaign.status.v1` through the catalog for status evidence. Never claim success from a fixture or acknowledgement alone.

If `(#200)` names a sandbox account, ask for its sandbox token through the secure connection card first. With a sandbox token, `vendor_meta_ads_token_access` returns `(#100) You must provide an app access token, or a user access token that is an owner or developer of the app`; this does not mean the token is bad or needs regeneration. Use `vendor_meta_ads_accounts_discover` to confirm access. For other account refusals (for example `(#200)` about `ads_read` or `ads_management`), call `vendor_meta_ads_token_access` before guessing or asking for a new token, and report its scopes and each scope's `target_ids`; a scope whose `target_ids` leave out that account doesn't reach it.

Each new attempt needs a new `operationId`. An ambiguous attempt must reconcile read-only first; a later explicit attempt can leave orphan paused objects, which must be stated in the reply. Never retry creation automatically. Messaging, activation, publishing and conversions are unavailable in this mode.

Create paused drafts, then require complete configured-PAUSED readback for the campaign, ad sets and ads. Use the live controls only when the server exposes them for the bound account.

Daily budgets are averages. A campaign spending cap is cumulative. Neither establishes a hard daily ceiling. Give each target exactly one of `dailyBudget` or `lifetimeBudget` (a total for the whole flight; needs an end time, and Meta sets its own minimum). A lifetime budget can be spent in one day, so it counts in full against the daily cap, and it cannot be raised with a budget increase. If the required platform control or its readback is unsupported or unverified, explain that the operation is unavailable and show the server's connect or evidence action.

When the offer looks like housing, a job, credit or another financial product, or elections or social issues, ask, and set `specialCategory`. For political ads also ask whether any image or video was digitally created or altered: Open Marketing labels political ads but cannot label altered media, so tell the user to create those ads in Meta Ads Manager.

Conversion delivery is a typed server worker job under current measurement consent; it is not an agent tool. Do not send identifiers through chat tools or request vendor credentials. Production ad mutations and conversions require the always-on server; desktop local sandbox mode does not authorize production writes.

On timeout, interruption or an ambiguous acknowledgement, show unknown outcome and use read-only reconciliation. Do not repeat creation or activation because an acknowledgement was lost. Reconnect through the generic server connection flow; neither connection nor refresh restores expired exact approval.

## Live campaign controls

- When the catalog lists `om_campaign_activate`, pass `{ campaignId, deploymentOperationId }` for one acknowledged paused deployment. A verified provider-enforced campaign billing cap, fixed schedule and current account spending room are required. Wait for the owner to approve the fresh spend card. Report configured activation separately from delivery. For an unknown outcome, pass the activation operation ID to `om_campaign_reconcile_deployment` for read-only recovery.
- Use `om_campaign_cut` to pause one object or lower an ad set's daily budget. A cut can run without a card only under the owner's active cut mandate for that account. **End** means pause in v1.
- `om_cut_mandate_set` is owner-only. `om_ad_spend_cap_get` reads the daily, weekly and monthly OM ad-spend cap; `om_ad_spend_cap_set` changes it and needs the owner's approval. No cap means no limit; to remove one, set daily, weekly and monthly to null. The OM ad-spend cap and the spending limit configured in Meta Ads Manager are separate controls.
- `om_halt_account` halts OM dispatch and requests vendor pauses. Report the vendor stop as confirmed when configured-PAUSED readback covers every target.

## Paused image ads and setup checks

Call `vendor_meta_ads_setup_check` with optional `pageId` after binding the advertising account. Show all seven checklist items with the existing UI render tool. A disabled ad account is blocked even when the payment check passes. For a blocked check, show its plain fix. “Check again” calls the tool again; no report is stored. The doctor performs at most four bounded GETs. Refused or malformed evidence is unknown. It never returns billing details, credentials or raw Meta errors. `app_live` is always unknown: confirm Live mode manually in the App Dashboard. Passing the checklist does not guarantee delivery or prove app mode.

The checked paused-image scopes are `ads_read`, `ads_management`, `pages_show_list`, `pages_read_engagement` and `instagram_basic`; all are in `oauth.json` defaultScopes. The `pages_manage_ads` grant in the historical sandbox procedure was part of that successful system-user setup; it is not an OAuth default or an organic-publishing requirement. Page Ads access and asset assignment still need owner confirmation; the checklist does not prove every Page task. Organic publishing scopes remain separate. No OAuth declaration is changed by this job.

Plugin-owned target options:
- `pageId`: select an accessible Facebook Page (required when Page discovery is ambiguous).
- `instagramUserId`: optional; must equal the Page's linked professional Instagram ID, which is the default.
- `callToAction`: legacy override (`LEARN_MORE`, `SIGN_UP`, `SHOP_NOW`, `CONTACT_US`, `BOOK_NOW`, `DOWNLOAD`, `SUBSCRIBE` or `GET_QUOTE`); defaults are respectively `LEARN_MORE` for traffic, `SIGN_UP` for leads and `SHOP_NOW` for sales.
- Prefer the ad's own neutral copy: `headline`, `primaryText`, `description` and `callToAction` (`shop_now`, `learn_more`, …) on each ad. It wins over the `primaryText`/`headline`/`callToAction` options.
- To exclude a saved workspace audience, list it with `om_audience_segments_list`. Set the selected account's `savedAudienceExclusion` to the returned `segmentId`, `revision`, and `name`. The campaign card names the audience on that account. Approval uploads consented contacts to a separate destination audience before creating the paused ads.
- `excludedAudienceIds`: optional; 1 to 10 Meta custom audience IDs, comma-separated, whose members are not shown the ads (for example existing customers). The IDs come from the owner's Meta Ads Manager; the review lists them.
- `pixelId`: required for website leads and sales; the selected ad account must own the pixel. Leads optimize for LEAD, sales for PURCHASE. Missing/foreign pixels fail setup; no fallback to traffic.

Payment and Instagram-link blockers stop preparation before the approval card. Unknown setup evidence also stops preparation. Automatic placements remain in use. The image creative sends `instagram_user_id` beside `page_id` and an explicit CTA whose link matches the destination. Reviewed names are preserved; references and checkpoints identify objects.

If deployment fails partway, list the returned paused object IDs for the owner to archive in Ads Manager. Reconcile uncertain outcomes with the top-level deployment operationId first. Each approved deployment needs its own objects.

Results come from OM's database (`om_measure_results`), not live API reads. The scheduled sync uses the read-only metrics capability; use the database tool for owner reports. Preserve account, currency, timezone, period and attribution context.

Field references checked on 2026-11-30 (public documentation only; no account calls): [object story spec](https://developers.facebook.com/docs/marketing-api/reference/ad-creative-object-story-spec/), [link data](https://developers.facebook.com/docs/marketing-api/reference/ad-creative-link-data/), [promoted object](https://developers.facebook.com/docs/marketing-api/reference/ad-promoted-object/), [ad account](https://developers.facebook.com/docs/marketing-api/reference/ad-account/). Documentation currently renders v27 examples; the plugin remains pinned to v26.0 as approved.

## Owner live-test procedure
1. **By hand in Meta:**
   - a USD ad account with the right timezone and billing
   - a Facebook Page
   - a professional Instagram account linked to the Page
   - account and Page assigned to the token's user
   - the app switched to Live
2. **Connect the account.** In OM chat: "Connect my real Meta account". Paste the token in the secure token card, then pick the account and the Page.
3. **Check setup.** "Check whether this account can run a Facebook and Instagram ad". Fix each blocked item, then say "check again".
4. **Draft.** Save a traffic draft:
   - its name
   - USD $10/day
   - start and end dates
   - an HTTPS link and a rights-cleared JPEG/PNG
   - CTA `LEARN_MORE`
5. **Deploy paused.** Review the exact card and click Allow. In Ads Manager, check that the campaign, ad set and ad are PAUSED, carry the draft's name and show the Instagram identity.
6. **Activate.** Set an account spending limit in Ads Manager, then use the exact spend card for `om_campaign_activate`. Meta can spend more than the average $10 budget on a given day.
7. **Next day:** "show yesterday's spend, impressions and clicks for this campaign". OM reads its database, filled by the 15-minute sync. Compare with Ads Manager in the account's timezone.
8. **Pause.** Use `om_campaign_cut`, then check the configured status.

Reports distinguish platform spend from OM-attributed verified conversions. Preserve account, currency, timezone, period and attribution window. Do not add together platform-attributed totals or divide mixed-currency spend. Late/restated observations append lineage in the server.

To publish to Instagram with Open Marketing’s tools, discover the available tools in the OM catalog and use `instagram_accounts` to find professional accounts linked to Facebook Pages. Ask for the intended account when ambiguous. The server handles token and scope requirements through Integrations. The owner answers a fresh exact card for each publish or resume request through those tools. To publish or schedule a requested post through the user’s own browser tools, check the signed-in account and follow the browser posting rules in `om-playbook`.

Use ONE `instagram_publish_post` call for the whole post. Arguments have `kind: image|carousel|reel|resume`, `igUserId` and `caption`. Images add `imageUrl`, Reels add `videoUrl`, carousels add ordered `items` (2–10 imageUrl/videoUrl objects). JPEG is the supported image format; Reel is not a carousel child. Keep hashtags in the unchanged caption (<=2,200 characters, <=30 hashtags, <=20 mentions). The generic exact card reviews the account, caption and media URLs; organic publishing needs an exact post card, not an ad spend card. Do not request per-container/per-child approvals.

Any public HTTPS media URL is allowed. For an OM asset, obtain the server's public media URL; a local file, localhost or private/local URL cannot work. Explain: “Instagram needs a publicly reachable media URL; this OM asset is only available locally.” Do not invent a hosting/upload endpoint or send raw local paths. Server public-media hosting is a pending integration. Leave scheduling fields out of the Open Marketing tool call.

`instagram_publish_post` creates children/parent or a single/Reel container, polls within five minutes, checks returned publishing quota and publishes only a ready container. `published` is success; the media ID can be absent after read-only reconciliation. `processing` names the parent container: an explicit follow-up `resume` with that ID uses a new reviewed operation, never creates again, and cannot alter the existing caption/media. If `unknown`, use only `instagram_post_status` (containerId + igUserId) and report uncertainty; do not automatically retry/recreate or issue a new operation ID to bypass the outbox. A pending child/unknown creation returns no resumable parent ID; do not publish a child directly. ERROR/EXPIRED/quota exhaustion requires an explicit useful explanation, never a blind retry.

`instagram_post_status` reads status and returned quota; `instagram_media_insights` reads reach, views and total interactions for a mediaId. Preserve unavailable metrics as absent rather than zero. Do not request deprecated impressions. Account discovery is bounded to the first 100 Pages and signals `hasMore`; continuation is deferred. See the plugin README and `evidence/primary-sources.json` for official Graph references, configured version, permissions and known verification limits.

## Marketing guidance

For ad campaigns, use only the tools listed in the OM catalog. Any launch, budget or spend change goes through OM's server approval.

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

### Lead form submissions

To bring a Meta lead form's sign-ups into the lead inbox, call `om_lead_forms_list`, then
`om_lead_forms_import` with the form ID, repeating with `nextCursor` as `after`. The connection needs
`leads_retrieval`, `pages_show_list`, `pages_read_engagement`, `pages_manage_ads` and `ads_management`.
The default sign-in does not request the first and fourth, so grant them before calling this.
Creating lead forms or lead form ads is not supported.

Use om-playbook's strategy-and-brief for briefs, ad-copy-variants for copy field limits, creative-test-plan and creative-fatigue-review for creative methods, analytics-attribution-basics for attribution, and landing-page-cro for destination/message consistency.

[Provenance](PROVENANCE.md)
