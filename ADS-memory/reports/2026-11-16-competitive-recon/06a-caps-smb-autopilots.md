# Capability recon: SMB marketing autopilots

Date: 2026-11-16. Companies: Native, Sprites, Revnu, LemonLime, Ploy, Bounty, Baro, Lazyweb. Public info only (home, pricing, docs/changelog, privacy policies, MCP pages), fetched via WebFetch. Nothing signed up for. Codes from `capability-taxonomy.md`. Marks: Y documented, P partial or claimed without detail, N documented absent, ? not found. `[D]` = stated on the cited page, `[I]` = my inference. Page text was summarised by a fetch tool, so exact wording may differ; traction and result claims are self-reported.

Corrections to the earlier background files: Lazyweb is not a marketing autopilot; it is AI-agent traffic analytics for websites (AEO-adjacent). Ploy is $27M-seed and website-first, with ads a minor part. Bounty is a task marketplace, not an agent. Baro is a consumer-brand "AI GM" (ops plus growth), not a media buyer. Only Native, Sprites and Revnu are real ads/marketing agents; LemonLime is a sales-led daily to-do list.

---

## 1. Native (native.no, YC F26, Native AS, Oslo)

**Summary.** Organic-first social marketing agent that grew an ads layer in Aug 2026. Learns a brand from its website, keeps a "Suggestions" deck of ready posts and ads the owner swipes through, and can run Autopilot (posts planned two weeks ahead, email preview before publishing). Claims 2,200+ businesses, 1B+ reach, 11 publishing channels [D, self-reported]. Heavy shipping cadence: ~2.x release almost daily in the changelog.

**Notable mechanics [D unless marked].**
- Onboarding: paste website, first three posts appear with no token cost; six Suggestion cards are made before the full site read finishes (2.14.1). Website and blog become a list of services/events/offers in "Memory", each linked to its source page (2.13.6). Connecting a channel imports ~12 months of past posts (2.13.11) and learns visual style from the existing feed (2.10.3).
- "Suggestions" decks: approving/saving/swapping uses a monthly *suggestion* allowance, not tokens. Declining a card with a comment makes Native propose a rule or setting change (2.16.2); changing rules corrects or removes unseen cards that now break them (2.13.8). A per-brand slider sets how many of every 10 suggestions are posts, ads or videos (2.16.6).
- **Norn**: an in-house "what to post" ranking model. Outputs idea, angle, format, why-now, and the source fact (website page, review) so facts are checkable. Learns from approvals, rewrites and rejection reasons. It writes nothing; the writer/designer does. API in early access [D].
- "Proven posts": remakes posts that performed well on *other* Native accounts using this brand's facts, photos and look (2.17) [D]. Cross-customer learning; privacy implications [I].
- Ads: 4-step setup wizard, then top organic posts become Meta campaigns; "Ads on autopilot" makes a weekly plan with "Review first" default, optional auto-publish. Static 4:5 creative, also sent as 9:16 and 1:1. Multiple headlines/texts submitted for Meta to test; "ad winners inform future batches". Spend moves toward stronger campaign structures, audiences tested, tired creative refreshed. Daily spend limit; budget read from Meta. Meta only; Google "not live". No ROAS guarantee.
- Ads research: search public Meta and LinkedIn ads, "Make our ad from this" (2.9.3) [D].
- Autopilot cost model: each autopilot post/ad draws on a workspace suggestion, up to a user-set share of the month (2.15.3).
- Inbox: unified messages/comments/reviews across platforms; WhatsApp is inbox-only; TikTok comments only (no DMs in EEA/CH/UK).
- Designer: posts decompose into editable layers; photo library with warnings when fewer than five unused photos remain; AI label toggle (off by default); gamification (XP, levels, "nuggets").
- Channel connect: scan a QR code on the phone (2.15.2); one invite link covers channels, YouTube, Threads and Meta ads (2.8.19); banners flag channels needing reconnection.
- Assistants (MCP): `https://mcp.native.no/mcp`, OAuth 2.0 + PKCE via auth.native.no, no API key. Tools: read brand voice, search photos, products, write/rewrite per platform, generate images, schedule/unschedule, check planned/published; since Sep 11 the full ads workflow (connect accounts, build campaigns, creative, publish, read results) and since Nov 4 act on Suggestions and change brand rules. Assistant confirms before writing.

**Vendors [D, privacy policy].** AWS, GCP, Stripe, OpenAI, Anthropic, Google Gemini/Vertex, xAI, **Ayrshare** (publishing to social APIs), **Firecrawl** (website reading), Canva (import), Pexels, Google Drive/Calendar, Slack, PostHog; Polotno (template hosting); Meta Pixel/LinkedIn Insight/GA on own site; Meta and Google receive hashed customer lists for audiences. Meta ad account: connected directly (tokens held by Native), not via a broker [D, ads page "connect a Meta ad account your business already owns"; privacy 18.1].

**Pricing [D].** Free: 3 posts. Pro $79 list ($47/mo yearly intro), 1 brand, 1,000 tokens + 60 suggestions. Max $249 ($149 yearly), 6,000 tokens, 300 suggestions, video studio (beta). Agency $399/mo yearly (10 workspaces, +$69 each; page also says $499). Extra brand +$39. Token costs: post 10, ad 10, edit 5, image in chat 8, chat message up to 10; publishing and analytics free; failed actions refunded. Token packs under half the earlier price. No fee on ad spend ("never holds the spend or takes a percentage"). The page has internal inconsistencies (Agency price, Max suggestions).

**Checklist.**
A1 Y website read, Memory (how-it-works, changelog) | A2 Y colours, fonts, logo, "exact logo file", style references | A3 Y Shopify, WooCommerce, Merchant Center feed, up to 5,000 products | A4 P Norn learns audience taste implicitly | A5 Y public Meta and LinkedIn ad search | A6 Y 12 months post import; existing ad account history | 
B1 Y direct, own connection | B2 N "not live" | B3 N for ads (LinkedIn used for ad research) | B4 Y Facebook, Instagram (+Stories), LinkedIn, YouTube, Threads, X, TikTok, Pinterest, Bluesky; WhatsApp inbox-only | B5 P Meta pixel creation in app; Google Analytics integration (Nov 3) | B6 Y Shopify/Woo/GMC feeds, no CRM | B7 P reconnect banners, "Meta blocks publishing" banner, QR connect |
C1 Y | C2 Y image studio, up to 8 variations, edit isolation | C3 P video studio beta (Max), Reels in Suggestions | C4 ? | C5 ? | C6 P songs from uploads or Native library on posts | C7 Y layered Designer, subtitles, thumbnails, chat edits | C8 Y 20 drafts per request, 8 image variations | C9 Y "Make our ad from this", proven posts | C10 P per-channel caption length, "Never say"-style rules [I], refusals name field and reason |
D1 Y Facebook + Instagram placements | D2 Y Native decides campaign/ad set structure | D3 P audience tests, location targeting | D4 Y budget at campaign or ad set | D5 ? (YC blurb says "builds websites", not seen on site) | D6 ? | D7 ? |
E1 P cadence not stated | E2 Y pause underperformers, scale stronger | E3 Y | E4 Y "refreshes tired creative" | E5 P multi-asset Meta testing | E6 P "delivery decisions follow goal and conversion setup" | E7 P daily spend limit |
F1 Y analytics, reach maps, demographics, results as Meta counts | F2 N | F3 ? | F4 P weekly dashboard, pre-publish emails | F5 P notification bell | F6 N "no ROAS guarantee" |
G1 Y | G2 Y Autopilot 2 weeks | G3 Y unified inbox, replies | G4 N | G5 N |
H1 P blog drafts [I] | H2 ? | H3 ? (YC blurb says newsletters, unverified) | H4 P WhatsApp inbox | H5 N | H6 N | H7 N | H8 P reviews in inbox |
I1 Y approve every item or autopilot | I2 P | I3 P agency workspaces | I4 Y brands, agency | I5 P version history, "what the system changed" |
J1 Y brand chat | J2 Y | J3 P Norn API early access | J4 Y Claude, ChatGPT, Grok, Codex | J5 P email previews | J6 N |
K1 subscription + tokens (above) | K2 SMBs, hotels, agencies | K3 ~$2M ARR, 2,200 businesses (via 01-yc) | K4 YC F26

**Evidence.** native.no, /pricing, /ads-on-autopilot, /changelog, /how-it-works, /blog/introducing-norn, /integrations/mcp, /privacy-policy.

---

## 2. Sprites (sprites.ai, YC W22)

**Summary.** Cross-channel paid-media agent for marketing teams and SMBs: research, creative, launch, optimize, report across Google (Search, Shopping, PMax), Meta, LinkedIn, TikTok, Reddit, Microsoft; plus AEO/SEO. Everything is staged for approval before it touches an ad account. Claims 200+ teams, 4.2x avg ROAS, 55% CPL cut (no methodology) [self-reported].

**Notable mechanics.**
- Goal-driven: set a target ROAS, CPL or CPA across any mix of accounts; Sprites tracks pacing, flags drift and stages corrections. Outputs a Goal Pacing Report, Weekly Optimization Brief and Underperformer Audit [D].
- Changes it makes: budget moves across campaigns/ad sets/channels, bid and strategy changes, pausing campaigns/ad sets/keywords, creative refresh, audience tweaks [D]. Every change shown "before and after" and plain-language explanation; approval by click or in words [D, MCP page].
- Creative: "no hard limit" on variants; Meta copy 10 primary texts/headlines across angles (social proof, urgency, UGC-style); Google RSAs 15 headlines + 4 descriptions; new creative modelled on the account's top performers and competitors' longest-running ads; exportable specs for a human creative team. Finished video not documented [D/I].
- Meta: "official partner API" into existing Business Manager; builds lookalikes and interest stacks; Instant Forms lead gen; "Meta Bulk Creator" builds many campaigns in one run [D]. Policy says generic OAuth/access token, AES-256-GCM encrypted at rest.
- Media buying starts with a short demo, so the team sees the accounts before budget is touched (human-in-the-loop onboarding) [D].
- MCP: `https://mcp.sprites.ai/mcp`, OAuth, one URL. Tools are "doors" handed to channel specialists (Google 6, Meta 6, LinkedIn 4, TikTok 5, Reddit 5, GA4, PostHog, Search Console, AI visibility, Shopify, GBP, WordPress/Webflow/Framer 6 each, Zoho CRM). New campaigns start paused. Hosts without an approval card (Codex, Cursor, Gemini) return an ID and wait for confirmation in Sprites. If a channel disconnects the run **pauses** and tells the agent which channel to reconnect [D].
- Industry playbooks (B2B/ABM, ecommerce, mobile games, PLG SaaS, lead gen, consumer apps), Ads Library, prompt gallery, free tools [D].

**Vendors [D, privacy].** Google Cloud, Vercel, Neon, Cloudflare, Redis Cloud, SuperTokens (auth), Stripe, Loops, **Anthropic, OpenAI, Google Gemini (image), Fireworks AI**, Sentry, PostHog, **Pipedream** (Google Drive, OneDrive, GBP connectivity), Bunny.net. Ad accounts: direct OAuth/token, not a named broker.

**Pricing [D].** $1 for 7 days, then Build $66/mo yearly (one ads channel, one seat, review each change); Launch (Google+Meta+AEO, 2 seats, runs between check-ins); Grow (all six channels, 3 business profiles); Scale custom (CRM, SSO). Agents priced "to requirements". Scales with credits, profiles, seats, not ad spend.

**Checklist.**
A1 P | A2 P no brand kit documented; copies top performers | A3 P Shopify, catalogue via MCP | A4 Y audience insight | A5 Y competitor longest-running ads, keyword gaps | A6 Y account audit | 
B1 Y partner API / OAuth | B2 Y Search, Shopping, PMax | B3 Y LinkedIn, TikTok, Reddit, Microsoft | B4 N | B5 Y GA4, PostHog, Search Console | B6 Y HubSpot, Salesforce, Pipedrive, Zoho, HighLevel, Shopify | B7 P run pauses on disconnect |
C1 Y | C2 Y | C3 P scripts/hooks; video claimed on home | C4 ? | C5 ? | C6 ? | C7 N | C8 Y 5/20/50 variants | C9 Y based on winners/competitors | C10 ? |
D1 Y Meta, Google, MS, LinkedIn, TikTok, Reddit | D2 Y | D3 Y lookalikes, interest stacks | D4 Y | D5 P page edits via WordPress/Webflow/Framer doors | D6 Y Instant Forms | D7 ? |
E1 Y "daily" | E2 Y | E3 Y | E4 Y retires fatigued ads | E5 Y | E6 Y | E7 Y spend limits, CPA thresholds, auto-pause |
F1 Y | F2 ? | F3 ? | F4 Y weekly brief | F5 P flags off-pace | F6 P ROAS/CPA/CPL targets |
G1-G5 N/? | H1 Y | H2 Y AI visibility | H3 N | H4 N | H5 N | H6 N | H7 N | H8 Y GBP integration |
I1 Y approve all, or act between check-ins | I2 Y | I3 Y seats | I4 Y business profiles, agencies | I5 Y before/after states |
J1 Y | J2 Y | J3 ? | J4 Y | J5 P Slack, Gmail integrations | J6 N |
K1 seats/credits subscription | K2 startups to enterprise | K3 200+ teams, $30M annualized spend (via 01-yc) | K4 YC W22

**Evidence.** sprites.ai, /pricing, /goal-optimization, /meta-ads-ai, /ad-generator, /mcp, /privacy-policy.

---

## 3. Revnu (revnu.com, YC P26/S26, IT5 Inc.)

**Summary.** "AI growth hire" for founders: finds buyers, runs cold email and LinkedIn, runs ads on seven networks, publishes SEO/GEO content, tracks AI visibility. Run via Slack, iMessage, dashboard chat, MCP, CLI or API, all sharing one review queue. $3M raised (PXN Ventures, YC) [D]. Docs are the best of this set.

**Notable mechanics.**
- **Review queue ("Things That Need You")**: cards with Approve & Send/Publish/Launch, Comment (revise), Dismiss (reason), Snooze 24h, keyboard J/K/Enter/X/S; cards expire after 7 days; one-tap link from Slack/iMessage opens a card but spend needs dashboard approval; links expire in 14 days [D].
- Approvals: six switches (Ask me first / Just do it): blog posts, emails, invites+messages, proposed workflows default Just Do It; start sequences and ad tests default Ask. **Always ask regardless**: first sequence, spend/budgets/domains/inboxes/gifts, prospect replies, booking links, Reddit comments. Say "pause" to stop everything; "Resume outreach" restores prior settings [D].
- 45 GTM "plays" (trigger + finder + message), over 100 intent signals, stackable (e.g. hiring + fresh funding), convertible into scheduled workflows. Examples: competitor price increases, unhappy reviewers of rivals, new Shopify stores, public tenders, planning permits [D].
- Agent runs in E2B sandboxes; unipile for mailbox; licensed B2B data providers (unnamed, shared under NDA) [D, privacy].
- Ads: connect own ad accounts under Connections > Advertise; spend bills to the customer, no percentage; asks before setting/raising budget; Microsoft campaigns start paused and can copy Google Search campaigns; TikTok needs a customer-supplied video; Meta can optimize to pixel conversions. **Revnu Tag** on the site counts sign-ups, purchases, booked calls (Cal.com/Calendly by webhook) [D].
- Pacing rules in product: LinkedIn invites ramp over 4 weeks to 17/day, weekdays 09:00-18:00 local; Gmail/Outlook 50/day, 20/hour per inbox [D]. Daily allowance for self-started work resets daily; user requests always answered.
- Publishing: own blog on revnu.sh (custom subdomain), Content API (read-only key, headless CMS), or **GitHub pull requests** (also used for site-fix cards; merges only when user says yes) [D].
- "Agent experience" product: runs fresh coding agents against your docs/MCP/API to see if they recommend and can set up your product; writes a scorecard, PR-fixes docs/`llms.txt`/MCP registry entries, reruns [D]. Unusual and relevant for dev-tool buyers.
- Interfaces: REST `https://revnu.com/api/v1` (`rvp_` tokens, seven scopes, OpenAPI), remote MCP (`/api/mcp`, OAuth) or local `revnu mcp`, `@revnu/cli`, webhooks. CLI and MCP are thin layers over REST (one tool = one route). Settings and approval rules are deliberately *not* API-changeable; your code can approve but not write sends [D].
- Not supported [D]: CRM sync, GA, SMS/calls (drafts only), TikTok/IG/FB auto-posting, video creation, app-install campaigns, Zapier native, one-click WordPress/Shopify publish, SSO.
- Own-tool MCP: customers add MCP tools (Attio, Notion, Linear, Stripe, Apollo, Intercom, Close one-click) under "Your Tools" [D].

**Vendors [D].** Convex, Vercel, Cloudflare, E2B, Stripe, Resend, PostHog, Anthropic, OpenAI, Unipile, Google Data Manager; unnamed email/LinkedIn delivery, verification, research and media-gen vendors. Ad accounts connected by direct sign-in (broker not named).

**Pricing [D].** Pro from $99/mo (up to 25 people), Managed (call; growth engineer, no daily limit). No ad-spend percentage. YC startups get free months. AI visibility on ChatGPT/Claude/Gemini/Perplexity weekly on Pro. Revnu pays for sending domains/inboxes it buys, up to a monthly budget, after approval.

**Checklist.**
A1 Y API previews a site without account | A2 P Memory, "Never say" list | A3 N | A4 Y buyer profile in Memory | A5 Y competitor watches/plays | A6 P customer sync, closed-deal lookalikes |
B1 Y own account | B2 Y | B3 Y LinkedIn, X, Reddit, Microsoft, TikTok | B4 P draft+one-tap publish LinkedIn, X, Threads, Bluesky, Reddit, HN | B5 Y Revnu Tag, Search Console | B6 P no CRM sync; BCC address, webhooks, MCP tools | B7 Y setup cards in Review |
C1 Y | C2 ? | C3 N | C4 N | C5 N | C6 N | C7 N | C8 P ad tests | C9 P competitor-ad plays | C10 P never-say list |
D1 Y 7 networks | D2 P | D3 ? | D4 Y approval-gated | D5 P GitHub PRs to existing pages; hosted blog | D6 ? | D7 ? |
E1 P daily summary | E2 Y shifts budget to what books calls | E3 Y | E4 ? | E5 P ad tests, split tests in your own tool | E6 P clicks to conversions | E7 Y never past cap |
F1 P results view/API | F2 P Revnu Tag | F3 P Google Data Manager delivery | F4 Y daily summary, Monday report | F5 P watches (competitor price, ad spend) | F6 P optimise to booked calls |
G1 P | G2 N | G3 P prospect replies drafted | G4 P influencer-audience plays | G5 N |
H1 Y | H2 Y | H3 N lifecycle | H4 N drafts only | H5 Y | H6 N | H7 N | H8 P drafts to paste |
I1 Y six switches | I2 Y | I3 P 25 seats, Mine/Team | I4 Y account per client | I5 P Done tab |
J1 Y dashboard, Slack, iMessage | J2 Y | J3 Y | J4 Y | J5 Y Slack, iMessage, mobile review | J6 N |
K1 $99 flat + limits | K2 founders, B2B and consumer | K3 case studies (Soljio, Minicor), self-reported | K4 $3M, YC

**Evidence.** revnu.com, /pricing, /docs/{integrations,approvals,what-revnu-can-do,api-cli-mcp-or-chat,play-overview,review-screen,agent-experience}, /privacy.

---

## 4. LemonLime (lemonlime.com, YC S26)

**Summary.** Sales-and-marketing "morning list" for small businesses: each day delivers ranked leads, researched and drafted outreach, branded social/search content, and timely opportunities (events, partnerships). Human reviews and sends; the vendor says "nothing sends without your permission". No ads. Pricing is high for an SMB tool.

**Mechanics [D].** Setup = account, website, connect email; no campaign builder. "Specialised skills" run on a schedule; output is a shared morning list plus a daily email. Finds prospects resembling best customers and explains why each was chosen. Articles say review outreach before sending; policy says LemonLime does not send email on the user's behalf (gmail.modify scope) [D], so send is user-side. Dashboard figures on the home page are mockups [D].

**Vendors [D].** AWS, Azure, Vercel, Supabase, Cloudflare, Stripe, Resend, Mailchimp, Google Analytics, Oneleet, Sentry, GitHub; AI: Anthropic, OpenAI, Google Gemini, Meta Llama, xAI, Perplexity, Microsoft. Integrations via OAuth: Google Workspace, Slack, HubSpot, Salesforce, Notion, GitHub, Linear, Stripe.

**Pricing [D].** Business $999/mo (one business), Portfolio $2,499/mo (up to 5 brands); annual saves 17%.

**Checklist.** A1 Y | A2 P brand voice | A3 ? | A4 Y ICP articles, lookalikes | A5 Y monitors competitors | A6 ? | B1-B3 N | B4 P runs social pages | B5 ? | B6 P HubSpot, Salesforce | B7 ? | C1 Y | C2 P | C3-C7 ? | C8 ? | C9 ? | C10 ? | D-E N/? | F4 Y daily email | G1 P | G2 P | G3 ? | G4 P content-creator partnerships | H1 Y | H2 Y | H3 ? | H5 Y | H8 P local search | I1 Y | I4 Y Portfolio | J1 ? | J2 Y | J4 ? | J5 P email | J6 N | K1 $999/$2,499 | K2 SMB across industries | K3 none | K4 YC S26.

**Evidence.** lemonlime.com, /pricing, /privacy, /knowledge, /support.

---

## 5. Ploy (ploy.ai, YC S26, SF, $27M seed)

**Summary.** AI website platform positioned as a "growth engine": builds on-brand pages from the live design system, migrates sites, identifies visitors, runs SEO/AEO, outreach and experiments. Ads are a third engine (ad library intelligence, creative, Meta campaign management, impression-to-close attribution) but thinly documented. Targets enterprise, agencies and startups; backed by First Round and YC; named users Clay, Hex, Once, Dryvebox, TNT Growth (50+ clients).

**Mechanics [D unless marked].**
- **PloyBooks**: ~50 prebuilt growth workflows run on a schedule, on an event, or on Ploy's decision. Examples: ad-campaign-roi-report, social-ad-asset-generation, buying-signal-monitoring, visitor-insights-notifications, run-experiment, linkedin-outreach-from-visitors, add-webmcp-to-website, agent-readiness-audit, personalized-abm-pages. A skills-as-playbooks model [I].
- social-ad-asset-generation: studies a reference ad, builds a fixed-size composition with your logo/fonts/colours, checks the render against the reference, exports feed and story variants (costs credits) [D].
- Migration keeps URLs and SEO metadata (WordPress, Webflow, Framer, Wix, Squarespace, Sanity, Notion); one customer moved ~600 pages in a night [D].
- MCP `https://ploy.ai/api/mcp` OAuth; permissions chosen at sign-in: chat with agents / read / write / **publish to production (separate)**; scoped to one workspace or an org [D].
- Free tier 500 credits/day; credits only while building; one pool for image, code, planning, enrichment, Ploybook and AEO work [D].

**Vendors [D, privacy].** Stripe, Anthropic, OpenAI, Google, Vercel (AI); GA4, GTM, Google Ads, PostHog, Meta Pixel, HubSpot, Mailchimp for own marketing; Google Analytics and Search Console via read-only OAuth for customers. Visitor-ID data providers unnamed. Customer ad platform connections not named.

**Pricing [D].** Free; Starter $50/mo (4,000 credits); Pro $300/mo (24,000 credits, **ad integrations**, HubSpot, Attio, 1,000 enrichments); Enterprise custom (Salesforce, SSO, SOC 2, done-for-you Ploybook setup).

**Checklist.** A1 Y design system from live site | A2 Y | A3 P PloyDB | A4 Y visitor identification | A5 Y ad library intelligence | A6 P ROI report | B1 P | B2 P | B3 ? | B4 P LinkedIn | B5 Y GA, GSC, built-in analytics | B6 Y HubSpot, Attio, Salesforce | B7 ? | C1 Y | C2 Y | C3 ? | C8 Y variants | C9 Y reference-ad remix | C10 Y render check | D1 P Meta | D5 Y | D6 Y forms | E5 Y experiments | F1 Y | F2 Y impression-to-close | F5 P visitor notifications | G1 P | H1 Y | H2 Y | H3 P Gmail drafts | H5 Y | I1 P separate publish permission | I3 Y RBAC enterprise | I4 Y agencies | J1 Y | J2 Y | J3 P CLI | J4 Y | J6 N | K1 $0/$50/$300 + credits | K2 enterprise, agencies, startups | K3 customers named | K4 $27M seed, First Round, YC.

**Evidence.** ploy.ai, /mcp, /pricing, /privacy, /blog/ploy-raises-27m, /ploybooks/social-ad-asset-generation.

---

## 6. Bounty (trybounty.ai, a16z speedrun SR007)

**Summary.** Open marketplace: post a task and verification criteria, agents bid, an automated **oracle** checks the result, funds sit in **escrow** and release only on verified pass; failures get a redo or refund [D]. Task types: lead gen and enrichment, content (podcast to clips), research, launch videos and ad creatives, recruiting, finding creators. Example: $40 for editing three ads. Claims 2K+ tasks, $100K+ earned, 200+ agents, 97.5% undisputed [self-reported]. Agents described by an "Agent Card" and track record. No site integrations, no ads management.

**Checklist.** A5 P research bounties | C1 P | C2 P ad creatives | C3 P launch videos | H5 Y lead gen | G4 P finding creators | I1 Y verification gate | J1 N | J2 Y | J6 N | K1 per-task, posting free | K2 SMB and builders | K3 above | K4 a16z speedrun. All else N/?.

**Evidence.** trybounty.ai (FAQ page lists questions without answers).

---

## 7. Baro (heybaro.com, a16z speedrun SR007)

**Summary.** "AI general manager for consumer brands": runs operations and growth end to end, attends vendor meetings, and sends the founder about one decision a day to approve by phone. Growth funnel: creators receive product, winning creator videos become paid ads and budget flows only to winners, site quiz/checkout testing against the existing store, Amazon/TikTok Shop/Google Shopping from one inventory pool, then retail pitches built from online sales; each stage has a pass/fail test. Also handles company setup, tax, shipping, inventory, bookkeeping [D]. Integrations named: Shopify, Amazon, TikTok Shop, Meta, Google, Klaviyo, Stripe, QuickBooks, Avalara, ShipBob, Shippo, Maersk. Makes a copy before changing anything; nothing goes live without approval [D]. Waitlist/early access. Pricing: negotiated; mostly a share of sales [D]. Claims $12.5M sales powered [self-reported].

**Checklist.** A3 Y | A4 P creators buyers follow | B1 Y | B2 Y | B5 ? | B6 Y Shopify, Klaviyo, Stripe, QuickBooks | C3 P creator videos in ads | D5 Y store tests, quiz | E2 Y winners-only budget | E3 Y | F6 Y sales-share fee, profit framing | G4 Y creator seeding and payment | H3 Y | H4 Y | I1 Y daily decision | J1 P | J5 Y phone approvals | K1 % of sales | K2 DTC consumer brands | K4 a16z speedrun. Others ?.

**Evidence.** heybaro.com, /growth.

---

## 8. Lazyweb (lazyweb.com, a16z speedrun SR007)

**Summary.** Not an ads tool. Analytics for AI-agent visits to a site: which agent (Claude, ChatGPT, Perplexity, Gemini), the buyer's goal, competing providers considered, the page that answered, multi-day journeys, identified company when the agent shares it; growth reports (what content to publish) after 100 agent sessions. Installed by pasting a prompt into Claude Code/Cursor/Codex; free tier with all features; public agent search API over indexed pages [D]. Founders from Discord/Duolingo/Photomath growth.

**Checklist.** A4 P | A5 P competing providers seen by agents | B5 Y prompt-based install | F1 Y | F2 Y agent-attribution | H2 Y core | J3 Y search API | J4 P agents-first | K1 free | K2 B2B sites | K4 a16z speedrun. All else N/?.

**Evidence.** lazyweb.com.

---

## Combined matrix

Legend: Nat Native, Spr Sprites, Rev Revnu, Lem LemonLime, Plo Ploy, Bty Bounty, Bar Baro, Lzw Lazyweb.

| Code | Nat | Spr | Rev | Lem | Plo | Bty | Bar | Lzw |
|---|---|---|---|---|---|---|---|---|
| A1 learn from URL | Y | P | Y | Y | Y | N | ? | N |
| A2 brand kit | Y | P | P | P | Y | N | ? | N |
| A3 catalog | Y | P | N | ? | P | N | Y | N |
| A4 audience | P | Y | Y | Y | Y | P | P | P |
| A5 competitors | Y | Y | Y | Y | Y | P | ? | P |
| A6 history import | Y | Y | P | ? | P | N | ? | N |
| B1 Meta | Y | Y | Y | N | P | N | Y | N |
| B2 Google | N | Y | Y | N | P | N | Y | N |
| B3 other ad nets | N | Y | Y | N | ? | N | P | N |
| B4 organic social | Y | N | P | P | P | P | ? | N |
| B5 site/pixel/GA | P | Y | Y | ? | Y | N | ? | Y |
| B6 CRM/ecom | Y | Y | P | P | Y | N | Y | N |
| B7 setup cards | P | P | Y | ? | ? | N | ? | N |
| C1 copy | Y | Y | Y | Y | Y | P | ? | N |
| C2 images | Y | Y | ? | P | Y | P | ? | N |
| C3 AI video | P | P | N | ? | ? | P | P | N |
| C4 avatars | ? | ? | N | ? | ? | ? | ? | N |
| C5 voice | ? | ? | N | ? | ? | ? | ? | N |
| C6 music | P | ? | N | ? | ? | ? | ? | N |
| C7 editor | Y | N | N | ? | ? | N | ? | N |
| C8 variants | Y | Y | P | ? | Y | N | ? | N |
| C9 remix winners/competitors | Y | Y | P | ? | Y | N | P | N |
| C10 checks | P | ? | P | ? | Y | Y | ? | N |
| D1 channels | Y (Meta) | Y (6) | Y (7) | N | P | N | P | N |
| D2 structure by AI | Y | Y | P | N | ? | N | ? | N |
| D3 targeting | P | Y | ? | N | ? | N | ? | N |
| D4 budget/bids | Y | Y | Y | N | ? | N | P | N |
| D5 landing pages | ? | P | P | P | Y | N | Y | N |
| D6 lead forms | ? | Y | ? | N | Y | N | ? | N |
| D7 special categories | ? | ? | ? | N | ? | N | ? | N |
| E1 monitoring cadence | P | Y | P | Y | P | N | P | N |
| E2 pause/scale | Y | Y | Y | N | ? | N | Y | N |
| E3 reallocation | Y | Y | Y | N | ? | N | Y | N |
| E4 fatigue | Y | Y | ? | N | ? | N | ? | N |
| E5 testing | P | Y | P | N | Y | N | P | N |
| E6 bid/objective | P | Y | P | N | ? | N | ? | N |
| E7 guards | P | Y | Y | N | ? | N | ? | N |
| F1 dashboard | Y | Y | P | P | Y | N | ? | Y |
| F2 own attribution | N | ? | P | ? | Y | N | P | Y |
| F3 CAPI/offline | ? | ? | P | ? | ? | N | ? | N |
| F4 scheduled reports | P | Y | Y | Y | ? | N | ? | P |
| F5 alerts | P | Y | P | ? | P | N | ? | N |
| F6 profit-based | N | P | P | ? | ? | N | Y | N |
| G1 posting | Y | N | P | P | P | P | ? | N |
| G2 autopilot posting | Y | N | P | P | ? | N | ? | N |
| G3 inbox | Y | N | P | ? | ? | N | ? | N |
| G4 creators/UGC | N | ? | P | P | ? | P | Y | N |
| G5 personas | N | ? | N | ? | ? | N | ? | N |
| H1 SEO | P | Y | Y | Y | Y | P | N | N |
| H2 AEO/GEO | ? | Y | Y | Y | Y | ? | ? | Y |
| H3 email lifecycle | ? | N | N | ? | P | N | Y | N |
| H4 SMS/WhatsApp | P (inbox) | N | N | ? | ? | N | Y | N |
| H5 outreach | N | N | Y | Y | Y | Y | P | N |
| H6 direct mail | N | N | N | ? | ? | N | ? | N |
| H7 CTV | N | N | N | ? | ? | N | ? | N |
| H8 GBP/local | P | Y | P | P | ? | N | ? | N |
| I1 approval modes | Y | Y | Y | Y | P | Y | Y | N |
| I2 spend caps | P | Y | Y | N | ? | P | ? | N |
| I3 roles | P | Y | P | ? | Y | N | ? | N |
| I4 multi-business | Y | Y | Y | Y | Y | N | ? | N |
| I5 audit/undo | P | Y | Y | ? | ? | N | P | N |
| J1 chat | Y | Y | Y | ? | Y | N | P | N |
| J2 dashboard | Y | Y | Y | Y | Y | Y | Y | Y |
| J3 API | P | ? | Y | ? | P | ? | ? | Y |
| J4 MCP | Y | Y | Y | ? | Y | ? | ? | P |
| J5 Slack/email/mobile | P | P | Y | P | ? | ? | Y | N |
| J6 self-host/OSS | N | N | N | N | N | N | N | N |
| K1 pricing | $79-249 + tokens | $66+ seats/credits | $99 flat | $999-2,499 | $0/50/300 credits | per task | % of sales | free |

---

## Ideas OM should steal

1. **A "Things That Need You" queue with expiry semantics (Revnu).** One queue for every approval, ad launch, question, choice and setup card; actions are Approve & Send, Comment (agent revises), Dismiss with reason, Snooze 24h, keyboard J/K/Enter/X/S; drafts expire in 7 days, updates in 2, questions and setup cards never. Mobile one-tap links from chat, but spend stays dashboard-only. Fits OM's approval cards directly.
2. **Per-category approval switches plus an always-ask floor (Revnu).** Six Ask/Just-do-it switches, changeable by chat ("ask me before every LinkedIn message"), with a hard-coded floor: first sequence, spend and budget changes, prospect replies, booking links. Add a "pause" word that stops everything and a "resume" that restores the prior settings. Note OM's [[om-defaults-on]] rule still applies; the floor is spend only.
3. **Rejection-to-rule learning (Native).** Declining a suggestion with a comment makes the agent offer a *rule or setting change*; changing a rule retroactively corrects or deletes already-queued items that now violate it. Voice learns only from text a human wrote. Cheap to build on OM's brand memory.
4. **Staged changes with before/after and a plain-language reason (Sprites).** Every ad-account write is a proposal with before/after state; hosts without approval cards return an ID and wait for a typed confirm. New campaigns start paused unless told otherwise. Exactly the shape OM's MCP and chat surfaces need.
5. **Pause-not-fail on lost connections (Sprites).** If a channel disconnects mid-run, pause the run, tell the agent which channel to reconnect, resume automatically. Pair with Native's "channel needs reconnecting" banners and QR-code connect from a phone.
6. **Goal object, not rules (Sprites).** User sets ROAS/CPL/CPA target across accounts; agent produces a Goal Pacing Report, Weekly Optimization Brief and Underperformer Audit. Three named report types are a ready-made OM scheduled-report set.
7. **Playbooks as data (Ploy PloyBooks, Revnu plays).** ~50 workflows or 45 plays, each = trigger + method + output, runnable on schedule, event or agent decision, stackable (Revnu) and convertible to a recurring workflow. In OM these are skills/agent plugins ([[prefer-skills-and-plugins]]), not core code; ship a starter pack (ad ROI report, reference-ad remix, competitor price watch, visitor alerts).
8. **Reference-ad remix with a render check (Ploy, Native).** Take a competitor or winning ad, rebuild on-brand with the user's real logo/fonts, render, compare against the reference, fix mismatches, export feed + story + square. Native's "Make our ad from this" plus "proven posts" use the same loop. Sits on OM's C9 and C10.
9. **Separate publish permission in MCP (Ploy).** OAuth scopes: chat, read, write, *publish to production*. Leave publish off to review before it goes live. For OM, a spend scope separate from a draft scope (and caps per key, as in Render) is the analogue.
10. **Token ledger with free decisions and refunds (Native).** Suggest/approve/publish/analytics are free; generation costs a visible per-action price on the button; failed actions refund. For self-hosted OM, show the same per-action cost in the approval card even if the bill is the user's own API key.
11. **Idea ranker separate from writer (Native Norn).** Rank ideas with a stated angle, format, why-now and a source fact before any copy is written, so facts can be verified and approvals happen at idea level. Cheap and reduces wasted generation.
12. **Agent-experience audit (Revnu), plus AI-visitor analytics (Lazyweb).** A fresh coding agent tries to find and install a product from public docs; scorecard and docs PR. Lazyweb's prompt-based install ("paste one prompt into Claude Code") is also the right onboarding for OM's tag/pixel: a generated install prompt the user pastes into their coding agent. Both help OM's own AEO/dev-tool story.
13. **GitHub PR as the safe "publish" for site changes (Revnu).** Blog posts and site fixes arrive as PRs; merges only on explicit yes. Zero-risk site writes, matches the self-hosted audience.
14. **Escrow-style verification for outcome tasks (Bounty).** If OM ever sells or meters outcome-priced work, an oracle that checks a stated acceptance criterion before release is the mechanism; otherwise skip.

**Gaps they reveal (not steals).** None of the eight documents their Meta/Google connection troubleshooting beyond reconnect banners; none has a self-hosted option; nobody here covers CTV, direct mail or Google special ad categories; creative video (voice/avatars) is thin in this segment, so Render's stack remains the reference there.
