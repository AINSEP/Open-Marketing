# Meta Ads plugin

Server-side Meta campaign codecs, strict hierarchy/cap readback, stop-only mapping, exact spend-report normalization and a typed CAPI backend. The plugin stays **disabled by default**; paused deployment, account/token/Instagram discovery, setup checks, campaign status and metrics are admitted. Activation, pause, budget mutations, organic publishing and conversions remain unadmitted. [Open evidence facts](io.github.ainsep.openmarketing/evidence/README.md) are the first adoption gate; actual hosted tools and schemas remain unavailable.

No vendor tool, credential or MCP configuration is exported to the agent. `mcp.json` has no servers. Portable format follows [Agent Plugins 1.1.0](https://github.com/agentplugins/agent-plugins-spec/blob/main/spec/1.1.0.md); OM declarations and implementation live in `io.github.ainsep.openmarketing`. Portable capability fingerprints identify proposed local codec bytes; the trusted host replaces them with captured schemas/installed digest at admission.

## Server integration

The public source entry is `io.github.ainsep.openmarketing/src/index.ts`. Its factories are inert and take injected ports:

- `createMetaAdsAdapter`: trusted evidence lookup, local bounded JSON-schema validation, server federation gateway, clock and redacted observer. It constructs proposed vendor arguments and `EffectEnvelope`. `createHostedMetaGateway` adapts j10's public federation host, whose trusted catalog resolves effects and enforces exact confirmation at egress. Configure both to the same timeout. j10 reuses published Jini MCP 0.4.3 transport; this plugin starts no second MCP lifecycle.
- `decodeMetaHierarchy`: checks all expected entity IDs/accounts and claims paused only for complete configured PAUSED status. `decodeMetaLimit` requires exact readback and preserves cumulative-cap/average-budget semantics. These codecs do not issue daily hard-limit evidence.
- `mapMetaHaltStop`: converts a safety-issued permit and stop-only effect into PAUSED payloads. The server owns current halt/account/entity validation and actual backend dispatch. This mapping is never exposed as arbitrary MCP updater authority.
The server-only `createConversionDelivery` factory sends only signup/trial website events with `client_user_agent` and `event_source_url`; unsupported definitions or missing website metadata are not sent.
- `decodeMetaSpendSnapshot`: returns the public measure snapshot shape after exact account, verified currency exponent, timezone, inclusive-date/half-open-period and precision checks. The caller owns snapshot IDs, immutable persistence, restatement lineage and OM attribution/CAC.

The caller owns generic feature adapters and the single jobs outbox. There are no static feature imports, extra stores, timers or dependency construction here. Call feature adapters through their `@open-marketing/<name>` entries from the server composition root. The narrow creation codec creates one hierarchy entity per operation; full plan composition, targeting/creative upload and all required actual tool fields need host integration and verified schema adaptation.

## Contacts and CAPI handoff

OM contacts is the **only normalizer/hasher**. Supply lowercase 64-character SHA-256 digests in `event.identifiers.email`, `phone_digits` and `external_id`; the plus-form `phone` digest is accepted but ignored. `mapMetaIdentifiers({ input })` validates them and maps them unchanged to Meta `em`, `ph` and `external_id` arrays. Raw or malformed values reject the whole request; there is no compatibility export named `normalizeMetaIdentifiers` and no plugin fallback hasher.

Optional `fbclid` and `click_time_ms` are paired strings. The click ID is bounded to 220 characters; milliseconds must be a nonnegative safe integer no later than the conversion occurrence. The plugin assembles `fbc = fb.1.<click_time_ms>.<fbclid>` from the captured click time. It preserves a supplied `fbc` and rejects disagreement with derived attribution. It never substitutes dispatch time. IP, user agent, `fbp` and `fbc` remain consent-controlled, unhashed wire fields.

Backend callers may supply `test: { eventCode: "TEST123" }` and server-approved `consent: { opt_out: false, data_processing_options: ["LDU"], data_processing_options_country: 0, data_processing_options_state: 0 }`. A present test object requires a nonblank code. The code becomes root `test_event_code`; consent fields go on the event, preserving explicit false/zero/empty options and adding no defaults. These fields never grant delivery permission. The server authority receives both the original event and the complete `payload`; it must check consent for original identifier keys and assembled attribution, approve metadata, and bind the exact payload to `deliveryId` in existing durable jobs/audit before calling `execute`. Missing current consent returns `forbidden`; missing Graph-version/dataset admission returns `unavailable` before egress, including for test events.

`event_id` is always the shared OM `eventId`, for browser/server vendor deduplication with the same event name. `deliveryId` becomes the stable egress `operationId`; measure/jobs own durable duplicate suppression and the single outbox. Transport loss or ambiguous acknowledgement returns `unknown`. Reconciliation does not resend.

Campaign creation remains an explicit PAUSED write without spending fields. Creation never activates automatically. Activation is a separate exact-card operation with current server authority and independently verified activation binding. A creation acknowledgement does not prove observed PAUSED; complete verified hierarchy readback is required.

Meta's [CAPI parameter docs](https://developers.facebook.com/docs/marketing-api/conversions-api/parameters), [campaign reference](https://developers.facebook.com/docs/marketing-api/reference/ad-campaign-group) and attribution docs returned HTTP 429 on 2026-10-13; hosted documentation was also unreadable. Reachable [Meta SDK request](https://github.com/facebook/facebook-nodejs-business-sdk/blob/main/src/objects/serverside/event-request.js), [event](https://github.com/facebook/facebook-nodejs-business-sdk/blob/main/src/objects/serverside/server-event.js), [campaign](https://github.com/facebook/facebook-python-business-sdk/blob/main/facebook_business/adobjects/campaign.py) and [WooCommerce attribution source](https://github.com/facebook/facebook-for-woocommerce/blob/main/facebook-commerce-pixel-event.php) support wire-model fields and cookie assembly, without certifying hosted behavior, account eligibility or current consent semantics. Details and failed checks are retained in `evidence/primary-sources.json`.

## Validation and packaging

Tests are **written, not run** by j13. They use hand-written fixtures and no credentials/vendor requests. Direct-double and hosted gateways share `tests/contract/gateway-suite.ts`. `tests/contract/portable-suite.ts` accepts the public j09 package inspector, so portable validation is shared with the host. The integrator must instantiate that suite in the host fixture harness; standalone manifest tests check actual files and unadmitted shared envelopes.

From the repository root, the integrator can run the lane's Vitest files, then package-scoped typecheck/build and `corepack pnpm om:check`. The lane is outside the existing workspace glob. Invoke existing root tooling against this directory; no install or root manifest/lockfile edit was performed. The build script bundles runtime dependencies into namespace `dist/index.mjs` for a host-loaded artifact. No build was run in this dispatch.

Deferred: authenticated tools/list capture and primary hosted behavior, final OAuth wiring, full campaign-plan/creative upload, bundled write-server fallback, production/local HTTP fixtures for server credentialed CAPI egress, lifecycle admission and real-account validation. Until those gates close, default evidence refuses every hosted capability.

Integrator NEEDS: install the approved host dependency `@jini-ai/agent-plugins@0.4.4` through the shared manifest/lockfile owner; supply the contacts digest mapping; adapt measure definition IDs/grants and the expanded authority payload argument; verify Graph version, dataset permissions and consent semantics. No shared contract change or dependency install was made here. A bundled write server requires a recorded owner decision before implementation. Conversion fingerprints in the two declarations match SHA-256 of concatenated `src/capi-normalization.ts` then `src/capi.ts` bytes and remain proposed/unadmitted; all OM metadata stays under the existing namespace, with closed `mcp.json` unchanged and empty.

## Organic Instagram (I1)

The public entry exports `invokeMetaInstagram`, `tools`, closed command/post schemas and types. The four definitions are `instagram_accounts`, `instagram_publish_post`, `instagram_post_status` and `instagram_media_insights`. The assistant can use them after the Coordinator binds them into the server composition and ONE tool catalog; `mcp.json` remains empty. The plugin remains `admitted:false`, with no new per-endpoint evidence gate.

The publish tool takes one post: `image {igUserId, caption, imageUrl}`, `carousel {igUserId, caption, items:[{imageUrl}|{videoUrl}]}`, `reel {igUserId, caption, videoUrl}`, or `resume {igUserId, caption, containerId}`, with `kind` naming the variant. The host wraps publish arguments in `command: {kind:"instagram_publish_post", post}`; other tool arguments go directly beside the command's tool-name `kind`. Context, connection and a stable operation ID are supplied by the server. Example:

```ts
await invokeMetaInstagram({
  request: { context, connectionId, operationId,
    command: { kind: "instagram_publish_post", post: {
      kind: "image", igUserId: "123", caption: "Launch day #launch",
      imageUrl: "https://media.example.com/photo.jpg",
    } },
  },
  dispatch, clock, wait, observer,
  configuration: { apiVersion: "v25.0", timeoutMs: 15000 },
});
```

`apiVersion` comes from server configuration, following CAPI's seam; v25.0 is a fixture value. The review confirmed v26.0 as the July 29, 2026 release against [Meta's version history](https://developers.facebook.com/docs/graph-api/changelog/versions/). This run's official-domain searches returned no results and direct documentation reads returned 429/fetch errors. The source entries distinguish review-confirmed facts from those failed retrievals. No live account or permission was tested.

| Tool / endpoint under `https://graph.facebook.com/{apiVersion}` | Fields and behavior | Official reference (review checked 2026-10-13; fixtures v25.0) |
| --- | --- | --- |
| Accounts: `GET /me/accounts` | `fields=id,name,instagram_business_account{id,username}`; `limit=100` is OM's single-page bound. Return connected accounts and `hasMore`; never expose Page tokens or pagination URLs. | [Facebook Login setup](https://developers.facebook.com/docs/instagram-platform/instagram-api-with-facebook-login/get-started/), [Graph pagination](https://developers.facebook.com/docs/graph-api/results/) |
| Publish creation: `POST /{igUserId}/media` | `image_url`, `video_url`, `media_type=REELS|CAROUSEL|VIDEO`, `is_carousel_item`, ordered comma-separated `children`, `caption`; validated `id` receipt. Caption on the parent only. `VIDEO` is for carousel children, never a Reel child. | [Media reference](https://developers.facebook.com/docs/instagram-platform/instagram-graph-api/reference/ig-user/media/), [publishing guide](https://developers.facebook.com/docs/instagram-platform/instagram-api-with-facebook-login/content-publishing/) |
| Status: `GET /{containerId}` | `fields=status_code,status`; accept `EXPIRED`, `ERROR`, `FINISHED`, `IN_PROGRESS`, `PUBLISHED`. Provider status/error text is discarded. | [Container reference](https://developers.facebook.com/docs/instagram-platform/instagram-graph-api/reference/ig-container/) |
| Quota: `GET /{igUserId}/content_publishing_limit` | `fields=quota_usage,config{quota_total,quota_duration}`; read returned quota, never assume 50 or 100. | [Publishing limit](https://developers.facebook.com/docs/instagram-platform/instagram-graph-api/reference/ig-user/content_publishing_limit/) |
| Publish: `POST /{igUserId}/media_publish` | `creation_id`; validated media `id` receipt. Only publish a ready container after quota and a final status read. | [Publish reference](https://developers.facebook.com/docs/instagram-platform/instagram-graph-api/reference/ig-user/media_publish/) |
| Insights: `GET /{mediaId}/insights` | `metric=reach,views,total_interactions`; read `data[].name,period,values[].value,end_time`. Missing metrics remain absent; no deprecated `impressions`. Availability depends on media/account. | [Media insights](https://developers.facebook.com/docs/instagram-platform/instagram-graph-api/reference/ig-media/insights/) |

Facebook Login professional accounts must be linked to a Facebook Page. Discovery needs `instagram_basic` and `pages_show_list`; publishing needs `instagram_basic`, `instagram_content_publish`, `pages_read_engagement`, and Page MANAGE or CREATE_CONTENT tasks. Business Manager role access may also require `ads_management` or `ads_read`. Insights needs `instagram_manage_insights`, `instagram_basic`, `pages_read_engagement`. The server chooses the appropriate token at call time: the media reference and publishing guide differ on User versus Page token terminology. The plugin is token-agnostic and never receives credentials. These are Facebook Login scopes, not Instagram Login scope names. See [setup](https://developers.facebook.com/docs/instagram-platform/instagram-api-with-facebook-login/get-started/), [publishing](https://developers.facebook.com/docs/instagram-platform/instagram-api-with-facebook-login/content-publishing/), [insights](https://developers.facebook.com/docs/instagram-platform/instagram-graph-api/reference/ig-media/insights/) and [permission reference](https://developers.facebook.com/docs/permissions/), reviewed for the configured Graph flow (fixture v25.0).

The review-confirmed [media/publishing limits](https://developers.facebook.com/docs/instagram-platform/instagram-api-with-facebook-login/content-publishing/) are caption <=2,200 characters, <=30 hashtags, <=20 mentions, <=10 carousel children (OM requires at least two), JPEG images, 400 created containers per 24h and 24h container expiry. Caption text/hashtags/order are preserved. Native scheduled-time inputs are rejected; the API has no scheduling parameter in this flow. Media format/dimensions/duration/codec details beyond the confirmed JPEG/container mappings remain **UNVERIFIED** here: no automatic conversion or undocumented field is sent, and Meta must validate the supplied media before a FINISHED status can permit publication. Container-creation quota remains Meta-enforced; the plugin preflights returned publication quota.

The plugin accepts public HTTPS media URLs supplied by chat or the server. It rejects localhost, `.localhost`, `.local`, `.internal`, private/link-local/loopback IP literals and non-HTTPS URLs with: “Instagram needs a publicly reachable media URL; this OM asset is only available locally.” Meta fetches the media; this plugin does not fetch it or resolve DNS. For OM media-library assets, the server must resolve a workspace-owned asset to a publicly reachable HTTPS URL, ensure it remains available/unexpired for Meta processing, and supply it as `imageUrl`/`videoUrl`. Mapping assets and configuring public hosting are **NEEDS**; local-only OM cannot publish local bytes. Unknown media conversion/upload capabilities fail closed rather than inventing a mapping.

`MetaInstagramDispatch` receives context (including run/correlation/trace IDs), connection ID, operation ID, an `EffectEnvelope`, Graph request and HTTP timeout. It MUST be bound to the frozen full tool invocation. The effect digest covers the full command plus configured API version, so an approval reviews the account, caption and media URLs. Organic publishing is an ordinary write under ONE generic exact card, never ad spend. Approved subcalls reuse the same job authority and recheck it after credential resolution at every dispatch; no per-child cards. The server must not approve an arbitrary Graph request merely because its supplied digest matches. Resolve credentials only on the server, disable credential redirects/implicit POST retries, bound HTTP buffers/timeouts and append durable audit. Observations contain IDs and outcomes, never caption/URLs/tokens.

Enqueue the full approved invocation in the ONE existing jobs outbox with `idempotencyKey=operationId` and its input digest. Completed or uncertain jobs MUST NOT rerun `invokeMetaInstagram`; changed input under the same key conflicts. The plugin has no durable store or extra lock. A resume reads its known container; PUBLISHED means done with no second POST. A lost/malformed publish receipt causes one status read: PUBLISHED returns `published` without a media ID, otherwise `unknown` with the container ID. Never automatically recreate/repost an unknown operation. A missing creation receipt returns `unknown` without a container ID.

Processing uses five checks per container, 60 seconds apart, with one shared five-minute deadline, injected clock/wait and <=15s HTTP calls. A parent still processing returns `processing {containerId}`; an explicit resume is a new reviewed operation. A pending carousel child stops before parent creation and returns `unknown` without a resumable ID, so a child cannot be mistaken for the parent; partial containers stay unpublished and expire. ERROR/EXPIRED or unfamiliar status prevents publication. Run this as a server outbox job or allow at least six minutes at the dispatcher. Quota remains vendor-enforced if another publisher races the preflight.

Integration NEEDS: Coordinator binds dispatch to existing policy/credentials/outbox/audit after addons and assistant land, exposes definitions through the ONE catalog and shared HTTP/studio/CLI/MCP surfaces, and supplies public media URLs. No composition, shared contract, manifest dependency or lockfile changes were made. Deferred: scheduling, resumable binary `rupload`, media hosting/conversion, >100-Page discovery continuation, account-specific permissions/live validation and non-basic insights.

I1 fixtures are written in `tests/instagram.test.ts` and `tests/instagram-fixtures.ts`, with an exported four-case `metaInstagramDispatchSuite` for the real server adapter. Tests/builds/runtime verification were not run under this dispatch. The single authorized lane typecheck is reported in the handoff. Instagram capability fingerprints are proposed local codec-byte hashes (`src/instagram.ts` then `src/instagram-publish.ts`), with admission unchanged.


## Paused image ads and setup checks

Call `vendor_meta_ads_setup_check` with optional `pageId` after binding the advertising account. Show all seven checklist items with the existing UI render tool. For a blocked check, show its plain fix. “Check again” calls the tool again; no report is stored. The doctor performs at most four bounded GETs. Refused or malformed evidence is unknown. It never returns billing details, credentials or raw Meta errors. `app_live` is always unknown: confirm Live mode manually in the App Dashboard. Passing the checklist does not guarantee delivery or prove app mode.

The checked paused-image scopes are `ads_read`, `ads_management`, `pages_show_list`, `pages_read_engagement` and `instagram_basic`; all are in `oauth.json` defaultScopes. The `pages_manage_ads` grant in the historical sandbox procedure was part of that successful system-user setup; it is not an OAuth default or an organic-publishing requirement. Page Ads access and asset assignment still need owner confirmation; the checklist does not prove every Page task. Organic publishing scopes remain separate. No OAuth declaration is changed by this job.

Plugin-owned target options:
- `pageId`: select an accessible Facebook Page (required when Page discovery is ambiguous).
- `instagramUserId`: optional; must equal the Page's linked professional Instagram ID, which is the default.
- `callToAction`: legacy override (`LEARN_MORE`, `SIGN_UP`, `SHOP_NOW`, `CONTACT_US`, `BOOK_NOW`, `DOWNLOAD`, `SUBSCRIBE` or `GET_QUOTE`); defaults are respectively `LEARN_MORE` for traffic, `SIGN_UP` for leads and `SHOP_NOW` for sales.
- Prefer the ad's own neutral copy: `headline`, `primaryText`, `description` and `callToAction` (`shop_now`, `learn_more`, …) on each ad. It wins over the `primaryText`/`headline`/`callToAction` options.
- `excludedAudienceIds`: optional; 1 to 10 Meta custom audience IDs, comma-separated, whose members are not shown the ads (for example existing customers). The IDs come from the owner's Meta Ads Manager; the review lists them.
- `pixelId`: required for website leads and sales; the selected ad account must own the pixel. Leads optimize for LEAD, sales for PURCHASE. Missing/foreign pixels fail setup; no fallback to traffic.

Payment and Instagram-link blockers stop preparation before the approval card. Unknown setup evidence also stops preparation. Automatic placements remain in use. The image creative sends `instagram_user_id` beside `page_id` and an explicit CTA whose link matches the destination. Reviewed names are preserved; references and checkpoints identify objects.

Activation and pause happen in Meta Ads Manager until M5. If deployment fails partway, list the returned paused object IDs for the owner to archive in Ads Manager; never retry creation automatically or reuse leftovers. Reconcile uncertain outcomes with the top-level deployment operationId first.

Results come from OM's database (`om_measure_results`), not live API reads. The scheduled sync uses the admitted read-only metrics capability; use the database tool for owner reports. Preserve account, currency, timezone, period and attribution context.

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
6. **Activate in Ads Manager**, until M5 exists. A daily budget is an average, not a hard ceiling: Meta can spend more than $10 on a given day.
7. **Next day:** "show yesterday's spend, impressions and clicks for this campaign". OM reads its database, filled by the 15-minute sync. Compare with Ads Manager in the account's timezone.
8. **Stop:** pause in Ads Manager, then ask OM for the campaign status.
