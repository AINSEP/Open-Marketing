# 01 - YC companies competing with or adjacent to Open Marketing (W21 to latest)

Date: 2026-11-16. Scope: Y Combinator batches Winter 2021 through the latest present in the data.

## Method and data freshness

- Source: community mirror `https://yc-oss.github.io/api/companies/all.json` (6,399 companies, downloaded 2026-11-16). Filtered to batches labelled 2021 to 2027: 3,926 companies.
- Pass 1: keyword match on one-liner + tags (ads, advertising, UGC, marketing, growth, SEO/AEO/GEO, outreach, leads, attribution, brand, campaign, SMB, etc.) or industry "Marketing": 225 hits. Pass 2: keyword match on long descriptions of the rest (Meta/Google ads, performance marketing, attribution, landing pages, social media manager...): 19 hits. All read manually.
- Spot-checked with WebFetch: Ploy (empty in mirror), Hyperdesk (one-liner only). Everything else relies on mirror text (founder-written YC profile), which is self-reported and may be stale or promotional. Traction numbers (ARR etc.) are as claimed by the companies.
- Freshness: the mirror contains Fall 2026 (235 companies, launched Jun-Nov 2026), plus Winter 2027 (14 companies, early/partial) and one Summer 2027 entry. Render itself appears as "Winter 2027". YC now labels batches Winter/Spring/Summer/Fall (no "X" batches appear; Fall 2021 absent). The Winter 2027 and Fall 2026 sets may be incomplete. Batch labels in this file are the mirror's.
- Known gaps: the mirror only has what YC lists publicly; stealth or delisted companies are missing. Some well-known YC-adjacent names (e.g. Creatify, Arcads) are not present under any 2021+ batch name, so are not claimed as YC here (guess: they are not YC or are not listed).
- Status = mirror status field (Active / Acquired / Inactive); "active" does not mean healthy.

## Tier 1 - Direct (AI agent/product that runs marketing or paid ads end to end for businesses)

| Name | Batch | Website | One-liner | Category | Status | Why relevant |
|---|---|---|---|---|---|---|
| Render | Winter 2027 | https://tryrender.ai | AI CMO that puts marketing on autopilot | Autopilot marketing (all channels) | Active | Reference competitor. Claims $1.7M ARR, 1,000+ paying businesses, team 1. Meta/Google/YouTube ads, cold email, direct mail, TV. |
| Sprites | Winter 2022 | https://sprites.ai | Proactive agent that achieves growth goals for businesses, fully autonomously | Autonomous performance marketing | Active | Goal + budget in, agent runs spend. Claims $30M annualized spend, 50+ businesses. |
| Native | Fall 2026 | https://native.no | Instinct for marketing (proactive marketing assistant for small businesses) | SMB marketing autopilot | Active | Posts social, ads, newsletters, blogs, builds websites with no prompting. Claims ~$2M ARR, 2,200+ businesses, profitable. Closest SMB-focused match. |
| Lapis | Fall 2025 | https://www.trylapis.com | AI that creates and runs ads, end-end | Paid ads agent | Active | Copy, images, deploy, per-ad landing page, feedback loop. Claims 1,500+ teams. |
| Uplane | Fall 2025 | https://uplane.com | Replace marketing agencies with AI | Paid ads agent | Active | Ads + landing pages, steers spend across Meta/Google/LinkedIn, uses CRM/ERP data. Team 26. |
| Converge | Summer 2023 | http://www.runconverge.com | AI-native growth platform for DTC | Ads agents + attribution | Active | Agents make 90%+ of budget changes, $1M+/day budgets (Hims & Hers). Attribution roots. |
| Adside.ai | Fall 2026 | https://adside.ai | AI agency that manages paid ads on Meta, Google, LinkedIn | Paid ads agents | Active | Swarm of agents managing multi-network ads. Team 2. |
| Revnu | Spring 2026 | https://revnu.com | Your AI growth hire | Founder growth agent | Active | Researches buyers, outreach, runs ads, publishes SEO content, owner approves. Matches OM's approval model. |
| LemonLime | Summer 2026 | https://www.lemonlime.com | Fully automated growth for small business | SMB sales+marketing autopilot | Active | Daily leads, outreach drafts, branded content; human clicks send. |
| Ploy | Spring 2026 | https://ploy.ai | Turns your website into your company's growth engine | Website-led growth + ads | Active | Per its site (WebFetch): builds/optimizes pages, visitor ID, SEO, outreach, Meta ad creative and campaigns, tracking to closed deals. Mirror description empty. |
| InstaAgent | Spring 2026 | https://instaagent.com | Scale marketing campaigns across hundreds of personas | Paid social campaigns | Active | One brief to personalized creatives on Meta/TikTok, learns winners. Claims $1M ARR. |
| Veriad | Winter 2026 | https://veriad.com | AI operating system for advertising | Enterprise ad agents | Active | End-to-end in-house ad campaigns for enterprises. Team 2, little detail. |
| Hyperdesk | Winter 2023 | https://www.hyperdesk.com | Improve performance marketing with your agents | Google Ads agents | Active | Per site: Google Ads waste cuts, landing page per ad group, owner approves changes; LinkedIn/Meta "coming soon". |
| Light Anchor | Spring 2026 | https://lightanchor.ai | AI-native growth agency for consumer brands | AI-run agency / brands | Active | Runs 7 brands with agents. Service/agency model, adjacent more than product competitor (guess). |
| Plai | Summer 2021 | https://www.plai.io | Create, launch, and optimize Facebook ads and ads on 10+ platforms | Multi-network ad creation/launch | Active | Pre-LLM-era company, long-running multi-network launcher; 100,000+ campaigns claimed. |

## Tier 2 - Adjacent building blocks

### AI ad creative, video, UGC

| Name | Batch | Website | One-liner | Category | Status | Why relevant |
|---|---|---|---|---|---|---|
| Gooseworks | Winter 2023 | https://gooseworks.ai | Self-improving marketing harness | Marketing context layer for agents | Active | Indexes brand assets + ad performance for agents; overlaps brand kit + creative generation. |
| Ad Army | Summer 2022 | https://ad.army | Generate, iterate, ship AI ad creatives faster | Ad creative | Active | Brand "world" with locked characters/products; like a brand kit feeding generation. |
| Polished | Winter 2024 | https://polished.ad | Generate ads. Iterate till perfect. | Ad creative | Active | Chat-refined video/static ads. |
| Bluma | Fall 2025 | https://www.getbluma.com | Canva for short-form video ads | Short-form ad video | Active | Clones competitors' viral videos. |
| Knowlify | Summer 2025 | https://www.knowlify.com | Done-for-you AI video ads and Meta campaign management | AI UGC + Meta mgmt | Active | Human-in-loop service version. |
| GetCrux | Winter 2024 | http://getcrux.ai | AI Creative Strategist | Creative analytics | Active | Explains why creatives win. |
| Affogato AI | Summer 2021 | https://affogato.ai | Agent for instant TikToks, Reels, and ads | AI video agent | Active | Short-form ad video. |
| tday.com | Spring 2026 | https://tday.com | Turns your product into on-brand marketing content | Creative from product | Active | Generates, publishes, measures (software cos). |
| Midrender | Summer 2023 | https://midrender.com | Turn product features into launch videos | Launch video | Active | Narrow creative. |
| VideoGen | Summer 2024 | https://videogen.io | AI video generator, online or API | Video generation | Active | Building block; 5M users claimed. |
| Argil | Summer 2024 | https://www.argil.ai | Video generation engine for the creator economy | AI avatars/video | Active | Building block. |
| Synthetic Society | Summer 2025 | https://syntheticsociety.ai | Synthetic Videos to Power Marketing | Synthetic video | Active | No description in mirror. |
| Rubbrband | Winter 2023 | https://rubbrband.com | A new kind of creative company (makes commercials) | AI commercials studio | Active | Service. |
| Wondercraft | Summer 2022 | https://wondercraft.ai | Create video by chatting to AI | Video via chat | Active | Building block. |
| Stewdio / Absurd / Latted / Voyager / Vyra / Yarn | various | see Tier 3 list | AI creative/video tools | Creative tooling | Active | Generic AI video; marginal. |
| Booth AI | Winter 2023 | (not checked) | Generative AI photographer for e-commerce | Product imagery | Acquired | Product photos. |
| Bezel | Winter 2025 | (not checked) | AI humans model clothes for e-commerce | Fashion imagery | Active | Niche. |

### Ad optimization, attribution, marketing analytics

| Name | Batch | Website | One-liner | Category | Status | Why relevant |
|---|---|---|---|---|---|---|
| Laurence | Winter 2026 | https://laurence.com | Frontier operating system for marketers | E-com ad optimization | Active | Live Amazon Ads/DSP, Meta beta; profit-per-click models. |
| Zaymo | Winter 2024 | https://zaymo.com | Tools for AI agents to run marketing | Email agents (MCP) | Active | $5M ARR claimed; agents for email programs. |
| HockeyStack | Summer 2023 | https://hockeystack.com | Operating system for inbound B2B revenue | Attribution | Active | Touchpoint tracking ad to closed-won; overlaps OM conversion measurement. |
| Banabo | Summer 2022 | https://www.banabo.io | ML marketing infrastructure | Attribution OS | Active | Privacy-friendly attribution. |
| Vector | Winter 2023 | https://vector.co | Advertising for the new internet | B2B ad targeting | Active | Contact-level targeting, visitor reveal. |
| Menza | Winter 2026 | https://menza.ai | AI data analyst for consumer brands | Analytics agent | Active | Cross-source analysis. |
| Kuli | Spring 2026 | https://kuli.one | AI coworker for marketing teams at consumer brands | Social video research | Active | Enterprise. |
| CharacterQuilt | Spring 2026 | https://characterquilt.com | Computer-use agents to deploy enterprise marketing campaigns | Campaign ops agent | Active | Drives Pardot/LinkedIn UIs; contrasts with OM's API approach. |
| Frontrunner | Fall 2026 | https://usefr.com | Engineer your GTM | GTM agent builder | Active | "Cursor for GTM". |
| Mimos | Summer 2025 | https://www.trymimos.com | Growth OS for plaintiff-side law firms | Vertical ads-to-intake | Active | Spend-to-case tracking. |
| Syncly | Winter 2023 | https://syncly.app | Social listening for the video era | Video marketing agents | Active | Enterprise CPG. |
| Conveo / Motives | Summer 2024 / 2025 | conveo.ai / motives.ai | AI consumer research | Research | Active | Marginal. |
| Imprezia | Summer 2025 | https://imprezia.ai | World's first AI ad network | Ads inside AI apps | Active | Ad supply side; not a user-side tool. |

### Social posting / content engines / inbox

| Name | Batch | Website | One-liner | Category | Status | Why relevant |
|---|---|---|---|---|---|---|
| VibeFlow | Summer 2025 | https://vibeflow.ai | AI content manager | Social content autopilot | Active | Hands-off posting. |
| Remix | Winter 2026 | https://remix.re | Social content auto-generated from your data | Social content | Active | |
| Typa | Summer 2024 | https://typa.ai | Content engine that wins attention | Content engine | Active | |
| AlgoViral | Summer 2021 | https://algoviral.com | Go viral on autopilot | Organic-to-ads loop | Active | Service-heavy. |
| Friz | Winter 2021 | https://www.usefriz.com | AI social media manager | Social + ads | Acquired | Early analogue. |
| Rethoric | Winter 2021 | (not checked) | LinkedIn content consultancy and scheduling | LinkedIn content | Active | |
| Imagine AI | Fall 2025 | https://useimagine.ai | Reverse engineer B2B growth, starting with LinkedIn | LinkedIn content | Active | |
| Pazi | Winter 2024 | https://pazi.ai | Platform where autonomous companies are built | Role agents (social mgr, SDR) | Active | Generic. |
| Marblism | Winter 2024 | https://marblism.com | AI employees who love overtime | Agent employees (incl. ads watch, email, social) | Active | Generic bundle. |
| Resonance | Winter 2024 | https://www.useresonance.com | Self-improving content bank | Content reuse | Acquired | |

### AI SEO / AEO / GEO

| Name | Batch | Website | One-liner | Category | Status | Why relevant |
|---|---|---|---|---|---|---|
| Rankai | Summer 2023 | https://rankai.ai | Grows your website on autopilot | SEO autopilot | Active | Creates and publishes pages directly. |
| Maintouch | Summer 2023 | https://maintouch.com | SEO and AEO growth channel | SEO/AEO service | Active | |
| AthenaHQ | Winter 2025 | https://www.athenahq.ai | Be the answer in AI search | GEO/AEO | Active | |
| Writesonic | Summer 2021 | https://writesonic.com | Track and boost brand visibility in AI search | GEO platform | Active | Began as AI writing tool. |
| Siftly | Winter 2022 | https://siftly.ai | Get recommended by ChatGPT | GEO | Active | |
| Gauge | Summer 2024 | https://withgauge.com | Get recommended/implemented by AI | GEO (dev tools) | Active | |
| Sitefire | Winter 2026 | https://sitefire.ai | Marketing suite for the agentic web | GEO | Active | |
| Unusual | Fall 2024 | https://unusual.ai | Market to AI agents | GEO | Active | |
| The Prompting Company | Summer 2025 | https://www.promptingcompany.com | Get discovered by AI agents | GEO | Active | |
| Positional | Summer 2021 | https://www.positional.com | Content marketing and SEO platform | SEO | Acquired | |
| Theo | Fall 2026 | https://theo.site | Site-builder and engine that gets your business found | SMB website + SEO | Active | Also touches AI websites like Render. |
| Letter | Fall 2026 | https://letter.dev | Coding agent for growth engineering | Autonomous PRs for SEO/GEO | Active | |
| Sherpa | Spring 2026 | https://www.withsherpa.ai | Make websites improve themselves | Agent-run website | Active | |

### AI landing pages / websites / personalization

| Name | Batch | Website | One-liner | Category | Status | Why relevant |
|---|---|---|---|---|---|---|
| Dynamite | Winter 2024 | https://usedynamite.com | Personalize your website for every visitor | CRO | Active | |
| Replo | Summer 2021 | https://replo.app | Agents that help you sell anything online | Landing pages (Shopify) | Active | |
| Kinect | Spring 2026 | https://www.trykinect.ai | AI revenue platform for D2C brands | On-site sales agent | Active | |
| JustAI | Winter 2024 | https://getjust.ai | Agentic marketing platform | 1-1 personalization | Active | |
| Viddy | Winter 2023 | (not checked) | Video-native landing pages | Landing pages | Acquired | |

### AI outreach / lead gen / local-business marketing / messaging

| Name | Batch | Website | One-liner | Category | Status | Why relevant |
|---|---|---|---|---|---|---|
| Cactus | Spring 2025 | https://oncactus.com | All-in-one AI growth partner for trades | Local-business leads + response | Active | Phone/lead capture for HVAC etc.; SMB overlap. |
| Boostly | Summer 2022 | https://boostly.com | Growth platform for restaurants | Local: SEO, ads, SMS, reputation | Active | Team 50. |
| Resquared | Winter 2021 | http://re2.ai | Marketing automation for selling to local businesses | Sales to SMBs | Active | |
| TryNearby | Summer 2026 | https://trynearby.com | Local creators for local businesses | Local creator marketing | Active | |
| Openmart | Winter 2024 | https://www.openmart.com | Local business data intelligence | SMB data | Active | |
| Cheers | Summer 2024 | (not checked) | Helping AI choose the best local business | Local discovery/GBP-adjacent | Active | |
| Twine / Bizzy AI / Apten / Boom AI | various | see table above | AI lead response, calls, SMS | Lead handling | Active | OM lead forms/leads adjacency. |
| Kular | Winter 2022 | https://www.kular.ai | AI lead generator | Outbound leads | Active | |
| PumpGTM | Spring 2026 | https://pumpgtm.com | Find and engage buyers on LinkedIn/Email/X | Outbound | Active | |
| Popsy | Summer 2022 | https://popsy.ai | Finds leads on Reddit and DMs them | Reddit outreach | Active | Reddit angle. |
| Leadbay | Fall 2025 | https://leadbay.ai | Qualified leads for agentic workflows | Lead data | Active | |
| RocketSDR | Winter 2021 | (not checked) | AI native sales outreach | Outbound | Active | |
| Lightmeter / Groundmail / Loops | Winter 2022 | lightmeter.io / groundmail.dev / loops.so | Email infrastructure | Email | Active | Email sending building blocks. |
| Signals | Winter 2026 | https://www.returnsignals.com | iMessage revenue channel for DTC | Messaging | Active | |
| Beluga / Reacher / 1stCollab | 2023-2025 | see sites | Influencer/creator marketing | Influencer | Active | |
| Laudspeaker | Winter 2021 | https://laudspeaker.com | Open-source marketing automation | OSS Braze alt | Acquired (PostHog) | Open-source precedent. |
| Dittofeed | Summer 2022 | http://dittofeed.com | Open-source Klaviyo/Customer.io alt | OSS email/SMS | Inactive | Open-source/self-host precedent. |
| Mailmodo | Summer 2021 | https://www.mailmodo.com | Interactive email | Email | Acquired | |

## Tier 3 - Tangential (one line each)

- Stewdio (Fall 2024), Absurd (Fall 2025), Latted (W24), Voyager (Fall 2026), Vyra (Fall 2026), Yarn (W24), Cardboard (W26), Golpo (S25), Uberduck (W22): general AI video/creative tools.
- Rainbrand (Spring 2026): brand-identity context layer for agents; overlaps OM brand kit idea.
- Manicule, Armature (Spring 2026): agent-led growth / AgentRel for dev tools.
- Remade, Kite, Rivia.AI, Navattic, Karumi: demo/creative tools.
- Paragon (W25), Corvera (W26), Finny (S24), Typa-like vertical growth tools: vertical sales/growth.
- Fiber AI, The Hog, Coldreach, Avina, Vessel: GTM data/signal infra.
- Affil.ai (S24), Kaya (S21, marketing agency), Pangea.app (marketing talent), WANTD, Lizza, Markaz: affiliate/agency/creator marketplaces.
- Promoted.ai (W21, acquired): ads for marketplaces. Reforged Labs (W22): ad intelligence.
- Result (Spring 2026), Pazi: founder ops platforms with marketing agents bundled.
- Zorba, Sentiyen, Superbar, Cotera, Surface Labs, Clarm, Grep AI, GatherHQ: generic agent/sales-AI platforms.
- Hilos, Zoko, BusinessOnBot, OlaClick, Per Diem: WhatsApp/restaurant-vertical SMB tooling.
- Blaze (W22, marketing automation, since pivoted to finance): dead as marketing.
- Dead/inactive precedent: Rehook.ai, ngrow.ai, Castled.io, CoffeeAI, Lovage, Milk Video, CustomerOS, Unhaze.

Counts (approx, deduplicated by name, excluding "see above" rows): Tier 1 = 15, Tier 2 = about 75, Tier 3 = about 55.

## Top 15 to deep-dive (closest to OM/Render first)

1. Render (W27) - the reference: all-channel autopilot for SMBs with budget-only setup, claims $1.7M ARR.
2. Native (F26) - proactive SMB marketing assistant (social, ads, newsletters, sites), ~$2M ARR claimed in 8 months.
3. Sprites (W22) - goal-and-budget autonomous agent already managing real spend.
4. Revnu (S26) - founder growth agent with owner approval of judgment calls; the closest product shape to OM.
5. Lapis (F25) - ads agent with creative, deploy, per-ad landing page and feedback loop.
6. Uplane (F25) - agency replacement with cross-network spend steering, CRM-connected learning.
7. Ploy (S26) - website-led growth with ads, SEO, outreach, closed-deal tracking.
8. LemonLime (S26) - SMB daily leads + outreach + content; human clicks send.
9. Converge (S23) - proven ads agents on huge budgets plus attribution.
10. Adside.ai (F26) - multi-network ads agents, newest direct entrant.
11. Hyperdesk (W23) - approval-gated Google Ads agents.
12. InstaAgent (S26) - persona-scale paid social campaigns.
13. Plai (S21) - established multi-network ad launcher (10+ platforms); shows what an API layer costs.
14. Laurence (W26) - profit-based ad optimization, Amazon/Meta; measurement angle.
15. Dittofeed (S22) / Laudspeaker (W21) - open-source, self-hosted marketing automation precedents (one died, one acquired); lessons for OM's OSS positioning.

Honorable mentions: Gooseworks (brand context layer), Zaymo (agents via MCP), Rankai and Theo (SEO and AI websites), HockeyStack (attribution).

## Added 2026-12-22: Graphed (not from the YC list above)

All from the company's own site unless said otherwise; no independent reviews found.

- What it sells: an AI data analyst for marketing that builds dashboards, charts and reports, and runs the data pipeline and warehouse behind them ([graphed.com](https://www.graphed.com/)).
- Claims 750+ data sources; some connectors (Amazon Ads, MongoDB) marked coming soon on the homepage.
- Agents such as a paid ads agent, deployed by its own forward-deployed engineers ([platform](https://www.graphed.com/platform), [services](https://www.graphed.com/fde)).
- An MCP server lets outside assistants query the warehouse with SQL and build dashboards.
- Company: founded 2025, Bellevue WA, very small ([PitchBook](https://pitchbook.com/profiles/company/1167713-29)).
- Against OM: hosted analytics plus a service layer. OM is local and self-hosted, and acts on campaigns with approval cards. Gap to watch: the breadth of data connectors.
