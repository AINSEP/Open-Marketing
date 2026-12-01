# Ad platform access programs (2026): how a third party gets ad-launch access

Date: 2026-11-16. Method: web research. Official docs preferred; where only vendor blogs or forums were found it is marked **(unverified)**. Things that changed in 2026 (Meta tier rename, Google developer-token sunset) should be re-checked in each dashboard before building.

## Summary table

| Platform | Own-accounts path (no review) | Serve-others path | Review / verification | Timeline | Broker options |
|---|---|---|---|---|---|
| Meta (FB + IG ads) | Business-type app, Marketing API product, Limited (formerly Standard) access is automatic; system-user token for own ad account | Full (formerly Advanced) access to `ads_management`/`ads_read` via App Review; Tech Provider + Business Verification; Facebook Login for Business with config ID returns a BISU token per client business | App Review, Business Verification (needed for Advanced/Full and Tech Provider), 500 calls / <15% errors in last 15 days | Days to weeks (review); verification days to weeks | Zernio (Meta partner), Ayrshare (Tech Provider), Pipeboard-style MCPs |
| Google Ads | Cloud project gets Test access on enabling API; Explorer (production, 2,880 ops/day) auto or on request; OAuth to own account | Basic then Standard access (manual audit); MCC link; OAuth verification of `adwords` scope for >100 users | Brand verification (Basic), Standard audit (~10 business days), OAuth verification | Explorer immediate; Basic days to weeks (Feb 2026 backlog); Standard ~10 business days+ | Zernio (own OAuth), Composio/Pipedream-style OAuth brokers |
| YouTube Data API | Own Cloud project, OAuth to own channel; uploads from unaudited projects locked private | Compliance audit per API project to make uploads public | YouTube API Services audit | Weeks | Ayrshare/Zernio (audited) |
| TikTok Ads | Developer app (Marketing API portal); own advertiser authorizes app | Same app, each advertiser authorizes via OAuth; Business Center grants | App/scope review | Several days to 2+ weeks (official FAQ); Marketing scope often longer (secondary) | Zernio (TikTok Ads listed), unified.to |
| LinkedIn Ads | Advertising API application -> Development tier | Standard tier (support ticket + demo video) | Manual, discretionary | Weeks (secondary: up to 60 days for some programs) | Zernio (LinkedIn Ads) |
| Reddit Ads | Reddit Business Manager app; own account | Partner track via adsapi-partner-support (unverified) | Allowlist-style for campaign management | Unclear (1-5 days claimed, unverified) | Zernio (Reddit Ads) |
| Pinterest | App starts Trial; Ads scopes need Trial/Standard access with demo video | Standard access | Manual demo-video review | Days to weeks, many stalled reports | Zernio/others (unverified for ads) |
| Snapchat | OAuth app in Business Manager, scope `snapchat-marketing-api`; apparently no review (unverified) | Same app; each advertiser authorizes | None found officially | Immediate | Snap-registered client for MCP agents |
| X Ads | Developer app + separate Ads API access form per app | Same, per app; OAuth 1.0a | Manual approval | Unclear | Zernio (X Ads) |
| Microsoft Ads | Developer token from developer portal, Entra app registration; sandbox token universal | Same token serves many users; agency/third-party approval can take longer | Token approval | Instant to ~5 business days (secondary) | Composio-style OAuth brokers |

## Meta

Sources:
- Authorization and tiers: https://developers.facebook.com/documentation/ads-commerce/marketing-api/get-started/authorization
- Tier rename and thresholds: https://developers.meta.com/blog/updates-to-ads-management-standard-access-feature/
- Facebook Login for Business: https://developers.facebook.com/docs/facebook-login/facebook-login-for-business/
- Features reference: https://developers.facebook.com/docs/features-reference/

Findings:
- Since 2026-05-04 Meta renamed the feature "Marketing API Access Tier": Standard is now **Limited Access**, Advanced is now **Full Access**. Permission IDs (`ads_management`, `ads_read`) are unchanged.
- Limited access is granted automatically when Marketing API is added to the app. The authorization doc says standard access to `ads_read`/`ads_management` is enough if the app only manages your **own** ad account, and Business-type apps get standard access to the permissions available to them automatically. It is heavily rate limited and described as "for development", with 1 system user and 1 admin system user.
- Serving other businesses' ad accounts requires Full (Advanced) access via App Review. Requirement: at least 500 Marketing API calls in the last 15 days (was 1,500) with error rate under 15% over the last 500 calls; screen recording no longer required. Full access: 10 system users, lighter rate limits.
- Facebook Login for Business: login uses a **configuration ID** (set up in App Dashboard: token type, assets, permissions), not a scope list, with `response_type=code`. A system-user configuration returns a Business Integration System User (BISU) token, exchanged at `oauth/access_token`; `GET /me?fields=client_business_id` gives the client business. Meta docs state BISU tokens are for **Tech Providers only**; apps that need data owned by other business portfolios must become a Tech Provider. Clients can revoke under Business Settings > Integrations > Connected apps.
- Tech Provider generally requires Business Verification and Advanced access (Instagram Platform docs: https://developers.facebook.com/documentation/instagram-platform/app-review). Details of Tech Provider onboarding were not confirmed from official pages in this pass; treat as likely-required.
- Meta Business Partner badge is a separate commercial program, not required for API access; Zernio markets "approved Meta Marketing Partner" status.

Owner's errors mapped (from brief): sandbox/dev-mode apps cannot create creatives or public-facing objects; app must be **Live** (1885183); ad account needs a payment method (1359188); system-user token must have the ad account and Page assigned as assets (target_ids confusion).

### Shortest real Meta + Instagram ad on own account via API today

1. developers.facebook.com: create app, type **Business**; add **Marketing API** product. Link the app to your own Business Portfolio (Business Settings > Accounts > Apps).
2. Add privacy policy URL and category, then switch app to **Live** (no App Review needed for your own assets under standard/limited access).
3. Business Settings > Users > **System users**: create an admin system user. Assign assets: your ad account (full control), your Facebook Page, and your Instagram account (Instagram accounts > add assets), all with full control.
4. Generate token for that system user, for the app, scopes `ads_management`, `ads_read`, `business_management`, `pages_show_list`, `pages_read_engagement` (and `instagram_basic` / `instagram_content_publish` if creatives pull IG content). Choose non-expiring (never) where offered.
5. Ad account: add a payment method in Billing, ad account active, not restricted.
6. API: create campaign (start PAUSED), ad set (placements incl. `instagram`), upload image/video, create ad creative with `object_story_spec` using `page_id` and `instagram_user_id`/`instagram_actor_id`, create ad, then set ACTIVE. Test with a tiny budget.
7. Limits: one admin system user and Limited-tier rate limits are fine for a solo owner.

No Business Verification, Tech Provider or App Review is needed for this. Gotchas: using a token whose app is in Development mode, missing Page asset on the system user, missing payment method, and Instagram placement needing the IG account linked to the Page/Business.

## Google Ads

Sources:
- Access levels: https://developers.google.com/google-ads/api/docs/access-levels
- Developer token page: https://developers.google.com/google-ads/api/docs/first-call/dev-token
- Feb 2026 update: https://developers.google.com/ads/blog/posts/2026/02/an-update-on-google-ads-api-developer
- OAuth verification FAQ: https://support.google.com/cloud/answer/13463817

Findings:
- Access levels are now managed **per Google Cloud project**; developer tokens were sunset on 2026-09-09 (official access-levels page). Levels: **Test** (test accounts, 15,000 ops/day, automatic), **Explorer** (production + test, 2,880 production ops/day, apply or auto-upgrade, no account creation/user management), **Basic** (15,000 ops/day, needs brand verification), **Standard** (unlimited, manual audit ~10 business days, needs demo sign-in for external users and Required Minimum Functionality).
- Google acknowledged an application backlog in Feb 2026 and closed pending Basic applications (https://ppc.land/google-faces-developer-token-application-backlog-as-new-api-tier-debuts/, secondary).
- Own account: enable API in your Cloud project, Explorer access, OAuth2 to your own Google Ads account (or manager account). Zero review for light use.
- Serving others: each customer authorizes OAuth (scope `https://www.googleapis.com/auth/adwords`) or links to your manager (MCC) account; you need Basic/Standard and permissible-use approval for external users. Sensitive-scope OAuth verification is required for public apps; unverified apps with sensitive scopes are capped at 100 new users for the project's lifetime (support.google.com/cloud/answer/13463817). I could not confirm from results whether `adwords` is classed sensitive vs restricted; verify in the OAuth scopes list.
- Test accounts: free test manager and test accounts; Test level only works against them.

## YouTube Data API

Sources: https://developers.google.com/youtube/v3/docs/videos/insert, https://www.ayrshare.com/solutions/google-api-error-403-unverified-app-how-to-fix-the-audit-pipeline/ (vendor).

- Own channel: own Cloud project plus OAuth works, but projects created after 2020-07-28 that are not audited get uploads **locked to private**. A video locked this way cannot be appealed; re-upload via an audited project. Quota figures are inconsistent (1,600 units/upload vs a separate 100 uploads/day bucket from 2026, both vendor-reported, unverified); check Cloud Console.
- Serve-others: YouTube API Services compliance audit per project, then uploads can be public.

## TikTok Ads

Sources: https://developers.tiktok.com/docs/en/getting-started-faq (app review "several days to two weeks"), https://developers.tiktok.com/docs/en/app-review-guidelines, https://bundle.social/blog/tiktok-api-approval (secondary).

- Marketing API (business-api.tiktok.com) uses a separate developer app; scope review precedes advertiser authorization. Each advertiser authorizes your app through OAuth, and their Business Center grants access to advertiser accounts. Marketing API is described by secondary sources as the most gated paid-social API with stalls of weeks.

## LinkedIn

Sources: https://learn.microsoft.com/en-us/linkedin/marketing/integrations/marketing-tiers, https://learn.microsoft.com/linkedin/marketing/increasing-access

- Two Advertising API tiers: **Development** and **Standard**. The tier decides how many ad accounts the app can manage. Apply via Developer Portal (create app, add Advertising API, fill the access form). Standard needs a support ticket "Standard API Access" with a demo video of campaign creation/editing; approval is discretionary. Docs conflict between versions on exact Development limits (read/edit counts). Not suitable for self-hosters to rely on without their own approved app.

## Reddit Ads

Sources: https://ppc.land/skai-and-innovid-gain-reddit-ad-buying-through-completed-api-integrations/ (secondary), https://unified.to/blog/how_to_get_your_reddit_ads_api_key (secondary).

- Apps must live under Reddit Business Manager (migration deadline 2025-09-30). Campaign-management API is gated; Conversions API is more open. Partners are pointed to adsapi-partner-support@reddit.com. No official doc page was retrieved; all unverified.

## Pinterest Ads

Sources: https://community.pinterest.biz/t/update-developer-app-approvals/45527 (forum), https://www.blotato.com/blog/pinterest-api-pricing (secondary).

- Trial then Standard. Ads scopes (`ads:read`, `ads:write`) need Standard for production writes in most reports. Manual demo-video review; many developers report trial pending for days or weeks and some denials. Official docs not retrieved.

## Snapchat

Sources: https://developers.snap.com/marketing-api/Ads-API/quick-start, https://developers.snap.com/marketing-api/Ads-API/authentication, https://developers.snap.com/marketing-api/Ads-MCP/Introduction

- Create an OAuth app in Snap Business Manager (Organization Admin); scope `snapchat-marketing-api`; prerequisites are organization, funding source and ad account. The quick-start lists no review step, so this is the friendliest major platform for BYO-app. A Snap-registered client ID is used for supported agents (Ads MCP), so advertisers need no app of their own. Whether commercial multi-customer apps need approval was not confirmed.

## X Ads

Sources: https://docs.x.com/forms/ads-api-access, https://docs.x.com/x-ads-api/getting-started/step-by-step-guide.md

- A developer app gives only basic X API access; Ads API needs a separate **Ads API Access Form** per app, then approval. OAuth 1.0a. General X API moved to pay-per-use in Feb 2026, which does not itself grant Ads access (secondary). Timelines unknown.

## Microsoft Advertising

Sources: https://learn.microsoft.com/en-us/advertising/guides/get-started, https://learn.microsoft.com/en-us/advertising/guides/sandbox

- Request a production developer token in the developer portal; one universal token serves many users. Sandbox has a universal token for everyone. Auth is Entra OAuth, scope `ads.microsoft.com/msads.manage` + `offline_access`; tenant admin consent may be needed. The token grants no account permissions by itself; each user authorizes. Approval for third parties managing others' accounts reported at up to ~5 business days (secondary). Easiest of the major platforms for both own and others.

## How brokers (Zernio, Ayrshare) serve customers

Sources: https://docs.zernio.com/platforms/meta-ads, https://docs.zernio.com/connect/connect-ads, https://www.ayrshare.com/use-cases/digital-agencies/, https://changelog.zernio.com/blog/multi-platform-social-media-api

- Technically: the broker owns the approved platform app (Meta Tech Provider/partner, audited YouTube project, approved TikTok/LinkedIn apps). End users authorize **the broker's app** via OAuth (Zernio uses Facebook Login for Business and creates an independent `metaads` connection holding a BISU token). The broker stores tokens per customer profile, and white-label/headless modes hide the broker's UI. The customer's business grants the app access in their own Business Manager, so the broker is the Tech Provider acting on the customer's behalf under their consent; the customer can revoke in Connected apps.
- Legally: not an exception to platform terms; it is the platform's intended Tech Provider/partner model. The broker must keep its own app in good standing under Meta Platform Terms, pass App Review once for all customers, and flow terms through to its customers. Meta/Google/TikTok terms on disclosure, branding and data handling were not retrieved in this pass, so the exact obligations (and whether a white-label app must disclose the broker) are **unverified**; read Meta Platform Terms and the Tech Provider terms before relying.
- Zernio caveats found: Meta Ads connection requires a Facebook Page; ads need a payment method added by the customer in Ads Manager; pricing pages conflict on whether ads are included or an add-on; "partner status skips app review" is a vendor claim.

## How other OSS tools handle it

- Postiz (self-hosted) requires each operator to create their own developer apps and put OAuth client IDs/secrets in `.env`, with a fixed redirect URI pattern per provider (https://docs.postiz.com/self-host/providers/overview). Some providers (Mastodon) need no app. The operator's own app stays in dev/limited mode and is used only on their own accounts, which sidesteps review. This is the standard OSS pattern: BYO app, own accounts, no central review.

## Recommended OM connection model

Three tiers, one `AdConnection` port per platform, so providers swap without core changes:

1. **Default for self-hosters: bring-your-own-app / own-credentials, own accounts.** Document a per-platform 10-minute recipe (Meta: Business app, Live, system user token as in the shortest path above; Google: Cloud project + Explorer; Microsoft: developer token; Snapchat: Business Manager OAuth app). This needs zero review, matches the OSS norm, and is what the owner needs today. Fix the owner's errors in setup validation: check app mode Live, payment method, assets assigned to the system user, and token scope up front with a "connection doctor".
2. **Hosted OM (if/when it exists): own approved apps for the few platforms where review is feasible**: Meta Tech Provider + Facebook Login for Business (Full access needs 500 calls, <15% errors, Business Verification), Google Basic/Standard, Microsoft. Start these reviews early since they take weeks; use own-account mode meanwhile.
3. **Optional broker plugin (Zernio) for "Continue with Facebook" with no app setup** on Meta, TikTok, LinkedIn, Reddit, X, Pinterest where own review is a wall. Keep it a swappable plugin, not core (see vendor rule), and note vendor-lock, pricing and the Page requirement. Treat a self-hoster's broker key as BYO as well.

Order of work: BYO recipes plus doctor first (Meta, Google, Microsoft, Snapchat); Zernio plugin as the one-click path next; own Tech Provider/Google Standard applications only if OM runs a hosted service.

Open questions to verify before committing: Meta Tech Provider current onboarding steps and fees; whether Google `adwords` is sensitive vs restricted scope; platform terms on white-labelled brokers; current YouTube upload quota; Pinterest/Reddit/Snapchat official approval requirements.
