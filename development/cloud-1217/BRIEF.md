# Cloud bug batch 2026-12-17 (owner-approved; dispatched by open-marketing-70)

You are the coordinator in a Claude Code cloud session on AINSEP/Open-Marketing.
Goal: after this batch, OM's bug list is real and short. First recheck every open bug line, then fix what is still broken, in parallel, into ONE branch that is green in GitHub CI.

## Base
`git fetch origin main om/cloud-1216-e2e-fix`. Create `om/cloud-1217` from `origin/om/cloud-1216-e2e-fix` (the previous batch; it is about to merge to main). Before you open the PR, merge the latest `origin/main` in. Subagents branch from `om/cloud-1217` as `om/cloud-1217-<area>`.

## Rules (paste these into every subagent prompt)
- Read AGENTS.md, development/COMMON.md and development/JOBS.md first. Use feature slices, ports/DI and (req, opt) object args, and keep complexity under 11. No vendor names or vendor branches in core.
- Check Jini first: node_modules/@jini-ai/*, CAPABILITIES.md, its exports and @jini-ai/agent-plugins. Use what Jini ships as is; never fork it.
- Bugs: write a reproducing test first (a unit test or a development/e2e scenario), then the fix. Do a 5 Whys. Each fix commit carries a `Root: …` line.
- Commits: no Co-Authored-By trailers. Never touch development/demo-video/**.
- Frozen lockfile only.
- Run package-scoped tests and checks for the files you touch. No whole-repo tsc and no recursive builds. GitHub CI (tests, e2e, desktop-build) is the judge.
- No live vendor spend: use development/e2e/fake-services. Never print secrets.

## Step 1: recheck (one Sonnet subagent; a report plus todos.md status edits only)
Cover every `[OPEN …]` line in ADS-memory/todos.md: the OWNER-REPORTED BUGS block near the top (about lines 5–45) and the OPEN lines under "Owner-request audit (2026-12-08 …)".
For each line, decide on the om/cloud-1217 base whether it is:
- still open, with evidence;
- FIXED, with the commit and how it was verified;
- obsolete, with the reason.

Edit each line's status in todos.md and never delete a line. Lines already known as likely FIXED (verify them): O21, O29, O47, C10-WORKSPACE, CI25 (Savant merges #41, #37, #24, #43, #39) and the 12-03 speed/settings and chat-runtime lines (#26, #27).
Return to the coordinator the list of lines that are still open, each with a short repro note.

## Step 2: fix (parallel subagents; model opus unless noted). Areas must not edit the same files; the coordinator merges shared files (i18n catalogs, route lists, manifests).
Known leftovers (from the Savant intake), plus every still-open line from Step 1:
1. **Halt account.** After a halt, chat says the remote Meta pause is "pending" (apps/server/src/om-tools/safety.ts, `om_halt_account`). The previous batch built a halt button and a remote pause, so check first. Acceptance: an e2e case where a halt ends with the fake Meta campaign paused and the chat says so.
2. **Calendar dev import.** apps/studio/src/main.ts loads the calendar host with `import(/* @vite-ignore */ url)`. Vite dev appends `?import`, and the assets route refuses that. Apply the same absolute-URL fix that charts got in ac93db421, with a test like the charts one. Small.
3. **PDF upload in chat, end to end.** An e2e case attaches a fixture PDF in chat, and the model request carries the extracted text; look for a Jini chat/attachment extractor first. A broken or oversized PDF shows a plain-language error. Scripted model turns only.
4. **Browser trust.**
   - OM-QA-B6: a browser handoff has a completed waiting receipt, but chat leaves out its titled link.
   - OM-QA-J1: Prefer watch saves the brand draft without staging the visible fields.
   - Both reproduce in development/e2e/hard/browser-trust.mjs (cases 49 and 50). Acceptance: both cases pass.
5. **First-use polish** (OM-QA-V1, V2; scenarios 36 and 37). No internal ids or dispatch wording visible on any route. The empty Playground gets one clear starter action, such as "Ask for a chart". Fix contrast failures. Focus returns after closing Settings and the API keys dialog. The previous batch removed raw job ids from Activity, so recheck first.
6. **Remaining still-open lines from Step 1**, grouped into one or two subagents by area. Candidates include:
   - Show API key keyboard activation (O35, case 56);
   - the API keys dialog showing the raw id "apple-search-ads";
   - chart providers Disabled in a fresh state (defaults must be ON);
   - the Browser page backend dropdown showing "Select…";
   - cold-start loading text that sits for ~10 s;
   - OM-QA-TOOL-COVERAGE allowlist evidence.
7. **Reports only** (one Sonnet subagent, no source changes; write files under ADS-memory/reports/):
   - 2026-12-17-automations-inbox-plan.md: Automations against the Jini scheduler (phase 1 has shipped since 0.7.22; phases 2–3 are not built), and Inbox against the Jini mail/inbound packages. Cover what Jini ships, the OM-specific gaps and the size of each.
   - 2026-12-17-assistant-dock-plan.md: replace OM's hand-built chat dock (apps/studio/src/widgets/om-chat/, chat.css) with Jini's `bindAssistantDockShell` from @jini-ai/admin plus its hooks. Map each OM dock part to the Jini binding or hook that replaces it, say what stays in OM and why, and give the migration steps and risks. Include the chat features Tovu has that OM lacks (cleanup panel, voice input, folder button, skill-install confirmation, agent failure card) and which of them OM should take. No code.

## Mechanics
- The coordinator merges all areas into `om/cloud-1217`, merges the latest origin/main, pushes, and opens ONE PR to main titled "Cloud bug batch 2026-12-17". Then it waits for GitHub CI and fixes until green.
- Known environment-only failure: desktop e2e case 02 ("Installed Google Chrome was not running with the test-owned OM profile") fails in the cloud sandbox on main too. Don't chase it locally; CI decides.
- Do NOT merge to main; open-marketing-70 merges. If an area can't get green, leave it out and say why.
- The PR body is the final report:
  - the Step 1 table (line → open, fixed or obsolete);
  - per area, what was fixed and how it was tested;
  - what was left out;
  - the final list of bugs still open.
