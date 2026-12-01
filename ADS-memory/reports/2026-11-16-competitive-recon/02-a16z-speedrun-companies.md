# a16z speedrun companies relevant to Open Marketing (OM)

Date: 2026-11-16. Scope: all speedrun cohorts SR001-SR007.

## Method and coverage

- speedrun.a16z.com/companies is JS-rendered and only embeds the current cohort (SR007, 79 companies) in its page data.
- The site's own "Export" button calls an open endpoint, `https://speedrun.a16z.com/api/companies/export?format=csv`. It returned the full directory: **321 companies** (SR001 25, SR002 25, SR003 32, SR004 42, SR005 59, SR006 59, SR007 79). Fields: name, tagline, description, season, founded, categories, website.
- I filtered the 321 rows by category tags (Adtech / Marketing Tech, Sales / GTM, Creator Economy, AI Generative Media) and by keyword (marketing, ads, growth, creator, brand, outreach, attribution, commerce, video...), then read the descriptions of the shortlist.
- Coverage: complete cohort enumeration, no cohort missing. Limits: the directory only lists companies speedrun chose to publish (some may be stealth or removed); descriptions are founder-written pitch copy, not verified; I did not visit each company site, so "why relevant" is inferred from the tagline/description. Any claim marked "(guess)" is my inference.
- Not covered: a16z seed (non-speedrun) portfolio. I did not research it; nothing was verified there.
- Headline finding: no speedrun company is a direct Render/OM clone (AI that plans, launches and optimizes paid ads across Meta/Google/TikTok). Speedrun skews games, consumer, infra and vertical agents. The closest are the "AI General Manager for brands" and creator/UGC-automation companies.

## Tier 1: direct (AI that runs marketing / growth end to end)

| Name | Cohort | Website | One-liner | Category | Why relevant |
|---|---|---|---|---|---|
| Baro | SR007 | https://www.heybaro.com | "AI General Manager for consumer brands": runs operations and growth end to end, recommends and executes. | AI Agents, Commerce | Closest in ambition: replaces agencies (marketing is one of several functions), goal-driven recommend-then-execute loop. Broader (logistics, finance, support) and likely Shopify-style DTC (guess); paid-ads depth unknown. |
| Lazyweb | SR007 | https://lazyweb.com | AI for product growth teams, built by growth execs from Discord/Duolingo/Photomath; $1M ARR in 2 months. | AI Agents, Enterprise SaaS | Growth automation by growth operators. Appears aimed at in-product growth/experimentation rather than paid media (guess). |
| doublespeed | SR005 | https://doublespeed.ai | "Synthetic creator infrastructure": autonomous social agents that post and engage at scale to drive conversions. | AI Generative Media, Adtech | Automated organic social at scale, the posting side of Render's social features; no paid ads. |
| Clouted | SR003 | https://clouted.com | Growth system for entertainment: raw footage to viral short-form, distributed through thousands of trained creators. | Adtech, Creator Economy | Content ops plus distribution as a service; creative generation and channel execution, agency-like. |
| Bounty | SR007 | https://trybounty.ai | Hire AI agents/teams paid per completed task: lead gen, research, content, launch videos. $1M+ annualized GMV. | AI Agents, Marketplaces | Outcome-priced marketing tasks for small businesses, same buyer as OM. Marketplace, not a single agent. |

## Tier 2: adjacent building blocks

| Name | Cohort | Website | One-liner | Category | Why relevant |
|---|---|---|---|---|---|
| Variant (variantnow) | SR006 | https://variantnow.com | Real-time generative/adaptive web experiences per user or agent; $600K ARR in 3 months. | AI Agents, Adtech, Commerce | Landing-page personalization and AI websites; overlaps OM landing pages / conversion. |
| Nativ | SR004 | https://usenativ.com | AI culturally adapts images/video/marketing visuals for each market. | Adtech, AI Gen Media | Ad creative localization; a feature OM could offer. |
| Mirror Mirror AI | SR006 | https://mirrormirrorai.com | Marketplace to license model likeness; brands generate campaign imagery with real people. | AI Gen Media, Marketplaces | AI creative for ads and lookbooks with licensed talent. |
| FLORA | SR004 | https://florafauna.ai | "Cursor for creatives": agentic canvas for image/video generation workflows. | Creator Economy, AI Gen Media | Creative generation tool; could be a plugin or a competitor for the creative step. |
| Reelful | SR007 | https://www.reelful.app | Personal video-editing agent: raw footage to ready-to-post content. | AI Gen Media, Creator | Video content creation for SMB posting; overlaps OM creative and social. |
| Hotbox | SR006 | https://hotbox.app | "Clay for social commerce": finds and enriches buyers from likes/comments/DMs and converts pipeline agentically. $450K ARR. | Sales/GTM, AI Agents | Lead gen/outreach from social signals; overlaps OM leads. |
| Cluster | SR007 | https://getcluster.ai | MCP infrastructure consolidating GTM tools for agents driven from Claude/Codex; $260K ARR in 11 weeks. | AI Agents, GTM | MCP-based GTM tooling; same API+MCP direction as Render and OM assistant. |
| Nexor AI | SR007 | https://www.getnexor.ai | Revenue agents (voice and chat) for reactivation, upsell, onboarding; $2.5M ARR, 270 clients. | AI Voice, GTM | Outbound/lifecycle agents; overlaps OM email/SMS. |
| Saru | SR007 | https://hellosaru.com | Brand-voice customer agents on iMessage/Instagram across the customer journey. | Adtech/MarTech, AI Agents | Conversational CRM/DM channel; overlaps OM messaging and social inbox. |
| Sirius | SR006 | https://thesirius.ai | AI retention platform for subscription companies. | Sales/GTM | Lifecycle/retention messaging; adjacent to OM email/SMS. |
| Amdahl | SR006 | https://www.amdahl.ai | AI context layer over messy GTM data and channel performance. | AI Infra, GTM | Measurement/analytics context for GTM; B2B enterprise, not SMB. |
| Limy AI | SR005 | https://limy.ai | Brands control agent interactions in the agentic web; optimize AI storefronts (raised $10M Jan 2026 per a web search result, unverified). | AI Agents, Adtech | AEO/GEO, matches OM SEO/AEO surface. |
| Loops AI | SR006 | https://loopsai.com | AI-native commerce OS: product enrichment, AI search, shopping and support agents. | Commerce, AI Agents | AEO/commerce-search side; adjacent for ecommerce users. |
| Marlo | SR004 | https://marlo.today | AI talent manager that handles inbound creator brand deals from inbox/DMs. | AI Agents, Creator | Influencer-deal inbox automation; supply side of influencer marketing. |
| Rehearsals | SR004 | https://www.runrehearsals.com | Predict customer behavior by simulating real people (own model/panel). | AI Agents, Adtech | Pre-launch creative/message testing; could slot into OM measure step. |
| Primitive Labs / Tenera | SR007 | https://primitivelabs.ai / https://trytenera.ai | Simulated-human models predicting user reaction before launch. | AI Agents, Dev Tools | Same idea as Rehearsals, aimed at product more than marketing (guess). |
| Nexad | SR004 | https://www.nex.ad | Real-time context-aware native ads inside chatbots and AI apps. | AI Agents, Adtech | New ad inventory (AI apps); a possible future ad network for OM. |
| Simula | SR006 | https://simula.ad | Native interactive ad formats for AI apps (5M+ DAU integrations). | AI Agents, Adtech | Same as Nexad: new network/surface to launch ads on. |
| Runware | SR001 | https://runware.ai | Unified low-cost API for image/video/audio generation. | AI Infra | Candidate creative-generation vendor behind OM plugins. |

## Tier 3: tangential (games UA, creator tools, general GTM)

| Name | Cohort | Website | One-liner | Category | Why relevant |
|---|---|---|---|---|---|
| Adzap | SR003 | https://zap.ad | Player-acquisition and attribution for PC/console games ("AppLovin for PC"). | Gaming, Adtech | Game UA ad network and attribution; niche vertical. |
| Quago | SR002 | https://www.quago.io | Detects cheaters and fake traffic inflating UA campaigns. | Gaming, Adtech | Fraud detection for UA; measurement-adjacent. |
| Dare Drop | SR002 | https://daredrop.com | Creator-driven game marketing on Twitch/YouTube/TikTok, 4x views per dollar vs agencies. | Adtech, Gaming | Influencer campaigns for games. |
| Eclipsa AI | SR003 | https://messengage.ai | WhatsApp conversational commerce for game publishers. | Gaming, Adtech | Messaging commerce; narrow vertical. |
| Windwalk (Harbor) | SR001 | https://www.harbor.gg | Enterprise community platforms for fandoms; collects social data for campaigns. | Adtech, Creator | Community/social data for marketers; enterprise. |
| Aghanim | SR002 | https://aghanim.com | Commerce, live-ops and community engagement for mobile games. | Gaming, Fintech | Player engagement/D2C store; tangential. |
| Neon | SR001 | https://www.neonpay.com | D2C payments/commerce for games. | Gaming, Fintech | Monetization, not acquisition. |
| VRL | SR003 | https://vrl.games | Viral mobile games from the NGL team. | Gaming | Virality know-how only. |
| Oasiz | SR006 | https://www.oasiz.ai | Social distribution platform for AI-native software; 10M organic TikTok views. | Gaming, Creator | Organic-distribution playbook, not a tool. |
| Atrios | SR005 | https://www.atrios.com | "Rewarding tastemakers" (AI Agents, Sales/GTM); description is one line. | AI Agents, GTM | Likely referral/creator rewards (guess). |
| BotBot | SR005 | https://botbot.com | Editable AI behavior with A/B tests tied to conversion/retention. | Dev Tools, Enterprise | Experimentation on AI agents, not ads. |
| Emanate | SR006 | https://emanate.ai | AI revenue engine for industrial materials companies. | GTM, Industrial | Vertical sales automation. |
| Othello | SR007 | https://othello.ai | Real-time AI prompts for B2B sales calls. | Sales/GTM | Sales, not marketing. |
| Layerpath | SR004 | https://www.layerpath.com | Product walkthroughs and training videos, styled to brand. | Sales/GTM | Content tooling. |
| Cartsy | SR007 | https://www.cartsy.com | Agentic social-commerce layer: shoppable creator storefronts/agent inside Instagram/TikTok. | Creator, Commerce | Social commerce, tangential. |
| Spun Labs | SR007 | https://spunlabs.co | Credit card/underwriting for creators. | Creator, Fintech | Not marketing. |
| Alia | SR007 | https://usealia.com | Agents coordinating teams to company goals. | AI Agents | Generic; likely not marketing (guess). |

## Counts

Tier 1: 5. Tier 2: 18 rows (19 companies counting Primitive Labs and Tenera separately). Tier 3: 16. Total flagged: about 40 of 321.

## Top 10 to deep-dive (closest to OM/Render first)

1. Baro (SR007): AI GM for consumer brands, same outcome-executing pitch.
2. Bounty (SR007): outcome-priced marketing tasks for SMBs, same buyer.
3. Clouted (SR003): content-to-distribution growth system.
4. doublespeed (SR005): autonomous social creators at scale.
5. Variant, variantnow (SR006): adaptive landing pages / AI websites.
6. Lazyweb (SR007): AI growth team, growth-exec founders, fast ARR.
7. Cluster (SR007): MCP-first GTM tools, same agent+MCP surface.
8. Limy AI (SR005): AEO/GEO.
9. Hotbox (SR006): social-signal lead gen and outreach.
10. Nexor AI (SR007): revenue agents with real ARR; messaging/lifecycle overlap.

Honorable mentions: Nexad and Simula (AI-app ad networks), Rehearsals (creative prediction), Nativ and Mirror Mirror (AI ad creative), Reelful (video).
