# 04 - Vendor stacks behind AI ad / marketing tools (2026-11-16)

Method: web search + page fetches only. Legend: **[F]** = documented fact on a first-party page (URL given); **[T]** = third-party report/review (treat as weaker); **[I]** = my inference; **[K]** = background knowledge not re-verified today (open-source alternatives, general pricing).

Honest coverage note: many first-party privacy/subprocessor URLs 404 or name no vendors (Arcads, MakeUGC, Quickads, Typeface, Madgicx, AdAmigo, Marpipe, Omneky, Zeely, Hunch, Billo, Tagshop, Waymark, Predis, Smartly: no usable vendor list found). Those rows are marked "not found" instead of guessed. The strongest evidence comes from subprocessor lists (Synthesia, Luma, Jasper, HeyGen) and middleware pricing pages.

## (a) Per-company table

| Company | Evidence URL | Models/APIs found | Video/render | Voice/music | Avatars | Ad connectivity | Confidence |
|---|---|---|---|---|---|---|---|
| Render (tryrender.ai) - already done by lead | (privacy policy) | Anthropic, Gemini/Veo, OpenAI/Azure, fal.ai | Remotion on AWS, Modal | ElevenLabs | n/a | Zernio | High [F] |
| Synthesia (reference, avatar leader) | https://synthesia.io/terms/list-of-subprocessors-long | Anthropic, OpenAI, Google, Microsoft, Exa (search), Cinder (moderation); gen media via fal, Black Forest Labs, BytePlus, Runway, MachGen | AWS, Modal Labs + Baseten (video processing/dubbing), Mux (CDN), MongoDB, LiveKit (interactive) | ElevenLabs, Cartesia, Google, Microsoft, OpenAI, IBM, WellSaid, CoeFont TTS; DeepL translate; AssemblyAI STT; ai-coustics audio cleanup | Own avatar models [I] (not a vendor-listed item) | StackOne (customer integrations) | High [F] |
| HeyGen | https://security.heygen.com/ (list), DPA https://www.heygen.com/data-processing-addendum | Anthropic, xAI, fal | Not stated | Cartesia (TTS), AssemblyAI (STT) | Own avatar models [I] | Not stated | High for the 5 names; list may be partial [F] |
| Luma (Dream Machine; model vendor, shows reseller ecosystem) | https://lumalabs.ai/legal/subprocessors | Anthropic, Together AI, Groq, OpenAI (moderation) | Own models; also resells/uses Kling, MiniMax, BytePlus, BFL, Ideogram, Replicate, fal | ElevenLabs (audio) | n/a | n/a | High [F] |
| Jasper | https://jasper.ai/subprocessors | LLMs: Anthropic, Cohere, Google Gemini, OpenAI (agentic features) | Cloudflare, Google Cloud, Vercel | none listed | none | Paragon (embedded integrations iPaaS) | High [F] |
| Creatify | https://creatify.ai/privacy (no vendors named); docs https://docs.creatify.ai/api-documentation/ai-avatar/lipsync-v2 ; review https://creatify.ai/blog/higgsfield-ai-review-%282026%29-is-it-worth-it | Own "Aurora" avatar video model (also published on ElevenLabs), "Asset Generator with 40+ models" (i.e. resells others) | Own pipeline "Creatify Agent" (research -> script -> avatar -> shots -> QA) | Own voice catalog (1500+ personas) | Own: Lipsync v1/v2, Aurora | Reads Google/Meta ads accounts (privacy policy) | Medium: product claims [F], vendors undisclosed |
| Arcads | https://intercom.help/arcads/en/articles/13573182-introducing-ugc-studio | "UGC Studio" video made with **Veo 3.1** [F]; image model unnamed ("trained on UGC examples") | Veo 3.1 for UGC Studio; classic actors likely licensed real-actor footage + lipsync [I] | not found | Actor library (300-1000+ per reviews [T]) | none found | Medium; only Veo 3.1 confirmed |
| Higgsfield | https://creatify.ai/blog/higgsfield-ai-review-%282026%29-is-it-worth-it [T]; own privacy https://higgsfield.ai/privacy-policy names only Stripe, Google sign-in, DataRep | Aggregator: Kling 3.0, Veo 3.1, Sora 2, Seedance 2.0, WAN, Hailuo [T]; "Click to Ad" = URL -> video; UGC Builder on Veo 3 [T] | Routes to third-party models in a credit wallet | not found | via models | none found | Medium [T]; OM already ships a Higgsfield Jini plugin |
| Captions / Mirage | https://mirage.app/legal/privacy-policy | policy only says "third party partners" for AI features and "AI music services"; no names | not found | "AI music services" (unnamed) | not found | none | Low: no names [F] |
| Icon (icon.com) | https://icon.com/privacy | no AI vendors named (first 100k chars read); Google Drive API, Google Analytics | not found | not found | not found | Meta/Twitter as ad partners only | Low |
| AdCreative.ai (Appier) | https://www.adcreative.ai/privacy-policy | claims "All AI models are developed and run internally" [F, self-claim]; AWS (EU/Ireland) storage | image creatives | n/a | n/a | Google + Meta ad account connect (optimization) | Medium: claim of in-house models unverified |
| Pencil (Brandtech) | https://trypencil.com/blog/articles/announcing-google-veo2 ; https://lbbonline.com/news/brandtech-group-supercharges-gen-ai-marketing-platform-pencil-pro-with-google-cloud-collaboration | Built on OpenAI GPT family; Pencil Pro with GPT-4, Stable Diffusion, Runway; Google Veo 2 (Apr 2025); Google Cloud Marketplace (Aug 2025); also Adobe, Bria [T] | Runway, Veo | not found | not found | Ad-platform publishing (not detailed) | Medium-high for models [F press], low for rest |
| Predis.ai | https://predis.ai/privacy-policy/ (404) | not found | not found | not found | not found | Social publishing | Not found |
| Typeface | search only; no first-party list found | not found (a typeos.com list names Azure OpenAI but domain match uncertain, ignore) | n/a | n/a | n/a | n/a | Not found |
| Birch (ex-Revealbot) | https://bir.ch/legal/data-processing-2026-10-14 | DPA names entities only (Birch Team Inc., Revealbot S.L.); no vendor table seen | n/a | n/a | n/a | Meta/Google/TikTok/Snap rule automation (core business is ads API) [K] | Low |
| Smartly.io, Madgicx, AdAmigo, Marpipe, Motion, Omneky, Zeely, Hunch, Waymark, MakeUGC, Quickads, Billo, Tagshop | various | No first-party stack evidence found this session | | | | | Not found; do not infer |
| Pipeboard (connectivity) | https://pipeboard.co/ ; https://pipeboard.co/guides/best-ads-mcp | MCP server; repo pipeboard-co/meta-ads-mcp (license unverified) | n/a | n/a | n/a | Meta, Google, TikTok, Snap, Reddit, LinkedIn, Pinterest (writes), +analytics; "Badged Meta Business Partner" | High for coverage [F] |
| Zernio (connectivity) | https://zernio.com/pricing.md ; https://docs.zernio.com/pricing/ads | unified API | n/a | n/a | n/a | Organic + ads: Meta, Google, LinkedIn, TikTok, Pinterest, X, OpenAI Ads, Reddit, Microsoft Ads | High [F] |

Takeaway from the table: where a vendor publishes a subprocessor list (Synthesia, HeyGen, Luma, Jasper), it is almost entirely third parties. The avatar/UGC specialists (Arcads, Creatify, Captions, Icon) disclose least, so their "own model" claims are unverifiable. Pencil is the clearest documented case of an ad tool that is explicitly a wrapper over OpenAI, Runway, Stable Diffusion and Veo.

## (b) Building-block catalog

Pricing is a signal, not a quote. Prices from first-party pages fetched today are [F]; the rest are [K] or [T].

| Category | Vendors seen | API? | Price signal | Hosted / self-host | Best open-source alternative [K] |
|---|---|---|---|---|---|
| LLM (copy, planning) | Anthropic, OpenAI, Google Gemini, Cohere, xAI, Together, Groq | yes | per token | hosted | Llama/Qwen/Mistral via vLLM or Ollama |
| Video generation | Veo (Vertex), Sora 2, Kling, Seedance/BytePlus, MiniMax/Hailuo, Runway, Luma, WAN | yes (direct or via aggregators) | per second / credits; Higgsfield credit tiers [T] | hosted | Wan 2.x, HunyuanVideo, LTX-Video (need GPUs) |
| Model aggregators / inference | fal.ai, Replicate, Together, BytePlus, Baseten, Modal | yes | per output/GPU-second | hosted (Modal/Baseten also host your own code) | self-host ComfyUI/vLLM on rented GPUs |
| Image generation | Black Forest Labs (FLUX), Ideogram, Stable Diffusion, Bria | yes (often via fal) | per image | hosted | FLUX.1 dev/schnell, SDXL |
| Voice TTS / cloning | ElevenLabs, Cartesia, Google, Microsoft, OpenAI, IBM, WellSaid | yes | per character; ElevenLabs tiered | hosted | Kokoro, Chatterbox, F5-TTS, XTTS (quality gap on cloning) |
| Music / SFX | ElevenLabs music, "AI music services" (unnamed) | yes (ElevenLabs) | credits | hosted | MusicGen, Stable Audio Open (weak for ad grade) |
| Speech-to-text | AssemblyAI, Google, Microsoft | yes | per audio hour | hosted | Whisper / faster-whisper (strong) |
| Avatars / UGC actors | HeyGen, Synthesia, Creatify Aurora, Arcads, Captions | HeyGen/Creatify/Synthesia have APIs; Arcads API unverified | $0.5-11 per video-minute signals [T] (Arcads ~$11/video on starter [T]) | hosted | MuseTalk, LatentSync, Wav2Lip family for lipsync (lower fidelity than commercial) |
| Rendering / editing | Remotion (+Remotion Lambda), Mux (delivery), Cloudflare | Remotion is a library | Remotion needs a paid company license for cloud rendering above small teams [T: remotion docs]; Lambda runs in own AWS | self-host (own AWS or any Node host) | Remotion is source-available not OSI-open [K]; open alternatives: ffmpeg, MLT, Revideo (MIT), Editly |
| Website/product reading | Firecrawl, Exa (search) | yes | per page/credit | hosted + OSS | Crawl4AI, Firecrawl AGPL self-host, Playwright |
| Moderation | Cinder, OpenAI, Hive | yes | per call | hosted | OpenAI moderation free API; Llama Guard |
| Ad-account connectivity (write) | Pipeboard, Zernio, Supermetrics Campaign Manager, Ayrshare, Windsor.ai, Meta official MCP | yes / MCP | see middleware table | hosted (OSS Meta MCP exists) | official Meta/Google/TikTok SDKs (need your own app review) |
| Embedded integrations / OAuth | Nango, Unified.to, Paragon, StackOne | yes | see middleware table | Nango self-host (enterprise plan), others hosted | Nango (open-core, Elastic license [K]), Activepieces, n8n |
| Observability / infra | Langfuse (Render), Datadog, PostHog | yes | usage | OSS self-host | Langfuse, PostHog, Grafana |

### Ad-platform connectivity middleware

| Vendor | Covers | Organic vs ads | Need own Meta/TikTok app review? | Pricing (first-party unless noted) |
|---|---|---|---|---|
| Zernio | Social + messaging + ads in 9 networks (Meta, Google, LinkedIn, TikTok, Pinterest, X, OpenAI Ads, Reddit, Microsoft) | both | Not stated on pages fetched; [I] uses its own approved apps like peers, confirm before relying | Per connected account: first 2 free, $6/mo (3-10), $3 (11-100), $1 (101+); ads $0.01 per active ad/mo, first 500 free; no ad-spend cut [F] |
| Ayrshare | 14+ social networks; Business plan advertises "create Facebook Ads on behalf of your users" | both (ads FB/IG/Google, not Launch tier) | Ayrshare says users link to its approved Meta app so no own review [F self-claim; ads coverage not confirmed] | $149 Premium, $299 Launch, $599+ Business, enterprise from 300 profiles [F] |
| Pipeboard | Meta, Google, TikTok, Snap, Reddit, LinkedIn, Pinterest writes; 11 ad platforms + analytics | ads | Pages don't describe app review; it is a badged Meta Business Partner so customers do not need their own [I] | Free plan; paid ~$29.90 / $99 / $199 per month [T] |
| Supermetrics (Campaign Manager + MCP) | 7 ad platforms incl. ChatGPT Ads; write per ad account, new campaigns paused, budget caps | ads (+reporting) | n/a (customer authorises own ad account) | Needs plan with MCP access; price not found |
| Windsor.ai | 350+ sources, read + write (pause, budgets) on all plans, MCP server | ads/analytics | not stated | $0 / $23 / $118 / $299 / $598 per month by sources+accounts [F] |
| Nango | 1,300+ API auth, 10k tools/syncs, bring-your-own OAuth app or Nango-managed | generic | BYO app supported (then you do the review) or use pre-approved | Free; $50/mo PAYG ($0.29/connection); self-host on enterprise [F] |
| Unified.to | Marketing (172) and Advertising (49) integrations, unified API | generic | BYO OAuth app supported | $0 test; $750/$1,500/$3,000 per month by API calls; self-host only enterprise [F] |
| Buffer / Hootsuite APIs | publishing; Buffer API exposes no ads/comments/DMs and no third-party OAuth for new developers [T]; Hootsuite requires app registration and approval [T] | organic | n/a | not worth building on [I] |
| Funnel | reporting-first; write access not found | ads data | n/a | not found |
| Meta official Ads MCP | Meta only; drafts/paused by default; beta since 2026-04-29 | ads | n/a | free in beta [T] |

Note: Meta says "Ads Management Standard Access" is now "Marketing API Access Tier" (May 2026) [T via search of Meta docs]. A direct integration still needs a Meta app with `ads_management` and review; this is the main reason everyone buys connectivity.

## (c) Patterns

1. **Nearly everyone buys models.** Where a list is published, the entire generative layer (LLM, image, video, TTS, STT, moderation) is third-party. Synthesia has ~30 AI/media subprocessors; HeyGen lists Anthropic, xAI, fal, Cartesia, AssemblyAI; Jasper runs four LLMs. Even Luma (a model vendor) buys from Kling, MiniMax, BFL, ElevenLabs, fal.
2. **Aggregators over single vendors.** fal.ai appears in Render, Synthesia, HeyGen, Luma. Higgsfield and Pencil are explicit multi-model routers. Model swaps are a marketing feature (new Veo/Kling/Sora version = new release).
3. **What they "build" is thin and sticky:** the orchestration pipeline (URL -> research -> script -> shots -> QA, e.g. Creatify Agent), the template/brand system, the avatar/actor library and rights/licensing, the editor UI, and the data loop on ad performance.
4. **Rendering is Remotion-or-ffmpeg plus a serverless GPU/CPU host** (Render: Remotion on AWS + Modal; Synthesia: Modal, Baseten, Mux, AWS).
5. **Ad connectivity is bought, not built**, because of Meta/TikTok/Google review and developer-token overhead (Pipeboard, Zernio, Supermetrics, Ayrshare). Ad-platform writes default to paused or approval-gated.
6. **Claims of "all models developed in-house" (AdCreative.ai, Creatify Aurora) exist but cannot be verified from the outside;** the avatar-lipsync layer is the only place where in-house models are plausible at scale [I].
7. **Disclosure is the weak spot:** the UGC specialists publish no vendor list, so for them everything is inference.

## (d) Implications for OM (all as swappable plugins; no vendor named in core)

Build-vs-buy calls:
- **Buy as plugins (capability ports):** video-gen, image-gen, TTS/voice, music, avatar/UGC actor, STT, moderation. Preferred default transport = an aggregator plugin (fal/Replicate style) plus direct plugins for Veo, ElevenLabs. Fits the existing Higgsfield Jini plugin pattern: capability manifest, provider chosen in settings.
- **Buy for ad-account connectivity, with BYO-credentials as the self-host path:** offer (1) a "connectivity-hub" plugin class (Zernio / Pipeboard / Ayrshare / Supermetrics, all differ only in auth + tool names) and (2) a "direct official API" plugin where the owner supplies their own Meta/TikTok/Google app. This is the real self-host answer to app-review friction. Which hubs let customers skip their own app review is **not confirmed** for Zernio, Pipeboard; confirm with each before promising.
- **Build in OM:** the orchestration agent (URL -> brief -> script -> shot list -> render -> QA -> approval card for spend), brand kit/templates, performance feedback loop, approval and paused-by-default policy, plugin manifests. This is where competitors differentiate and where OM's open-source value lies.
- **Build/self-host (open-source default):** rendering (Remotion needs a company license for cloud rendering; consider ffmpeg or Revideo as unrestricted fallback, flagged [K]), website reading (Playwright/Crawl4AI/Firecrawl self-host), STT (Whisper), observability (Langfuse). These are the "works offline, no spend" defaults.
- **Do not build:** avatar/lipsync models, video-gen models, voice cloning. GPU cost and quality gap are not worth it; keep open lipsync (MuseTalk/LatentSync) as an optional plugin only.
- **Skip:** Buffer/Hootsuite-style publishing APIs as ads path (organic only, access restricted).

Open questions worth a follow-up pass: Zernio/Pipeboard exact app-review model (read their onboarding docs); Arcads/MakeUGC/Captions stack via job posts or network inspection; Remotion license terms for OM's self-hosted users; Supermetrics and Funnel pricing.

## (e) AI video ad editor architecture (Render-style editor)

Scope: how an editor with a 9:16 preview, caption/video/voice/music tracks, a tool rail, and an "ask the chat to change anything" panel is built. Tags as above. The architecture below is **[I]** from the screenshot plus Render's disclosed stack (Remotion on AWS, ElevenLabs, Veo, fal.ai, Modal); only the vendor facts cited with URLs are documented.

### e1. The core idea: the timeline is one JSON document

Everything on screen is derived from a single serializable document (a "composition"). Nothing in the UI holds state the JSON does not hold. A plausible shape [I]:

```
Project { fps, width:1080, height:1920, duration,
  tracks: [
    { id:"captions", kind:"text",  clips:[{ id, start, end, text, words:[{w,start,end}], style }] },
    { id:"video",    kind:"video", clips:[{ id, start, end, src, prompt, provider, seed, trimIn, trimOut, status }] },
    { id:"voice",    kind:"audio", clips:[{ id, start, src, script, voiceId, alignment }] },
    { id:"music",    kind:"audio", clips:[{ id, start, src, volume, ducking }] } ],
  transitions:[{ from, to, type, duration }],
  assets:[{ id, url, kind, meta }] }
```

- **Preview:** the Remotion Player renders this JSON as React components in the browser; the same components are used for export [K, Remotion design; docs https://www.remotion.dev/docs/lambda].
- **Export:** Remotion Lambda (distributed render in the customer's own AWS account, chunks rendered in parallel) or a server render; Render discloses Remotion on AWS [F, per lead's brief]. Remotion renders by driving headless Chromium frame by frame [T], which is why serverless chunking matters.
- **Why it matters for OM:** the JSON is the contract between UI, agent, and renderer. If a different renderer (ffmpeg, Shotstack, Creatomate) can consume the same JSON via an adapter, the render plugin is swappable.

### e2. Chat edits: patches vs regeneration

Two kinds of edit, and the agent needs a tool for each [I]:
1. **Structural edits = JSON patches (cheap, instant, free of generation cost):** "make captions yellow", "cut shot 2 to 3 seconds", "music quieter", "swap clip order", "add a transition". The agent calls typed tools (`set_clip_prop`, `trim_clip`, `move_clip`, `set_style`, `add_transition`) that apply RFC 6902-style patches or reducer actions, and the Player re-renders immediately. Undo/redo falls out of the patch history.
2. **Content edits = regenerate one node:** "make shot 2 a close-up of the product", "redo the voiceover warmer". Only that clip is re-generated (new `prompt`/`seed`, status `pending` -> `ready`), and downstream things that depend on it (captions from voice alignment, total duration) are recomputed. A generation is an async job, so the clip carries `status` and a placeholder while the job runs.
3. **The "plan" in the chat (Script -> 3 shots -> Voiceover -> captions -> music)** is a DAG of generation jobs that fill the empty timeline. A human-visible plan with per-step approval is where OM's spend-approval cards fit.
4. Keep the agent's context small: give it a compact summary of the timeline (ids, times, prompts) and the tools, not the raw JSON, and validate every patch against a schema before applying [I].

### e3. Captions need word-level timing

- **ElevenLabs TTS with timestamps:** the API returns audio plus an `alignment` object with parallel arrays `characters`, `character_start_times_seconds`, `character_end_times_seconds` (character-level, group into words yourself) [F: https://elevenlabs.io/docs/api-reference/text-to-speech/convert-with-timestamps].
- **When the voice is not from a timestamped TTS** (uploaded audio, other TTS, cloned or speech-to-speech output): run speech-to-text/forced alignment. Whisper gives segment times; WhisperX (wav2vec2 forced alignment) gives word times [K]. AssemblyAI is a hosted option (HeyGen and Synthesia list it) [F, section a].
- Caption clips then store `words:[{w,start,end}]`, and the render component highlights the active word. Caption styling is a patchable style object, so "change the caption look" is a patch, not a regeneration.

### e4. Shots: generation, extension, transitions, splitting

- **Shot generation:** text-to-video or image-to-video from Veo, Kling, Runway, Luma, Wan, Seedance; usually reached through an aggregator such as fal.ai or Replicate (fal appears in Render, Synthesia, HeyGen, Luma) [F section a]. Calls are async queue jobs with a webhook or poll, with clip length capped at a few seconds per call [K].
- **"AI Extend":** image-to-video using the last frame of the previous clip as the first frame of the next, or a provider's native extend endpoint; stitch with a short crossfade [I/K].
- **Generative transitions:** two options. Cheap = deterministic renderer transitions (fade, wipe, zoom; no model). Expensive = generate a bridging clip from the last frame of A to the first of B (first/last-frame video models) [K]. Make "transition" a typed node with `kind: render | generated`.
- **Splitting/analysis:** PySceneDetect or `ffmpeg -vf select='gt(scene,0.4)'` to cut uploaded footage into scenes, `ffprobe` for metadata, ffmpeg frame extraction for thumbnails and for keyframes handed to a vision model [K]. These run best on a Modal-style worker (Render uses Modal for transcription/conversion [F per brief]; Synthesia uses Modal and Baseten [F]).
- **Waveform tracks:** precompute peaks server-side with ffmpeg/audiowaveform and store them on the asset, so the timeline UI does not decode audio [I].

### e5. Editor UI options (the "timeline" is the expensive part to build)

| Option | What it is | License / price signal | Fit for OM |
|---|---|---|---|
| Remotion Player + your own timeline | Preview/render engine; you build the timeline UI | Free for individuals and companies of up to 3 people; larger companies need a Company License: "Remotion for Creators" $25/month per seat, or "Remotion for Automators" $0.01/render ($100/month minimum, for automated rendering products); Enterprise from $500/month [F: https://www.remotion.dev/docs/license/pricing.md]. Source-available, not OSI open source | Strong default but license is a gate for any OM user company over 3 people; render plugin must make that explicit |
| Remotion Editor Starter | Pre-made timeline, canvas, font picker, uploads, snapping, undo/redo, captioning, 80+ feature flags; Lambda and client-side export | Own product license, one-time purchase for small teams, Company License for larger; included in Enterprise [F: https://www.remotion.dev/docs/editor-starter]. Cannot redistribute source or embed in a sold editor [T: Remotion timeline license] | Not redistributable inside an open-source repo; poor fit for OM |
| Remotion Timeline (paid component) | timeline UI only | no redistribution of source, no embedding in a sold editor [T] | same problem |
| designcombo/react-video-editor (now OpenVideo) | React editor built on Remotion | **Verified on GitHub 2026-11-16 (LICENSE file):** "OpenVideo License", two tiers. Free for individuals, for-profit orgs with up to 3 employees, non-profits, and evaluation; company license (contact cloud@openvideo.dev) for larger for-profits. Forbids selling or relicensing derivatives. Not OSI open source | Not usable as an OM dependency (OM users above 3 employees would need a license) |
| Twick (@twick/timeline, video-editor, studio, live-player) | React SDK for timeline editors, AI captions, client-side MP4 export; ~550 stars, last push 2026-06 | **Verified on GitHub 2026-11-16:** LICENSE.md is a "Sustainable Use License v1.0" (custom, GitHub reports NOASSERTION), restricts commercial use. Not open source | Not usable as an OM dependency without legal review; use as design reference only |
| Revideo (midrender/revideo, ex-redotvideo; fork of Motion Canvas) | "Create videos with code": TypeScript video library with renderer and player | **Verified on GitHub 2026-11-16:** MIT (README badge and LICENSE, copyright motion-canvas); ~4.2k stars, last push 2026-07 | Open, unrestricted render engine candidate for the renderer plugin (no per-seat licensing); no ready timeline UI |
| OpenCut | MIT (verified via GitHub API, ~98.7k stars, last push 2026-09); "open-source CapCut alternative"; rewrite in progress with planned Editor API, plugins, MCP server for AI agents, headless batch render [F: https://github.com/OpenCut-app/OpenCut] | MIT; not accepting contributions during rewrite | Best open timeline UI candidate; watch the rewrite |
| Remotion (remotion-dev/remotion) | GitHub license shows NOASSERTION ("Other") = Remotion License, source-available (verified) | see pricing row above | Fine as an optional plugin, not as core |
| IMG.LY CE.SDK | Licensed white-label editor SDK | Sales-quoted OEM/reseller terms [T] | Not open source; skip for OM core |
| Shotstack, Creatomate, json2video | Hosted render APIs driven by a JSON edit spec; Shotstack also sells a white-label editor SDK | Shotstack from ~$49 for 200 min at 720p; json2video credits (free tier ~10 min); Creatomate ~$99 Growth tier [T, vendor-biased] | Good as swappable "render" plugins and as prior art for a JSON schema; hosted, so not self-host-first |

### e6. Recommended OM design

**Principle:** the Project JSON is OM's own versioned schema (in a contracts package, pure types), the agent edits it only through typed tools, and every generator or renderer is a plugin behind a capability port. Core never names a vendor.

1. **`timeline` feature slice (OM-owned):** Project schema + reducer + patch history (undo/redo) + schema validation. Agent tools: `timeline_get_summary`, `timeline_apply_patch`, `timeline_set_clip_prop`, `timeline_trim`, `timeline_move`, `timeline_add_track/clip/transition`, `timeline_regenerate_clip(clipId, instruction)`, `timeline_render(preset)`. Each mutating tool returns the new summary and validation errors.
2. **Job/asset layer:** every generation is an async job (queued, running, ready, failed) writing an asset and updating the clip status. Spend estimate attached to each job; the existing approval card gates spend, then the agent proceeds. Idempotent by (clip, prompt, seed, provider).
3. **Generator capability ports (each swappable plugin):**
   - `video.generate` (text/image -> clip; optional `extend`, `first_last_frame`): plugins for aggregator (fal/Replicate), Veo, Kling, Runway, Luma, Higgsfield (already exists as a Jini plugin).
   - `voice.speak` returning audio + word alignment (ElevenLabs-style); fallback `speech.align` (WhisperX/Whisper local) when a provider returns no timestamps.
   - `music.generate`, `image.generate`, `avatar.generate`, `stt.transcribe`, `scene.detect` (PySceneDetect/ffmpeg, local default).
   - `render.export(Project, preset) -> file`: plugins for Remotion (Lambda/server, license-gated), ffmpeg-native renderer (open default), hosted JSON renderers (Shotstack/Creatomate/json2video) through a Project-JSON adapter. Preview and export use the same adapter family so what the user sees matches the file.
4. **Studio UI:** a timeline UI over the Project JSON with a preview player. Evaluate OpenCut (MIT) and a thin custom timeline; Twick (Sustainable Use License) and designcombo/OpenVideo (3-employee free tier) are not usable as core dependencies. Revideo (MIT) is the open code-first render engine to compare against Remotion; avoid Editor Starter because its source cannot be redistributed. Preview can be Remotion Player if its license terms are surfaced to users, or a simple canvas/ffmpeg.wasm player as the unrestricted fallback [I].
5. **Chat panel:** the same agent that plans (Script -> shots -> voice -> captions -> music) as a job DAG, shows the plan, then executes through tools. Patch-first: prefer a cheap structural patch over regeneration, and say when a request will cost money.
6. **Defaults for self-hosters:** local ffmpeg render, Whisper alignment, scene detection local; all generative plugins are opt-in with the owner's keys. This preserves a no-vendor-spend path.

### e7. Risks and open items

- **Remotion license is the main legal risk:** free only for individuals and companies of up to 3 people; larger companies need a paid Company License ($25/month per seat for Creators, or $0.01/render for Automators with $100/month minimum) [F]. A self-hosted OM used by a bigger company would need a license, so the Remotion render plugin must say so and OM should ship an ffmpeg-based alternative.
- **Unverified:** OpenCut rewrite maturity, Shotstack/Creatomate current prices, exact Editor Starter price, caption provider inside Twick.
- **Frame accuracy and sync:** browser preview and server render can drift (fonts, video decoding); budget for a render-parity test set [I].
- **Latency/cost:** generated shots dominate cost and time; the editor must treat generation as slow async work and keep patch edits instant.
