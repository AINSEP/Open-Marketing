# Render (tryrender.ai) and Zernio: recon

Date: 2026-11-16. Sources: tryrender.ai home, /products/meta-ads, /help/autopilot, /privacy, /docs/api; zernio.com pricing, blog and docs. Render is closed source, so this covers capabilities and the vendors its privacy policy names, not code.

## Render in one paragraph

YC-backed "one AI agent for all your marketing". Says it has 17,200+ business owners. Set a budget, turn on channels, and Render makes the ads, launches them, checks results daily, pauses losers, makes variants of winners and reports weekly. Channels: Instagram (Feed/Stories/Reels), Facebook (Feed/Stories), Google Search, YouTube, streaming TV (via Vibe), cold Email Outreach, Direct Mail (US postcards). Also AI Studio (video/image/graphic/animation ads), AI Websites, Social (posting, scheduling, inbox), Brand Kit, and a public API with an MCP server.

## How they reach Meta and Instagram (the key finding)

- **Through Zernio, not their own Meta app.** Privacy policy: "You connect your Meta (Facebook and Instagram) business through Zernio, Render's service provider for connecting to Meta." Zernio also connects Instagram, Facebook, TikTok and YouTube for organic posting.
- Zernio (formerly "Late", getlate.dev) is a unified social and ads API. It calls itself an approved Meta Marketing Partner, with "no Meta App setup required". Its ads API covers Meta, Google, TikTok, LinkedIn, Pinterest, X, OpenAI and Reddit ads: campaigns, ad tree, boost post, standalone ads, audiences (SHA-256 hashing done for you), lead forms with a `lead.received` webhook, and daily insights. Its MCP server has 280+ tools. Connect: `GET /v1/connect/{platform}/ads` with `adAccountIds`; an `x-connect-token` header hands the connect flow to your own customers.
- Zernio pricing: billed per connected account, and ad accounts count. 1–2 accounts are free, 3–10 are $6/mo each, 11–100 are $3, 101+ are $1. Ads are billed per active ad, and the first 500 are free.
- The user sees "Continue with Facebook", which is Facebook Login for Business. They pick the business portfolio, ad accounts, Pages, Instagram accounts, pixels and catalogs, and are told to "keep every permission on". To disconnect: Facebook settings → Business Integrations.
- **Ads run in the customer's own ad account, on the customer's own card.** "Ad spend never passes through Render." Render charges a 20%, 15% or 10% fee on spend through Stripe, and Stripe receives ad account names and spend. The fee applies to all spend on the connected account, including campaigns the customer runs themselves.
- Their setup screens handle the real-world blockers: "I don't have an ad account yet", "Open Meta Billing" (payment method), accepting Meta policies, "Check again" / "I've done it" polling, and owner emails at day 0, 2 and 6. A 30-minute sign-in window. Setup builds on the last 90 days of account activity. Existing campaigns: "Hand to Render", "Put new ads here", "Take back", "Pause".

## Google, YouTube, TV

- Google Ads: their own Google sign-in with the Google Ads scope, plus a manager-account (MCC) link that is removed on disconnect. Workspace admins may need to trust the app. Lead counting covers calls over 30 seconds, call tracking for the site's number, Google tag forms, enhanced conversions and a lead value. One campaign per service, at least $5/day per campaign, 3 services under $60/day and up to 8 above. Locations, ad schedule, Shopping through Merchant Center. Rejected ads are rewritten once.
- YouTube: videos uploaded as unlisted through the YouTube Data API, campaigns through Google Ads. Goal starts as conversions and falls back to clicks after 3 days with no conversions. Shown first to people who searched for what you sell. At least $10/day.
- Streaming TV: the customer's own Vibe account through Vibe OAuth. At least $50/day.

## Meta Autopilot mechanics (from the product page and help)

- 10–58 new ads a week depending on budget, 20 in the first batch. Once there are winners, about a quarter of each batch are variants of them.
- Daily: pause ads that spend without results. Every 2 hours: stop any ad that's overspending.
- Objective starts at clicks and moves to sales or leads once Meta can count them. With few sales, they optimize for a step Meta sees more often, like checkouts started. Past buyers are excluded.
- Finds the existing pixel. If tracking or the site breaks, new launches stop. If Meta can't see conversions, a "Needs you" card offers three choices: fix tracking, use an instant form, or "Run for site visits until tracking works".
- Rejected ads are rewritten and resubmitted. Seasonal sale ads are made ahead of time and stop when the sale ends. Spam comments are hidden. Leads go to email or the CRM.
- Meta's own AI edits to ads are turned off. Special ad categories (housing, jobs, credit) follow Meta's rules, and political ads need approval and a "Paid for by" name.
- Approval levels: Hands-off / Ask before new ads go live / Ask before every change. Budget never changes without the owner. Only the owner can raise it; anyone can lower it.

## Creative and video stack (from the privacy policy's vendor list)

- Models: Anthropic, Gemini and **Veo** on Vertex AI, OpenAI (direct and through Azure), Azure AI (image, speech, translation, content safety), **fal.ai** (image models).
- Voice and music: **ElevenLabs** (voiceover, voice cloning, music, sound effects). Voiceover in 29+ languages.
- Rendering: **Remotion on AWS** (timeline video editor and final render). **Modal** for transcription and video conversion.
- Reading websites: **Firecrawl** (paste your URL and Render learns the business). AI request records go to **Langfuse**.
- Infra: Supabase, Cloudflare R2, Fly.io, Inngest, Upstash, Sentry, PostHog, Stripe, Resend.
- Email Outreach: Smartlead, InboxKit (new sending domains), People Data Labs, Icypeas, Outscraper, MillionVerifier. Direct Mail: PostGrid, Lob, LeadsPlease, US Census geocoder.

## Pricing

Starter $99/mo with 8k credits and a 20% fee on spend. Pro $199 with 20k and 15%. Ultimate $299 with 40k and 10%. 3-day trial, 30% off annual, 30-day money-back guarantee. Credits: a 15-second video is about 300–375 credits; an image is 15. Extra credits cost $0.02. Email Outreach: $49/mo plus 5¢ per email. Postcards from $1.40.

## API and MCP

REST at `/api/v1` (ads, assets, brands, products, uploads, webhooks, voices, credits, usage), an OpenAPI spec, the `@render/sdk` TypeScript SDK, and an MCP server at `/api/mcp` with OAuth 2.1 and 26 tools. Ads use review mode (`awaiting_approval` with plan and cost, then approve) or auto mode. Idempotency keys, per-key credit ceilings, and a $2k/mo metered spend ceiling. The public API has no campaign-launch endpoint; launching stays inside the product.

## What this means for OM

- OM's Meta pain (system user tokens, sandbox error 1341012, app-Live error 1885183, no-payment-method error 1359188) comes from making the user do the developer's job. Render sends that to an approved partner (Zernio) and turns the leftover blockers into setup checklist cards.
- Options: (a) a brokered connection plugin like Zernio; (b) Facebook Login for Business in OM's own connection card, with self-hosters bringing their own app (a role on the app means no App Review for your own accounts); (c) both behind one Meta plugin, keeping core vendor-neutral.
- Gaps: one-click connect, an autopilot loop, creative volume and variants of winners, video (voice, music, Remotion), a "Needs you" setup checklist, hosted landing pages and public media, organic social and an inbox, Google/YouTube depth, a public API and MCP, cold outreach, direct mail, and streaming TV.
