# Rules for every Codex Cloud job in this round

Read development/COMMON.md (incl. §13) and follow it. Tools (there may be no skill by that name; just run this): `export PATH=/workspace/.setup/tools/node-v24.2.0-linux-x64/bin:$PATH COREPACK_HOME=/workspace/.setup/cache/corepack XDG_CACHE_HOME=/workspace/.setup/cache electron_config_cache=/workspace/.setup/cache/electron ELECTRON_GET_USE_PROXY=1`. The command sandbox blocks network, Chromium and some builds: escalate for git, install, builds, tests and the browser. If something isn't available, work around it and report it; don't stop for a missing skill.

Start: `git fetch origin om/cleanup-1025 && git checkout -b <your branch> origin/om/cleanup-1025` (your brief names the branch).
Owner's rules: "let AI do everything" is the product rule. No hard-coded vendors in core. Prefer skills and plugins; slices only for durable state and policy. ONE approval rule, exact card for every spend, agents never answer approvals or touch secrets. OM stores nothing about a visitor before consent. Nobody has to log in locally. Reusable gaps are Jini requests, listed in your report; never edit Jini or Tovu. Codex over-engineers: reuse before writing, no abstractions for one use, name what you reused, report net lines.
fn(required, optional?), Zod-derived types, money in integer micros, complexity ≤10, nesting ≤3.
No vendor calls, spend, live migrations or dependency changes. No secrets in output.
Installed: Jini 0.6.19, chat and core 0.6.21. Do not upgrade.

Other jobs run in parallel and a local job owns apps/studio/src/widgets/om-chat, apps/studio/src/features/chat-run, apps/studio/src/composition, apps/agent/src/runtime/cli.ts. Don't touch those unless your brief says so. Stay inside your brief's files so branches merge cleanly.

Delivery for BUILD jobs: small commits with explicit paths, no co-author trailers, then push your branch through the escalation mechanism. Never push to main or om/cleanup-1025; never force-push. If push fails, say so and show the exact error, and leave the commits. Run affected package tests and typecheck here. Never weaken a test.
PLAN jobs: edit nothing. Your final message is the plan: findings with file:line (verify; todos go stale), exact files, smallest change, size, order, overlaps, owner decisions with your recommendation. Under 150 lines. A reviewer trims it before anything is built.

## Use the weekly Codex limit carefully
Work in short stages and stop at a written handoff rather than running one long loop. Send build, test and lint output to a log file and read only the tail or failures. Don't re-read files you already have. Default to Light or medium effort. Delegate only heavy reading to a subagent, and only if it returns a short summary.
