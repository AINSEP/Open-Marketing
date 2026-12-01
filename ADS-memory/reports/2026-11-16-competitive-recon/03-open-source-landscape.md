# Open-source landscape delta for Open Marketing (OM)

Date: 2026-11-16. Method: `gh api repos/...` (stars, SPDX license, pushed_at, language) plus `gh search repos` and README reads. "Last commit" is GitHub `pushed_at`. Star counts are as of today. Not repeated here: anything in `OSS-Marketing-Repos/docs` (nalarin, Adport, OpenAdKit, Postiz, OOSA, Chatwoot, Dittofeed, Formbricks, Inngest, Jitsu, Listmonk, Matomo, Mautic, Novu, RudderStack, Trigger.dev, Unomi).

Caveats: GitHub search was rate limited, so discovery is broad but not exhaustive. Many search hits are 0-star template repos and were dropped. NOASSERTION means GitHub could not classify the license; the real license is noted where known. Model "licenses" cover code only unless noted; check weights separately (flagged where known to differ). "OM use" legend: ADOPT = ship as/behind a plugin, REF = steal ideas, IGNORE.

## 1. AI marketing and ads agents (end to end or near)

Finding: no maintained open-source repo plans, launches and optimizes paid ads across networks the way OM intends. The space is skills/MCP bundles and narrow agents. OM's scope is genuinely open.

| Name | Repo | Stars | License | Last commit | Lang | What it does | OM use |
|---|---|---|---|---|---|---|---|
| marketingskills | coreyhaines31/marketingskills | 60756 | MIT | 2026-11-11 | JS | Marketing skill pack (CRO, copy, SEO, analytics) for Claude Code and agents | REF (prompt/skill content for plugin skills) |
| marketing-team-eve-template | vercel-labs/marketing-team-eve-template | 456 | MIT | 2026-11-16 | TS | Lead agent + 5 specialists on Vercel "eve"; shared brand-context doc; approval pause on irreversible actions (Typefully, Resend, Notion) | REF (team shape, brand-context doc, approval pattern matches OM) |
| unifapi-agent/agents | unifapi-agent/agents | 618 | MIT | 2026-09-05 | JS | Marketing agents/skills (SEO, GEO, local SEO) on a hosted read-only public-data MCP | REF; skills only, data is a paid hosted service |
| AdLoop | kLOsk/adloop | 302 | MIT | 2026-11-16 | Python | Google Ads MCP with GA4, Tag Manager, Reddit Ads; write tools with safety checks | REF (write-safety gating) |
| adspace_agent | google-marketing-solutions/adspace_agent | 38 | Apache-2.0 | 2026-11-14 | Python | Google ADK agent over Google Ads, YouTube, Search for campaign planning (not officially supported) | REF |
| spotify ads-agentic-tools | spotify/ads-agentic-tools | 20 | NOASSERTION | 2026-11-16 | Shell | Claude Code plugin managing Spotify ad campaigns via natural language | REF (new network, vendor-owned agent plugin) |
| Sellbird | ethanplusai/sellbird | 5770 | AGPL-3.0 | 2026-11-13 | Python | Outreach platform run from Claude Code (see cat. 7) | REF only (AGPL) |
| growth-os | nocodework/growth-os | 10 | MIT | 2026-10-16 | n/a | Growth OS skills for any AI agent | IGNORE (tiny) |
| marlo-self-hosted-ai-cmo | Kumar2421/marlo-self-hosted-ai-cmo | 9 | AGPL-3.0 | 2026-11-14 | TS | Self-hosted AI CMO | IGNORE (tiny, AGPL) |
| AICMO/ai-cmo | AICMO/ai-cmo | 57 | MIT | 2025-10-10 | Vue | AI CMO dashboard | IGNORE (stale) |
| meta-ads-agent / ai-ads-agent | jiangylin5-hue/meta-ads-agent (82), dengineproblem/ai-ads-agent (41) | 82 / 41 | none | 2026-10 / 2026-01 | Python | Single-network optimizer agents, no license | IGNORE (no license) |

## 2. Ad-platform MCP servers and SDKs

| Name | Repo | Stars | License | Last commit | Lang | What it does | OM use |
|---|---|---|---|---|---|---|---|
| google-ads-mcp (official) | googleads/google-ads-mcp | 1183 | Apache-2.0 | 2026-11-16 | Python | Official Google Ads MCP (read/report focus) | REF tool surface; OM calls Google Ads API directly in its plugin |
| pipeboard meta-ads-mcp | pipeboard-co/meta-ads-mcp | 1374 | BUSL-1.1 (Apache-2.0 on 2029-01-01) | 2026-10-20 | Python | Most complete Meta Ads MCP: launch campaigns, creative upload, insights. Part of a 5-network family (Meta, Google, TikTok, Snap, Reddit) with a Go CLI | REF only (BUSL is not OSI-open; Meta Business Partner hosted service is a competitor) |
| pipeboard-cli | pipeboard-co/pipeboard-cli | 23 | Apache-2.0 | 2026-09-07 | Go | CLI wrapping the Pipeboard servers | IGNORE |
| mikusnuz meta-ads-mcp | mikusnuz/meta-ads-mcp | 95 | MIT | 2026-10-19 | TS | 135 tools on Marketing API v25.0 | ADOPT as reference for endpoint coverage (TS, MIT) |
| byadsco meta-ads-mcp | byadsco/meta-ads-mcp | 28 | MIT | 2026-11-16 | TS | Agency multi-account, cloud-ready | REF |
| GoMarble facebook-ads-mcp | gomarble-ai/facebook-ads-mcp-server | 371 | MIT | 2026-08-05 | Python | Meta insights/analysis MCP | REF |
| GoMarble google-ads-mcp | gomarble-ai/google-ads-mcp-server | 147 | MIT | 2026-08-05 | Python | Google Ads performance analysis | REF |
| AdsMCP tiktok | AdsMCP/tiktok-ads-mcp-server | 54 | MIT | 2026-10-09 | Python | TikTok Marketing API MCP | REF |
| linkedin-ads-mcp | danielpopamd/linkedin-ads-mcp | 42 | MIT | 2026-09-02 | TS | 25 tools, full write access (campaigns, creatives) | REF (best TS LinkedIn write coverage found) |
| reddit-ads-mcp | filippofinke/reddit-ads-mcp | 2 | MIT | 2026-10-20 | TS | Reddit Ads API v3 create/update | REF (tiny) |
| facebook-nodejs-business-sdk | meta/facebook-nodejs-business-sdk | 626 | NOASSERTION (Meta, custom permissive) | 2026-11-04 | JS | Official Meta Marketing API Node SDK (repo moved to org `meta`) | ADOPT candidate for the Meta plugin; check license text |
| facebook-python-business-sdk | meta/facebook-python-business-sdk | 1624 | NOASSERTION | 2026-11-05 | Python | Official Python SDK | IGNORE (OM is TS) |
| google-ads-meta-ads-mcp | irinabuht12-oss/google-ads-meta-ads-mcp | 8014 | MIT | 2026-10-27 | n/a | Heavily starred "bundle" repo with marketing skills (no language, looks like an awareness repo) | IGNORE (star count suspicious) |
| gaarf | google/ads-api-report-fetcher | 65 | Apache-2.0 | 2026-10-29 | TS | Google Ads API report queries (GAQL) to files/BigQuery | REF |
| Zernio Node SDK | zernio-dev/zernio-node | 45 | Apache-2.0 | 2026-11-16 | TS | Client for Render's unified social/ads vendor | IGNORE (vendor) |
| mcp-use | mcp-use/mcp-use | 10980 | MIT | 2026-11-13 | TS | MCP client/server framework with UI widgets | REF (OM already tracks mcp-ui) |

## 3. AI video ads and short-video generation

| Name | Repo | Stars | License | Last commit | Lang | What it does | OM use |
|---|---|---|---|---|---|---|---|
| HyperFrames | heygen-com/hyperframes | 85128 | Apache-2.0 | 2026-11-16 | TS | "Write HTML, render video, built for agents" (HeyGen). Remotion alternative with a permissive license | ADOPT candidate: renderer plugin |
| Remotion | remotion-dev/remotion | 73646 | Remotion License (NOASSERTION) | 2026-11-16 | TS | React video renderer. Free for individuals and small teams, paid company license above limits | REF; license risk for a distributed product |
| Revideo | midrender/revideo | 4215 | MIT | 2026-07-15 | TS | Code-driven video, headless rendering API (fork of Motion Canvas) | ADOPT candidate (MIT) |
| Diffusion Studio core | diffusionstudio/core | 1251 | MPL-2.0 | 2025-11-18 | TS | Browser WebCodecs compositing engine | REF |
| Mediabunny | Vanilagy/mediabunny | 7509 | MPL-2.0 | 2026-11-16 | TS | Pure TS media read/write/convert (no ffmpeg) | ADOPT candidate for transcode/trim |
| editly | mifi/editly | 5616 | MIT | 2025-05-12 | TS | Declarative JSON-ish video editing on ffmpeg | REF (json-to-video; stale) |
| ffmpeg.wasm | ffmpegwasm/ffmpeg.wasm | 17964 | MIT (ffmpeg parts LGPL/GPL) | 2026-09-29 | C | FFmpeg in browser | REF |
| MoneyPrinterTurbo | harry0703/MoneyPrinterTurbo | 143986 | MIT | 2026-11-16 | Python | Topic to script, voice, stock footage, subtitles, short video | REF (pipeline); Python, not a fit as plugin core |
| ShortGPT | RayVentura/ShortGPT | 8176 | MIT | 2025-02-10 | Python | Shorts automation framework | IGNORE (stale) |
| ClipForge | xixihhhh/clipforge | 1308 | AGPL-3.0 | 2026-10-26 | TS | Product image to selling points, script, video (e-commerce shorts); Chinese-first | REF only (AGPL) |
| OpenCut | OpenCut-app/OpenCut | 98671 | MIT | 2026-09-24 | TS | CapCut-style open timeline editor | REF (timeline model, future manual-edit UI) |
| OpenChatCut | 0xsline/OpenChatCut | 3150 | AGPL-3.0 | 2026-11-12 | TS | Conversational local-first editor with multi-track timeline, MCP for Claude Code/Codex | REF only (AGPL) |
| Pireel | pireel/pireel | 1392 | AGPL-3.0 | 2026-11-16 | TS | AI editor: captions, cuts, B-roll, Premiere/Resolve export | REF only |
| ChatCut agent-plugin | ChatCut-Inc/agent-plugin | 1048 | Apache-2.0 | 2026-11-13 | JS | Plugin + MCP; the editor behind it is hosted | REF (agent-to-editor tool surface) |
| ai-video-editor | MartinDelophy/ai-video-editor | 984 | MIT | 2026-11-14 | JS | Local-first editor shared by humans and agents | REF |
| WeftCut | WeftCut/WeftCut | 345 | MIT | 2026-11-16 | TS | Desktop AI editor driven via agent timeline | REF |
| varg skills | vargHQ/skills | 34 | MIT | 2026-11-15 | Python | 83 agent skills: UGC ad, product video, captions, unboxing, with per-ad cost estimates, FFmpeg/Remotion/HyperFrames fallbacks | REF (skill recipes, cost-estimate-before-spend pattern) |
| video-factory | LordVayron/video-factory | 69 | MIT | 2026-10-30 | JS | Agent-run video studio: UGC ads, series; renders on APIMart/Kie/ElevenLabs | REF |
| remotion-ads | Maartenlouis/remotion-ads | 70 | MIT | 2026-05-06 | JS | Claude skill for Reels/carousel ads in Remotion | REF |
| Wan 2.2 | Wan-Video/Wan2.2 | 18701 | Apache-2.0 | 2026-09-21 | Python | Open text/image-to-video (MoE) plus speech-to-video variant | ADOPT as self-host model option (GPU) |
| LTX-2 / LTX-Video | Lightricks/LTX-2 (10271), LTX-Video (11407) | 10271 | Apache-2.0 | 2026-11-12 | Python | Open audio+video generation, fast; LTX-2 is joint audio-video | ADOPT as self-host model option |
| MOVA | OpenMOSS/MOVA | 1145 | Apache-2.0 | 2026-11-16 | Python | Synchronized video+audio in one model | REF |
| HunyuanVideo / 1.5 / Avatar | Tencent-Hunyuan/HunyuanVideo (12778), -1.5 (4607), -Avatar (2222) | 12778 | Tencent community license | 2026-10-08 | Python | Open video and avatar models | FLAG: weights license excludes EU/UK/South Korea and has user caps; not safe to ship |
| Open-Sora / CogVideoX / SkyReels-V2 / FramePack | hpcaitech/Open-Sora (29941, Apache-2.0), zai-org/CogVideo (13209, Apache-2.0), SkyworkAI/SkyReels-V2 (7819, custom), lllyasviel/FramePack (17357, Apache-2.0) | n/a | mixed | 2025-10 to 2026-04 | Python | Other open video generators; weaker or older than Wan/LTX | IGNORE |
| ComfyUI | Comfy-Org/ComfyUI | 147166 | GPL-3.0 | 2026-11-16 | Python | Node-graph backend/API for image, video, audio models | ADOPT as an external server (call over HTTP; GPL, never link) |
| kijai WanVideoWrapper | kijai/ComfyUI-WanVideoWrapper | 6817 | Apache-2.0 | 2026-11-13 | Python | Wan nodes for ComfyUI | REF |
| diffusers | huggingface/diffusers | 34924 | Apache-2.0 | 2026-11-16 | Python | Reference inference lib for image/video/audio models | REF |

### 3b. Lip-sync, avatars (UGC presenter)

| Name | Repo | Stars | License | Last commit | Lang | What it does | OM use |
|---|---|---|---|---|---|---|---|
| LatentSync | bytedance/LatentSync | 6286 | Apache-2.0 | 2025-06-20 | Python | Diffusion lip-sync for dubbing | ADOPT candidate (permissive; stale) |
| InfiniteTalk | MeiGen-AI/InfiniteTalk | 8409 | Apache-2.0 | 2026-05-22 | Python | Unlimited-length talking video from audio | ADOPT candidate (best open "UGC avatar" lead) |
| StableAvatar | Francis-Rings/StableAvatar | 1276 | MIT | 2026-09-25 | Python | End-to-end audio-driven avatar video | ADOPT candidate |
| Hallo3 | fudan-generative-vision/hallo3 | 1423 | MIT | 2025-03-13 | Python | Portrait animation | REF (stale) |
| Kandinsky speech-to-video | kandinskylab/kandinsky-s2v | 62 | MIT | 2026-11-11 | Python | Reference frame + speech to avatar video | REF |
| openspline | openspline/openspline | 422 | MIT | 2026-11-14 | Python | Realtime avatar video for voice AI | REF |
| MuseTalk | TMElyralab/MuseTalk | 6962 | code NOASSERTION (check) | 2025-09-26 | Python | Real-time lip sync | REF; verify weights license |
| SadTalker | OpenTalker/SadTalker | 14208 | NOASSERTION (non-commercial leaning) | 2024-06-26 | Python | Older talking-head | IGNORE (stale, license) |

### 3c. Open TTS and music

| Name | Repo | Stars | License | Last commit | Lang | What it does | OM use |
|---|---|---|---|---|---|---|---|
| Kokoro-82M | hexgrad/kokoro | 10162 | Apache-2.0 | 2025-08-06 | JS | Tiny TTS (82M), runs on CPU/in browser | ADOPT candidate (cheap voiceover default) |
| F5-TTS | SWivid/F5-TTS | 15605 | MIT code; weights CC-BY-NC | 2026-11-03 | Python | Zero-shot voice cloning | FLAG: weights non-commercial |
| Chatterbox | resemble-ai/chatterbox | 27867 | MIT | 2026-11-04 | Python | Zero-shot cloning TTS, emotion control | ADOPT candidate (cloning with a permissive license) |
| VibeVoice | microsoft/VibeVoice | 57208 | MIT | 2026-10-08 | Python | Long-form multi-speaker voice AI | REF |
| Orpheus-TTS | canopyai/Orpheus-TTS | 6408 | Apache-2.0 | 2025-12-05 | Python | LLM-based expressive TTS | REF |
| Dia | nari-labs/dia | 19410 | Apache-2.0 | 2025-11-19 | Python | Multi-speaker dialogue TTS | REF |
| CosyVoice | QwenAudio/CosyVoice | 24421 | Apache-2.0 | 2026-05-25 | Python | Multilingual cloning TTS | REF |
| Fish-speech | fishaudio/fish-speech | 33758 | Fish Audio Research license (NOASSERTION) | 2026-11-14 | Python | SOTA TTS | FLAG: research license, non-commercial |
| IndexTTS | index-tts/index-tts | 25127 | custom (bilibili) | 2026-09-29 | Python | Controllable zero-shot TTS | FLAG: custom license, review |
| Zonos | Zyphra/Zonos | 7246 | Apache-2.0 | 2025-03-05 | Python | TTS | IGNORE (stale) |
| Coqui TTS (idiap fork) | idiap/coqui-ai-TTS | 2357 | MPL-2.0 | 2026-11-16 | Python | Maintained fork; XTTS weights are CPML non-commercial | FLAG: XTTS weights NC |
| ACE-Step | ace-step/ACE-Step | 5070 | Apache-2.0 | 2026-02-15 | Python | Fast music-with-vocals generation | ADOPT candidate (jingles/bed music) |
| YuE (YuE2) | multimodal-art-projection/YuE | 13540 | Apache-2.0 | 2026-11-01 | Python | Full-song lyrics-to-music, covers | REF |
| AudioCraft (MusicGen) | facebookresearch/audiocraft | 23890 | MIT code; weights CC-BY-NC | 2026-03-03 | Python | MusicGen, AudioGen | FLAG: weights non-commercial |

## 4. AI image/ad creative and brand-from-URL

| Name | Repo | Stars | License | Last commit | Lang | What it does | OM use |
|---|---|---|---|---|---|---|---|
| dembrandt | dembrandt/dembrandt | 4028 | MIT | 2026-11-14 | TS | Extracts a site's design system (logo, colors, type, borders) to tokens: brand-kit-from-URL | ADOPT candidate (direct fit for brand kit, TS) |
| open-lovable | firecrawl/open-lovable | 28913 | MIT | 2026-10-09 | TS | Clone/recreate any website as React app | REF (scrape-to-site flow) |
| Firecrawl | firecrawl/firecrawl | 202301 | AGPL-3.0 | 2026-11-16 | TS | Scrape/crawl/extract API (Render uses it) | REF; run as separate service only (AGPL); or use crawl4ai |
| Crawl4AI | unclecode/crawl4ai | 87442 | Apache-2.0 | 2026-11-13 | Python | LLM-friendly crawler | ADOPT as external service (permissive Firecrawl swap) |
| Crawlee | apify/crawlee | 26466 | Apache-2.0 | 2026-11-16 | TS | Scraping/browser automation in TS | ADOPT candidate (TS-native) |
| markitdown | microsoft/markitdown | 195730 | MIT | 2026-11-07 | Python | Files to Markdown for LLM ingestion | REF |
| Satori | vercel/satori | 14193 | MPL-2.0 | 2026-11-12 | TS | HTML/CSS to SVG, deterministic image ad templates | ADOPT candidate (text-on-image ads without a model) |
| Qwen-Image | QwenLM/Qwen-Image | 8485 | Apache-2.0 | 2026-02-10 | Python | Open image model with strong text rendering (ad text) | ADOPT as self-host model option |
| FLUX.2 | black-forest-labs/flux2 | 2877 | Apache-2.0 code; dev weights non-commercial | 2026-03-12 | Python | FLUX family inference | FLAG: check which weights |
| Z-Image | Tongyi-MAI/Z-Image | 12156 | Apache-2.0 | 2026-02-09 | Python | Fast open image model | ADOPT candidate |
| OmniGen2 | VectorSpaceLab/OmniGen2 | 4122 | Apache-2.0 | 2026-03-20 | Jupyter | Instruction image editing/generation | REF |
| InvokeAI | invoke-ai/InvokeAI | 29105 | Apache-2.0 | 2026-11-16 | TS | Creative engine UI plus API for image/video | REF |
| Fooocus | lllyasviel/Fooocus | 53935 | GPL-3.0 | 2025-12-01 | Python | Prompt-first image gen | IGNORE |
| Meta Ad Library scrapers | promisingcoder/MetaAdsCollector (112, MIT, 2026-11-11), athm793/meta-ads-scraper (64, Apache-2.0, 2026-08-01), AdDownloader (37, GPL-3.0) | 112 | MIT/Apache | 2026-11 | Python/TS | Competitor-ad research from the public Ad Library | REF (scraping may breach platform terms; prefer official Ad Library API) |

## 5. Social scheduling, unified social APIs, inbox (beyond Postiz)

| Name | Repo | Stars | License | Last commit | Lang | What it does | OM use |
|---|---|---|---|---|---|---|---|
| Mixpost (Lite) | inovector/mixpost | 3943 | MIT | 2026-03-16 | Vue/PHP | Self-hosted scheduler, Laravel; Pro/Enterprise are paid | REF (PHP, stale commits; paid tiers hold features) |
| TryPost | trypostit/trypost | 901 | AGPL-3.0 | 2026-11-16 | PHP | Scheduler "built for AI agents" | REF only (AGPL) |
| postiz-cheap | SamurAIGPT/postiz-cheap | 1399 | MIT | 2026-10-26 | JS | Postiz-style scheduler with AI layer | REF |
| cogsend | cogsend/cogsend | 297 | MIT | 2026-11-14 | TS | Self-hosted scheduler, write once publish anywhere, TS and MIT | ADOPT candidate (reference for social plugin) |
| latewiz | zernio-dev/latewiz | 91 | MIT | 2026-07-23 | TS | Scheduler on the Zernio API | IGNORE (vendor-bound) |
| socialclaw | ndesv21/socialclaw | 111 | MIT | 2026-10-12 | JS | Agent-driven social scheduler | REF |
| Instagram MCP | adelaidasofia/instagram-mcp | 17 | MIT | 2026-10-28 | Python | Graph API publish, comments, analytics | REF |
| TikTok MCP | Seym0n/tiktok-mcp | 208 | MIT | 2026-08-19 | JS | TikTok integration MCP | REF |
| YouTube MCP | ZubeidHendricks/youtube-mcp-server | 601 | MIT | 2026-08-08 | TS | YouTube Data API incl. Shorts | REF |
| Chatwoot, Mixpost inbox | already covered or none | n/a | n/a | n/a | n/a | No maintained OSS unified social inbox found beyond Chatwoot | gap |

Gap: no permissive OSS equivalent of Zernio/Ayrshare (one API for post + ads + inbox across networks).

## 6. Landing pages and site builders usable by an agent

| Name | Repo | Stars | License | Last commit | Lang | What it does | OM use |
|---|---|---|---|---|---|---|---|
| Puck | puckeditor/puck | 13725 | MIT | 2026-11-16 | TS | React visual editor, component config; JSON page data an agent can write | ADOPT candidate (best agent-friendly: pages are JSON over typed components) |
| GrapesJS | GrapesJS/grapesjs | 26413 | BSD-3-Clause (GitHub shows NOASSERTION) | 2026-11-13 | TS | Web builder framework, JSON/HTML | ADOPT candidate |
| Plasmic | plasmicapp/plasmic | 7169 | MIT | 2026-11-16 | TS | Visual builder, codegen/headless | REF |
| Builder.io | BuilderIO/builder | 8890 | MIT | 2026-11-16 | TS | Visual CMS/editor SDK | REF |
| Mitosis | BuilderIO/mitosis | 14463 | MIT | 2026-10-28 | TS | Write once, compile to many frameworks | IGNORE |
| Webstudio | webstudio-is/webstudio | 9172 | AGPL-3.0 | 2026-11-16 | TS | Open Webflow alternative | REF only (AGPL) |
| Onlook | onlook-dev/onlook | 27229 | Apache-2.0 | 2026-10-21 | TS | AI-first visual editor for React/Next code | REF |
| bolt.diy | stackblitz-labs/bolt.diy | 20094 | MIT | 2026-11-16 | TS | Prompt-to-full-stack app, any LLM | REF |
| OpenHands | OpenHands/OpenHands | 93595 | MIT | 2026-11-16 | TS | General coding agent | REF |
| lets-scroll | AIwithhassan/lets-scroll | 136 | MIT | 2026-08-15 | JS | Agent skill for scroll-scrubbed landing pages | REF |

## 7. Cold outreach, lead gen, enrichment

| Name | Repo | Stars | License | Last commit | Lang | What it does | OM use |
|---|---|---|---|---|---|---|---|
| Sellbird (ex Harvey) | ethanplusai/sellbird | 5770 | AGPL-3.0 | 2026-11-13 | Python | Outreach platform operated from Claude Code | REF only (AGPL) |
| AgentSDR | Kandid-ai/AgentSDR | 86 | MIT | 2026-11-16 | TS | AI SDR: email sequences, LinkedIn and WhatsApp, enrichment tables, AI CRM that classifies replies and drafts answers; Next.js, Postgres | REF (closest to a full outreach slice; MIT) |
| Warmbly | warmbly/warmbly | 1053 | Apache-2.0 | 2026-11-16 | Go | Cold email and warmup platform, agentic | ADOPT candidate as external service (warmup is hard to build) |
| Twenty CRM | twentyhq/twenty | 61004 | AGPL-3.0 (plus commercial) | 2026-11-16 | TS | Open CRM "designed for AI" | REF only |
| google-maps-scraper | gosom/google-maps-scraper | 8135 | MIT | 2026-11-15 | Go | Local business lead extraction | ADOPT candidate as external binary |
| check-if-email-exists | reacherhq/check-if-email-exists | 10494 | MIT-licensed core (AGPL-3.0 for backend per README; verify) | 2026-11-09 | Rust | SMTP email verification | REF; verify license split |
| Verdict | omm9846/verdict | 16 | MIT | 2026-09-06 | TS | Apollo alternative, mailbox verification | IGNORE (tiny) |
| Linked-API skills | Linked-API/linkedin-skills | 110 | MIT | 2026-11-16 | JS | LinkedIn automation skills | IGNORE (platform-terms risk) |
| Beton | getbeton/beton-ai | 76 | MIT | 2026-11-09 | TS | Lead enrichment (archived) | IGNORE |
| coldoutboundskills | growthenginenowoslawski/coldoutboundskills | 824 | MIT | 2026-10-05 | TS | Cold outbound skill pack | REF (playbook text) |

## 8. Attribution, MMM, experimentation

| Name | Repo | Stars | License | Last commit | Lang | What it does | OM use |
|---|---|---|---|---|---|---|---|
| Meridian | google/meridian | 1606 | Apache-2.0 | 2026-11-16 | Python | Google Bayesian MMM, reach/frequency, budget optimization | ADOPT as external job (Python worker) |
| PyMC-Marketing | pymc-labs/pymc-marketing | 1310 | Apache-2.0 | 2026-11-16 | Python | MMM, CLV, buy-till-you-die, incrementality | ADOPT as external job (best-maintained permissive) |
| Robyn | facebookexperimental/Robyn | 1536 | MIT | 2026-11-10 | R/Notebook | Meta MMM with ridge and Nevergrad | REF (R runtime is awkward) |
| LightweightMMM | google/lightweight_mmm | 1054 | Apache-2.0 | 2025-06-17 | Python | Predecessor of Meridian | IGNORE (superseded) |
| GeoLift | facebookincubator/GeoLift | 270 | MIT | 2026-06-30 | R | Geo experiments via synthetic control | REF (incrementality test design) |
| CausalImpact | google/CausalImpact | 1865 | Apache-2.0 | 2026-03-31 | R | Bayesian structural time-series impact | REF |
| GrowthBook | growthbook/growthbook | 8600 | MIT core, `ee/` source-available | 2026-11-16 | TS | A/B testing, flags, warehouse-native stats | REF (stats engine; ADOPT as external service for creative tests) |
| Flagsmith | Flagsmith/flagsmith | 7328 | BSD-3-Clause | 2026-11-16 | Python | Flags and remote config | IGNORE |
| Unleash | Unleash/unleash | 14329 | AGPL-3.0 | 2026-11-16 | TS | Feature management | IGNORE |
| Dub | dubinc/dub.link | 25181 | AGPL-3.0 core, `ee/` commercial | 2026-10-27 | TS | Short links with click/lead/sale attribution | REF (link attribution model; consent-first fits) |
| Plausible | plausible/analytics | 29866 | AGPL-3.0 | 2026-11-16 | Elixir | Cookie-free analytics | REF only |
| Umami | umami-software/umami | 40180 | MIT | 2026-11-16 | TS | Privacy-first web analytics with campaign view | ADOPT as optional external analytics (MIT, TS) |
| OpenPanel | Openpanel-dev/openpanel | 7304 | AGPL-3.0 | 2026-11-09 | TS | Product + web analytics | REF only |
| PostHog | PostHog/posthog | 40826 | MIT core, `ee/` proprietary | 2026-11-16 | Python | Product analytics, experiments | REF (previously dropped as out-of-scope) |
| Marketing Analytics Jumpstart | GoogleCloudPlatform/marketing-analytics-jumpstart | 201 | Apache-2.0 | 2026-01-05 | Notebook | GCP propensity/LTV/MMM pipeline | IGNORE (GCP-bound) |
| dlt | dlt-hub/dlt | 6097 | Apache-2.0 | 2026-11-16 | Python | Pipelines from ad APIs into SQL (has Meta/Google/TikTok ads sources) | REF for source schemas |
| Airbyte / Meltano | airbytehq/airbyte (22393, ELv2 mix), meltano/meltano (2681, MIT) | n/a | mixed | 2026-11 | Python | ELT with ad-platform connectors | IGNORE (heavy) |

## 9. Direct open-source Render clones

None found. Searches for "tryrender", "ad agent", "ugc ads", "video ads ai" return only 0-5 star template repos and prompt collections. Nearest partial clones: vargHQ/skills + video-factory (video ad generation as agent skills, paid model APIs underneath), marketing-team-eve-template (agent team with approval gates), AdLoop and pipeboard (ad management via MCP). Nothing combines generate + launch + optimize + approval. OM would be first.

## Top 15 worth a deep dive

1. heygen-com/hyperframes (Apache-2.0, 85k): agent-first HTML-to-video renderer; Remotion license-risk escape.
2. dembrandt/dembrandt (MIT): brand kit from URL, TypeScript, direct fit.
3. mikusnuz/meta-ads-mcp + facebook-nodejs-business-sdk: TS Meta endpoint coverage (135 tools) for the Meta plugin.
4. pipeboard-co/meta-ads-mcp: richest Meta ad tool surface and 5-network family (BUSL; read only, do not copy).
5. kLOsk/adloop: Google Ads plus Reddit write tools with safety gating.
6. googleads/google-ads-mcp (official, Apache-2.0): Google tool surface.
7. danielpopamd/linkedin-ads-mcp: TS LinkedIn write coverage.
8. vargHQ/skills: UGC/product video recipes and spend-estimate-first pattern.
9. vercel-labs/marketing-team-eve-template: lead + specialists + approval design, brand-context doc.
10. Kandid-ai/AgentSDR (MIT): outreach, reply classification, AI CRM slice.
11. warmbly/warmbly (Apache-2.0): email warmup/cold outreach as an external service.
12. pymc-labs/pymc-marketing and google/meridian (Apache-2.0): MMM/incrementality worker.
13. puckeditor/puck (MIT) and GrapesJS: agent-writable landing pages.
14. Wan 2.2, LTX-2, InfiniteTalk, Chatterbox/Kokoro, ACE-Step (all Apache-2.0/MIT): self-hostable generation stack, with ComfyUI as an HTTP server.
15. cogsend/cogsend (MIT, TS) with Mediabunny and Revideo: social-plugin reference and TS media toolchain.

## Render-equivalent open stack

| Render vendor | Role | Open replacement | Notes |
|---|---|---|---|
| Veo / Gemini | Video and image generation | Wan 2.2, LTX-2 (video+audio), Qwen-Image, Z-Image, FLUX.2 (check weights) via ComfyUI/diffusers | Needs GPU; quality below Veo; keep hosted APIs as default plugins |
| fal.ai | Model serving | ComfyUI server, diffusers behind HTTP; Modal-style serverless remains optional | OM plugin calls any of them through one interface |
| ElevenLabs | Voice | Chatterbox (cloning), Kokoro (cheap CPU), VibeVoice (long-form); music: ACE-Step | Avoid F5/Fish/XTTS/MusicGen weights for commercial use |
| Avatars / lip-sync | UGC presenter | InfiniteTalk, StableAvatar, LatentSync | Heavy GPU |
| Remotion on AWS | Rendering | HyperFrames, Revideo, Mediabunny, ffmpeg; Satori for static image ads | Avoid Remotion's company license in a redistributed product |
| Modal | GPU and job compute | Self-hosted worker plus OM job runner; ComfyUI API | n/a |
| Firecrawl | Site/brand scrape | Crawl4AI (Apache), Crawlee (TS), dembrandt for brand tokens | Firecrawl itself is AGPL |
| Zernio | Unified social/ads API | No equivalent. Compose: cogsend/Postiz patterns for posting, per-network SDKs and MCPs for ads | Biggest open gap, and OM's own plugin layer is the answer |
| Website builder | AI sites | Puck or GrapesJS with agent-written JSON pages | n/a |
| Cold email, direct mail | Outreach | Warmbly, AgentSDR patterns, Listmonk; no open direct-mail equivalent (Lob-type APIs only) | n/a |
| Measurement | Daily optimization | Umami, Meridian/PyMC-Marketing, GrowthBook stats | n/a |
