# 07 - Master capability list for AI marketing, with OM status

Date: 2026-11-16. Merges `capability-taxonomy.md`, `00-render-zernio-recon.md`, `06a`–`06d` (company matrices and "ideas to steal"), and build/buy pointers from `03-open-source-landscape.md`, `04-vendor-stacks.md` and `05-ad-platform-access.md`. OM status comes from a read-only look at this repo on `om/cleanup-1025` (no indexing, no tests, no builds).

## How to read this

- **Who has it** counts companies marked **Y (documented)** in the 06a–06d matrices, plus Render from `00`. That is 44 profiles: 8 SMB autopilots, 9 paid-ads agents, 12 incumbents (Meta and Google native included), 14 organic/content/API companies, and Render. Partial (P) marks are not counted. A long list shows the first names and "+N".
- **Best-in-class** mechanics are documented on the vendor's own pages unless marked *(inf)* (the source's inference) or *(3rd-party)*. All traction and result numbers are self-reported.
- **OM status**:
  - **Have**: composed in the server and usable now, at least in sample mode.
  - **Partial**: code exists but is unadmitted, parked or not wired; or the scope is narrow.
  - **Missing**: nothing in the repo.

  "Not proven on a live account" is noted where it matters.
- **Paths**: `F/` = `features/`, `P/` = `content/agent-plugins/`, `S/` = `apps/server/src/`, `UI/` = `apps/studio/src/`. `caps.json` = a plugin's `io.github.ainsep.openmarketing/capabilities.json`.
- **Priority**:
  - **P1**: table stakes for a Render-class product (connect, make, launch, watch, fix, report, approve).
  - **P2**: differentiator or common second wave.
  - **P3**: later.
  - **Skip**: do not build; the reason is given.
- Sub-rows with a letter (for example `B1a`) are mechanics from the "ideas to steal" lists and from Render that sit under a taxonomy code.

### The one fact that frames everything

OM's only admitted ad-platform write is **Meta paused campaign creation**. The Meta plugin admits `accounts.discover`, `token.access`, `instagram.accounts`, `campaign.create-paused` and `campaign.status`. Activation, stop, limit readback, reporting, conversions, tag install, audiences and Instagram publishing are all unadmitted (`P/meta-ads/caps.json`; `P/meta-ads/skills/meta-ads/SKILL.md`: "activation, stop-only, organic publishing and conversions remain unadmitted"). The other 15 ad plugins have every capability set to `"admitted": false`. **OM cannot start ad delivery on any platform today.** A paused sandbox campaign was proven through chat on 2026-11-06.

---

## 1. Master table

### A. Onboarding and business understanding

| Capability | Code | Who has it | Best-in-class example + mechanic | OM status + evidence | Build / buy pointer | Priority |
|---|---|---|---|---|---|---|
| Learn the business from a website URL | A1 | 15: Render, Native, Revnu, LemonLime, Ploy, Lapis, Adside, Hyperdesk +7 (incl. Meta, Google native) | Native: URL becomes "Memory" of offers, each fact linked to its source page | **Missing**: brand kit stores facts, but nothing reads a site; chat CLIs run with web off (`S/cli-runtimes.ts` restrictions) | Crawl4AI (Apache) or Crawlee (TS) plugin; Firecrawl hosted plugin (AGPL, separate service only) | P1 |
| First ads in minutes from just a URL | A1a | Native, Creatify, Zeely, Render | Native: six suggestion cards appear before the full site read finishes | **Missing** | Same crawler + creative plugins | P2 |
| Brand kit (logo, colours, fonts, voice, rules) | A2 | 14: Render, Native, Ploy, Lapis, Adside, AdCreative, Pencil, Creatify +6 | Lapis/Adside: reviewable brand kit auto-built from the website; Ploy reads the live design system | **Partial**: kit schema with colours, fonts, logos, voice use/avoid, prohibited claims, owner confirmation (`F/brand/src/schemas.ts:9`, tools `om_brand_*`). No Studio page; not yet fed into generation (roadmap Phase 2) | dembrandt (MIT, TS): design tokens from a URL | P1 |
| One persistent context store (guidelines, competitor ads, account data) | A2a | Icon (Context Engine), Smartly (Synapse), Gooseworks ("save to brand") | Smartly Synapse: campaign data + business context + outcomes as agent memory | **Partial**: brand kit and audit history only | Own (memory slice or skill) | P2 |
| Product catalog / feeds / offers | A3 | 8: Native, Baro, Lapis, Plai, Laurence, Smartly, Meta, Google (Render partial via Merchant Center) | Native: Shopify/WooCommerce/Merchant Center feed, up to 5,000 products | **Missing**: roadmap Phase 2 | Shopify / Merchant Center plugin | P2 |
| Audience / persona research | A4 | 7: Sprites, Revnu, LemonLime, Ploy, Lapis, Uplane, InstaAgent | InstaAgent: one brief becomes hundreds of persona-specific creatives | **Partial**: brand kit `audience.pains/goals`; `P/om-playbook/skills/strategy-and-brief` | LLM skill | P2 |
| Competitor research / ad library | A5 | 16: Native, Sprites, Revnu, LemonLime, Ploy, Lapis, Uplane, Adside +8 | Sprites: models new creative on competitors' longest-running ads | **Missing** | Official Meta Ad Library API plugin; avoid scrapers (platform terms, `03` §4) | P2 |
| Import account history to seed decisions | A6 | 14: Render, Native, Sprites, Converge, Plai, Veriad, AdAmigo, Pencil +6 | Render: setup builds on the last 90 days of account activity | **Partial**: metrics sync exists (`F/measure/src/reporting/metrics-sync.ts`), but `report.metrics.v1` / `report.account-spend.v1` are unadmitted on Meta and every other plugin | Own plugins | P1 |

### B. Connections

| Capability | Code | Who has it | Best-in-class example + mechanic | OM status + evidence | Build / buy pointer | Priority |
|---|---|---|---|---|---|---|
| Meta ad account | B1 | 19: Render (via Zernio), Native (direct), Sprites, Revnu, Baro, Adside, Madgicx, AdAmigo +11 | Render: "Continue with Facebook" through Zernio, a Meta partner; user picks portfolio, accounts, Pages, pixels | **Partial**: owner pastes a system-user token; discovery, paused create and status are admitted. Skill: "Browser sign-in isn't available yet" (`P/meta-ads/skills/meta-ads/SKILL.md`) | BYO-app recipe + connection doctor (`05`); Zernio broker plugin; Facebook Login for Business if OM is ever hosted | P1 |
| One-click connect (no developer app for the user) | B1a | Render, Native (QR code + one invite link), Adside, Converge, Plai (LinkBridge) | Native: one invite link covers channels, YouTube, Threads and Meta ads | **Missing**: secure paste-token card only | Zernio / Pipeboard broker plugin; Nango for OAuth plumbing | P1 |
| Google Ads (+ YouTube) | B2 | 17: Render, Sprites, Revnu, Baro, Lapis, Uplane, Adside, Hyperdesk +9 | Render: Google sign-in + MCC link removed on disconnect; YouTube videos uploaded unlisted | **Partial**: plugin has PAUSED Search create/readback, reports, stop, conversions, validate; all 8 capabilities unadmitted (`P/google-ads/caps.json`) | Own plugin; googleads/google-ads-mcp (Apache) for tool surface; AdLoop (MIT) for write gating | P1 |
| Other ad networks | B3 | 12: Sprites, Revnu, Uplane, Converge, Adside, Plai, Veriad, Laurence, Birch, Smartly, Creatify, Zeely | Adside: CLI with Meta 47, Google 31, LinkedIn 28, Reddit 42, X 43 commands | **Partial**: 14 plugins in code (LinkedIn, TikTok, Microsoft, Pinterest, Snapchat, X, Reddit, Amazon, Apple Search Ads, Yandex, VK, Naver, Kakao, LINE); every capability unadmitted | Own plugins; Microsoft and Snapchat are easiest for BYO apps (`05`) | P2 (TikTok, LinkedIn, Microsoft); P3 rest |
| ChatGPT Ads / AI-answer placements | B3a | Lapis (ChatSense); Plai, Zernio list OpenAI Ads | Lapis: ChatGPT Ads end to end, $25/day US minimum | **Missing** | Plugin once the API is open to OM | P3 |
| Organic social accounts | B4 | 7: Render, Native, Plai, Predis, Blaze, Zernio, Ayrshare | Zernio: one `POST /v1/posts` to 15+ networks incl. GBP, Threads, Bluesky | **Partial**: Meta plugin has Instagram publish/status/insights, and the GBP plugin has text Updates; all unadmitted | Zernio or Ayrshare plugin; cogsend (MIT, TS) as reference | P2 |
| Site tag / pixel / CAPI / GA4 install | B5 | 13: Render, Sprites, Revnu, Ploy, Lazyweb, Lapis, Converge, Adside +5 | Adside: tag-manager changes saved as drafts, live only on explicit Publish | **Partial**: OM consent-first snippet (`F/web-events/src/snippet.ts`), `om_tracking_readiness`, Tracking setup page (`UI/pages/tracking`). Vendor tag loading `tracking.tag.v1` unadmitted (Meta, Google) | Own; Umami (MIT) optional | P1 |
| Install the tag by pasting a prompt into a coding agent, or via a GitHub PR | B5a | Lazyweb, Revnu (PRs), Limy (WordPress plugin, CDN log drains) | Lazyweb: paste one prompt into Claude Code/Cursor to install | **Missing** | Own (generated install prompt) | P2 |
| CRM / ecommerce / offline outcomes | B6 | 13: Native, Sprites, Ploy, Baro, Converge, AdAmigo, Creatify, Icon +5 | AdAmigo: closed leads, stock levels and customer value feed decisions | **Missing**: contacts and leads are internal (`F/contacts`, `F/leads`); CRM sync is roadmap Phase 3 | HubSpot / Shopify plugins, webhooks; Twenty (AGPL, reference only) | P2 |
| Setup checklist, "needs you" cards, connection doctor | B7 | 7: Render, Revnu, Converge, Adside, Plai, Meta, Google | Render: "No ad account yet", "Open Meta Billing", "Check again" polling, owner emails day 0/2/6 | **Partial**: `om_tracking_readiness`, connection cards, `vendor_meta_ads_token_access` scope check. Meta errors 1885183 / 1359188 / 1341012 exist only as skill prose, not typed cards | Own cards; plugins supply typed error codes like Zernio's `payment_required`, `policy_not_accepted`, `budget_too_low` | P1 |
| Pause, don't fail, when a connection drops | B7a | Sprites, Native (reconnect banners), Converge ("paused connection") | Sprites: run pauses, names the channel to reconnect, resumes after | **Missing**: reconnect makes a new connection ID and does not restore approvals (`F/credentials/README.md`) | Own | P2 |
| Take over existing campaigns (hand over / take back) | B7b | Render | Render: per campaign "Hand to Render", "Put new ads here", "Take back", "Pause" | **Missing**: OM acts only on campaigns it created | Own | P2 |

### C. Creative

| Capability | Code | Who has it | Best-in-class example + mechanic | OM status + evidence | Build / buy pointer | Priority |
|---|---|---|---|---|---|---|
| Ad copy and headlines | C1 | 27: Render, Native, Sprites, Revnu, Lapis, Adside, Creatify, AdCreative +19 | Sprites: 10 primary texts across angles; Google RSAs with 15 headlines + 4 descriptions | **Have**: chat agent + `P/om-playbook/skills/ad-copy-variants` (with platform limits) | LLM plugins already present (`P/anthropic`, `P/openai`, `P/google`) | P1 |
| Static image ads | C2 | 16: Render, Native, Sprites, Ploy, Lapis, Uplane, Adside, Plai +8 | Adside: 60+ image/video models, credits at cost, auto-resize to every placement | **Partial**: Higgsfield Jini plugin loaded unchanged, image card, Media import, but "no live call yet" (commit `16120f15`); crop/presets in `F/media-library` | Higgsfield / fal plugins; Qwen-Image or Z-Image self-host | P1 |
| AI video ads | C3 | 15: Render, Adside, Plai, AdCreative, Pencil, Arcads, Creatify, Zeely +7 | Render: Veo/fal shots + ElevenLabs voice + Remotion render; 15 s ≈ 300–375 credits | **Missing**: the Higgsfield aggregator has video models, but OM wires images only | Higgsfield / fal / Veo plugins; Wan 2.2, LTX-2 self-host (`03` §3) | P1 |
| Avatars / AI actors / UGC talking heads | C4 | 6: Plai, Arcads, Creatify, Zeely, Knowlify, Predis | Arcads: 1,000+ actors hold your product; one script → 20 clips in 2 languages | **Missing** | HeyGen / Creatify / Arcads API plugins; InfiniteTalk, StableAvatar self-host | P2 |
| Voiceover / voice cloning | C5 | 3: Render, Arcads, Creatify | Render: ElevenLabs voiceover in 29+ languages | **Missing** | ElevenLabs plugin (returns word timing for captions); Chatterbox / Kokoro open | P1 (video needs it) |
| Music / sound effects | C6 | 3: Render, Zeely, Meta native | Render: ElevenLabs music and SFX | **Missing** | ElevenLabs; ACE-Step (Apache) | P2 |
| Video timeline editor with chat-to-edit | C7 | 2: Render, Native | Render: 9:16 preview, caption/voice/music tracks, "ask chat to change anything" | **Missing**: `om_media_crop` only | OM Project JSON + Revideo (MIT) or HyperFrames (Apache) renderer; OpenCut (MIT) timeline; Remotion only as a license-gated plugin (`04` §e) | P2 |
| Variants at scale, variants of winners | C8 | 24: Render, Native, Sprites, Ploy, Lapis, Uplane, Adside, InstaAgent +16 | Render: 10–58 new ads a week; about a quarter of each batch are variants of winners | **Partial**: copy variants skill only; no image/video batches | Creative plugins + job DAG | P1 |
| Batch matrix (script × actors × languages) | C8a | Arcads (workflows), doublespeed (workflow builder) | Arcads: node pipeline, 10 avatars → 20 clips in one run | **Missing** | Creative job spec in a media plugin | P3 |
| Templates; remix competitor or winning ads | C9 | 9: Native, Sprites, Ploy, Adside, Plai, Arcads, Creatify, Icon, Zeely | Ploy: rebuild a reference ad with your logo/fonts, render-check against it, export feed + story | **Missing** | Satori (MPL) for deterministic text-on-image; dembrandt tokens; image plugins | P2 |
| Brand / policy pre-check; rewrite rejected ads | C10 | 7: Render, Ploy, Bounty, Veriad, Smartly, Pencil, Gooseworks | Render: rejected ads rewritten and resubmitted; Gooseworks: ad-policy and claims-check skills | **Partial**: `prohibitedClaims` in brand kit; `ad_disapproved` alert (`S/alerts/rules.ts:52`); no pre-check, no auto-rewrite | Policy/claims skill; vendor `validate_only` (roadmap Phase 2) | P1 |
| Pre-launch score / forecast from your own history | C10a | Pencil, Lapis, AdCreative | Pencil: percentile of predicted CTR vs similar past ads in your account; "Insufficient data" | **Missing** | Embeddings over imported history | P3 |
| AI-content disclosure setting | C10b | Native (AI label toggle, off by default) | Native: per-post AI label toggle | **Missing** | Own setting passed to plugins | P2 |
| Show cost before every generation; refund failures | C11 | Render, Native, Creatify, Adside, Arcads, Ad Army, Predis | Native: per-action price on the button; failed actions refunded | **Have**: creative queues an immutable request + quote; safety has a $10/day generation allowance with reservations and cost reconciliation (`F/creative/README.md`, `F/safety/README.md`, `om_model_usage`) | Own | P1 |
| Public media hosting (platforms fetch media by URL) | C12 | Render (R2), Zernio, Ayrshare | Zernio/Ayrshare: media by public URL for every network | **Missing**: "Server public-media hosting is a pending integration" (Meta SKILL.md) | S3/R2-compatible blob plugin | P2 |
| Rank ideas before writing anything | C13 | Native (Norn) | Native Norn: idea, angle, format, why-now, source fact; approve at idea level | **Missing** | Skill | P2 |

### D. Launch

| Capability | Code | Who has it | Best-in-class example + mechanic | OM status + evidence | Build / buy pointer | Priority |
|---|---|---|---|---|---|---|
| Launch live on channels and placements | D1 | 15: Render, Native, Sprites, Revnu, Lapis, Uplane, Adside, Hyperdesk +7 | Render: IG Feed/Stories/Reels, FB, Search, YouTube, streaming TV, email, postcards | **Partial**: Meta paused deploy only; `campaign.activate-exact.v1` unadmitted on every plugin, so nothing can go live | Own plugins | P1 |
| AI chooses campaign structure | D2 | 6: Render, Native, Sprites, AdAmigo, Meta, Google | AdAmigo: bulk campaign launch from one prompt | **Partial**: agent drafts a NeutralCampaignLaunch; traffic objective + country only (`F/campaigns/src/neutral-launch.ts`; roadmap Phase 0) | Own | P1 |
| Targeting, audiences, lookalikes, exclusions | D3 | 6: Sprites, InstaAgent, Plai, Birch, Meta, Google | Plai: audiences from visitors, video viewers, form openers, engagers; lookalikes. Render excludes past buyers | **Partial**: country only; `audience.member.add.v1` unadmitted | Plugins; consent-aware hashing through `F/policy` | P1 (local/radius); P2 (audiences) |
| Budget and bidding setup | D4 | 12: Render, Native, Sprites, Revnu, Converge, Laurence, Madgicx, AdAmigo +4 | Laurence: bid = conversion rate × margin per order, recomputed hourly | **Partial**: budget in the launch draft behind an exact card; `set_budget` unadmitted | Own | P1 |
| Landing page per ad / AI websites / hosting | D5 | 7: Render, Ploy, Baro, Lapis, Uplane, Hyperdesk, Variant | Hyperdesk: page per ad group on `go.yourcompany.com`, noindex; page publish and ad repoint approved separately | **Partial**: hosted form page (`om_forms_publish`, `F/forms`); `landing-page-cro` skill; no page builder | Puck (MIT) JSON pages; GrapesJS | P1 |
| Lead forms and lead routing | D6 | 4: Render, Sprites, Ploy, Plai | Render: when tracking is missing, offers an instant form; leads go to email or CRM | **Partial**: own hosted forms + lead inbox with stages (`UI/pages/leads`, `om_leads_*`), lead routes (`S/lead-route-schema.ts`); platform instant forms not wired (LinkedIn `lead.forms-read` unadmitted) | Plugins | P1 |
| Special ad categories, political, regulated | D7 | 3: Render, Plai, Veriad | Render: housing/jobs/credit follow Meta rules; political needs approval and "Paid for by" | **Missing** | Plugin fields + policy skill | P2 |
| Seasonal ads made ahead, stopped when the sale ends | D8 | Render | Render: sale ads prepared early, auto-stop at end | **Missing** | Own (scheduled routine) | P3 |

### E. Optimization (autopilot)

| Capability | Code | Who has it | Best-in-class example + mechanic | OM status + evidence | Build / buy pointer | Priority |
|---|---|---|---|---|---|---|
| Monitoring cadence | E1 | 15: Render, Sprites, LemonLime, Uplane, Converge, Hyperdesk, Laurence, Madgicx +7 | Birch: rules every 15 min to 72 h; Render checks overspend every 2 hours | **Partial**: alert jobs for pacing, disapproval, waiting approvals (`S/alerts/jobs.ts`); they need reporting that is unadmitted | Own job scheduler | P1 |
| Pause losers, scale winners | E2 | 15: Render, Native, Sprites, Revnu, Baro, Converge, InstaAgent, Plai +7 | Converge: user-taught kill thresholds; one run paused 47, trimmed 62, scaled 23 | **Missing**: only a manual halt (`om_halt_account`); Meta skill: "no automatic reallocation" | Own | P1 |
| Rules engine as data (agent drafts rules) | E2a | Birch, Converge, Plai | Birch: schedule, nested AND/OR, metric + timeframe, per-entity frequency cap, rule log | **Missing** | Own; rules as JSON so plugins add triggers/actions | P1 |
| Scheduled routines (scheduled prompts with tools) | E2b | AdAmigo (custom agents), Converge (routines/loops), Adside, Ploy (PloyBooks), Revnu (plays) | Converge: morning scale-up, evening scale-down, daily creative watch, Monday report | **Missing**: skills exist (`P/om-playbook/skills/*`), but nothing triggers them on a schedule or event | Own scheduler over skills | P1 |
| Budget reallocation across ads/channels | E3 | 14: Native, Sprites, Revnu, Baro, Uplane, Converge, Hyperdesk, Plai +6 | Hyperdesk: budget agent shifts to lead-generating campaigns within an admin cap | **Missing**: by policy every budget change needs its own exact card | Own | P2 |
| Creative fatigue detection and refresh | E4 | 7: Native, Sprites, Converge, Adside, Plai, Madgicx, AdAmigo | Converge: daily watch of ads under 0.8 ROAS over 7 days | **Partial**: `om_measure_creative_fatigue` readout (CTR down + frequency up, honest reasons) + `creative-fatigue-review` skill; no automatic refresh | Own | P2 |
| A/B and multivariate testing | E5 | 8: Sprites, Ploy, Lapis, Hyperdesk, InstaAgent, Variant, Meta, Google | Google: one-click 50% creative split; Variant: significance + stored learnings | **Partial**: sample size and readout with sample-ratio checks (`F/measure/src/reporting/experiments.ts`), `creative-test-plan` skill; no platform experiment launch | Platform experiment APIs; GrowthBook stats as reference | P2 |
| Change objective/bid as the signal matures | E6 | 3: Render, Sprites, Laurence | Render: start on clicks, move to sales/leads once Meta counts them; YouTube falls back after 3 days | **Missing**: traffic objective only | Own | P1 |
| Overspend, anomaly and broken-tracking guard | E7 | 7: Render, Sprites, Revnu, Lapis, Laurence, AdAmigo, Gooseworks | Render: if tracking or the site breaks, new launches stop; offers "run for site visits until tracking works" | **Partial**: pacing + disapproval alerts and a halt; no broken-tracking or sold-out guard | Own | P1 |
| Goal object (target ROAS/CPL/CPA) with pacing report | E8 | Sprites, Laurence, Lapis | Sprites: Goal Pacing Report, Weekly Optimization Brief, Underperformer Audit | **Missing** | Own | P2 |
| Label each past change Helped / Didn't help / Too early | E9 | Hyperdesk | Hyperdesk: 7 days before/after every approved change | **Missing**: audit records the change but not its outcome | Own (audit + metrics) | P2 |
| Learn rules from approvals and rejections | E10 | Converge ("+1 rule"), Hyperdesk, Native | Hyperdesk: "Not now" asks again in 30 days; 3× "Not right" stops that move type | **Missing** | Own memory | P2 |
| Daily signals with a dollar estimate | E11 | Gooseworks, AdAmigo (Protect) | Gooseworks: ads on sold-out products, ad-to-page price mismatch, broken purchase tracking | **Missing**: alerts carry no value estimate | Skill | P2 |

### F. Measurement

| Capability | Code | Who has it | Best-in-class example + mechanic | OM status + evidence | Build / buy pointer | Priority |
|---|---|---|---|---|---|---|
| Platform reporting dashboard | F1 | 24: Native, Sprites, Ploy, Lapis, Uplane, Converge, Adside, Plai +16 | Converge: metrics sync every 5 minutes | **Partial**: Measure page and Campaign results section (`UI/pages/measure`, `UI/pages/sections`); vendor reporting capabilities unadmitted | Own | P1 |
| Own first-party attribution | F2 | 7: Ploy, Lazyweb, Lapis, Converge, Veriad, Smartly, Limy | Lapis Wayfinder: ties to confirmed CRM/store revenue, counts once, same rules on every channel | **Have**: tracking links, OM-verified conversions, declared last-touch, CAC report; vendor numbers never summed (`F/measure/README.md`, `om_measure_report_cac`). Not yet checked against a real account (roadmap Phase 1 de-risk) | Own; PyMC-Marketing / Meridian (Apache) later | P1 |
| Conversion APIs / offline conversion upload | F3 | 4: Converge, Madgicx, Meta, Google | Converge: server-side events pushed to Meta, Google, Klaviyo, AppLovin | **Partial**: typed delivery worker with consent recheck (`F/measure/src/delivery`); conversion capabilities in Meta, Google, LinkedIn, Microsoft, Pinterest, Snapchat, X, TikTok plugins all unadmitted | Own | P1 |
| Scheduled reports (weekly, email/Slack) | F4 | 16: Render, Sprites, Revnu, LemonLime, Lapis, Converge, Adside, Hyperdesk +8 | Converge: Monday report to Slack; Sprites: weekly optimization brief | **Partial**: `weekly_report` alert kind + email (`S/alerts/rules.ts:56`, `S/alerts/email.ts`); no Slack; needs reporting admitted | Own | P1 |
| Alerts | F5 | 3 Y (+8 partial): Sprites, AdAmigo, Birch | AdAmigo Protect: spend spikes, rejected ads, broken tracking to Slack/Gmail | **Have**: approval waiting, ad disapproved, pacing; in-app Alerts section + email (`S/alerts`) | Own | P1 |
| Revenue / profit / LTV optimization | F6 | 4: Baro, Lapis, Hyperdesk, Laurence | Laurence: value per click = CVR × margin; goal is profit, revenue or target CPA | **Partial**: CAC only; no margin or LTV | Own | P2 |
| Incrementality / MMM | F7 | Lapis (Enterprise lift tests), Smartly *(3rd-party)* | Lapis: incremental lift testing on Enterprise | **Missing** | PyMC-Marketing / Meridian as an external job; GeoLift as reference | P3 |

### G. Organic and community

| Capability | Code | Who has it | Best-in-class example + mechanic | OM status + evidence | Build / buy pointer | Priority |
|---|---|---|---|---|---|---|
| Social posting and scheduling | G1 | 9: Render, Native, Plai, Clouted, doublespeed, Predis, Blaze, Zernio, Ayrshare | Zernio: one call publishes to IG, FB, TikTok, YouTube, X, LinkedIn, Pinterest, Threads, Bluesky, GBP | **Partial**: Instagram publish and GBP Updates in code, unadmitted | Zernio / Ayrshare plugin | P2 |
| Content calendar / autopilot posting / suggestion deck | G2 | 3: Native, doublespeed, Blaze | Native: posts planned 2 weeks ahead, email preview; swipe deck with a posts/ads/videos ratio slider | **Missing** | Own + skill | P2 |
| Unified inbox (comments, DMs, reviews) with AI replies | G3 | 5: Render, Native, Hotbox, Zernio, Ayrshare | Zernio: one API for DMs, comments, reviews; Render hides spam comments | **Missing**: inbound messaging webhooks handle only STOP/status (`S/inbound/messaging-webhooks.ts`) | Zernio / Ayrshare plugin; Chatwoot as reference | P2 |
| Comment-to-DM capture, intent scoring, workflow graph | G3a | Hotbox, Zernio | Zernio: triggers → nodes (condition, delay, a/b split, AI with own key, handoff), versioned | **Missing** | Plugin | P3 |
| Creator / UGC sourcing | G4 | 3: Baro, Icon, Clouted | Baro: seed product to creators; winning creator videos become paid ads | **Missing** | Brief/seeding plugin at most | P3 |
| AI-generated social personas / account farms | G5 | 1: doublespeed | doublespeed: synthetic accounts on hosted real phones | **Missing** | none | Skip (see §5) |

### H. Other channels

| Capability | Code | Who has it | Best-in-class example + mechanic | OM status + evidence | Build / buy pointer | Priority |
|---|---|---|---|---|---|---|
| SEO content / blog | H1 | 5: Sprites, Revnu, LemonLime, Ploy, Blaze | Revnu: posts and site fixes arrive as GitHub PRs, merged only on "yes" | **Partial**: `P/seo` skill (reviews and planning from supplied evidence); no publishing | Skill + GitHub PR plugin | P2 |
| AEO / GEO (visibility in AI search) | H2 | 7: Sprites, Revnu, LemonLime, Ploy, Lazyweb, Limy, Blaze | Limy: tracked prompts with raw answers stored, plus AI-bot detection from CDN logs | **Missing** | Own plugin; log-parsing variant needs no third party | P2 |
| Agent-readable docs and agent-experience audit | H2a | Lapis, Adside, Converge (`llms.txt`, `.md` pages, `agents.md`); Revnu (audit) | Revnu: a fresh coding agent tries to find and install your product, then a scorecard and docs PR | **Missing** (for OM's own docs and users' sites) | Own; cheap | P2 |
| Email marketing / lifecycle | H3 | 2: Baro, Zernio (Ploy, Converge, Cluster partial) | Baro: Klaviyo flows inside an "AI GM" | **Partial**: `email-lifecycle` skill, Resend + SES plugins (unadmitted), `om_message_send/preview`, sendability gates (`F/policy`) | Resend / SES plugins; Listmonk | P2 |
| SMS / WhatsApp | H4 | 2: Baro, Zernio | Zernio: SMS, WhatsApp and calls from one API | **Partial**: Twilio and WhatsApp plugins with gated delivery and signed STOP webhooks, unadmitted | Own plugins | P3 |
| Cold outreach / lead sourcing / enrichment | H5 | 6: Render, Revnu, LemonLime, Ploy, Bounty, Cluster | Revnu: 45 plays × 100+ intent signals; 50/day, 20/hour per inbox | **Missing** | Warmbly (Apache) as external service; AgentSDR (MIT) as reference | P3 (clashes with consent-first; deliverability risk) |
| Direct mail | H6 | 1: Render | Render: US postcards from $1.40 via PostGrid/Lob | **Missing** | Lob / PostGrid plugin | P3 |
| Streaming / CTV | H7 | 1: Render (via Vibe) | Render: own Vibe account via OAuth, $50/day minimum | **Missing** | Vibe plugin | P3 |
| Google Business Profile / local / reviews | H8 | 3: Sprites, Zernio, Ayrshare | Zernio: GBP posts and review replies | **Partial**: GBP plugin with location/performance reads and text Updates, unadmitted | Own plugin | P2 |

### I. Control and safety

| Capability | Code | Who has it | Best-in-class example + mechanic | OM status + evidence | Build / buy pointer | Priority |
|---|---|---|---|---|---|---|
| Approval modes (hands-off / ask / per change) | I1 | 21: Render, Native, Sprites, Revnu, LemonLime, Bounty, Baro, Lapis +13 | Revnu: six Ask / Just-do-it switches, an always-ask floor for spend, "pause" stops everything | **Partial**: exact card bound to operation + argument digest for every spend call (`F/safety`); non-spend defaults on. No hands-off or per-category modes | Own | P1 |
| One "needs you" queue (approve, comment, dismiss, snooze, expiry) | I1a | Revnu, Hyperdesk (Inbox), Adside (drafts) | Revnu: J/K/Enter/X/S keys; drafts expire in 7 days, setup cards never | **Partial**: `om_approvals_list/get`, chat approval cards, `approval_waiting` alert; no queue semantics | Own | P1 |
| Proposal card with before/after, reason, impact; Approve / Adjust / Reject | I1b | Sprites, Hyperdesk, AdAmigo, Madgicx | Hyperdesk: platform validate-only first; destructive changes need typing "remove" | **Partial**: card shows the exact plan; no before/after, no inline adjust | Own | P1 |
| Autonomy ladder per routine | I1c | Converge | Converge: Assistant → Copilot → Autopilot per loop, autonomy meter, runs as the enabling user | **Missing** | Own | P2 |
| Spend caps / budget guardrails | I2 | 8: Render, Sprites, Revnu, Lapis, Hyperdesk, Laurence, Meta, Google | Hyperdesk: admin max daily budget no proposal can exceed; Lapis says platform auto-pause is "not a real-time hard cap" | **Partial**: generation allowance, paid-sending allowance, halt; `campaign.limit-readback.v1` unadmitted; skill states daily budgets are averages, not hard caps | Own | P1 |
| Roles, teams, owner-only actions | I3 | 8: Render, Sprites, Ploy, Lapis, Converge, Adside, Hyperdesk, Plai | Render: only the owner raises budget; anyone can lower it | **Missing**: single owner, no login (owner decision); roles are roadmap Phase 3 | Jini user-management | P2 |
| Multi-business / agency multi-client | I4 | 13: Native, Sprites, Revnu, LemonLime, Ploy, Adside, Plai, Birch +5 | Plai: client portal with creative approvals, one-link client connection, white-label | **Partial**: workspaces + account binding (`F/workspaces`); no agency portal | Own | P3 |
| Audit log / change history / undo | I5 | 9: Sprites, Revnu, Lapis, Adside, Hyperdesk, Laurence, Birch, Meta, Google | Laurence: every bid change logged with the value it was set to | **Have**: append-only audit with redaction, Activity section (`F/audit`, `om_audit_list`); no undo | Own | P1 |

### J. Interfaces

| Capability | Code | Who has it | Best-in-class example + mechanic | OM status + evidence | Build / buy pointer | Priority |
|---|---|---|---|---|---|---|
| Chat agent | J1 | 12: Render, Native, Sprites, Revnu, Ploy, Converge, Adside, Laurence +4 | Converge: agent in the app and in Slack; drafts plans with numbers and reasons | **Have**: OM chat pane with inline approval cards and mcp-ui surfaces (`UI/widgets/om-chat`); BYO model keys; chat CLIs under the user's own logins (`S/cli-runtimes.ts`) | Own | P1 |
| Dashboard / app UI | J2 | 29 (nearly everyone) | Revnu: one Review screen shared by every channel | **Partial**: Add-ons, Leads, Measure, Tracking pages; sections for results, allowance, alerts, activity, developer. No campaigns, creative or brand pages | Own (Jini admin shell) | P1 |
| Public API / SDK | J3 | 13: Render, Revnu, Lazyweb, Adside, Arcads, Creatify, Icon, Limy +5 | Render: REST + TS SDK, idempotency keys, per-key credit ceilings; no launch endpoint | **Partial**: owner CLI over HTTP (`S/cli`); no documented public REST or SDK | Own | P2 |
| MCP server for Claude / ChatGPT / Codex | J4 | 16: Render, Native, Sprites, Revnu, Ploy, Converge, Adside, Hyperdesk +8 | Adside: MCP is the only write path; two-call confirm token (10-min, single use) | **Partial**: tools served to OM's own runs via run grants; the generic external MCP route returns 501 (`S/inbound/om.ts:29`) | Own | P2 |
| Hide most tools behind search | J4a | Zernio | Zernio: ~50 visible tools; the rest via `search_tools` / `call_tool` | **Have**: `search_tools` / `describe_tool` (`S/om-tools.ts:614`) | Own | P2 |
| Scoped keys: read-only default, separate publish/spend scope, per-key ceiling | J4b | Ploy, Render, Zernio, Adside | Ploy: OAuth scopes chat / read / write / publish-to-production | **Missing**: no external keys | Own | P2 |
| Slack / email / mobile control | J5 | 11: Revnu, Baro, Lapis, Converge, Adside, Hyperdesk, AdAmigo, Birch +3 | Revnu: Slack/iMessage one-tap opens a card; spend approval stays in the app | **Partial**: email alerts only | Slack plugin | P2 |
| Self-hosted / open source | J6 | 0 (Uplane has a licensed on-prem tier) | none in the set | **Have**: desktop + server run locally on the owner's keys (repo currently private) | Own | P1 (core position) |

### K. Business models (context, not capabilities)

- **Percent of spend**: Render 20/15/10%; Uplane up to 10% *(3rd-party)*; Adside managed 10% (minimum $3.5K); Plai 2.5% over $20K/month.
- **Flat subscription**: Native $79–249; Revnu $99; AdAmigo $99/$349/$899, with auto-apply only on the $349 tier; Birch $49/$99; LemonLime $999/$2,499.
- **Credits for media**: Creatify, Arcads, Ad Army, Predis, Zeely. Creatify and Native show the price before each action.
- **Per connected account**: Zernio ($6 → $1 per account; first 500 ads free).
- **Outcome based**: Baro takes a share of sales; Bounty is paid per verified task.
- **OM**: self-hosted, own keys, no fee. Every vendor charges for autopilot; OM can say "autopilot is not a premium feature".

---

## 2. Table stakes OM lacks (ranked)

The ranking runs from what blocks a first real paid result to what makes it run by itself.

1. **Start delivery.** Admit activation and budget changes behind the exact card (D1, D4). Today nothing can go live on any platform.
2. **Read platform results.** Admit `report.metrics.v1` / account spend on Meta, then Google (F1, A6). Alerts, pacing, weekly reports and fatigue all depend on it.
3. **Connect without developer work.** Add a one-click or broker connect and a connection doctor that turns Meta errors 1885183, 1359188 and 1341012, missing payment methods and unassigned assets into "needs you" cards (B1a, B7).
4. **Google Ads admitted end to end.** Paused Search create, readback, reports and conversions (B2).
5. **Autopilot loop.** Scheduled routines, rules as data, and pause losers / scale winners (E2b, E2a, E2).
6. **Live image generation on brand.** Higgsfield's first live call, brand kit feeding prompts, sizes for every placement (C2, A2).
7. **Video ads.** Shot generation, voiceover with word timing, captions and render (C3, C5; C7 later).
8. **Learn the business from a URL** into the brand kit and offers (A1).
9. **Conversions back to platforms and an objective ladder.** Admit CAPI/offline delivery, then move clicks → leads/sales once conversions count (F3, E6).
10. **Landing page per ad,** beyond the hosted form page (D5).
11. **Broken-tracking and overspend guard** that stops new launches (E7).
12. **Variants of winners at volume** (C8).
13. **One "needs you" queue and a proposal card** with before/after, reason and Adjust (I1a, I1b), plus approval modes beyond one per-change mode for non-spend work (I1).
14. **Policy pre-check and rewrite-and-resubmit of rejected ads** (C10).
15. **Targeting beyond country, plus leads/sales objectives** (D2, D3; roadmap Phase 2).

Next in line: weekly report delivery, including Slack (F4, J5); special ad categories (D7); public media hosting for Instagram (C12); and organic posting plus inbox (G1, G3), which Render, Native and Zernio bundle.

## 3. Where OM is already ahead

Mostly in code and composed. Live proof is limited to the 2026-11-06 Meta sandbox paused campaign.

- **Self-hosted on the user's own keys (J6).** No company in the 44 profiles offers this. Uplane's on-prem tier is a licensed enterprise product. Evidence: `apps/desktop`, `apps/server`, model plugins `P/anthropic`, `P/openai`, `P/google`.
- **Consent-first tracking and consent rechecked at dispatch.** No competitor documents this. The tag sends nothing before consent (`F/web-events/src/snippet.ts:6-8`). Sendability, shareability and spendability gates live in `F/policy`, consent is rechecked before conversion delivery (`F/measure/README.md`), and erasure requests block processing (`F/privacy/src/service.ts:10`).
- **Exact-operation approvals with honest unknown outcomes.** Each spend card is bound to operation ID + argument digest. One outbox with dispatch fencing, plus read-only reconciliation, avoids blind retries (`F/safety/README.md`, `F/jobs/README.md`, `F/campaigns/README.md`). This matches or beats Adside's two-call token. Only Adside and Hyperdesk document anything comparable.
- **Honest measurement.** OM-verified conversions sit beside vendor numbers and are never summed. Experiment readouts check sample ratio and planned sample size, and fatigue readouts say why they abstain (`F/measure/src/reporting/experiments.ts`). The closest analogue is Lapis Wayfinder, which is Enterprise-gated.
- **Cost shown and reserved before generation (C11).** A daily allowance with atomic reservation and reconciliation (`F/safety`), as at Native, Creatify and Adside, but self-hosted with no markup.
- **Credentials never reach the agent.** Sealed storage, a broker and scoped use (`F/credentials/README.md`). This matches Adside's documented rule.
- **Ad-network breadth in code.** 16 ad plugins, including Apple Search Ads, Yandex, VK, Naver, Kakao and LINE, which no profiled company lists. **Caveat:** all are unadmitted, so this is potential, not a feature.
- **Plugin admission model.** Capability manifests with fingerprints and per-capability admission (`P/*/caps.json`, `F/plugins`, `F/federation`) let vendors swap without core changes. Competitors hard-wire vendors.
- **Agent surface patterns** already in place: tool search (`S/om-tools.ts:614`), mcp-ui/A2UI cards in chat, federation of external MCP tools (`F/federation`), and chat CLIs under the user's own logins.

## 4. Things the platforms now do natively: don't build

From `06c` §11–12. OM should orchestrate, add business context and enforce guardrails, not re-implement these:

1. **In-campaign optimization.** Audience discovery, placements, bidding and pacing inside Advantage+, PMax and AI Max. OM picks structure, budget, creative and caps, then lets the platform pace. This also rules out hourly bid engines like Laurence's.
2. **Basic creative variation.** Background/image/text generation and image-to-video in Meta Ads Manager and Google Asset Studio (Gemini video, brand refs). "Make 5 variants" is free there. OM's value is on-brand, cross-channel volume.
3. **Creative A/B statistics.** Google's one-click 50% split, PMax asset experiments, Meta A/B tests. Call the experiment APIs and read the results; keep OM's readout for OM-owned tests (landing pages, forms).
4. **URL + budget → campaign for a single platform.** Meta end-to-end automation and Google AI Max already do it. OM's value is cross-channel, plus business context such as leads, CRM and stock.
5. **Chat inside one platform's ad manager.** Meta Business AI and Google's assistant. Chat on top of one platform is not a differentiator; memory and action across tools is.
6. **Basic brand-safe text and policy checks.** Increasingly native (Google text guidelines). Keep OM's check thin: brand rules, claims and platform `validate_only`.

## 5. Skip list

| Item | Seen at | Why skip |
|---|---|---|
| AI personas / phone-farm accounts (G5) | doublespeed; InstaAgent "niche accounts" *(inf)* | Breaks platform authentic-behaviour rules; undisclosed promotion risks FTC action and bans (404 Media report on the doublespeed hack). OM posts only to accounts the user owns. |
| Creator/clipper networks run as a service | Clouted, Icon (human UGC), Knowlify | An operations business, not software. At most a brief/seeding plugin (G4, P3). |
| Escrow/oracle task marketplace | Bounty | Only relevant if OM sells outcome-priced work. |
| Visitor de-anonymization / identity resolution | Ploy (visitor ID), Adside (retention.com vendor), Cluster | Conflicts with consent-first tracking. |
| Cross-customer learning ("proven posts" from other accounts) | Native | Shares one customer's results with another; no fit for self-hosted, privacy-first OM. |
| Own video, avatar, voice or lip-sync models | Creatify Aurora, AdCreative "in-house" claims | GPU cost and quality gap. Buy as plugins; open models are optional self-host plugins (`04` §d). |
| Re-implementing in-campaign optimizers or hourly bid engines | Laurence (Amazon PPC), Madgicx "predictive allocation" | The platforms do this natively (§4). |
| Ad Library scrapers, LinkedIn automation tools | MetaAdsCollector, Linked-API skills (`03`) | Platform-terms risk. Use the official Ad Library API. |
| Remotion as a core dependency; copying Pipeboard code | `04` §e7, `03` §2 | Remotion needs a company licence above 3 people; Pipeboard is BUSL. Use Revideo/HyperFrames, and read Pipeboard only as reference. |
| Buffer / Hootsuite APIs as a publishing path | `04` §b | Organic only and closed to new third-party apps. |
| Website migration engine | Ploy | Outside OM's marketing scope; Puck pages cover landing pages. |
| Enterprise compliance-review OS | Veriad | Built for $50M+ regulated advertisers. OM's policy/claims skill (C10) is enough. |

Deferred, not skipped (P3): cold outreach (H5), direct mail (H6), CTV (H7), SMS/WhatsApp journeys (H4), agency white-label portal (I4), MMM/incrementality (F7), ChatGPT Ads (B3a).

---

## Counts

- **Capability rows: 95.** That is 67 taxonomy codes (A1–J6), 9 new codes (C11–C13, D8, E8–E11, F7) and 19 lettered sub-mechanics. The K business-model codes are excluded.
- **OM status: Have 8, Partial 41, Missing 46.**
  - Have: C1, C11, F2, F5, I5, J1, J4a, J6.
  - Most Partial rows are plugin code with `"admitted": false`.
- **Priority: P1 40, P2 42, P3 12, Skip 1.** Split rows (B3, D3) are counted by their first priority.
