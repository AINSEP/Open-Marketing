# Cloud fix batch 2026-12-16 (owner-approved; dispatched by open-marketing-70)

You are the coordinator in a Claude Code cloud session on AINSEP/Open-Marketing.
Goal: one big batch, six areas, built in parallel by six subagents, combined into ONE integration branch that is green in GitHub CI.

## Rules (repeat these in every subagent prompt)
- Read AGENTS.md, development/COMMON.md and development/JOBS.md first. Feature slices, ports/DI, (req, opt) object args, complexity < 11, no vendor names or vendor branches in core (vendors live in content/agent-plugins).
- Check Jini first: before building any UI, table, search, chart or plugin, look in node_modules/@jini-ai/* (CAPABILITIES.md, exports, @jini-ai/agent-plugins). Use what Jini ships as is; never fork it.
- Bugs: write the reproducing test first, then the fix. Do a 5 Whys; each fix commit carries a `Root: …` line.
- Commits: no Co-Authored-By trailers. Never touch development/demo-video/**.
- Frozen lockfile only (`pnpm install --frozen-lockfile`); do not change pnpm-lock.yaml unless the area truly needs a new dependency.
- You are in the cloud, so you may run package-scoped tests and checks for the files you touch. GitHub CI (tests, e2e, desktop-build) is the judge.
- No live vendor spend; use development/e2e/fake-services.
- Never print secrets (SUBQ_API_KEY, tokens).

## Areas (one subagent each; Savant drafts exist for some, as branches; reuse what is good, rebase on main, discard junk)
Full specs are in SPECS.md (section numbers below). Savant audits with file-level plans: om-13.md (Audience), om-15.md (hand controls), om-32.md (HubSpot).

1. Campaigns (Opus): §11 halt button + remote pause (branch savant/om-11-c1215, PR #23, red), §12 pause/resume/rename/duplicate/delete by hand (savant/om-12-c1215, PR #22, conflicts), §16 search and filter on Campaigns, Activity, Creative, Leads (savant/om-16-c1215, PR #28, conflicts).
2. Reports + Audience (Opus): §14 Reports (savant/om-14-c1215, PR #29, red), §13 Audience (not built; see om-13.md), §3 lead tag shown twice (savant/om-3-1214, PR #19, conflicts). Owner design: Reports = charts made in chat can be saved/pinned to the Reports page and refresh from ad data (reuse the existing chat chart path and ECharts default), plus CSV export. Audience = contacts and leads in one table with segments (e.g. "bought in last 30 days", "LA 25-34") the AI can create, and an action to send a segment to an ad platform as a custom audience through the existing ad agent-plugin ports.
3. HubSpot (Sonnet): §32, but the owner wants a DIRECT HubSpot agent plugin, not Composio: content/agent-plugins/hubspot, same shape as content/agent-plugins/resend-email. Auth = HubSpot private-app access token stored through the existing credential store; the skill must tell the AI it can create that token itself by using the browser (AINSEP or the in-app browser) on the user's HubSpot account. Tools: contacts list/search/create/update, deals list/update, log activity/note; bulk writes and deletes behind the approval card. Fake-service tests. Separately: if the installed @jini-ai/agent-plugins ships `composio`, make sure OM lists it so the owner can also try Composio (no new code beyond wiring).
4. Database part 2 (Sonnet): §21, branch savant/om-21-c1215, PR #45 (red: build, checks, server unit). Get it green with no extra scope. Owner note: the store stays the plain SQLite database.
5. CI lanes (Sonnet): §24 cloud AI-test lane, branch savant/om-24-c1215, PR #40 (red: checks); §7 chart bundles vs Jini chart spec (savant/om-7-1214, PR #21, red + conflicts; drop it if main already fixed it).
6. Chat and approvals (Opus): §38 Allow left in 'dispatching' (savant/om-38-c1215, PR #30, red), §17 dead ends and stale copy (savant/om-17-c1215, PR #31, red), §30 silent AI turn explains itself (savant/om-30-c1215, PR #32, red), §15 hand controls (not built; see om-15.md).

## Mechanics
- Base: latest origin/main. Each subagent works on its own branch `om/cloud-1216-<area>` and pushes it. Areas must not edit the same files; if two need a shared file (i18n catalogs, route lists, manifests), the coordinator merges those parts.
- Coordinator: merge all six into `om/cloud-1216` (rebased on latest main), push, open ONE PR to main titled "Cloud batch 2026-12-16", and wait for GitHub CI (tests, e2e, desktop-build). Fix until green. Known flake: studio chat-parity.test.ts "shares ten document slots" may fail on main too; note it, don't chase it.
- Do NOT merge to main; open-marketing-70 merges.
- If an area cannot get green, leave it out of the integration branch and say why.
- Finish with a short report in the PR body: per area what was built, what was tested, what was left out.
