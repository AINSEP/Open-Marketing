# Capability recon: organic, content, website, GTM companies

Date: 2026-11-16. Method: public pages only (home pages, pricing, docs, press), fetched via a summarising web tool, so wording is paraphrased. Codes follow `capability-taxonomy.md`. Marks: Y documented, P partial/beta, N documented absent, ? unknown. Tags: **[D]** documented on a first-party page, **[R]** third-party reporting, **[I]** my inference. Home pages are marketing copy; numbers are self-reported. Zernio/Render background is in `00-render-zernio-recon.md`; Zernio below updates it from its docs.

Not fetched or thin: Polished (polished.ad returned 404; only YC directory snippets), Cluster funding/launch details (search found nothing), Predis API/MCP specifics, Ayrshare ads/MCP depth, Variant mechanics (page gives no technical detail).

---

## 1. Clouted (SR003) - creator/clipper distribution as a service

**Summary [D].** "Distribution marketing" for music, entertainment, gaming, consumer tech. Human-plus-AI service: strategist builds a plan, a network of creators/clippers produces and posts, AI scores moments and performance. Not self-serve software. No pricing; "Book a strategy call".

**Mechanics.**
- Five steps: intake, content analysis, strategy (strategist plan, client reviews), launch, learnings. [D]
- Eight services: clipping, UGC, managed pages, creator seeding, page seeding (fan/theme pages on IG/TikTok), performance ads (boost organic winners), content production, "distribution intelligence". [D]
- "Clouted Engine" does moment detection, performance scoring, optimisation. [D, team bio]
- Reports: tapping 100k+ gig creators; company handles task allocation, QA, and AI picks where clips go; compared to pen-testing social networks. [R]
- Funding: $7M seed announced May 2026, led by Slow Ventures, Speedrun participating. [R: startupfortune, accessnewswire]. Claims: 2B+ impressions, $1.3M+ creator payouts, launch in 24-48h. [D, unverified; the page shows placeholder counters]

**Checklist.**
- A4 P (content/platform analysis by team) · A5 ? · C2/C3/C4/C5/C6 N/? (content made by people, "in-house or clipper network") · C7 P (production service) · C8 Y (clips of one source at volume) · C9 P
- B4 ? (posts through creators' and managed pages; no account linking documented) · D1 Y: TikTok, Instagram, YouTube [D] · D5 N
- E4 P (learning loop between rounds) · E5 P
- F2 ? (first-party view counts only) · F4 ? 
- G1 Y (via network) · G2 P · G4 Y (creator seeding, clipper marketplace) · G5 N for AI personas; "managed pages" are brand-owned pages [D]
- H1-H8 N · I1 P (client reviews plan) · J1 N · J2 ? · J3 N · J4 N · J6 N
- K1 ? (custom) · K2 entertainment/music/gaming · K3 see above · K4 $7M seed 2026 [R]

**Evidence.** https://clouted.com · https://startupfortune.com/clouted-raises-7/ · https://www.accessnewswire.com/newsroom/en/publishing-and-media/clouted-raises-7m-to-define-the-next-era-of-distribution-marketing-1169015

---

## 2. doublespeed (SR005) - synthetic creator accounts on real phones

**Summary [D].** "Agentic social accounts": AI personas on TikTok, Instagram, Facebook that post daily, scroll, comment, warm up. Accounts live on hosted real US phones on US carriers, not emulators or APIs; the page argues API posting limits reach and that IMEI/fingerprint/carrier signals cannot be faked server-side.

**Mechanics.**
- Persona builder for niche/demographic with consistent traits; bulk content generation ("week of content in minutes"); one winner cloned into variants (hooks, formats, lengths); "attention intelligence" feeds winners back; workflow builder chaining models and triggers; bio/profile editing. [D]
- Assistant integration with Claude, ChatGPT, Cursor, Claude Code, OpenClaw to make slideshows, render video, create review links, queue posts. [D] (so an MCP/agent surface exists, details unseen)
- Tiers: Hosted Account Slot (they host + warm the device, you supply content), Content Agent, Managed Service (strategist + creators). Posting starts only after warming. No public prices. [D]
- Page copy talks about avoiding suppression and making platforms "trust it's real"; no mention of ToS or AI disclosure. [D]
- Policy/legal risk [R]: 404 Media (Dec 2025) reported a hack exposing backend, ~1,100 devices, and the accounts' undisclosed product promotion (FTC-style "material connection" disclosure issue); TikTok reportedly labelled accounts afterward. a16z Speedrun invested ~$1M (Oct 2025). No on-record company response found. [I] This is a platform-ban, disclosure and reputational risk model; account farms violate the platforms' authentic-behaviour rules.

**Checklist.**
- A4 P (persona design) · C1 Y · C2 Y (slideshows) · C3 Y · C4 P (synthetic creators; avatars implied) · C7 P · C8 Y · C9 Y (clone winner)
- B4 P (accounts they own; not linked customer accounts) · D1 Y: TikTok, Instagram, Facebook
- E4 P · E5 P (variants by performance)
- G1 Y · G2 Y (daily autopilot) · G3 P (comment/engage behaviour, not a brand inbox) · G4 N · G5 **Y** (core product)
- I1 Y (human review pass) · I4 ? · J1 P · J4 P (works with Claude etc., details unseen) · J6 N
- K1 ? (call) · K2 marketers needing volume · K3 "replaces 30-person teams" claim [D, unverified]

**Evidence.** https://doublespeed.ai · https://tech.slashdot.org/story/25/12/17/236241/doublespeed-hack-reveals-what-its-ai-generated-accounts-are-promoting (relays 404 Media)

---

## 3. Variant / variantnow.com (SR006) - AI CRO and adaptive pages

**Summary [D].** "AI conversion rate optimisation engine" for consumer/ecommerce. Three agents: Research (finds friction from shopper behaviour and ad context), Dev (designs and codes on-brand experiments), Compounding Intelligence (stores what each test taught). Human approves every change. Not fully real-time-per-visitor on the home page; Speedrun blurb says real-time generative web experiences per user or agent.

**Mechanics.**
- Use cases: landing pages matched to ad intent, funnel friction, A/B tests, audience-specific experiences, product recs, product page fixes, cart offers/bundles. [D]
- Sample result card: 95% confidence, +18% conversion (3.56% to 4.20%), segment "Hesitant". Claims 1,200+ A/B tests, 2.8M conversions, $124M revenue measured; customers Foot Locker (+18% CR), DailySale (+$2.1M/90d). Unverified. [D]
- Tel Aviv; founders Elad Nissenberg, Ben Segal; seed June 2026 incl. a16z, 91 Ventures; $500-600K ARR reported. [R: startupnationcentral, pitchbook, speedrun page]
- No pricing, integrations, MCP/API on page. Install method (JS snippet layer vs. storefront app) not stated [I: likely a site script, since it "sits on an existing site"]. [R]

**Checklist.**
- A1 P · A2 P ("on-brand") · A4 P (segments) · A6 Y (learns from past tests)
- B5 P · B6 ? · C1 P · C8 Y (variants) · D5 **Y** (landing/product/cart experiences)
- E5 **Y** (A/B with significance, compounding learnings) · E2 ? 
- F1 Y (conversion and revenue per test) · F2 P (own test attribution) · F6 P (revenue impact)
- I1 Y (every change approved) · J2 Y · J3 ? · J4 ? · J6 N
- K1 ? (demo) · K2 DTC/ecommerce · K3 above · K4 seed 2026 [R]

**Evidence.** https://variantnow.com · https://speedrun.a16z.com/companies/variantnow · https://f4.fund/startups/variantnow

---

## 4. Cluster (SR007) - GTM MCP and CLI for agents

**Summary [D].** "Layer between frontier models and your pipeline": one performance-engineered MCP and CLI over 50+ data providers, signals, and outreach, driven from Claude, Codex, Cursor, OpenClaw. Hundreds of parallel agents with per-lead context isolation. About 5 minutes to onboard; free trial; no pricing.

**Mechanics.**
- Providers named: HubSpot, LinkedIn, Apollo, Crunchbase, Greenhouse, X, Attio, Salesforce, Clearbit, Reddit, BuiltWith (+~45 more). [D]
- Signals: social engagement, funding, hiring, tool switches across 50+ sources. Agentic prospecting: pull, enrich, score, push to CRM, with guardrails and dedupe. [D]
- Outreach: email and LinkedIn; sequences "suggested from proven patterns", improving on user data. Gifting (hand-delivered cupcakes with note) launched by agents. [D]
- Publishes a "GTM MCP Bench" and comparison pages vs HeyReach, Apollo, Clay, Lemlist; benchmark numbers on page are placeholders. [D]

**Checklist.**
- A1 P · A4 P · A5 ? · B6 Y (HubSpot, Salesforce, Attio…) · B3 P (LinkedIn, X, Reddit as signal sources)
- C1 Y (email/DM drafts) · G3 N · G4 P · H3 P (email sequences) · H5 **Y** · H6 P (gifting, not mail)
- E5 P (sequence learning) · F4 ? · I1 P (guardrails) · J1 N (BYO client) · J3 ? · J4 **Y** (the product) · J6 N
- K1 ? · K2 B2B sales/GTM teams, AI-native startups · K3 testimonials (11% LinkedIn reply rate) · K4 Speedrun SR007, $260K ARR/11 weeks [from speedrun list]; no funding found

**Evidence.** https://getcluster.ai

---

## 5. Hotbox (SR006) - social-signal lead capture in Instagram DMs

**Summary [D].** For product drops (jerseys, cards, tickets, collectibles). Watches Instagram comments, replies, stories, DMs; scores intent; converses in DMs; collects email/phone/opt-in inside the chat; builds fan profiles (sizes, teams); syncs to CRM (Salesforce shown); shares purchase links.

**Mechanics.**
- Trained on business info and tone; approval-before-reply mode; pause agent; escalate refunds, damaged orders, press to humans. [D]
- Instagram only named. No pricing ("Book a demo"). Case: indē wild 40.3% link-click conversion, 49% CTR (self-reported). Tracking depends on customer's setup. [D]
- [I] Implemented through the Instagram Messaging API (Meta partner-level access), same surface as Zernio's comment-to-DM.

**Checklist.**
- A2 P (tone training) · B4 P (Instagram) · B6 Y (CRM sync) · G3 **Y** (comments + DMs with AI replies) · H5 P (enriches buyers; "Clay for social commerce") · H4 ?
- I1 Y (approval, pause, escalate) · F2 P (intent score; attribution via tracking) · J2 Y · J3/J4 ?/? · J6 N
- K2 drops/fandom commerce · K3 $450K ARR (speedrun list) · K4 Speedrun SR006

**Evidence.** https://hotbox.app

---

## 6. Limy AI (SR005) - AEO/GEO visibility plus bot analytics and attribution

**Summary [D].** "Infrastructure to own the market in AI search": links how AI systems recommend a brand, what AI agents hit on the site, and the resulting revenue. Modules: Visibility, a "Limy layer" (site changes), Attribution, Analytics, AI bot traffic, Limy ads, Competitive intelligence.

**Tracking methods (documented in docs.getlimy.ai).**
- **Server-side bot detection:** a lightweight pixel (GTM Custom HTML or GTM template, WordPress plugin "Limy Agent Analytics") plus **CDN/log integrations**: Vercel log drain, CloudFront real-time logs, Cloudflare Worker and Logpush, Akamai, Fastly, Netlify, Google Cloud CDN, Nginx, custom log shipping. Catalogue of "bots we are tracking" and "search engines we support". [D]
- **Referral attribution:** referrer URL, first/last-touch, UTM, clicks, scroll depth, time on page, form submits. [D] AI-engine referral classification is not shown on the page I read [?].
- **Prompt-based visibility:** REST API resources are Accounts, Competitors, Prompts, Raw Responses, Topics, Recommendations, Analytics, Traffic. So they run tracked prompts against AI platforms, store the **raw responses**, and derive citations/sources/competitor share. [D from API resource names; engines list and prompt cadence not seen]
- **MCP:** read-only OAuth 2.0 Streamable HTTP server with dynamic client registration; questions like visibility vs competitors, tracked topics/prompts, most-cited sources, 30-day trend by AI platform. [D]
- Funding "$10M Jan 2026" is unverified (from speedrun file). Claims: Owl Labs +143% checkouts/30d, Cloudzone 5x AI visitors. [D, unverified]

**Checklist.**
- A5 Y (competitive intelligence) · F1 Y · F2 **Y** (AI-visit to checkout attribution) · B5 Y (pixel, CDN logs) · H2 **Y** · H1 P (the layer makes site changes; blog writing not shown)
- D5 P ("AI storefronts"/layer for agents) · J3 **Y** REST + key · J4 **Y** (read-only) · J2 Y · K1 ? · K2 brands and ecommerce, Fortune 500 claim
- F5/F4 ? · I1 ? · J6 N

**Evidence.** https://limy.ai · https://docs.getlimy.ai/llms.txt · https://docs.getlimy.ai/mcp/limy-mcp-server.md · https://docs.getlimy.ai/limy-pixel/tracking/what-are-we-tracking.md

---

## 7. Gooseworks (YC W23) - "Goose" proactive ecommerce growth agent plus skills library

**Summary [D].** Two surfaces. (1) **Goose**: proactive agent for ecommerce that reads Meta Ads, Shopify, Klaviyo, Google (also TikTok, Pinterest, Triple Whale listed) daily and produces morning "signals": what changed, why it matters, dollar estimate. (2) A **Skills library**: 181 skills (6 front-door, 12 marketing rules/checks incl. ad-policy and claims checks and "save to brand", 26 ads/research incl. Meta ads, competitor ad intelligence, social listening, 63 video) installed into Claude, ChatGPT, Codex or Cursor via a one-line install link.

**Mechanics.**
- Signal types: cost per sale, ads on sold-out products, broken purchase tracking, stopped emails, budget-limited winning ads, ad-to-page price mismatch, repeat-order decline, slow mobile pages. [D]
- Context: KPIs and brand identity (Starter), copy rules (Growth), custom context plus compliance and language rules (Business). Page does not use "context layer" wording. [D]
- Tiers by customer revenue (<$1M, $1-10M, Business), custom-priced, "no cut of your sales". Does Goose act, or only flag? FAQ blank; [I] mostly detect-and-recommend, fixes via skills.
- Braxley Bands case: 16 leaks, ~$15.4K/mo at stake, self-estimated. [D]

**Checklist.**
- A1 Y · A2 Y (brand identity, "save to brand") · A3 P (Shopify) · A5 Y (competitor ad intelligence skill) · A6 Y (reads history)
- B1 Y · B2 Y · B3 P (TikTok, Pinterest) · B5 P (tracking checks) · B6 Y (Shopify, Klaviyo)
- C1 Y · C3/C5/C6/C7 Y (video skills) · C10 **Y** (ad policy and claims checks)
- E1 Y (daily) · E4 ? · E7 **Y** (broken tracking, sold-out ads) · F4 Y (morning signals) · F5 Y · F6 P (dollar-value estimates)
- H3 P (Klaviyo signals) · I1 ? · J1 P (via Claude/ChatGPT) · J4 P (page says ask in Claude/ChatGPT/Codex/Cursor; MCP not stated) · J6 N
- K1 custom tiers · K2 ecommerce · K4 YC W23 (per YC list)

**Evidence.** https://gooseworks.ai · https://gooseworks.ai/skills · install link on that page: https://gooseworks.ai/creative-agent/install.md

---

## 8. Ad Army (YC S22) - studio for AI ad creative

**Summary [D].** Image and video ad studio: create images, animate product photos to vertical video, variations; Studio assembles scenes, audio, on-screen text. Models named: Veo, Kling, Seedance, Gemini, Flux, Ideogram, Recraft, ElevenLabs. Reusable product/character/place references. Review and export; **no publishing to ad platforms shown**. MCP supported (assistant can make product variations, captioned recuts, narrated videos); no API mentioned.

**Pricing [D, catalog dated Sep 17, 2026].** Free 250 starter credits; Basic $9/mo 1,500; Pro $17.40 2,900; Ultimate $29.40 4,900; Creator $149.40 25,000; Team $49.17/seat 2,500/seat (min 2); Scale $82.50/seat 5,000/seat. Image 23 credits; 6s 720p silent clip 54. Annual up to 40% off.

**Checklist.** A2 P (references) · C2 Y · C3 Y · C4 P · C5 Y · C6 ? · C7 Y (Studio) · C8 Y · C9 ? · D1 N · J1 P · J2 Y · J3 N · J4 **Y** · K1 credits (above) · K2 creators/SMB · K4 YC S22.

**Evidence.** https://ad.army

---

## 9. Polished (YC W24)

Thin. polished.ad returned 404 (site moved or down). YC directory: "Generate ads. Iterate till perfect"; third-party summary says finished video or static ads refined with plain-English prompts. [R, weak] Founders unverified. All checklist codes: C1/C2/C3/C7 P [R], rest **?**. Possibly dead or rebranded; **[I]** do not rely on it.

**Evidence.** https://www.ycombinator.com/companies/polished

---

## 10. Knowlify (YC S25) - AI-native Meta ads agency

**Summary [D].** "100 Meta video ads a month": research, scripts, production, editing, weekly updates from results; formats talking head, UGC, Pixar-style, commercial. Can run the ad account end to end. Human writes every script and checks every ad; client approves angles, hooks, style. From $5,000/mo, media spend paid to Meta directly; 30-day 100% refund, keep ads, no annual contract.

**Checklist.** A4 P · A5 P (research) · C1 Y · C3 Y · C4 Y (UGC/talking head) · C8 Y (100/month) · D1 Y (Facebook, Instagram) · D2 P (managed by team) · E4 Y (weekly refresh) · I1 Y (human review) · J1/J3/J4 N/? · J6 N · K1 $5k+/mo flat (service) · K2 DTC/brands with budget · K4 YC S25.

**Evidence.** https://www.knowlify.com

---

## 11. Predis.ai

**Summary [D].** Ad and social generator from a product link, prompt, or image. Static, video, UGC ads with copy and CTA; brand kits; sizing for Facebook, Instagram, TikTok, YouTube, LinkedIn, Pinterest; bulk generation, A/B testing support, AI scoring, suggested angles; 19+ languages; AI avatars with voiceover; analytics, **competitor ad intelligence**, budget guidance; scheduling, auto-posting, approval workflows; **API and an MCP for Claude and ChatGPT**. Pricing (annual billing): Core $19/mo 1 brand 1,300 credits; Rise $40 up to 4 brands 3,200; Enterprise+ $212 unlimited brands 10,000. 3-day trial.

**Checklist.** A1 Y (from link) · A2 Y · A5 Y · C1 Y · C2 Y · C3 Y · C4 Y · C5 Y · C8 Y · C10 P (brand kit) · D1 P (creative sized; ad publishing not detailed) · E5 P · F1 Y · G1 Y (auto-post; networks list not on page I read) · G2 P · I1 Y · I4 P (multi-brand tiers) · J3 Y · J4 Y · K1 above · K2 SMB, agencies.

**Evidence.** https://predis.ai

---

## 12. Blaze.ai

**Summary [D].** Marketing for "teams of one": builds brand-aware content, plans campaigns, publishes across channels, SEO and AEO content, Google and Meta ad creation and management, mandatory approval before publish, performance reporting. From $79/mo, free trial. Case results are self-reported (13h/week saved, +153% organic visits). Per YC list the older Blaze W22 pivoted to finance; this is a different "Blaze.ai" brand [I: verify entity, not assumed the same company].

**Checklist.** A1 P · A2 Y · C1 Y · C2 ? · G1 Y · G2 Y · H1 **Y** · H2 **Y** (AEO content) · D1 Y: Google, Meta ads · F1 Y · I1 **Y** (approval before publish) · J2 Y · J3/J4 ? · K1 from $79/mo · K2 SMB owners.

**Evidence.** https://www.blaze.ai

---

## 13. Zernio (as product) - unified social, ads, inbox, messaging API

Updates the earlier note: docs now show 42 platforms, ads on 9 networks, and messaging channels beyond social. [D, docs.zernio.com]

**Publishing.** One `POST /v1/posts` to Instagram (feed, stories, reels, carousels), Facebook, TikTok, YouTube (video, Shorts), X (threads), LinkedIn, Pinterest, Threads, Bluesky, Google Business Profile, Snapchat (closed beta), Reddit (temporarily unavailable, Reddit blocked third-party API; Reddit Ads still works), WhatsApp, Telegram, Discord, Slack. Validation, queue, account health tools exist. [D]

**Inbox.** One API for DMs, comments, reviews, plus Gmail/Outlook/IMAP mail. DMs: X, Instagram, Facebook, TikTok (Business accounts, reply-only, not EEA/UK/CH), Reddit, Bluesky, WhatsApp, iMessage, Telegram, Slack, LINE, WeChat, SMS. Comments: X, Instagram, Facebook, LinkedIn, TikTok, YouTube, Reddit, Bluesky, Threads (hide on X/Facebook/TikTok/Threads). Reviews: Facebook, Google Business Profile. No inbox for Pinterest, Snapchat. LinkedIn organization accounts only. TikTok/Threads comments by webhook; LinkedIn/YouTube polled. Webhooks: `comment.received`, `message.received/sent`, delivery/read/failed, `reaction.received`. [D]

**Automations.** Comment-to-DM (private reply on IG/FB), plus a **workflow graph engine**: triggers (inbound message, referral/click-to-message ad, story mention, comment, reaction, lead_received from Meta lead ads, API call), 17 node types incl. condition, delay, wait_for_reply, a_b_split, tag, enroll_sequence, webhook, `hubspot_upsert_contact`, an `ai` node using the customer's own LLM key, human handoff, WhatsApp call. Versioned graphs, test runs, cooldowns. [D]

**Ads.** `/v1/ads` across Meta, Instagram, Google, TikTok, LinkedIn, Pinterest, X, OpenAI (ChatGPT Ads), Reddit, Microsoft. Reads: metrics default 90 days (up to 730 for Meta backfill), platform-discovered ads imported on connect, creative/targeting/status/review/rejection reason/budget/bid fields, finding an ad from a comment and reading its comments. Writes: campaigns, boost post, click-to-WhatsApp, with documented error codes (payment required, policy not accepted, verified advertiser required, budget too low). Audience management not seen. Goals differ per platform (Google limited to engagement/traffic/awareness). [D]

**Multi-tenant.** Profile per customer with `externalId`; profiles free, accounts metered; white-label connect (`/v1/connect/{platform}`, welcome screen with your brand; platform consent screen still names Zernio's app); scoped API keys (per profile, read-only, expiring, disabled resource groups); per-profile usage; per-team rate limit. No BYO OAuth app documented. [D]

**MCP.** Hosted `https://mcp.zernio.com/mcp`, OAuth 2.1 or Bearer key, 20 core tools plus one tool per OpenAPI endpoint, about 50 visible and the rest behind `search_tools`/`call_tool` (a good pattern for tool bloat). Also phone numbers, calls, SMS, CLI, SDKs. [D]

**Pricing.** First 2 accounts free; $6/account (1-10), $3 (11-100), $1 (101+); ads per active ad, first 500 free (from earlier recon).

**Checklist.** B1 Y (partner-brokered) · B2 Y · B3 Y: TikTok, LinkedIn, Pinterest, X, Reddit, Microsoft, OpenAI · B4 **Y** (see list) · B6 P (HubSpot node) · B7 P (typed error codes) · D1 Y · D6 Y (lead_received) · F1 Y · F3 ? · G1 Y · G2 P (queue) · G3 **Y** (AI via workflows/MCP, own LLM key) · G5 N · H4 Y (SMS/WhatsApp) · H8 Y (GBP posts, reviews) · I3 Y (scoped keys) · I4 **Y** · J3 Y · J4 **Y** · J6 N.

**Evidence.** https://zernio.com · https://docs.zernio.com · https://docs.zernio.com/platforms/compare · https://docs.zernio.com/mcp · https://docs.zernio.com/multi-tenant · https://docs.zernio.com/products/automations/workflows · https://docs.zernio.com/ad-campaigns/list-ads

---

## 14. Ayrshare - social API (organic only)

**Summary [D].** Social media API: Facebook, X, Bluesky, Instagram, LinkedIn, Reddit, Telegram, TikTok, Google Business Profile, Threads, Pinterest, Snapchat, YouTube; WhatsApp in beta. One call to many networks, media by URL, scheduling, `/validate` pre-check (banned hashtags, limits), unified analytics (per post/account), comment read/reply/moderate from one endpoint, DMs (Instagram, Facebook, X, WhatsApp), history pull (~200-500 posts/profile), webhooks (posts, comments, mentions, DMs) with replay, **native MCP with 27 tools**, SDKs/CLI, multi-tenant profile keys and white-label "Ayrshare Connect". **No ads documented.**

**Pricing [D].** Premium $149/mo 1 profile (up to 14 accounts); Launch $299/mo up to 10 profiles; Business $599/mo 30 profiles (tiers to 300, $8.99/$3.49/$2.49 per extra profile); Enterprise custom. Annual -17%. Max Pack (AI add-on) extra. Claims 10,000+ teams, 30M API calls/day, 99.99% uptime (unverified).

**Checklist.** B4 Y (list above) · C10 P (`/validate`) · G1 Y · G2 P · G3 Y (comments, DMs) · F1 Y · H8 Y · I4 Y · J3 Y · J4 **Y** · B1-B3 N/? (no ads) · J6 N · K1 above · K2 SaaS builders, agencies.

**Evidence.** https://www.ayrshare.com · https://www.ayrshare.com/pricing/

---

## Combined matrix

Legend: Y/P/N/?. Columns: CL Clouted, DS doublespeed, VA Variant, CU Cluster, HB Hotbox, LI Limy, GW Gooseworks, AA Ad Army, PO Polished, KN Knowlify, PR Predis, BL Blaze, ZE Zernio, AY Ayrshare. Only codes where something is known are shown; unlisted codes are ? for all or N.

| Code | CL | DS | VA | CU | HB | LI | GW | AA | PO | KN | PR | BL | ZE | AY |
|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|
| A1 URL learn | ? | ? | P | P | ? | ? | Y | ? | ? | ? | Y | P | ? | N |
| A2 Brand kit | ? | ? | P | ? | P | ? | Y | P | ? | ? | Y | Y | N | N |
| A5 Competitor research | ? | ? | ? | ? | ? | Y | Y | ? | ? | P | Y | ? | N | N |
| A6 Import history | ? | ? | Y | ? | ? | ? | Y | ? | ? | ? | ? | ? | Y | Y |
| B1 Meta ads | ? | N | ? | N | N | ? | Y | N | ? | Y | ? | Y | Y | N |
| B2 Google ads | ? | N | ? | N | N | ? | Y | N | ? | ? | ? | Y | Y | N |
| B4 Organic accounts | ? | P | N | P | P | N | N | N | ? | N | Y | Y | Y | Y |
| B5 Site/pixel | ? | N | P | ? | ? | Y | P | N | ? | ? | ? | ? | N | N |
| B6 CRM/ecom | ? | N | ? | Y | Y | ? | Y | N | ? | ? | ? | ? | P | N |
| C1 Copy | ? | Y | P | Y | ? | ? | Y | ? | ? | Y | Y | Y | N | N |
| C3 AI video | N | Y | N | N | N | N | Y | Y | P | Y | Y | ? | N | N |
| C4 Avatars/UGC | N | P | N | N | N | N | ? | P | ? | Y | Y | ? | N | N |
| C8 Variants | Y | Y | Y | N | N | N | ? | Y | ? | Y | Y | ? | N | N |
| C10 Policy pre-check | ? | ? | ? | ? | ? | ? | Y | ? | ? | ? | P | ? | P | P |
| D1 Ads channels | P | N | N | N | N | N | Y | N | ? | Y | P | Y | Y | N |
| D5 Landing pages | N | N | Y | N | N | P | P | N | ? | N | N | ? | N | N |
| E1 Monitoring | ? | ? | ? | ? | ? | ? | Y | N | ? | Y | ? | ? | N | N |
| E5 A/B testing | P | P | Y | P | N | N | ? | N | ? | ? | P | ? | P | N |
| E7 Anomaly guard | ? | ? | ? | ? | ? | ? | Y | N | ? | ? | ? | ? | P | N |
| F1 Dashboard | ? | ? | Y | ? | P | Y | Y | N | ? | ? | Y | Y | Y | Y |
| F2 Attribution | ? | ? | P | ? | P | Y | ? | N | ? | ? | ? | ? | N | N |
| F4 Scheduled reports | ? | ? | ? | ? | ? | ? | Y | N | ? | Y | ? | Y | N | N |
| G1 Posting/sched | Y | Y | N | N | N | N | N | N | N | N | Y | Y | Y | Y |
| G2 Autopilot posting | P | Y | N | N | N | N | N | N | N | N | P | Y | P | P |
| G3 Inbox + AI replies | ? | P | N | N | Y | N | N | N | N | N | ? | ? | Y | Y |
| G4 Creator/UGC sourcing | Y | N | N | P | N | N | N | N | N | N | N | N | N | N |
| G5 AI personas | N | **Y** | N | N | N | N | N | N | N | N | N | N | N | N |
| H1 SEO/blog | N | N | N | N | N | P | ? | N | N | N | N | Y | N | N |
| H2 AEO/GEO | N | N | N | N | N | **Y** | P | N | N | N | N | Y | N | N |
| H3 Email | N | N | N | P | N | N | P | N | N | N | N | ? | Y (mail inbox) | N |
| H4 SMS/WhatsApp | N | N | N | N | ? | N | N | N | N | N | N | N | Y | P |
| H5 Cold outreach | N | N | N | **Y** | P | N | P | N | N | N | N | N | N | N |
| H8 GBP/reviews | N | N | N | N | N | N | N | N | N | N | N | ? | Y | Y |
| I1 Approvals | P | Y | Y | P | Y | ? | ? | P | ? | Y | Y | Y | N | N |
| I4 Multi-client | ? | ? | ? | ? | ? | ? | ? | ? | ? | ? | P | ? | Y | Y |
| J3 API | N | ? | ? | ? | ? | Y | ? | N | ? | N | Y | ? | Y | Y |
| J4 MCP | N | P | ? | **Y** | ? | Y (read-only) | P | Y | ? | N | Y | ? | Y | Y |
| J6 Self-host/OSS | N | N | N | N | N | N | N | N | N | N | N | N | N | N |

Note on `?` vs `N`: cells for B1/B2 under products with no ads feature are N by absence from the home pages, not an explicit "we don't"; weigh accordingly.

---

## Ideas OM should steal

1. **Tool-bloat pattern for MCP (Zernio).** Show about 50 core tools, hide the rest behind `search_tools` + `call_tool`; generate per-endpoint tools from OpenAPI. Fits OM's "assistant does everything" goal without flooding context.
2. **Workflow graph engine for inbox (Zernio).** Triggers (comment, story mention, referral, lead_received) to nodes (condition, delay, wait_for_reply, a_b_split, ai, handoff, hubspot_upsert), versioned drafts, test runs, cooldowns. Build as an agent plugin; the `ai` node uses the user's own LLM key (matches OM no-lock-in).
3. **Comment-to-private-reply and intent scoring (Hotbox + Zernio).** Capture email/size/interest inside the DM, attach to a fan profile, escalate refunds/press to a human. Cheap win with approval mode.
4. **Daily "signals" with a dollar estimate (Gooseworks).** What changed, why it matters, estimated value; categories like ads on sold-out products, ad-to-page price mismatch, broken tracking. These are the autopilot findings OM already plans; frame them as morning cards.
5. **Policy and claims check skills (Gooseworks).** Ad-policy check, claims check, "save to brand" as small installable skills with a brand file; matches the skills/plugins preference.
6. **AEO measurement stack (Limy).** Two independent signals: (a) tracked prompts run against AI engines with **raw responses stored** and citations extracted; (b) server-side AI-bot and AI-referrer detection via CDN/log drains or a pixel, attributed to checkouts. Self-hosters could ship the log-parse variant with no third party. Expose read-only MCP.
7. **Human-in-the-loop experiment loop (Variant).** Research agent, dev agent, stored learnings, approval before launch, significance and revenue shown per test. OM landing pages should keep a "what we learned" memory.
8. **Setup error taxonomy as typed codes (Zernio ads).** `ad_account_payment_required`, `policy_not_accepted`, `verified_advertiser_required`, `budget_too_low` map straight to OM "needs you" cards.
9. **Scoped API keys and per-profile usage (Zernio multi-tenant).** Keys by profile, read-only, expiring, disabled resource groups; `externalId` mapping for agency clients.
10. **Credit-priced creative catalog (Ad Army, Predis).** Publish credit cost per action (image 23, 6s clip 54) so users see cost before the agent spends; OM approval cards can show the same numbers.
11. **Winner cloning into variants with a feedback loop (doublespeed, Clouted).** Copy the mechanic (variants of the best post), not the account farm.

## Do not copy / risk notes

- **Synthetic persona farms (doublespeed).** Real-phone farms and undisclosed promotion invite platform bans, FTC-style disclosure problems, and press risk [R]. OM should post only to accounts the user owns and add a disclosure/"AI-generated" setting for any synthetic spokesperson; keep this out of core per the no-hardcoded-vendor rule.
- **Creator networks (Clouted)** are an operations business, not software; OM can offer a brief/seeding plugin at most.
- **Zernio dependence.** Platform tables show real limits (TikTok DMs reply-only and Business-only, LinkedIn org accounts only, Snapchat beta, Reddit blocked, Instagram comment likes restricted). Any OM connection plugin must surface these as capability flags, not promises.
- **Unverified numbers** throughout (ARR, lifts, case studies) are self-reported; use only as directional.
