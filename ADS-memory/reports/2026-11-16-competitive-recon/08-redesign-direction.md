# OM redesign direction (draft for owner review)

Date: 2026-11-16. Status: **draft, not decided.** Built on files 00–07 in this folder. Suggest putting it through `/debate` before any Codex job.

## 1. What the market tells us

- **The winners are thin orchestration over bought parts.** Render's team is one person, with $1.7M ARR claimed. Native claims $2M ARR in 8 months. They buy the generation (Veo, fal, ElevenLabs), the rendering (Remotion), website reading (Firecrawl) and the ad connections (Zernio). They build four things: the pipeline (URL → plan → creative → launch), the brand kit, the editor, and the daily loop. (04, 06a–d)
- **The product people pay for is "budget in, results out".** Every Tier 1 company has the same shape:
  1. A goal and budget.
  2. Ads made in batches.
  3. Launched live.
  4. A daily loop that pauses losers and makes variants of winners.
  5. A weekly report.
  6. A "needs you" queue for what only the owner can do.

  Chat is a side panel, not the product. (00, 06a, 06b)
- **The platforms already do in-campaign optimization.** Advantage+, PMax and AI Max handle audiences, placements, bids, simple variants and A/B statistics. Value sits above them: cross-channel decisions, business context (leads, CRM, stock), creative volume on brand, and guardrails. (07 §4)
- **Connection is where people quit.** Render hides it behind Zernio, and every gap the owner hit with Meta becomes a "needs you" card there. No open-source equivalent of Zernio exists. (00, 03, 05)
- **No open-source project does this end to end.** Self-hosted on your own keys is a position nobody holds. (03, 07 §3)

## 2. Where OM stands (from 07)

Out of 95 capabilities, OM has 8, has 41 partly, and is missing 46. **OM cannot start ad delivery on any platform:** only Meta discovery, paused create and status are admitted, and 15 of the 16 ad plugins are fully unadmitted.

OM is ahead on things buyers don't see first: exact approval cards, consent-first tracking, honest measurement, sealed credentials, and plugin admission. It has spent its effort on safety plumbing and breadth (28 plugins), and none on the loop that produces a result.

## 3. Thesis

**Outcome loop first, breadth later.** Rebuild OM around one working path. It has to work for real before anything else gets attention:

> Paste your URL → brand kit → a batch of image (later video) ads → **live** on Facebook + Instagram from your own ad account → daily check, pause losers, variants of winners → "needs you" queue → weekly report.

Keep what OM is good at (approvals, consent, honest numbers, self-hosting, plugins) and point all of it at that path.

## 4. Proposed shape

### 4.1 The main object is a Goal, not a chat thread

A **Goal** holds:
- the business
- the outcome (leads, sales or traffic)
- a target cost per lead or return on ad spend
- a monthly budget
- the channels
- an autonomy level

The Goal owns the plan, the creative batches, the launches, the routines and the reports. Chat and MCP are two ways to steer it. The dashboard shows Goals, a "needs you" queue and results.

### 4.2 Core vs plugins

| Core (OM builds, vendor-neutral) | Plugins (bought or open, swappable) |
|---|---|
| Goal, plan and autopilot engine (routines as data, with a schedule) | Ad connections: **direct** (bring your own app, plus a connection doctor) and **broker** (Zernio) |
| One "needs you" queue: approvals, proposals, setup steps, errors | Generators: image, video, voice with word timing, music, avatar. The default is an aggregator (fal); Higgsfield is one option; open models via ComfyUI |
| Creative **Project** document (timeline JSON for static and video) with typed edit tools | Renderers: ffmpeg (default), Revideo, Remotion (licensed, optional) |
| Approval, spend policy and autonomy ladder; audit | Website reading (Crawl4AI/Firecrawl), landing pages (Puck), reporting, CRM, email |
| Metrics store (`report.metrics.v1`) and the honest-measurement rules | Optional open models for self-hosters (Wan, LTX, Chatterbox, Kokoro, ACE-Step; check weight licenses) |
| Brand kit, products and offers | |

The existing slices (policy, safety, audit, credentials, measure, jobs, campaigns, creative, brand) mostly map onto the left column. The redesign is mainly a **re-centering**, not a rewrite: add Goal/autopilot, the needs-you queue and Project, and demote chat-first flows.

### 4.3 Connection layer

One `AdConnection` port per platform, with two implementations:
- **Direct:** the owner's own app with the 10-minute recipe from 05. A connection doctor checks that the app is Live, there's a payment method, assets are assigned, and the token's scopes and target IDs reach the account.
- **Broker:** Zernio, for one-click "Continue with Facebook".

Every known platform error code maps to a typed "needs you" card with a deep link and a "Check again" button (Render's pattern, and Zernio's typed codes). This fixes the owner's Meta experience directly.

### 4.4 Creative engine

- A Project is a JSON timeline: caption, shot, voice and music tracks.
- **Chat edits:**
  - Style, trim and reorder are free JSON patches.
  - Content changes regenerate one clip, with the cost shown first.
- **Batches:** n concepts × hooks × formats, plus variants of winners (about 25% of each batch once winners exist).
- **Checks before submitting:** a policy and claims check, then the platform's validate-only call. Rejected ads are rewritten and resubmitted.

### 4.5 Autopilot

Routines are data: trigger → conditions → action → autonomy level (Bïrch rules plus Converge's routines). The routines that ship:

| Routine | When it runs |
|---|---|
| Overspend / broken-tracking guard | Every 2 h |
| Pause losers | Daily |
| Creative refresh | Weekly |
| Objective ladder (clicks → leads/sales once Meta counts conversions) | Weekly |
| Weekly report | Weekly |

Each past change gets a "helped / didn't help / too early" label, comparing 7 days before and after.

## 5. Decisions only the owner can make

1. **A spend envelope (the biggest one).** Render-class autopilot needs this: the owner approves *a Goal's monthly budget once*. Inside it, the agent can create, pause and swap ads without a card per ad. Raising the budget, a new channel or a new campaign budget still gets an exact card.
   - Today the Meta SKILL says "no reusable budget envelope".
   - Without this, OM can't be an autopilot. It stays a careful launcher.
2. **Broker plugin now?** Zernio gives one-click Meta, Instagram, TikTok, LinkedIn, Reddit, X and Pinterest for about $6 per account per month. The bring-your-own-app path stays the default for self-hosters either way.
3. **Freeze the long tail.** Pause work on 14 ad plugins (Yandex, VK, Naver, Kakao, LINE, Apple, Amazon, Snap, X, Pinterest, Reddit, LinkedIn, Microsoft, TikTok) until Meta and Google prove the loop. The code stays.
4. **Hosted OM, ever?** If yes, start Meta Tech Provider and Google Standard access applications now, since they take weeks. If no, skip them.
5. **Jini coupling.** Keep using Jini for shell, UI and chat, but stop gating OM's roadmap on Jini extraction work.
6. **Admission default.** Line up plugin admission with the 11-14 "defaults on" decision: admitted capabilities are on, and spend cards stay.

## 6. Proposed sequence (replaces roadmap phases 1–3 if accepted)

| Stage | Outcome | Main pieces |
|---|---|---|
| R0 (days) | Owner's **real** Facebook + Instagram ad live and reported | Bring-your-own-app recipe + connection doctor; admit Meta activation and spend reporting; first needs-you cards |
| R1 | Golden path v1 with image ads | URL → brand kit; image batch (Higgsfield/fal); launch to Meta/IG; daily metrics; needs-you queue; weekly report |
| R2 | Autopilot | Goal object; routines engine; proposal cards; autonomy ladder; spend envelope (if decided); tracking/overspend guard; rejected-ad rewrite |
| R3 | Video ads | Project timeline; voice with word timing → captions; shot generation; ffmpeg/Revideo render; editor UI (OpenCut-based or thin custom); variants of winners |
| R4 | Second channel and pages | Google Search + YouTube; landing page per ad (Puck); Zernio broker plugin; conversions back to platforms (CAPI/offline) |
| R5 | Beyond paid | Organic posting + inbox; AI-search visibility; public API/MCP polish; agency multi-client; then outreach, direct mail and CTV as plugins |

## 7. What not to build

- In-campaign bid or pacing engines.
- Our own video, voice or avatar models.
- Phone-farm personas.
- Visitor de-anonymization.
- Cross-customer learning.
- Remotion or Pipeboard as core dependencies.
- Scraping the Ad Library outside its official API.

Full list: 07 §5.
