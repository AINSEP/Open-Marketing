# Rules for every Codex Cloud job in this round

Read development/COMMON.md (incl. §13) and follow it. Use the environment's start skill for tools. The command sandbox blocks network, Chromium and some builds: use the supported escalation mechanism for git, install, builds, tests and the browser.

Start: `git fetch origin om/cleanup-1025 && git checkout -b <your branch> origin/om/cleanup-1025` (your brief names the branch).
Owner's rules: "let AI do everything" is the product rule. No hard-coded vendors in core. Prefer skills and plugins; slices only for durable state and policy. ONE approval rule, exact card for every spend, agents never answer approvals or touch secrets. OM stores nothing about a visitor before consent. Nobody has to log in locally. Reusable gaps are Jini requests, listed in your report; never edit Jini or Tovu. Codex over-engineers: reuse before writing, no abstractions for one use, name what you reused, report net lines.
fn(required, optional?), Zod-derived types, money in integer micros, complexity ≤10, nesting ≤3.
No vendor calls, spend, live migrations or dependency changes. No secrets in output.
Installed: Jini 0.6.19, chat and core 0.6.21. Do not upgrade.

Other jobs run in parallel and a local job owns apps/studio/src/widgets/om-chat, apps/studio/src/features/chat-run, apps/studio/src/composition, apps/agent/src/runtime/cli.ts. Don't touch those unless your brief says so. Stay inside your brief's files so branches merge cleanly.

Delivery for BUILD jobs: small commits with explicit paths, no co-author trailers, then push your branch through the escalation mechanism. Never push to main or om/cleanup-1025; never force-push. If push fails, say so and show the exact error, and leave the commits. Run affected package tests and typecheck here. Never weaken a test.
PLAN jobs: edit nothing. Your final message is the plan: findings with file:line (verify; todos go stale), exact files, smallest change, size, order, overlaps, owner decisions with your recommendation. Under 150 lines. A reviewer trims it before anything is built.
