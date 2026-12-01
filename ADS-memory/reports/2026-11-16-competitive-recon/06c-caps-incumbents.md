# 06c Capability recon: established AI ad tools and platform-native baseline

Date: 2026-11-16. Method: public product pages, pricing pages, help centers, press (WebFetch/WebSearch only, no sign-ups). Codes follow `capability-taxonomy.md`. Marks: Y documented, P partial, N documented absent, ? unknown. "(inf)" = my inference, not documented. Third-party review sites (superscale, madgicx compare pages, creatify blog) are competitor-written; treated as weak evidence and flagged. Vendor stacks are out of scope (see 04-vendor-stacks.md).

Caveats: Birch's help center only partly renders (action list is an image). Arcads publishes no pricing page (numbers are third-party). Icon appears to have pivoted to human UGC. Some "2026" pages are SEO aggregators; verify before relying.

---

## 1. Madgicx (Meta-first, ecom)

**Summary.** "Ecom Ad Cloud": AI Marketer (audit + recommendations, optionally autonomous), Autonomous Budget Optimizer, AI Chat, creative generation/launch, analytics, automation tactics, attribution (Tracking Pro add-on). Claims 200,000+ advertisers (self-reported). Official Meta partner (claimed).

**Mechanics.**
- AI Marketer: Audit -> Prepare (it builds the ads/audiences for each recommendation) -> Act (run autonomously or review each prepared action and launch). Flags creative fatigue, wasted spend, scale candidates. Documented at madgicx.com/products/ai-marketer. Sources conflict on whether changes auto-apply (some say one-click approval only).
- Autonomous Budget Optimizer: account-wide budget reallocation toward user-chosen KPIs, "predictive allocation" (vendor claim, mechanism not documented).
- Pricing is by monthly ad spend: <$1K $45; $1-2.5K $99; $2.5-5K $119; $5-10K $129; $10-20K $229; $20-30K $329; $30K+ in-app (monthly rates). Tracking Pro add-on $49/mo (server-side tracking/CAPI). 7-day trial.

| Code | Mark | Note |
|---|---|---|
| A1 | ? | not documented |
| A2 | ? | |
| A3 | ? | |
| A5 | P | competitor insights in reviews, thin |
| B1 | Y | Meta only (OAuth, partner) |
| B2 | P | cross-channel claims in blog, product is Meta-first |
| B5 | Y | Tracking Pro (S2S/CAPI) |
| B6 | P | Shopify (ecom focus) (inf) |
| C1,C2 | Y | AI ad creation, launch tool |
| C8 | P | "refresh creative" recommendation |
| D1 | Y | FB, IG |
| E1 | Y | "24/7 audit" |
| E2 | Y | recommendations/automation tactics |
| E3 | Y | Autonomous Budget Optimizer |
| E4 | Y | creative fatigue flagging |
| E7 | ? | |
| F1 | Y | One-Click Report dashboards, AI Ad Analyzer |
| F2 | P | Tracking Pro attribution |
| F3 | Y | S2S |
| J1 | Y | AI Chat |
| I1 | P | autonomous or review per action |
| K1 | Y | spend-tiered, $45-$329+ |
| K2 | Y | Ecom/DTC |
| K3 | Y | 200k+ advertisers (self-reported) |

Evidence: madgicx.com/pricing, madgicx.com/products/ai-marketer, madgicx.com/autonomous-budget-optimizer/

---

## 2. AdAmigo.ai (Meta + Google AI media buyer)

**Summary.** Closest in shape to OM's agent. Four surfaces: Autopilot (daily audit, proposals with rationale and expected impact; approve individually or auto-apply), Protect (spend spikes, rejected ads, broken tracking alerts), Custom agents (recurring jobs: scheduled reports, Slack/Gmail alerts, pause ads before sell-out, launch under rules), Chat agent (research, audits, strategy, ad design, bulk campaign launch from one prompt; in app or Slack).

**Mechanics.**
- Onboarding: connect Meta + Google, CRM, Shopify, Slack, creative folders; agent learns history, seasonality, brand, offers. Brand assets read automatically or entered manually.
- Creative: studies best performers, generates new image and video ads in same style; approve per creative or auto-launch.
- Optimization can use closed leads, stock levels, customer value (documented claim).
- One workspace = one Meta + one Google account; more brands = more workspaces (billed separately). Team members free.
- Pricing (documented): Entry $99/mo (<$2K spend; 15 chat prompts per 6h; 2 Autopilot recs/day, recommendations only; 20 credits ~10 creatives). Unlimited $349/mo (unlimited chat/recs, auto-apply, custom agents, 70 credits ~40 creatives). Done-for-you $899/mo (human buyer). 7-day trial. Notable: auto-apply is gated to the upper tier.

| Code | Mark | Note |
|---|---|---|
| A1,A2 | P | brand assets auto-read from materials |
| A6 | Y | learns history/seasonality |
| B1,B2 | Y | one each per workspace |
| B6 | Y | CRM, Shopify, closed leads |
| B7 | ? | |
| C1,C2,C3 | Y/Y/P | image + video ads (video detail thin) |
| C8 | Y | new ads in style of winners |
| D1 | Y | Meta, Google |
| D2 | Y | bulk launch from prompt |
| E1 | Y | daily |
| E2,E3 | Y | Autopilot proposals |
| E4 | Y (inf) | "audits creative" |
| E7 | Y | Protect |
| F4,F5 | Y | custom agents, Slack/Gmail |
| F6 | P | stock levels, customer value |
| I1 | Y | per change or auto-apply "within limits" |
| I2 | P | "limits you set" |
| I4 | P | workspace per brand |
| J1,J5 | Y | chat in app + Slack |
| J4 | N | page does not mention MCP |
| K1 | Y | flat $99/$349/$899, creative credits |
| K3 | Y | 2,000+ ad accounts (self-reported) |

Evidence: adamigo.ai, adamigo.ai/pricing

---

## 3. Bïrch (ex-Revealbot) - the rules engine benchmark

**Summary.** Rules-first Meta/Google/Snapchat/TikTok automation plus launcher, reports, custom audiences. AI assistant only drafts rules (third-party review), does not decide.

**Rules engine mechanics (documented, help.bir.ch):**
- Schedule triggers: every X min/hours (15 min to 72 h), specific days/hour or 15-min slots, optional date range, timezone = ad account.
- Conditions: multiple, AND/OR, nested groups, text preview of the rule. Filters by name, status, delivery, objective, entity metrics with timeframe (e.g. "reach > 1000 over 7 days"). Custom metrics and custom timeframes on Pro.
- Levels: campaign / ad set / ad; parent matches if any child matches.
- Actions: pause, start, budget up/down, bid changes, duplicate (full list only as image; third-party says 20+ actions). Per-task Frequency cap per entity (e.g. at most once per hour).
- Multi-task rules; up to 5 ad accounts per rule if same currency.
- Notifications: Slack, email, webhook; errors-only option. Rule log / activity page.
- "Strategies" (rule templates), Launcher (bulk ad creation), Explorer, Stage (staging), top audiences, custom/lookalike audience builder. Integrations: Slack, Google Sheets, AppsFlyer, Hyros.
- Pricing: Essential $49/mo ($45 annual): overview, post boosting, reports, Slack, no rules. Pro $99/mo ($91 annual): rules, strategies, launcher, custom metrics, audiences, integrations. Enterprise custom. Price scales with ad spend (thresholds unlisted; third parties say up to ~$1,800-2,000). 14-day trial; rules disabled after trial.

| Code | Mark | Note |
|---|---|---|
| B1 | Y | Meta |
| B2 | Y | |
| B3 | Y | Snapchat, TikTok |
| B5 | P | AppsFlyer, Hyros integrations |
| C2 | N | no creative generation (inf; not listed) |
| D1 | Y | Meta, Google, Snap, TikTok |
| D3 | Y | custom/lookalike builder |
| D4 | Y | rule actions on budget/bids |
| E1 | Y | every 15 min |
| E2 | Y | core |
| E3 | P | via budget rules |
| E5 | P | via Stage/duplicate (inf) |
| E6 | Y | bid change actions |
| E7 | P | via rules (inf) |
| F1,F4 | Y | reports |
| F5 | Y | Slack/email/webhook |
| I5 | Y | activity page, rule logs |
| I4 | Y | workspaces, 5 accounts per rule |
| J1 | P | AI assistant drafts rules only |
| J3 | ? | |
| K1 | Y | $49/$99/custom, spend-tiered |
| K2 | Y | SMB to agency |

Evidence: bir.ch/pricing.md, help.bir.ch/en/articles/1526011-creating-automated-rules

---

## 4. Smartly.io (enterprise social ad automation)

**Summary.** Enterprise suite: Smartly Creative (templates, feed-based dynamic creative, Intelligent Creative variation engine), Media (spend optimization), Intelligence (cross-campaign analysis), AI Studio (image/video gen and video assembly; directory-listing source only, weak). Smartly Synapse (announced 2026-06-22): memory/orchestration layer for planning and execution agents with approval steps; company claims 800+ brands, $7B+ managed spend. Creative predictive potential and automated QA reported (third-party). Rules can pause/raise budgets. Pricing unpublished; estimates $2,500-5,000+/mo, percent-of-spend (third-party), annual contracts.

| Code | Mark | Note |
|---|---|---|
| A3 | Y | feed-based dynamic ads (core product) |
| B1,B3 | Y | Meta, TikTok, Snap, Pinterest, etc.; Roku partnership |
| B2 | P | Google/YouTube listed in some reviews |
| C1,C2,C3 | P | template-driven; AI Studio generation |
| C8 | Y | template variants at scale |
| C10 | Y | automated QA (reported) |
| D1 | Y | multi-channel incl. CTV (Roku) |
| E2,E3 | Y | rules + Media optimization |
| F1,F2 | Y | Intelligence suite |
| I1 | Y | approval steps in agents |
| I4 | Y | enterprise agencies |
| J1 | P | Synapse agents (new) |
| K1 | P | % of spend, est. $2.5-5K+/mo |
| K2 | Y | enterprise |
| K3 | Y | 800+ brands, $7B (self-reported) |

Evidence: smartly.io/press/smartly-synapse, ppc.land Synapse article, superscale review (weak).

---

## 5. AdCreative.ai (creative scoring and bulk static)

**Summary.** Generates static/video ads and copy, with "Creative Scoring" (Performance and Awareness scores, claims 90%+ accuracy), Creative Insights (why ads underperform; new ads from what works), Competitor Insights, Brand Kit. Claims 3-4.2M users, 1B+ creatives generated, trained on "$35B+ ad spend" (self-reported). Credits charged on download, not generation (third-party). Pricing sources conflict: entry ~$39/mo; video gated to higher tiers (~$249 per one review).

| Code | Mark | Note |
|---|---|---|
| A2 | Y | Brand Kit |
| A5 | Y | competitor insights |
| C1,C2,C3 | Y | text, static, video (UGC-style, product video) |
| C4 | P | UGC-style videos |
| C8 | Y | |
| C9 | P | Creative Insights -> new ads |
| C10 | P | scoring (pre-launch rank) |
| B1,B2,B3 | P | "integrations to ad platforms," unnamed |
| E4 | P | insights on underperformers |
| J2 | Y | |
| K1 | P | $39+, credits (conflicting) |
| K3 | Y | self-reported above |

Evidence: adcreative.ai, third-party pricing roundups (conflicting).

---

## 6. Pencil (Brandtech Group)

**Summary.** Brief -> ad text, images, video, then predicts performance. Media Performance Score (documented): 0-100 percentile of predicted CTR, computed from the most similar ads already run in the workspace's connected Meta accounts; per-workspace data only (never cross-customer); shows "Insufficient data" until enough history; custom brand scores supported. Competitor-claimed training on $1-2B spend; 84% accuracy claim unverified. Pricing: third parties cite a $14/mo for 50 generations starter, Pro custom.

| Code | Mark | Note |
|---|---|---|
| A2 | Y (inf) | brand inputs |
| A6 | Y | connected Meta history seeds the score |
| B1 | Y | Meta |
| C1,C2,C3 | Y | text, image, video |
| C8 | Y | |
| C10 | Y | custom scores |
| E4 | P (inf) | score-driven refresh |
| F2 | N | |
| K1 | P | unverified |
| K2 | Y | brands/agencies (Brandtech) |

Evidence: help.trypencil.com media-performance-score article.

---

## 7. Arcads (UGC avatar video)

**Summary.** AI actor video: 1,000+ actors, clone your own actor/creator, edit/translate/extend/subtitle/upscale/remix; 30+ languages; emotion control by written instruction; actor can hold your product or wear your clothes (product auto-detected from an uploaded image). Hook Generator free tool. AI Video API, Lip Sync API, MCP server (third-party; verify). Workflow feature (documented): visual node pipeline (inputs, models, tools), save assets (actors, products, prompts), many videos per run. Example: one script + product image + 10 avatars -> 20 eight-second clips (10 English, 10 Spanish). Also actor swap on existing video, storyboard-to-brand film. AI video editing (B-roll, music, captions) "Soon". No launching/optimizing.

Pricing (third-party, none public): Starter ~$110/mo (8,000 credits), Creator ~$220 (16,000), Pro ~$385-550 (48,000; team, actor cloning, API), Scale 96,000, Business 192,000. ~800 credits per billed minute per actor; failed generations refunded.

| Code | Mark | Note |
|---|---|---|
| C1 | P | scripts/hooks (hook generator) |
| C3 | Y | storyboard film |
| C4 | Y | core |
| C5 | Y | voices, TTS, 30+ langs |
| C6,C7 | P | editing tools; full editor "Soon" |
| C8 | Y | workflows, batch |
| C9 | Y | remix / actor swap |
| J3 | Y | API |
| J4 | P | MCP (third-party) |
| B1-B3 | N | no ad publishing (inf) |
| K1 | P | credits, $110-550+ |
| K3 | P | "millions of marketers" (vague) |

Evidence: arcads.ai, intercom.help/arcads (workflow article), creatify/pexo pricing posts.

---

## 8. Creatify (URL-to-video + ad agent)

**Summary.** "From 10 ads a month to 1,000." Tools: URL to Video, Ad Flow, AI Avatar (300-1,500 actors; photo + audio -> talking video via in-house Aurora; custom avatars free to create), Image Ads, Ad Clone, Model Playground (third-party models selectable with credit cost shown), Competitor Tracker, AI Ad Library, Brand Kit, Ad Launcher (Meta, Google, TikTok), Ad Agent (chat: research competitors, create, launch, suggest pause/scale and wait for approval), API, MCP, Slack. Integrations: GA, Shopify, HubSpot. Bulk e-commerce feed -> short ads. Self-reported: 200k+ videos, 40%+ hook rate, case studies (-27% CPA).

Pricing (page): Free 10 credits (watermark). Standard $10/mo billed yearly (55 credits), Pro $38 (280), Ultra $66 (730), Business $136 (1,500-6,100). Parallel generations 1-10 by plan. API Starter $99/mo (500 credits), Pro $299. Studio: managed creative service 25-100+ videos/mo, 48h, no listed price. Credit cost shown before generation; unused credits roll one month. Per-clip cost examples: 5s model video 1-8 credits; 15s avatar ~5.

| Code | Mark | Note |
|---|---|---|
| A1 | Y | URL to Video |
| A2 | Y | Brand Kit |
| A3 | P | bulk feed use case |
| A5 | Y | Competitor Tracker, Ad Library |
| B1,B2,B3 | Y | Meta, Google, TikTok publish |
| B5/B6 | P | GA, Shopify, HubSpot |
| C1-C5 | Y | |
| C7 | P | editor (inf) |
| C8,C9 | Y | batch, Ad Clone |
| D1 | Y | |
| E2,E3 | P | Ad Agent suggests, awaits approval |
| I1 | Y | approval before action |
| J1,J3,J4,J5 | Y | Ad Agent, API, MCP, Slack |
| K1 | Y | credits $10-$136 + API |
| K3 | Y | self-reported |

Evidence: creatify.ai, creatify.ai/pricing.

---

## 9. Icon (icon.com / icon.me)

**Summary.** Pivoted (per page, current): "Admaker 2.0" software plus a human-run service, six human-filmed UGC ads (two creators, three concepts) $1,000 after 3-day trial, 12-16 day delivery, 18 ad formats; no AI-generated content in that offer. Software modules: Command Center (briefs, creators, shipping, revisions), AdGPT, Context Engine (guidelines, competitors, Meta, Shopify), Creator Management, Creative Library/Analytics, ad cloner/spy, ad manager, white-label API. Older sources describe AI ad tools at $49/$149/$399; one source claims operations ceased (unconfirmed). Treat status as uncertain.

| Code | Mark | Note |
|---|---|---|
| A5 | Y | spy/cloner |
| B1 | Y (inf) | Meta ad manager |
| B6 | Y | Shopify context |
| C4 | N | human creators |
| C9 | Y | clone |
| G4 | Y | creator sourcing/management (core) |
| J3 | Y | IconAPI white-label |
| K1 | Y | $1,000 per 6 ads; custom |

Evidence: icon.com/pricing, sourceforge/sacra snippets (weak).

---

## 10. Zeely

**Summary.** SMB self-serve: 100+ ad templates, UGC/talking-head/avatar video (500+ avatars, custom avatars/AI twins), ad cloning/variations, bulk Meta launch with templates, performance rules, competitor ad tracking (10,000+ brands), official Meta partner, TikTok. Pricing (third-party and Zeely blog): Starter $29.95 (2,500 credits), Plus $49.95 (5,000), Growth $79.95 (10,000); one review mentions up to 12% fee on Meta spend (unverified).

| Code | Mark | Note |
|---|---|---|
| A1 | Y (inf) | product data extraction (third-party) |
| A5 | Y | |
| B1,B3 | Y | Meta, TikTok |
| C2,C3,C4,C8,C9 | Y | |
| D1 | Y | Meta, TikTok (Google "For" page) |
| E2 | P | "rules to automate performance" |
| K1 | Y | $29.95-$79.95 credits |
| K3 | Y | 2M+ users (self-reported) |

Evidence: zeely.ai, zeely.ai/blog pricing post.

---

## 11. Meta native (Advantage+ / Meta AI)

Documented via trade press (not Meta primary pages; verify).
- Advantage+ end-to-end campaigns: advertiser supplies URL/product + budget; AI picks audience, placement, creative combos (D2, D3, D4, E3 native). Meta states goal of fully automated ads by end 2026. Reported $75B+ run-rate for Advantage+ end-to-end (secondary).
- Gen AI creative: background/image generation, text variations, Image Animation, Video Generation 2.0 (multi-image to multi-scene video with text and music), virtual try-on, sticker CTAs, business AI assistants in ads (C1-C3, C8 native). Voice agent for advertisers reported.
- Andromeda retrieval engine reported (ad-quality lift ~8%, one source).
- Native optimization: creative diversification, learning-phase automation, broad targeting default (E2, E6 native). Native gaps: cross-channel, creative with avatars/voice at scale, own measurement, business context/CRM, approval policy, third-party channels.

## 12. Google native (PMax / AI Max / Asset Studio)

- Asset Studio (GML 2026-05-20): Gemini Omni video inside Asset Studio, natural-language briefs, brand colours/fonts/references, 1-Click Creative Testing (e.g. 50% split). Earlier: Imagen 4 product-to-lifestyle, batch edit up to 100 images, shareable review links. Global English "this summer".
- PMax: asset-level A/B testing for all PMax (Jan 2026); experiments over whole asset groups incl. AI assets; multi-KPI; API/MCC access rolling out.
- AI Max for Search global (Sept 2025; ~14% conversion lift claimed by Google); DSA/auto assets/broad match auto-upgrade to AI Max from Sept 2026; text guidelines for brand-safe AI text.

---

## Combined matrix (Y/P/N/?, blank = ?)

Columns: Mad = Madgicx, AA = AdAmigo, Bir = Birch, Sm = Smartly, AC = AdCreative, Pen = Pencil, Arc = Arcads, Cr = Creatify, Ic = Icon, Ze = Zeely, Meta, Goog.

| Code | Mad | AA | Bir | Sm | AC | Pen | Arc | Cr | Ic | Ze | Meta | Goog |
|---|---|---|---|---|---|---|---|---|---|---|---|---|
| A1 URL learn | ? | P | ? | ? | ? | ? | N | Y | ? | Y | Y | Y |
| A2 Brand kit | ? | P | ? | ? | Y | Y | ? | Y | Y | ? | Y | Y |
| A3 Catalog/feeds | ? | ? | ? | Y | ? | ? | ? | P | ? | ? | Y | Y |
| A5 Competitor | P | ? | ? | ? | Y | ? | ? | Y | Y | Y | N | N |
| A6 History seed | ? | Y | ? | ? | ? | Y | ? | ? | ? | ? | Y | Y |
| B1 Meta | Y | Y | Y | Y | P | Y | N | Y | Y | Y | Y | N |
| B2 Google | P | Y | Y | P | P | ? | N | Y | ? | P | N | Y |
| B3 Other ad nets | ? | N | Y | Y | P | ? | N | Y | ? | Y | N | N |
| B5 Tracking/CAPI | Y | ? | P | ? | ? | ? | N | P | ? | ? | Y | Y |
| B6 CRM/ecom | P | Y | P | ? | ? | ? | N | Y | Y | ? | Y | Y |
| B7 Setup checklist | ? | ? | ? | ? | ? | ? | ? | ? | ? | ? | Y | Y |
| C1 Copy | Y | Y | N | P | Y | Y | P | Y | Y | Y | Y | Y |
| C2 Static | Y | Y | N | P | Y | Y | ? | Y | ? | Y | Y | Y |
| C3 AI video | ? | P | N | P | Y | Y | Y | Y | N | Y | Y | Y |
| C4 Avatars | ? | ? | N | ? | P | ? | Y | Y | N | Y | N | N |
| C5 Voice | ? | ? | N | ? | ? | ? | Y | Y | N | P | P | ? |
| C6 Music | ? | ? | N | ? | ? | ? | P | ? | ? | Y | Y | ? |
| C7 Editor | ? | ? | N | ? | ? | ? | P | P | ? | ? | P | ? |
| C8 Variants | P | Y | N | Y | Y | Y | Y | Y | ? | Y | Y | Y |
| C9 Remix/clone | ? | ? | N | ? | P | ? | Y | Y | Y | Y | N | N |
| C10 Brand/policy check | ? | ? | N | Y | P | Y | ? | ? | ? | ? | P | P |
| D2 AI structure | ? | Y | N | ? | ? | ? | N | P | ? | ? | Y | Y |
| D3 Audiences | P | ? | Y | ? | ? | ? | N | ? | ? | ? | Y | Y |
| D4 Budget/bid | Y | Y | Y | Y | ? | ? | N | P | ? | ? | Y | Y |
| E1 Cadence | Y | Y | Y | Y | ? | ? | N | ? | ? | ? | Y | Y |
| E2 Pause/scale | Y | Y | Y | Y | ? | ? | N | P | ? | P | Y | Y |
| E3 Reallocation | Y | Y | P | Y | ? | ? | N | P | ? | ? | Y | Y |
| E4 Fatigue | Y | Y | ? | ? | P | P | N | ? | ? | ? | P | P |
| E5 Testing | ? | ? | P | ? | ? | ? | N | ? | ? | ? | Y | Y |
| E7 Anomaly guard | ? | Y | P | ? | ? | ? | N | ? | ? | ? | ? | ? |
| F1 Dashboard | Y | ? | Y | Y | ? | ? | N | ? | Y | ? | Y | Y |
| F2 Own attribution | P | ? | ? | Y | ? | N | N | ? | ? | ? | N | N |
| F3 CAPI/offline | Y | ? | ? | ? | ? | ? | N | ? | ? | ? | Y | Y |
| F4 Scheduled reports | ? | Y | Y | ? | ? | ? | N | ? | ? | ? | Y | Y |
| F5 Alerts | ? | Y | Y | ? | ? | ? | N | ? | ? | ? | P | P |
| F6 Profit-based | ? | P | ? | ? | ? | ? | N | ? | ? | ? | N | N |
| G4 Creators | ? | ? | ? | ? | ? | ? | ? | ? | Y | ? | P | N |
| I1 Approval modes | P | Y | N | Y | N | ? | N | Y | ? | ? | N | N |
| I2 Spend caps | ? | P | ? | ? | ? | ? | N | ? | ? | ? | Y | Y |
| I4 Multi-client | ? | P | Y | Y | ? | ? | ? | P | ? | ? | Y | Y |
| I5 Audit log | ? | ? | Y | ? | ? | ? | ? | ? | ? | ? | Y | Y |
| J1 Chat agent | Y | Y | P | P | N | ? | N | Y | P | ? | Y | P |
| J2 UI | Y | Y | Y | Y | Y | Y | Y | Y | Y | Y | Y | Y |
| J3 API | ? | ? | ? | ? | ? | ? | Y | Y | Y | ? | Y | Y |
| J4 MCP | ? | N | ? | ? | ? | ? | P | Y | ? | ? | ? | ? |
| J5 Slack/mobile | ? | Y | Y | ? | ? | ? | N | Y | ? | ? | Y | Y |
| J6 Self-host/OSS | N | N | N | N | N | N | N | N | N | N | N | N |
| K1 Pricing (USD/mo) | $45-329 by spend | $99/$349/$899 | $49/$99+ | $2.5-5K+ est. | $39+ credits | ~$14+ / custom | ~$110-550 credits | $10-136 credits | $1,000 per 6 UGC | $30-80 credits | free (media spend) | free (media spend) |

Note: "N" for J6 reflects no open-source offering found on their pages; none documented self-hosting.

---

## What the platforms now do natively (so OM must not rebuild)

1. Audience discovery, placement, bidding and budget pacing inside a campaign (Advantage+ / PMax / AI Max). Rebuilding "optimizer" logic inside a campaign is pointless; OM should choose structure, budget, creative and guardrails and let the platform pace.
2. Creative variation and background/image/text generation at the platform level (Meta gen AI, Asset Studio w/ Gemini Omni video and brand refs). Basic "make 5 variants of this image" is a commodity and free in Ads Manager.
3. Native creative A/B testing: Google one-click 50% split and PMax asset experiments; Meta A/B and creative diversification. OM should orchestrate and read results, not re-implement statistics (use platform experiments APIs where exist).
4. URL-plus-budget campaign creation: Meta (end-to-end automation) and Google (AI Max, auto-assets) already do it for the narrow Meta-only or Google-only case. OM's value must be cross-channel plus business context.
5. Meta Business AI / Google assistants in-product (chat inside Ads Manager). Chat-on-top-of-one-platform is not a differentiator; cross-platform, memory, and action across tools are.
6. Brand-safe text guidelines (Google) and basic policy checks are increasingly native.

What platforms do NOT do (OM space): cross-channel budget decisions, first-party attribution/profit objectives, creative generation with avatars/voice/own-brand rules at volume, organic + email + SEO in one loop, CRM/inventory-aware rules (AdAmigo's "pause before sell-out"), approvals/spend-cap governance, self-hosting, and MCP/chat-client control.

---

## Ideas OM should steal

1. **Rules engine as data (Birch).** Schedule (15 min-72 h or day/hour slots), nested AND/OR conditions with metric+timeframe, multi-task rules, per-entity frequency cap, error-only notify, webhook, rule log, text preview of rule. Pair with an LLM that drafts rules from chat (Birch's AI only drafts). Rules stored as plain JSON so plugins can add triggers/actions.
2. **Autopilot proposal card with rationale + expected impact + approve/auto-apply (AdAmigo, Madgicx).** Map onto OM approval cards; per-change toggle upgrading to auto-apply within caps.
3. **Protect watchdog (AdAmigo): spend spikes, rejected ads, broken tracking** as a default always-on skill, not a paid tier.
4. **Custom agents = scheduled prompts with tools (AdAmigo):** reports, Slack/Gmail alerts, "pause ad before product sells out" using Shopify stock. A skill/plugin shape.
5. **Business-signal optimization:** feed closed leads, stock, customer value into decisions (AdAmigo claim, F6/B6).
6. **Pre-launch scoring from your own history (Pencil):** percentile of predicted CTR vs similar past ads, per-workspace only, "Insufficient data" state. Cheap to build with embeddings over the user's imported history; privacy-preserving by design.
7. **Node workflow for creative batches (Arcads):** inputs x actors x languages matrix -> N clips in one run, reusable saved assets. Maps to a media-plugin job spec, not a UI builder.
8. **Show credit/cost before every generation (Creatify)** and refund-on-failure (Arcads); fits OM approval + spend rules for media.
9. **URL -> brand + product + ad set in one action (Creatify, Zeely)** plus competitor ad library/clone as an input (Creatify, Icon, Zeely).
10. **Context Engine pattern (Icon):** guidelines, competitor ads, Meta and Shopify data fed into the brief as one persistent store.
11. **Spend-tiered pricing is the norm (Madgicx, Birch) but AdAmigo gates auto-apply behind a $349 tier.** OM's self-host/BYO-key model removes that gate; position "autopilot is not a premium feature."
12. **Smartly Synapse's memory layer for agents** (campaign data + business context + outcomes as feedback loop): validate that OM's memory/decision log is a core differentiator, and expose it via MCP.
