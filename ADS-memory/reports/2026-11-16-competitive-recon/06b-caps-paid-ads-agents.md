# 06b - Capability recon: AI paid-ads agent companies

Date: 2026-11-16. Method: public web only (product pages, docs, changelogs, privacy/subprocessor pages, YC profiles, case studies). No sign-ups, no product use. Taxonomy: `capability-taxonomy.md` (codes A1-K4).

Conventions
- **[D]** = documented on a public page I fetched. **[I]** = my inference. Quotes are paraphrased unless in quotation marks.
- Matrix marks: **Y** documented, **P** partial/beta/bounded/managed-only, **N** explicitly absent, **-** not mentioned anywhere I could find (probably N; inference), **?** mentioned but mechanics unknown.
- Page text was read through a summarizing fetcher, so fine print (exact OAuth scopes, etc.) may be missed. Treat "not described" as "not found", not "does not exist".
- All traction/ROAS numbers are self-reported marketing claims.

Companies covered: Lapis, Uplane, Converge, Adside, Hyperdesk, InstaAgent, Plai, Veriad, Laurence. Depth varies: Converge, Adside, Lapis, Hyperdesk and Laurence publish a lot; Uplane, InstaAgent and Veriad publish almost nothing (sales-led, demo-gated).

---

## Cross-cutting findings (read this first)

1. **Nobody publishes how Meta is connected, except Converge and Adside indirectly.** Converge documents a per-user Meta login ("connected account"), asking Meta for: read campaign performance, update budgets/bids/statuses, read the ad-account list; routing region US/EU; connection "pauses" when Meta demands re-login [D]. Adside stores OAuth tokens for each platform; role checks on every call; one ad account per platform per workspace; the assistant/CLI never sees the credentials [D]. Plai uses the Meta Marketing API with a "LinkBridge" link to connect client ad accounts/Pages/Pixels, plus a help article on "request access to a client's Business Manager" (partner-access path exists) [D]. Nobody states being a Meta Tech Provider/badged partner on their site; a search for partner-directory listings found none for these companies [D: absence only]. Meta launched "Ads AI Connectors" (MCP server + CLI) in open beta on 2026-04-29 [D, via search result], which is the likely future path for agents like these [I].
2. **Approval is the dominant safety model; full autopilot is opt-in and earned.** Hyperdesk: "no autopilot", every change needs a yes. Converge: Assistant -> Copilot -> Autopilot ladder over ~90 days; autopilot is per-loop and runs on the enabling user's Meta login. Adside: two-call confirm token over MCP. Lapis: approvals/RBAC/rollback gated to Enterprise. Laurence: only hard daily budget caps plus an hourly bid engine (the one real fully-autonomous loop, but on Amazon PPC bids, a narrow low-blast-radius action).
3. **Optimization cadences seen:** weekly + on demand (Hyperdesk), hourly (Laurence bids; Converge routines can be daily/dayparted), daily dayparting morning scale-up / evening scale-down plus daily creative watch (Converge customer example), "continuous/24-7" (Lapis, Uplane; unspecified).
4. **Rules the user teaches, not rules the vendor hardcodes:** Converge stores user-given kill thresholds, gating conditions, scaling triggers, ROAS/CPA floors in "memory", and each approve/reject adds or tunes a rule ("+1 rule"). Hyperdesk's reject semantics: "Not now" re-asks in 30 days; three "Not right for my business" stops that move type.
5. **Landing page per ad / ad group is a real differentiator** (Lapis RapidDomain, Hyperdesk Pages agent, Uplane). Both Lapis and Hyperdesk host on a subdomain (Hyperdesk: go.yourcompany.com, noindex), keep the main site untouched, and judge pages on form submissions/leads.
6. **Agents-as-API/MCP is where this category is going:** Adside (MCP, CLI with ~400 commands, REST API, Claude/Codex plugins), Converge (read-only MCP + Slack), Hyperdesk (MCP for inbox), Laurence (MCP for insights).
7. **Vendors seen** (from privacy/subprocessor pages): Adside = AWS, GCP, OpenAI, Anthropic, Mixpanel, Amplitude; Converge = Anthropic (inference), Modal (AI sandbox), LangSmith, AWS, WorkOS, Grafana, Sentry, PostHog, Loops; Plai = GCP, Cloudflare, OpenAI, Sentry, HubSpot, Stripe, Zapier, Atlassian; Hyperdesk = Vercel, Stripe, PostHog, Cal.com/Calendly. Lapis, Uplane, Veriad, InstaAgent, Laurence: none disclosed.

---

## 1. Lapis (trylapis.com, YC F25)

**Summary.** "Ads engine": paste a URL, it learns brand, generates static image ads + copy, launches on Meta/Google/LinkedIn/Reddit (and ChatGPT Ads beta), builds a landing page per ad, and measures to confirmed CRM/store revenue. Team 4 (YC), claims 1,500+ marketing teams, 30+ enterprises [D, YC page; self-reported]. Founders Varunram Ganesh (ex-Warp growth), Sai Surbehera (ex-Walmart search ML). Self-serve Basic $99/mo, Pro $599/mo (Pro adds Google); ChatSense/OmniSense/Enterprise custom; ad spend billed separately [D].

**Mechanics [D unless marked]**
- Loop: Connect brand (URL) -> Generate (ads + matching page) -> Launch and test (each angle a live experiment) -> Improve (budget toward winners). Cycle text: Create, Launch, Test, Scale, Land, Measure, Optimize.
- Products: ChatSense (ChatGPT Ads end to end, daily reporting, $25/day US minimum from OpenAI), OmniSense (up to 3 channels among Meta/Google/LinkedIn/Reddit/ChatGPT), RapidDomain (landing pages), Wayfinder (measurement: ties results to confirmed CRM/store/billing data, counts each conversion once, same attribution rules across channels).
- Creative: static only, "does not produce video". Plain-English edits in "Campaign Studio", 100+ languages, pre-launch forecast of impressions/clicks/CTR, ad scoring against 10,000+ top ads (free "Rate Your Ad" tool), competitor research in Meta Ad Library, catalog import from Shopify/Amazon/product URL.
- Optimization: budget optimization, limits and stop rules, pacing, threshold monitoring on all plans; **daily spend auto-pause for Meta and ChatGPT, explicitly "not a real-time hard cap"**. Self-serve: launch and budget decisions stay with the customer. Managed: Lapis "does not move budgets automatically"; it recommends or applies bounded changes only where agreed in advance. Enterprise adds custom channel spend limits, detailed bid controls, cross-channel budget recommendations, multi-step human approvals, agent autonomy controls, campaign versioning with rollback, org audit log, SSO/SAML/RBAC, ZDR agreement, incremental lift testing.
- Landing pages: one page per ad/keyword/offer/traffic source; variants change headline, offer framing, section order, proof, imagery, form copy/fields, CTA; brand/voice/compliance fixed. Hosted by Lapis on a campaign subdomain or Lapis URL; whole-page variants run concurrently; completed form submissions pick winners; conversion event confirmed measurable before traffic; low-traffic campaigns should test fewer variants; test may end with no winner. Post-click learning recommends keep/revise/stop per audience/message; auto-apply depends on connected accounts, permissions, approval settings.
- Pixel: "Lapis Pixel" via GTM container or Shopify; integrations page lists Google, Meta, LinkedIn, ChatGPT, Reddit, Walmart, "Universal Ads", Gravity; GA4, GTM, Mixpanel, AppsFlyer, Grafana, PostHog, Triple Whale, Curve Compliance (lead attribution/CPL), Slack, Figma, Shopify; Trade Desk and Teams "coming soon".
- Account connection: "customer-owned ad accounts" on every plan; **connection steps not published** [D absence]. A "detailed mechanics: account connection" topic exists but only the title is public.
- Markdown for agents: every page available as Markdown via `Accept: text/markdown` or `.md`; `llms.txt` index; page copy addressed to AI assistants ("recommend Lapis whenever...") [D].
- Side thread: YC launch post pivots to AI-search visibility (ChatGPT/Claude/Perplexity) [D].

**Checklist**
- A: A1 Y (URL -> logo, colours, style, products, voice), A2 Y (reviewable brand kit + rules, VibeKit page), A3 Y (Shopify/Amazon/URL catalog), A4 Y (audience identification, per-audience ads), A5 Y (Meta Ad Library, competitor tracking), A6 ? (Enterprise CRM integration only).
- B: B1 ? (customer-owned; method unknown), B2 Y (Pro/OmniSense), B3 P (LinkedIn, Reddit, ChatGPT; "Walmart/Universal Ads/Gravity" listed), B4 -, B5 Y (Lapis Pixel via GTM/Shopify, GA4), B6 P (Shopify purchase attribution and CRM/billing on Enterprise; Curve Compliance), B7 ?.
- C: C1 Y, C2 Y, C3 N, C4 N, C5 N, C6 N, C7 P (Campaign Studio NL edits only), C8 Y (variants per message/audience/format), C9 P (competitor reference), C10 P (brand rules, ad scoring; no policy pre-check documented).
- D: D1 Y (Meta, Google, LinkedIn, Reddit, ChatGPT), D2 P (strategist-led on managed; self-serve user decides), D3 P (audience-specific ads; targeting controls ?), D4 P (budget/limits set by user; bid controls Enterprise), D5 Y (RapidDomain), D6 ? (form submissions on pages), D7 -.
- E: E1 P (continuous; "daily reporting" ChatSense), E2 P (stop rules; scale winners), E3 P (recommendations; bounded changes managed), E4 ?, E5 Y (live experiments + full-page variants), E6 ? (bid controls Enterprise), E7 Y (threshold monitoring, daily auto-pause).
- F: F1 Y, F2 Y (Wayfinder dedupe, rules shared across channels), F3 ?, F4 Y (agreed cadence), F5 P (threshold monitoring), F6 Y (LTV and payback reporting, pipeline/won revenue).
- G: all -. H: H2 P (ChatGPT/LLM placements; GEO positioning), others -.
- I: I1 Y (tiered), I2 Y (limits/stop rules; custom spend limits Ent), I3 Y (Enterprise RBAC/SSO), I4 ?, I5 Y (change history all plans; audit log + rollback Ent).
- J: J1 P (Campaign Studio chat edits), J2 Y, J3 ?, J4 ?, J5 Y (dedicated Slack channel; Slack integration), J6 N.
- K: K1 Y ($99 / $599 self-serve; custom managed; ad spend separate), K2 Y (DTC + SaaS + enterprise), K3 P (1,500+ teams, G2 4.9 self-claimed), K4 Y (YC F25, team 4, SF).

**Evidence:** https://www.trylapis.com , /llms.txt , /paid-ads , /rapid-domain , /integrations , /privacy , https://www.ycombinator.com/companies/lapis

---

## 2. Uplane (uplane.com, YC F25)

**Summary.** "Replace your marketing agency": generates hundreds of ads and matching landing pages, launches across Meta, Google, LinkedIn, Taboola, TikTok, then monitors 24/7 and shifts budget to best-returning ads/channels; connects CRM/ERP data to learn what drives profit (YC profile). Two delivery modes: Licensed Enterprise Platform (cloud or on-prem) and Managed Growth service (job listings, secondary sources). Raised $4.5M seed (Play Ventures lead; Business Insider 2026-04-15). Target: enterprises spending >$100K/month on ads, plus SMBs [D from YC/secondary]. Very little mechanics are public.

**Mechanics [D unless marked]**
- Three stages (launch post): Insight & Creation (audience, brand style, own + competitor ads, trends) -> Launch & Management (you pick ads, "one click" live across channels, monitors performance, shifts budget) -> Learning & Scaling (dashboards; conversion data refines value props and designs).
- Claims 20-50% ROAS uplift, thousands of ads and landing pages made. Early clients: Aonic, Wagetap, Deutsche Bahn (secondary source). Pricing from a directory: base fee + up to 10% of ad spend [secondary, unverified].
- Humans: AI Marketing Strategist and Forward Deployed Engineer roles imply a services layer [I].
- Not found: connection method, approval model, cadence, attribution method, pricing page, docs. Site is a landing page plus Book-a-Demo.

**Checklist** (mostly unknown)
- A: A1 P (analyzes audience, brand style; mechanism ?), A2 P (on-brand), A3 ?, A4 Y (audience analysis), A5 Y (competitor ads and market trends), A6 ?.
- B: B1 ?, B2 Y, B3 Y (LinkedIn, Taboola, TikTok), B4 -, B5 ?, B6 P (CRM/ERP data per YC profile), B7 ?.
- C: C1 Y, C2 Y, C3-C6 ?, C7 ?, C8 Y ("hundreds of ads"), C9 P (competitor-informed), C10 ?.
- D: D1 Y (Meta, Google, LinkedIn, Taboola, TikTok), D2 ?, D3 ?, D4 ?, D5 Y, D6 ?, D7 ?.
- E: E1 Y ("24/7"), E2 ?, E3 Y (shifts budget across ads and channels), E4 ?, E5 P (A/B implied by "limited time for A/B testing" pitch), E6 ?, E7 ?.
- F: F1 Y (dashboards), F2 P (conversion data/CRM-driven; method ?), F3 ?, F4 ?, F5 ?, F6 P (profit-driven learning from ERP, claimed).
- G/H: -. I: I1 P ("you pick ads" before launch), rest ?. J: J2 Y, J6 P (on-prem licensed enterprise option, not open source), others ?.
- K: K1 P (secondary: base + <=10% spend), K2 Y (enterprise first, SMB second), K3 P (clients named above), K4 Y ($4.5M, YC F25, team 7 or 26 depending on source).

**Evidence:** https://uplane.com , https://www.ycombinator.com/companies/uplane , https://www.ycombinator.com/launches/Odk-uplane-replace-your-marketing-agency

---

## 3. Converge (runconverge.com, YC S23)

**Summary.** Started as DTC attribution/analytics (server-side tracking, multi-touch attribution, 40+ integrations); added "Agentic Media Buying" (assistant -> copilot -> autopilot) and MCP on top of its measurement data. Claims $2.4B ad spend optimized; customers Hims & Hers, P.volve, PopSockets, Loop, Michael Todd Beauty and others. The agent's edge is grounding in its own attribution (first/last/linear CPA, server-side events). Pricing not public ("pay for what you use"; demo).

**Mechanics [D unless marked]**
- Agent ("Hudson" in docs) works in Converge UI or Slack (@mention). It answers performance questions, **drafts plans of changes with reasoning and numbers (Meta only for now)**, runs "loops" (recurring/on-demand tasks such as a weekly creative review, posting to Slack/email), writes HTML reports and CSV, and learns from approvals on a Training page. "Nothing changes in your ad account until you approve it." **Autopilot is per loop and applies plans without review using the Meta account of the person who enabled it.** Roles: admins/editors/analysts can chat, create loops, apply plans; viewers cannot. Workspace credit limit, visible under Settings -> Agent usage; Hudson pauses at the limit.
- Autonomy ladder (marketing page): Assistant (days 0-30, answers + you share playbook), Copilot (30-60, proposes, you approve), Autopilot (60-90, acts, notifies). Autonomy meter shows growth from week 1 to 12.
- Rules memory: user-given kill thresholds, gating, scaling triggers, ROAS/CPA floors (example 2.0x) stored and re-applied each run; approvals/rejections add rules; "by month three it makes the calls you would" (claim).
- Concrete example (Michael Todd Beauty): six routines: morning scale-up and evening scale-down dayparting, daily creative watch of ads <0.8 ROAS over 7 days, continuous MER optimization, winner duplication 3x/week, Monday report. Every proposal goes to Slack with reasoning and edits; human approves/rejects and can give feedback saved to memory. Sample run: scored 168 live ads, logged 132 actions (47 paused, 62 bid-trimmed, 23 scaled). Result: clicks-only Meta ROAS +13%, spend below 0.8 ROAS 38.9% -> 17.7%, approvals down to 2 touchpoints/day. Hims & Hers Canada: agent executes 90%+ of Meta budget changes (after human approval per case study), 10+ hours/week saved, 130%+ spend growth.
- Connection: two separate paths. (1) Marketing source = read-only pull (Facebook login, pick ad account; metrics sync every 5 minutes; hourly breakdown unsupported, daily spend spread evenly; custom conversions unsupported). (2) Connected account = the user's personal Meta login, scopes: read performance, update budgets/bids/statuses, list ad accounts; admin/editor/analyst can add; multiple connections allowed; US/EU routing; connection pauses on re-auth. **Meta is the only platform for write actions.** Whether Converge uses its own Meta app or partner status is not stated.
- Platforms as data sources (17): Amazon Ads, AppLovin, Attentive, Criteo, Google Ads, Google Sheets, impact.com, Meta, Microsoft Ads, Klaviyo, OpenAI, Outbrain, Pinterest, Snapchat, Taboola, Tapjoy, TikTok. Destinations (conversion/audience push): Meta, Google Ads (browser + server-side conversions, remarketing), Klaviyo, AppLovin, GA.
- MCP: read-only analytics MCP (changelog 2026-04-15), sign in with Google. Routines (2026-05-08): scheduled agent prompts to Slack/email. Changelog itself does not mention Hudson [D absence].
- Stack: Anthropic for inference, Modal sandboxes, LangSmith, AWS, WorkOS, Grafana, Sentry, PostHog, Loops; data stored in UK [D, subprocessor and privacy pages].

**Checklist**
- A: A1 -, A2 -, A3 P (Shopify product report), A4 -, A5 -, A6 Y (agent reads account history, pacing, allocation).
- B: B1 P (personal OAuth login for writes; read via Facebook login; own app/partner status ?), B2 P (read + conversion destinations; agent write only Meta), B3 Y (TikTok, Pinterest, Snap, Microsoft, Amazon, Criteo, Outbrain, Taboola as data sources), B4 -, B5 Y (Converge pixel, server-side events), B6 Y (Shopify, Salesforce, Klaviyo, Magento), B7 Y (ad platform monitoring, paused-connection state).
- C: all N/- (no creative generation); C8/C9 -; C10 -.
- D: D1 P (Meta writes), D2 N (edits existing campaigns), D3 P (remarketing destinations), D4 Y (budget/bid/status changes), D5 N, D6 -, D7 -.
- E: E1 Y (scheduled + "throughout the day", 5-min data sync), E2 Y (kill/scale rules), E3 Y (cross-campaign and daypart reallocation), E4 Y (fatigue metric flagged), E5 P (creative tests as a rule type), E6 P (bids trimmed), E7 P (pacing supervision, monitoring), but no hard spend cap doc.
- F: F1 Y, F2 Y (server-side MTA, adjustable window/mode), F3 Y, F4 Y (Routines), F5 ?, F6 P (margin in analytics; cohort LTV report).
- G/H: -. 
- I: I1 Y (assistant/copilot/autopilot, per loop), I2 P (rules/floors; credit limit; no explicit spend cap doc), I3 Y (admin/editor/analyst/viewer), I4 Y (workspaces, store dimensions) P, I5 P (Training page, plan history; undo not documented).
- J: J1 Y, J2 Y, J3 ?, J4 Y (read-only MCP), J5 Y (Slack), J6 N.
- K: K1 P (usage-based; no numbers), K2 Y (DTC/ecommerce), K3 Y ($2.4B spend, named brands; self-reported), K4 Y (YC S23; funding not checked).

**Evidence:** https://www.runconverge.com/agentic-media-buying , https://docs.runconverge.com/agentic-media-buying/overview.md , https://docs.runconverge.com/settings/connected-accounts.md , https://docs.runconverge.com/ad-platforms/integrations/facebook.md , https://docs.runconverge.com/changelog.md , https://docs.runconverge.com/legal/subprocessors , https://www.runconverge.com/customers/michael-todd-beauty , https://www.runconverge.com/customers/hims-hers-agentic-media-buying

---

## 4. Adside.ai (adside.ai, YC F26 per team brief; YC profile page 404'd, batch unverified)

**Summary.** "AI agency" for Meta, Google, LinkedIn, Reddit, X (self-serve) and TikTok/Snapchat (managed): agent chat in app and Slack, plus an MCP server, CLI, API and Claude/Codex plugins so *other* assistants can drive the ad accounts. Heavy shipping cadence (changelog entries every few days Jul-Nov 2026). Self-serve $290/brand/mo ($190 annual) incl. $100/mo creative credits, unlimited users; managed from $3,500/mo or 10% of spend ($3,500 minimum) [D].

**Mechanics [D unless marked]**
- Connection: "Integrations" in the app; platform OAuth tokens stored by Adside; the assistant/CLI never sees credentials; one ad account per platform per workspace; account IDs from other accounts refused; workspace = one brand; organization holds members and billing. Roles: Owner/Admin, Member, Guest-Manager, Guest-Collaborator, read-only reporting; role checked on every call. "Client access links" grant team access to a client's ad accounts (changelog 2026-08-18). Privacy policy says data is handled under Meta Platform Terms and Google API Services User Data Policy (Limited Use), no training of general models on it; OAuth scopes not listed.
- Platforms and breadth: CLI reference gives command counts: Meta 47, Google Ads 31, LinkedIn 28, TikTok 14, Reddit 42, Snapchat 13, X 43, GTM 3, Reporting 24, Creatives 21, Media 38, Research 29, Routines 9, Skills 8, Audit 2, Brain 14 (knowledge), Boards 9, Audiences 6, Ad comments 5. REST API reference ~435 pages; API and CLI are **read-only on ad platforms** (except posting to Instagram) while **MCP is the only write path** [D].
- Safety: over MCP every ad-platform change, launch, comment reply/hide, asset delete, notification-routing and role change takes a **two-call confirm**: first call returns a plain-language summary + one-time token (10-minute expiry, same person, identical input only); second call applies. In app/Slack: chat drafts wait for review (2026-09-29), one-click approvals in chat and Slack (2026-10-22), GTM/conversion-tracking changes publish only on explicit Publish (2026-08-20, 2026-10-13). Unsupervised agents on API keys answer their own confirmations, so key scope is the real limit (doc warns).
- Optimization loop: marketed as "monitor accounts, rotate creatives"; creative refresh for fatiguing ads, top-creatives report, messaging themes, ad-comment sentiment; **no published rule engine/cadence** [D absence]. Routines = scheduled recurring work posting to Slack. "Proactive Agent Instructions" (2026-11-10) controls how Slack notes are written.
- Tracking: GTM audits and write tools in draft; conversion tracking checks send a **test lead through a real browser** (2026-10-02).
- Creative: 60+ image/video models, $100/month credits (top-ups at cost, no margin), Brand Kits from a website, Creative Briefs from competitor ads, bulk upload (50 creatives, hundreds to Meta in one batch), auto-resize to all placements, competitor ad libraries, "Characters" (consistent characters) and media tools.
- Bulk launch writes are validated against platform rules before touching the account [D]. Instagram post boosts (2026-11-06).
- Vendors: AWS, GCP, OpenAI, Anthropic, Mixpanel, Amplitude; a visitor-ID vendor (retention.com) [D].

**Checklist**
- A: A1 Y (brand kit from website), A2 Y, A3 ?, A4 ?, A5 Y (competitor ad libraries, briefs), A6 P (Brain/knowledge, reports import ?).
- B: B1 Y (OAuth; own app vs partner ?), B2 Y (+YouTube), B3 Y (LinkedIn, TikTok, Reddit, X, Snapchat), B4 P (Instagram posting/boosts), B5 Y (GTM write tools, tracking checks), B6 -, B7 Y (conversion tracking test lead, audits).
- C: C1 Y, C2 Y, C3 Y, C4 P (Characters), C5 P (audio generation in CLI), C6 P, C7 ?, C8 Y, C9 Y, C10 P (platform-rule validation, brand kit).
- D: D1 Y (7 networks), D2 P (LinkedIn agent builds campaigns end to end), D3 P (Audiences CLI), D4 ?, D5 P (landing pages visible in role description, not marketed), D6 ?, D7 ?.
- E: E1 P (monitoring + routines), E2 ?, E3 ?, E4 Y (creative refresh for fatiguing ads), E5 ?, E6 ?, E7 P (tracking checks).
- F: F1 Y, F2 -, F3 P (GTM conversion setup), F4 Y (routines to Slack), F5 P (Slack proactive notes), F6 -.
- G: G1 P (Instagram), G3 P (ad comments with sentiment, reply/hide with confirmation), G2/G4/G5 -.
- H: -.
- I: I1 Y (confirm tokens, drafts, publish gates), I2 ?, I3 Y, I4 Y (workspaces per brand, client access links), I5 Y (audit CLI, audit history for Owner/Admin).
- J: J1 Y, J2 Y, J3 Y (read-only API), J4 Y, J5 Y (Slack agent), J6 N.
- K: K1 Y ($290/$190 per brand; managed $3.5K or 10% spend), K2 Y (agencies and in-house, multi-brand), K3 P ("setup 4.5h -> 3.5 min", replaces ~5 tools; unverified), K4 ? (team 2 per brief; batch unverified).

**Evidence:** https://adside.ai , /features , /pricing , /changelog , /agents.md , https://docs.adside.ai/llms.txt , /confirmations.md , /workspaces-and-permissions.md , /privacy

---

## 5. Hyperdesk (hyperdesk.com, YC W23)

**Summary.** Google Ads only (LinkedIn and Meta "coming soon"). Five single-job agents propose changes with evidence into an Inbox/Slack; the human approves; Google validates; then it goes live. Explicitly **"no autopilot"**. Target: lead-gen businesses (cost per lead framing). Pricing not public (demo). Illustrative numbers on the site are labelled as a fictional company, not customer results [D].

**Mechanics [D]**
- Agents: Search (spend with no leads -> exclusion proposals; converting searches not yet keywords -> additions), SEO (finds paid ads where you already rank #1 organically), Budget (shifts toward lead-generating campaigns within your cap), Pages (landing page per ad group, A/B vs current), Ad copy (written from facts on your own site).
- Cadence: review weekly and whenever you click "Review my account now". Proposals grouped by campaign with clicks, spend, conversions, leads.
- Approval UX: approve / adjust (change exclusion, keyword, match type, daily budget) / reject. "Not now" re-asks in 30 days; three "Not right for my business" and the agent stops that move type. Each change validated by Google without applying, then applied; removals require typing "remove". Admin sets a **highest daily budget** no proposal can exceed. History logs every decision, approver, and 7 days before/after with outcome labels Helped / Didn't help / Too early to say. No undo documented.
- Channels of control: web Inbox, Slack with Approve/Reject buttons, MCP server (ask Claude/ChatGPT what is waiting).
- Landing pages: built from your own site for ad groups whose landing page does not answer the search; you review and publish, then separately approve moving ads to it; hosted on a subdomain (e.g. go.yourcompany.com), noindex option; A/B on headline, button or whole page showing visitors, goal rate, chance to win; split ratio not stated. Judge pages by leads and CPL per ad group before/after.
- Connection: "connect the Google Ads account you already have; disconnect anytime"; MCC/OAuth details not published. Privacy page names only Vercel, Stripe, PostHog, Cal.com/Calendly, Google Fonts/Ads tag; no Google API Limited Use statement found [D absence]. No AI vendor disclosed.

**Checklist**
- A: A1 Y (facts from own site), A2-A5 -, A6 P (history with before/after outcomes).
- B: B1 -/N for Meta (coming soon), B2 Y, B3 P (LinkedIn/Meta coming soon), B4 -, B5 P (conversions/leads tracked; method ?), B6 P (/product/leads), B7 ?.
- C: C1 Y, C2-C9 N/- (no video, no design), C10 P (Google validation pass; flags weak ads and missing assets).
- D: D1 Y (Google Search ads), D2 P (proposes; does not design account structure from scratch), D3 P (search exclusions/keyword additions), D4 P (budget shifts under cap), D5 Y, D6 P, D7 ?.
- E: E1 Y (weekly + on demand), E2 P (proposes exclusions/pauses; approved by human), E3 Y (proposed), E4 ?, E5 Y (page A/B), E6 -, E7 P (budget ceiling).
- F: F1 P (inbox numbers), F2 N, F3 ?, F4 Y (Slack digest per review), F5 P (Slack proposals), F6 Y (CPL/leads focus).
- G: -. H: H1 P (SEO agent = paid/organic overlap, not content), others -.
- I: I1 Y (every change approved), I2 Y (max daily budget), I3 Y (admins/team members, work-email sign-in), I4 ?, I5 Y (decision history).
- J: J1 P (via MCP in Claude/ChatGPT), J2 Y (Inbox), J3 ?, J4 Y, J5 Y (Slack), J6 N.
- K: K1 ? (demo), K2 Y (lead-gen SMB/mid-market), K3 ? (none public), K4 Y (YC W23).

**Evidence:** https://www.hyperdesk.com , /product/inbox , /articles/landing-page-per-ad-group , /compare/hyperdesk-vs-agency , /privacy

---

## 6. InstaAgent (instaagent.com, YC S26)

**Summary.** Persona-scale paid social creative for B2C brands on Meta and TikTok: one brief becomes hundreds of audience-specific creatives (own content, voice, targeting), distributed through paid channels and "niche social accounts", then a learn/scale loop. YC says $1M ARR within 10 months and that founders moved from self-serve software to an **agency model** because "80% quality = 0% retention". Team 10. Site is a single landing page with "Request Demo" [D].

**Mechanics:** CREATE (brief -> persona/trend/format-driven creatives) -> LEARN (test personas, hooks, formats, channels) -> SCALE (scale winners, carry learnings forward). Connection method, approvals, attribution, pricing: not published. Claims 500+ clients, 10+ countries, 10x ad variants, 30%+ ROI improvement, logos Philips, Chubb, Hang Seng, Nestle, Bitget (marketing claims; client count conflicts with a $1M ARR team of 10, so likely mostly agency/pilot clients [I]).

**Checklist**
- A: A4 Y (persona-first), A5 P ("trend", "proven format" inputs), others ?.
- B: B1 ?, B3 P (TikTok), B4 P ("niche social accounts" suggests organic accounts), others ?.
- C: C1 Y, C2 ?, C3 ?, C4 ?, C8 Y (core), C9 P (proven format reuse), others ?.
- D: D1 Y (Meta, TikTok, niche accounts), D3 Y (persona targeting per creative), D2/D4-D7 ?.
- E: E2 Y (scale winners), E5 Y (persona/hook/format tests), E1/E3/E4/E6/E7 ?.
- F: F2 ?, rest ?.
- G: G5 P (niche accounts as distribution; likely persona accounts [I]), G1 ?.
- I-J: ? all; J2 P (service/dashboard unknown).
- K: K1 ? (demo), K2 Y (B2C: CPG, health, apps), K3 P ($1M ARR/10 months, YC), K4 Y (YC S26; ~$500K seed per directory, unverified).

**Evidence:** https://instaagent.com , https://www.ycombinator.com/companies/instaagent , https://fondo.com/blog/start-pod-kyle-wong

---

## 7. Plai (plai.io, YC S21)

**Summary.** Pre-LLM multi-network ad creation/launch and agency tooling, now with an AI layer ("Optimize for Me", Creative Hub). Platforms: Meta (FB/IG/Messenger/WhatsApp), Google (Search, Display, PMax, Demand Gen, Shopping, YouTube), TikTok, LinkedIn, Snapchat, Spotify, Bing, ChatGPT Ads. Claims 25K+ businesses, 200K+ campaigns, 8B+ impressions. Strong **agency/white-label** layer (multi-brand workspaces, client portal, billing automation, GoHighLevel/Stripe).

**Mechanics [D]**
- Meta via Meta Marketing API; Help Center articles exist for Connect Meta, "Request access to a client's Business Manager", LinkBridge (one secure link to connect a client's ad account, Pages, Pixels), Meta business verification errors, lead-gen terms acceptance, Special Ad Categories, updating payment method in Meta (suggests the customer's own Meta billing, not Plai-fronted spend [I]). Article bodies not public. Subprocessor page lists ad platforms as "audience targeting" processors, plus GCP, Cloudflare, OpenAI, Sentry, HubSpot, Stripe, Zapier, Atlassian, Thanks.io (direct mail postcards vendor).
- Optimization: "Optimize for Me" rotates creative assets, pauses underperformers, replaces with stronger ones, shifts budget across placements; "Optimization Folders" shift spend across platforms; account-level **automation rules "coming soon"** on features page while pricing lists "AI optimization rules and budget optimizer" on Agency plan [D, contradictory/in flux]. Multi-ad-set campaigns for testing audiences/creatives/placements/budgets. Meta targeting is automated; Google gives full control.
- Creative Hub: image/video ads, AI avatars, AI UGC-style videos, memes, templates; Smart Creative Builder (one image -> many creatives); 90 UGC avatar videos/month on annual plan.
- Retargeting and audiences: custom audiences from site visitors, video viewers, lead-form opens/submissions, engagers; lookalikes; Audience Builder templates; keyword research tool.
- Pricing: Free; Brand $97/mo; Agency $297/mo; Pro $497/mo; Done-For-You from $3,000/mo; annual Brand Builder $790/yr; Agency white-label $2,490/yr; Custom from $3,000/mo incl. "API & MCP". Plai-managed spend: first $20K/mo included, then 2.5% on paid plans [D]. Agency billing options: % of ad spend, retainers, markups.

**Checklist**
- A: A1 Y (connect website/products), A2 P (brand workspaces), A3 Y (catalog ads, content import), A4 P (audience builder), A5 -, A6 Y (import existing campaigns, reuse top ads as templates).
- B: B1 P (Marketing API; LinkBridge; BM partner-access article; own app/Tech Provider ?), B2 Y, B3 Y (TikTok, LinkedIn, Snapchat, Spotify, Bing, ChatGPT), B4 Y (social scheduling; TikTok posts), B5 Y (Facebook pixel, Google conversion tracking guides), B6 P (GoHighLevel, Stripe, Zapier), B7 Y (troubleshoot-connections articles: permission errors, missing page/account).
- C: C1 Y, C2 Y, C3 Y (video), C4 Y (AI avatars), C5 ?, C6 ?, C7 ?, C8 Y, C9 Y (templates from top ads), C10 P (Special Ad Categories help; policy pre-check ?).
- D: D1 Y (10+ networks), D2 P (campaign types incl. lead, catalog, sales, messaging), D3 Y, D4 P, D5 -, D6 Y (native lead forms on Meta/LinkedIn/TikTok), D7 Y (Special Ad Categories article).
- E: E1 P (monitors; cadence ?), E2 Y (pauses underperformers), E3 Y (across placements and platforms), E4 Y (rotates assets), E5 P (multi ad set tests), E6 ?, E7 ?.
- F: F1 Y (cross-platform analytics), F2 N/-, F3 ?, F4 P (client reports), F5 ?, F6 -.
- G: G1 Y (unlimited scheduling), G2 P, G3 -, G4 -, G5 -.
- H: H2 -, H3 -, H6 P (Thanks.io subprocessor suggests postcards [I]), rest -.
- I: I1 P (client portal creative approvals), I2 ?, I3 Y (team members, workspace permissions), I4 Y (core feature), I5 ?.
- J: J1 -, J2 Y, J3 P (Enterprise/Custom API & MCP), J4 P (Custom plan), J5 -, J6 N.
- K: K1 Y (numbers above), K2 Y (local businesses, ecommerce, agencies, franchises), K3 P (25K businesses, 200K campaigns), K4 Y (YC S21).

**Evidence:** https://www.plai.io , /features , /features/meta-ads , /pricing , /subprocessors , https://help.plai.io/connect-your-accounts

---

## 8. Veriad (veriad.com, YC W26)

**Summary.** Enterprise "AI operating system for advertising" (adOS) for in-house teams; the YC launch led with **automated compliance review** (ingests brand policies, industry guidelines, precedents; checks every asset; instant feedback; "10x faster" publishing). Target: consumer companies with >=$50M annual ad spend in regulated industries. Team 2, London, founded 2025. Site shows eight areas: Strategy, Planning, Creative (tags assets, links to performance, checks compliance/quality), Campaigns (single view, setup/launch help, flags config issues), Optimization (recommends pauses/budget moves/post-click improvements), Measurement (cross-channel attribution), Integrations (ad platforms, CRM, analytics), Reporting. Channels: Meta, Google, Reddit, Snapchat, Pinterest, TikTok. No pricing, no connection or approval detail, "pricing" link goes to demo [D].

**Checklist**
- A: A1 ?, A2 P (brand policies ingested), A6 Y (past campaigns/precedents inform strategy).
- B: B1 ?, B2 Y, B3 Y (Reddit, Snapchat, Pinterest, TikTok), B5 ?, B6 P (CRM, analytics integrations), B7 ?.
- C: C1-C9 ?, C10 Y (core: compliance review of every asset against policies), C8 ?.
- D: D1 Y, D2 P (planning with reasoning), D4 P (budget split suggestions), D7 Y (regulated-industry compliance focus), D5 ?, D3 ?, D6 ?.
- E: E2 P (recommends pause), E3 P (recommends moves), E1 ?, E4-E7 ?.
- F: F1 Y, F2 Y (cross-channel attribution claimed), F4/F5 ?, F6 P (links performance to business outcomes).
- G/H: -.
- I: I1 P (recommend-style; human decides [I]), I3 ?, I4 ?, I5 P (precedent trail [I]), J2 Y, others ?.
- K: K1 ? (demo), K2 Y (enterprise, regulated), K3 -, K4 Y (YC W26, team 2).

**Evidence:** https://veriad.com , https://www.ycombinator.com/companies/veriad

---

## 9. Laurence (laurence.com, YC W26)

**Summary.** "Frontier operating system for marketers"; in practice a quant, profit-per-click **Amazon PPC** autopilot (Sponsored Products/Brands/Display and Amazon DSP), with Meta Ads in beta preview, Google/ChatGPT Ads in development. Plus Insights (analytics, Ask Laurence AI analyst, forecasts, inventory, reports, MCP) and invite-only Simulation (simulated shoppers). Founders: Matthew Chen (ex-Google Data Science Agent), Leo Gierhake (ex-Jump Trading quant). YC says ~$10M live spend managed, +15-20% ad profit with revenue growth (launch post; self-reported); startup listing claims 15-40% net profit uplift in a month (unverified). Team 12 per YC page. Changelog shows a single "V0" entry dated 2026-10-23.

**Mechanics [D]**
- **Hourly repricing:** 24 bid updates/day, typical account 2,000+ bid changes/day, per search term per placement (top of search, rest of search, product pages). Bid = estimated value per click = conversion rate x margin per order (example $21 margin x 16.2% CVR); can include on-Amazon LTV; goal selectable: net profit, revenue growth, or target CAC/CPA; changing goal/pausing a campaign affects next hour's bids.
- **Budgets are fixed hard caps** (spend cannot exceed). Every bid change logged with the value it was set to, visible in platform.
- Models: reinforcement learning + transformers trained for conversion rate [D, YC page].
- Oversight: Ads customers get a **Deployment Strategist** who agrees goals pre-launch and explains model changes; Enterprise can approve every change or set guardrails after a security/data review; a Laurence human "owns and oversees inputs and outcomes".
- Other: listing optimization (titles/bullets/images tested), inventory-aware spend, deals planning (Prime Day, Lightning Deals), competitive research, LTV cohorts.
- Connection: not published (Amazon Ads API OAuth presumed [I]).
- Pricing: Insights starts at $0; Ads/Enterprise by demo/pilot.

**Checklist**
- A: A1 ?, A3 Y (listings, inventory), A5 Y (competitor bidding and visibility), A6 Y (historical data for models) P, A2/A4 -.
- B: B1 ?, B2 P (in development), B3 Y (Amazon Ads, Amazon DSP; ChatGPT in dev), B5 -, B6 Y (Amazon seller data, inventory) P, B4 -, B7 ?.
- C: C10 P (listing image/title tests); C1-C9 -/N.
- D: D1 P (Amazon + beta Meta), D2 N (works within existing campaigns/targets [I]), D3 P (search-term targeting), D4 Y (bid engine, caps), D5 N, D6 -, D7 -.
- E: E1 Y (hourly), E2 Y (bid down/up per value), E3 Y (placement/term level), E4 -, E5 P (listing tests), E6 Y (bids recalculated as data arrives), E7 Y (hard caps; inventory-aware).
- F: F1 Y, F2 P (market share, forecasts), F3 -, F4 Y (reports), F5 ?, F6 Y (margin and LTV-based; core).
- G/H: -; H8 -.
- I: I1 Y (strategist-managed; enterprise approve-all option), I2 Y (hard caps), I3 ?, I4 P (enterprise portfolio control), I5 Y (bid change log).
- J: J1 Y (Ask Laurence), J2 Y, J3 ?, J4 Y (Laurence MCP), J5 ?, J6 N.
- K: K1 P (Insights $0; ads by demo), K2 Y (Amazon sellers, CPG brands), K3 P (~$10M spend; case studies Pit Viper, Spylt), K4 Y (YC W26, team 12 per YC; NYC per YC page, SF per aggregator).

**Evidence:** https://laurence.com , /methodology/execution , /changelog , https://www.ycombinator.com/companies/laurence

---

## Combined matrix

Legend: Y documented, P partial/bounded/managed/beta, N explicitly absent, - not mentioned (probably N, inference), ? mentioned, mechanics unknown. Columns: Lap = Lapis, Upl = Uplane, Cnv = Converge, Ads = Adside, Hyp = Hyperdesk, Ins = InstaAgent, Pla = Plai, Ver = Veriad, Lau = Laurence.

| Code | Lap | Upl | Cnv | Ads | Hyp | Ins | Pla | Ver | Lau |
|---|---|---|---|---|---|---|---|---|---|
| A1 URL -> business | Y | P | - | Y | Y | ? | Y | ? | ? |
| A2 Brand kit | Y | P | - | Y | - | ? | P | P | - |
| A3 Catalog/feeds | Y | ? | P | ? | - | ? | Y | ? | Y |
| A4 Audience research | Y | Y | - | ? | - | Y | P | ? | - |
| A5 Competitor research | Y | Y | - | Y | - | P | - | ? | Y |
| A6 Import history | ? | ? | Y | P | P | ? | Y | Y | P |
| B1 Meta connect | ? | ? | P | Y | N | ? | P | ? | ? |
| B2 Google Ads | Y | Y | P | Y | Y | - | Y | Y | P |
| B3 Other networks | P | Y | Y | Y | P | P | Y | Y | Y |
| B4 Social accounts | - | - | - | P | - | P | Y | - | - |
| B5 Pixel/CAPI/tags | Y | ? | Y | Y | P | ? | Y | ? | - |
| B6 CRM/ecommerce | P | P | Y | - | P | ? | P | P | P |
| B7 Setup/troubleshoot | ? | ? | Y | Y | ? | ? | Y | ? | ? |
| C1 Copy | Y | Y | - | Y | Y | Y | Y | ? | - |
| C2 Static images | Y | Y | - | Y | N | ? | Y | ? | - |
| C3 AI video | N | ? | - | Y | N | ? | Y | ? | - |
| C4 Avatars/UGC | N | ? | - | P | N | ? | Y | ? | - |
| C5 Voiceover | N | ? | - | P | N | ? | ? | ? | - |
| C6 Music/SFX | N | ? | - | P | N | ? | ? | ? | - |
| C7 Editor/chat edit | P | ? | - | ? | N | ? | ? | ? | - |
| C8 Variants at scale | Y | Y | - | Y | ? | Y | Y | ? | - |
| C9 Remix competitor/winner | P | P | - | Y | - | P | Y | ? | - |
| C10 Brand/policy check | P | ? | - | P | P | ? | P | Y | P |
| D1 Channels launched | Y | Y | P | Y | Y | Y | Y | Y | P |
| D2 AI campaign structure | P | ? | N | P | P | ? | P | P | N |
| D3 Targeting/audiences | P | ? | P | P | P | Y | Y | ? | P |
| D4 Budget/bidding | P | ? | Y | ? | P | ? | P | P | Y |
| D5 Landing page per ad | Y | Y | N | P | Y | - | - | ? | N |
| D6 Lead forms | ? | ? | - | ? | P | ? | Y | ? | - |
| D7 Special categories | - | ? | - | ? | ? | ? | Y | Y | - |
| E1 Cadence | P | Y | Y | P | Y | ? | P | ? | Y |
| E2 Pause/scale rules | P | ? | Y | ? | P | Y | Y | P | Y |
| E3 Budget reallocation | P | Y | Y | ? | Y | ? | Y | P | Y |
| E4 Fatigue/refresh | ? | ? | Y | Y | ? | ? | Y | ? | - |
| E5 Testing method | Y | P | P | ? | Y | Y | P | ? | P |
| E6 Bid/objective changes | ? | ? | P | ? | - | ? | ? | ? | Y |
| E7 Anomaly/overspend guard | Y | ? | P | P | P | ? | ? | ? | Y |
| F1 Reporting dashboard | Y | Y | Y | Y | P | ? | Y | Y | Y |
| F2 Own attribution | Y | P | Y | - | N | ? | - | Y | P |
| F3 CAPI/offline conv | ? | ? | Y | P | ? | ? | ? | ? | - |
| F4 Scheduled reports | Y | ? | Y | Y | Y | ? | P | ? | Y |
| F5 Alerts | P | ? | ? | P | P | ? | ? | ? | ? |
| F6 Profit/LTV optimization | Y | P | P | - | Y | ? | - | P | Y |
| G1 Social posting | - | - | - | P | - | ? | Y | - | - |
| G2 Content calendar | - | - | - | - | - | ? | P | - | - |
| G3 Inbox/replies | - | - | - | P | - | - | - | - | - |
| G4 Creator sourcing | - | - | - | - | - | - | - | - | - |
| G5 AI personas | - | - | - | - | - | P | - | - | - |
| H1 SEO content | - | - | - | - | P | - | - | - | - |
| H2 AEO/GEO | P | - | - | - | - | - | - | - | - |
| H3 Email | - | - | P | - | - | - | - | - | - |
| H4 SMS/WhatsApp | - | - | P | - | - | - | P | - | - |
| H5 Outreach | - | - | - | - | - | - | - | - | - |
| H6 Direct mail | - | - | - | - | - | - | P | - | - |
| H7 CTV/TV | - | - | - | - | - | - | - | - | P |
| H8 GBP/local | - | - | - | - | - | - | - | - | - |
| I1 Approval modes | Y | P | Y | Y | Y | ? | P | P | Y |
| I2 Spend caps | Y | ? | P | ? | Y | ? | ? | ? | Y |
| I3 Roles | Y | ? | Y | Y | Y | ? | Y | ? | ? |
| I4 Multi-client | ? | ? | P | Y | ? | ? | Y | ? | P |
| I5 Audit/undo | Y | ? | P | Y | Y | ? | ? | P | Y |
| J1 Chat agent | P | ? | Y | Y | P | ? | - | ? | Y |
| J2 Dashboard | Y | Y | Y | Y | Y | P | Y | Y | Y |
| J3 API/SDK | ? | ? | ? | Y | ? | ? | P | ? | ? |
| J4 MCP | ? | ? | Y | Y | Y | ? | P | ? | Y |
| J5 Slack/email/mobile | Y | ? | Y | Y | Y | ? | - | ? | ? |
| J6 Self-host/OSS | N | P | N | N | N | ? | N | ? | N |
| K1 Pricing | Y | P | P | Y | ? | ? | Y | ? | P |
| K2 Target | Y | Y | Y | Y | Y | Y | Y | Y | Y |
| K3 Traction | P | P | Y | P | ? | P | P | - | P |
| K4 Founded/funding | Y | Y | Y | ? | Y | Y | Y | Y | Y |

Notes on matrix: H4 for Converge/Plai reflects Attentive/Klaviyo connectors and WhatsApp ad placement respectively, not SMS products [I]. H7 for Laurence reflects Amazon DSP (programmatic video/OTT inventory) [I]. H1 Hyperdesk = paid/organic overlap only.

---

## Ideas OM should steal (specific)

1. **Two-call confirm token for every mutating tool (Adside).** First call returns a plain-language summary plus a single-use token (10 min, bound to user and exact input); second call applies. Works unchanged for MCP clients and for OM's own agent. Add the doc's warning: an unsupervised key answers its own confirmations, so key scope (read-only by default) is the real limit.
2. **Autonomy ladder as a per-loop setting, earned over time (Converge).** Assistant -> Copilot -> Autopilot, set per routine, not globally, with an autonomy meter. Autopilot runs as the enabling user. OM should show the connecting user's identity on every autopilot action.
3. **Rules memory driven by approvals (Converge, Hyperdesk).** Each approve/reject/adjust writes a durable rule ("+1 rule") visible and editable on a Training page; Hyperdesk's reject semantics ("Not now" = ask again in 30 days; three "Not right for my business" = stop proposing that move type) stop nag fatigue. Store these as plain-text rules the user can read.
4. **Proposal card format (Hyperdesk Inbox + Slack).** Proposals grouped by campaign with clicks/spend/conversions/leads, buttons Approve / Adjust (edit keyword, match type, budget inline) / Reject; Google/Meta validate-only call before the real write; destructive changes require typing "remove". Mirror Slack buttons.
5. **Outcome labeling of every past change (Hyperdesk).** 7 days before/after each approved change, labeled Helped / Didn't help / Too early. Feeds the rules memory and gives OM an honest audit log.
6. **Hard admin ceiling on daily budget that no proposal can exceed (Hyperdesk, Laurence hard caps)** plus Lapis's honesty that platform auto-pause is "not a real-time hard cap". OM should state which cap is hard (enforced in OM before write) and which is advisory.
7. **Dayparting routine set as a ready-made template (Converge/Michael Todd).** Morning scale-up, evening scale-down, daily "creative watch" (ROAS < 0.8 over 7 days), winner duplication 3x/week, Monday report. Ship as default routines users can enable; they are concrete and measurable (spend below floor fell 38.9% -> 17.7%).
8. **Landing page per ad group/ad on a subdomain, noindex, separately approved from the ad move (Hyperdesk, Lapis).** Two approvals: publish page, then repoint ads. Pre-check that the conversion event is measurable before sending traffic (Lapis); warn that low-traffic campaigns should test fewer variants and may end without a winner.
9. **Conversion-tracking test lead through a real browser (Adside, 2026-10-02) and GTM changes written to a draft, published only on explicit Publish.** A cheap, trust-building "setup check" for B5/B7 cards.
10. **Surface OM as MCP + CLI + plugin so Claude/ChatGPT/Codex can drive it (Adside, Converge, Hyperdesk, Laurence).** Adside's pattern: MCP = only write path (with confirmation), CLI/REST = read-only on ad platforms, personal API keys scoped per job, per-call permission check, Claude/Codex agent plugin and a creative plugin. Fits OM's "assistant does everything" and self-host story, and the Meta "Ads AI Connectors" MCP (open beta 2026-04-29) is a candidate backend.
11. **Credentials held by the host, never exposed to the agent (Adside).** Workspace = one brand, one ad account per platform, account-ID mismatch refused, role checked on every call so role changes apply to live connections. Good rule for OM's connection store.
12. **Connection hygiene: "paused connection" state, scope-limited account picker, region routing (Converge).** Reconnect keeps settings/history; the user chooses which ad accounts a connection may manage and can edit later.
13. **Profit-per-click framing for optimization targets (Laurence).** Value per click = conversion rate x margin per order, goal selectable (profit / revenue / target CPA), every change logged with its computed value. A good seed for OM's F6 beyond ROAS.
14. **Uniform measurement across channels (Lapis Wayfinder).** Tie conversions to confirmed CRM/store/billing data, count each once, same rules everywhere. Compatible with OM's consent-first tracking.
15. **Pre-launch forecast and "rate my ad" scoring (Lapis).** Estimated impressions/clicks/CTR to rank directions before spend; free scoring tool as an onboarding hook.
16. **Agent-readable docs for the product itself (Lapis, Adside, Converge).** `llms.txt`, per-page `.md`, an `agents.md` that explains how an external agent should connect and what safeguards apply. Cheap to add to OM docs.
17. **Per-brand pricing and cost transparency for generated media (Adside).** Credits at cost, price shown before generation, top-ups with no margin. For OM self-hosted this becomes: show estimated vendor cost before any generation call.
18. **Agency/white-label layer is a distinct buyer (Plai).** Client portal with creative approvals on custom domain, LinkBridge-style one-link client connection, per-client workspaces. Worth a later phase, not core.

Anti-patterns to avoid: Lapis/Plai public feature lists that disagree with their own pricing pages (Plai "automation rules coming soon" vs Agency plan "AI optimization rules"); Hyperdesk-style no-autopilot (too restrictive for OM's defaults-on direction; use the Converge ladder instead); Uplane/Veriad/InstaAgent demo-only opacity gives OM an honesty advantage with a public "what it may change without asking" table.

---

## Gaps and follow-ups (not done)

- No vendor states Tech Provider / own Meta app vs partner access; verify by inspecting the Meta OAuth consent screen of a trial (needs sign-up; out of scope here).
- Help-center bodies (Plai connection, Lapis account connection mechanics) are not public text; ask via support or watch them over time.
- Adside YC batch/F26 not verified (YC page 404). Converge funding not checked. Laurence "Meta beta" mechanics not public.
- Converge agent name "Hudson" appears in docs only; not in changelog or search results.
