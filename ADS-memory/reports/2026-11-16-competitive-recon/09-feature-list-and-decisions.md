# OM redesign: new feature list and decisions (debate outcome, 2026-11-16)

Source: a 2-round debate with Fable 5.2 high (Primary), Sonnet 5.5 high, Codex gpt-6.1-sol high and Gemini 4 Argon high. Consensus report: `ADS-memory/.local-artifacts/swarm-consensus/runs/om-redesign-2026-11-16/consensus-report.md`. The coordinator did not vote. Cost figures are the participants' estimates, not quotes.

## The shape (all 4 agree)

**One outcome loop, two editions, one codebase.**
- **The loop:** website URL → brand kit → image ads → **live** on Facebook + Instagram → daily results → pause losers → weekly report → "needs you" queue.
- **Self-hosted edition:** open source, no login, your own keys or CLI logins. Its users are technical founders and agencies.
- **Hosted edition:**
  - You log in and everything works. OM supplies the model keys (Higgsfield, Kling, fal, ElevenLabs, LLMs) and meters them as prepaid credits.
  - Its users are the owner's clients and service businesses who won't self-host.
  - Ad spend always stays on the customer's own card.
- **No architectural restart and no big re-slicing.** The current boundaries hold up; the failure is breadth with zero live ads.

## Feature list

Edition: **B** = both, **H** = hosted only, **S** = self-hosted only.
Status: **have** / **partial** (code exists, mostly unadmitted) / **missing**.

### PMF: build now

| # | Feature | Ed. | Where | Today | Size |
|---|---|---|---|---|---|
| 1 | Meta connection doctor and typed "needs you" setup cards (payment method, Page, IG link, app Live, scopes), with "Check again" | B | meta-ads plugin, plus card state in `campaigns`/`credentials` | partial | S |
| 2 | Turn on Meta activate / pause / stop / budget / status / reporting. These are already built but not admitted. | B | meta-ads plugin, `safety`, `measure` | partial | S |
| 3 | Meta translator fixes: leads/sales objective, Instagram identity (`instagram_user_id` inside `object_story_spec`), call-to-action. The launch v2 schema already supports leads, sales, postal and radius. | B | meta-ads plugin | partial | S |
| 4 | One-click "Continue with Facebook" through a **Zernio plugin**. Always send `status: PAUSED`, because its combined create defaults to ACTIVE. Required for hosted. | B (hosted default) | new `zernio-ads` plugin | missing | M |
| 5 | URL → brand kit and business facts (dembrandt library plus a crawler; every fact quotes the page) | B | plugin + `brand` slice (Studio tab exists) | partial | M |
| 6 | On-brand image ads and a few variants, with the cost quote shown first and the first live generation call | B | `creative` + media plugins | partial | M |
| 7 | Daily, weekly and monthly budgets, mapped to Meta's native daily budget (Meta keeps a week to 7× daily) plus an OM pacer and kill switch | B | `safety` + jobs worker | partial | M |
| 8 | Hosted lead form and lead inbox as the default destination | B | `forms`, `leads` | have | S |
| 9 | One "needs you" queue: approvals, setup cards, disapprovals, alerts | B | Studio + `safety` | partial | M |
| 10 | Weekly results report by email | B | skill + notifier plugin | missing | S |
| 11 | Funding-source port: own key or managed. The same plugin works in both editions. | B | port in core; managed adapter is a plugin | missing | M |
| 12 | **Key-and-credits gateway.** Holds the master vendor keys, a prepaid credit ledger (reserve → settle), Stripe top-ups and per-customer limits. It sits outside customer instances. | H | small separate service (architecture amendment) | missing | M–L |
| 13 | **Hosted instance per customer:** the same OM build in its own small VM/container, email login at the edge, backups, media in R2/S3 | H | deployment config + edge proxy; reuse Jini `s3-compatible` | missing | M |
| 14 | Hosted chat uses a managed API model. CLI-under-your-login stays self-hosted only. | H | existing server model route + funding port | partial | S |

Three code blockers for hosted, all verified in the repo:
- `apps/server` hard-codes Meta's OAuth host (`composition/serve.ts:66`); move it into the plugin.
- `apps/server` spawns and reaps the agent (`composition/agent.ts:108`); it needs separate supervision.
- Media must use object-store keys, not local paths.

### Next

| Feature | Ed. | Where | Today | Size |
|---|---|---|---|---|
| **Video v1:** chat makes a 9:16 MP4 with shots, word-timed voice and captions, music and an end card, rendered by ffmpeg. No timeline UI yet. | B | pure `VideoProject` model and edit tools in OM (`creative/src/video` or a `video-projects` slice); generators and renderers are plugins | missing | L |
| Managed video models (Kling, Higgsfield, Veo) through credits. This needs **Higgsfield's developer API**; today's plugin uses consumer sign-in. | H (own key on self-host) | media plugins via the gateway | missing | S–M |
| Google Search end to end | B | google-ads plugin (8 capabilities written, unadmitted) | partial | M |
| Conversions back to Meta/Google; objective ladder from clicks to leads/sales | B | `measure` + plugins | partial | M |
| Scheduled routines and proposal cards (autopilot v0); variants of winners; rewrite of rejected ads | B | `campaigns` routines + skills | partial | M |
| Organic posting through the same Zernio plugin | B | plugin | missing | S |
| External MCP with scoped keys (drive OM from Claude Code or ChatGPT) | B | server inbound + `credentials` | partial | S |
| A time-boxed test of Meta's official Ads MCP (`mcp.facebook.com/ads`) as a broker-free path | B | `federation` | partial | S |

### Later

- Timeline editor UI with live preview. HyperFrames is an optional plugin because of its GSAP licence. Extract to `@jini-ai/video-editing` once a second consumer exists.
- Avatars and UGC video.
- Per-ad landing pages, using Jini's GrapesJS `html-editor` or Puck.
- Self-serve signup, subscriptions and free-trial credits.
- Create-and-swap ads inside a monthly envelope.
- Teams and an agency portal.
- Other ad networks, one at a time with a live proof each. 13 are parked.
- CRM, inbox, SEO/AEO, lifecycle email/SMS.

### Never (in core)

- Multi-tenant shared-process SaaS while plugins are unrestricted.
- Ad spend passing through OM, or a percent-of-spend fee.
- Persona farms, visitor de-anonymization, cross-customer learning, own foundation models, hourly bid engines.
- Remotion, Twick or OpenVideo as dependencies.
- Cold email, direct mail and TV, except as community plugins.

## Hosting (all 4 agree on option (a))

- **One OM instance per customer plus one shared gateway.** Separate VMs keep customers' unrestricted plugins away from each other. Master keys and the credit ledger never enter a customer instance; the gateway enforces balances itself.
- **Multi-tenant SaaS:** deferred, probably never, while plugins are unrestricted.
- **Desktop only:** stays the self-hosted surface. It fails "log in online".
- **Monthly cost estimates (unverified):**

  | Estimate | 10 customers | 100 customers | Includes |
  |---|---|---|---|
  | Fable | $100–200 | $600–1,300 | infrastructure only |
  | Gemini | ~$60 | ~$360 | auto-suspending machines; usage passed through |
  | Codex | $480–650 | $3.9–5.3k | VMs, Zernio and ~$20 per customer of AI usage |

  Prepaid credits cover AI usage. Subscriptions must cover infrastructure and support (about 30 min per customer per month, by Codex's estimate). Zernio charges per connected account **and** per active ad (first 500 free, then $0.01).
- **Smallest hosted version:**
  - one business, one user, one Meta account
  - managed chat, image generation, launch, reporting and lead capture
  - set up by hand for 5–10 invited clients
  - top-ups through a payment link

  Estimates range from about 1 week (Gemini) to 3–5 weeks (Sonnet).
- **Terms to respect:**
  - Higgsfield restricts reselling its API on its own; keep the gateway internal to OM's workflows.
  - Anthropic's terms forbid intermediating or reselling Claude subscription credentials.

## Decisions for the owner

1. **Spend autonomy.** Three of four (Fable, Sonnet, Gemini) want a **cut-only mandate**:
   - Pausing losers, lowering budgets and pacing down need no card.
   - Anything that adds spend (new money, new ads going live, raising caps) still needs a card.
   - This needs a written amendment to COMMON §10.

   Codex wants exact cards for every activation and budget change during PMF, with only the existing halt as an exception. All four reject the coordinator's "create and swap ads inside a monthly envelope" for now. Fable's bar: 50+ proposals at over 80% approval first.
2. **Gateway as a fifth app.** Fable and Sonnet want a separate key-and-credits service, which needs an architecture amendment. Codex instead puts billing state in an OM slice. All agree master keys stay out of customer instances.
3. **Start OM's own Meta app review now** (Fable). It takes weeks; Zernio covers the gap.
4. **Zernio vs Meta's official Ads MCP.** Run both spikes, a few hours each. If Meta's MCP does OAuth, uploads and paused creates for ordinary users with no app review, it becomes the Meta default and Zernio covers TikTok, LinkedIn and organic.
5. **The prepay test:** ask 5 clients to prepay about $50 before building the gateway.
6. **Small structural calls:**
   - Video: a `video-projects` slice or a folder inside `creative`?
   - Routines: in `campaigns` or a new `autopilot` slice?
   - Gemini also proposes merging forms+leads, contacts+privacy and web-events+measure. The others say not before a live ad.

## Cheapest first steps (all 4 converge)

1. **Days:**
   - meta-ads doctor
   - admit activate, stop and metrics
   - translator fixes
   - remove the `serve.ts` vendor hard-coding
   - run the owner's **real $10/day Facebook + Instagram ad**

   In parallel, run the Zernio paused-create spike and the Meta Ads MCP spike.
2. **Hand-provision one VM** with today's build for one real client, and ask five clients to prepay, all before writing gateway code.
3. **Then the PMF loop (weeks):**
   - brand kit
   - live image ads
   - budgets, pacer and kill switch
   - needs-you queue
   - weekly report
   - Zernio plugin
   - the gateway and hosted image
4. **Next:** video v1 and Google Search.

## Owner decisions (2026-11-16, after the debate)

1. **Spend autonomy: cut-only mandate,** the majority view.
   - Pausing losers, lowering budgets and pacing down need no card.
   - Anything that adds spend needs an exact card.
   - Todo: write the COMMON §10 amendment.
2. **The key-and-credits gateway is a separate fifth app.** Todo: amend the target architecture.
3. **OM's own Meta app review:** undecided. The coordinator recommends deferring it, using Zernio (or Meta's MCP) meanwhile, and revisiting if the hosted pilot shows demand.
4. **Zernio vs Meta Ads MCP:** decide later, after the spikes.
