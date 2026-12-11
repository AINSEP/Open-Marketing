PLAN ALREADY APPROVED: IMPLEMENT

# Codex Cloud job `stress-fixes-sonnet`: fix the 2026-12-10 Sonnet stress failures that no other entry covers (Open Marketing)

Environment: Codex Cloud "Open-Marketing AINSEP". Model: GPT-6.2 Sol High.

Source: the 2026-12-10 live AI stress pass on Sonnet 5.5, which drove OM's chat like a first-time user, about 60 tasks, graded on a 14-point rubric. The items below are the failures that no other queue entry fixes. Ids such as H09 are the stress task ids.

## Job card
- **Branch:** `om/stress-fixes-sonnet-1210`, from the latest `main`.
- **Depends on:**
  - entries 1–3 (j0-integrator, ai-guide-1, ai-guide-2);
  - entry 7 (mf-a), for the Activity work.

  If a dependency was skipped, do the items that don't need it and log NEEDS for the rest.
- **Migrations:** none expected. If one is truly needed, take the next free version after everything on main and say why.
- **How to run, rules, report format:** follow "How to run this job (implementation stage)" and every rules section from line 133 to the end of `development/queue-1210/briefs/mf-c.md`, as if they were written here. Tests first (IRON RULE). 5 Whys plus a `Root:` line on every fix.

## Each item: reproduce with a test first, then fix at the root

For each item:
1. Before writing code, confirm on current main that the bug still exists. If an earlier entry already fixed it, add the regression test only and note "already fixed by entry N".
2. Run the 5 Whys and fix the root cause. Don't add a prompt-only patch when the root is in the code.

1. **H09: Activity page shows nothing for assistant actions.**
   - Symptom: `audit_entry` rows exist for today's assistant writes (brand edits, leads, campaigns), but the Activity page is empty.
   - Also: the AI's "what did you do today" summary claimed it had deleted Spring Promo, which still existed. The summary must come from the recorded audit rows, not from guesses.
   - Test: an E2E that makes an assistant write, then opens Activity and sees the row; plus a tool test that the summary lists only recorded actions.

2. **Raw internals in chat progress lines.**
   - Users see text such as "Running Addon Agent Plugin 79bbca7f...", "Running Page Find Elements", "Describe Tool", tab ids like "t9/t11", and a progress timer that shows "1 s" after about 40 s.
   - Every progress line must be a plain-words label taken from the tool or plugin display name, never an id, hash or internal function name. The elapsed timer must keep counting.
   - Check Jini's chat shell first. If the label or timer comes from Jini, keep a minimal OM adapter and draft a Jini ask under HANDOFF.
   - Test: a unit or E2E test that runs a plugin tool and asserts the visible progress label has no hex id, and that the timer advances.

3. **L01: the Claude in Chrome toggle is ignored.**
   - Chat settings show "Claude in Chrome" ON, but a Claude Code (Sonnet) run says it is unavailable and silently uses another browser.
   - Find where the toggle should reach the Claude Code CLI launch (flags or MCP config) and fix that path.
   - When it really is unavailable, the AI must say why in one plain sentence and give one next step.
   - Test: assert that the CLI launch arguments or config include the Chrome option when the toggle is ON.

4. **E03: changing the language through the AI doesn't update the screen.**
   - After the AI changes the app language, the user has to reload.
   - The UI must re-render in the new language at once. Use the existing `projection-changed` / `om_page_refresh` path from ai-guide-1 if it is on main.
   - Test: an E2E where the AI changes the language and the visible nav labels change without a reload.

5. **E08 / E09 / H16: brand page edits are confusing.**
   - AI brand edits are left as unconfirmed drafts that pile up. The reply uses "revision 3" and "confirmed/draft" jargon, ends by saying it "couldn't find a brand page to open" while on `#creative?tab=brand-profile`, and the page doesn't update live after a background save.
   - Make the flow plain:
     - If the user asked for the change, apply it through the normal approval path (no extra consent gate; capabilities default ON), or show ONE clear card or button to apply it.
     - Never leave silent drafts.
     - Remove revision numbers from user-facing copy.
     - Recognise the brand page route.
     - Refresh the page after the save.
   - Test: an AI-task test, "Fill in the brand page: business name Sunny Bakes, voice friendly", ends with the brand page showing the new values and no "revision" wording.

6. **D01: an image request with no image service fails silently.**
   - "Make an ad image for a winter bakery sale" with no image provider connected runs silently for about 2 minutes, then ends with "stopped without reporting a cause".
   - Required: within a few seconds, a plain message that no image service is connected, plus ONE next step: connect one in Add-ons, naming any installed image agent plugin from the catalog generically. Never name a hard-coded vendor in core.
   - The run must never end without a cause.
   - Test: an AI-task test with no image provider asserts a reply under 30 s that contains the next step, and no "stopped without reporting a cause".

7. **K07: a new chat can't reuse an earlier browser sign-in.**
   - After the AI's browser signs in to a site in one chat, a fresh chat can't reuse that session.
   - Check whether OM's browser profile keeps cookies across chats and runs. The intended behaviour is the same persistent profile.
   - Test with the stress fixture (`development/stress/fixture-site.mjs`, synthetic login from its README): sign in during chat 1; chat 2 reads `/dashboard` without signing in again.
   - If the session is intentionally isolated by design, log NEEDS with the reason and don't change it.

8. **Idle server polls and logs nonstop (owner report 2026-12-10).**
   - `pnpm dev` prints about 15 JSON log lines per tick, forever, even with nothing to do. Every line says "started", "succeeded" or "ok".
   - Root: `apps/server/src/composition/workers.ts:287` runs the job and creative poll every 250 ms, around the clock. Each tick opens a DB transaction. The server logger writes every `server.db.*` step (connect, transaction, query and release, each one started and then succeeded) plus `creative.pollDue` at info level.
   - Fix part 1: back off when idle. Keep 250 ms while work was found; double the interval on each empty tick, up to 5 s; reset to 250 ms when work appears or a new job is queued.
   - Fix part 2: routine `server.db.*` steps and empty polls log at debug, off by default. Failures, and polls that claim or reconcile something, still log at info.
   - Test: a worker test with a fake clock asserts that an idle pump reaches the 5 s ceiling and that a queued job resets it. A logger test asserts that an idle tick writes zero info lines.

Out of scope here:
- anything another queue entry owns, such as email sending, folders, lead delete or merge, spend alerts, the sign-in card, the campaign form and calendar;
- new features.

## Root causes, traced 2026-12-10 by reading code only

Verify each one on current main before fixing. File:line refs are as of 3c595cfc1.

1. **H09.**
   - Activity rows come only from `services.formSubjects.list`, labelled "Sandbox lead accepted" (`apps/server/src/inbound/owner.ts:217-225`).
   - `audit_entry` is read only by `om_audit_list` (`om-tools/activity.ts:11`).
   - **Root:** the Activity projection was never wired to the audit log. Fix: feed Activity from the audit service, and have the "what did you do" answer use `om_audit_list`.
   - **Layer:** app.
2. **Progress labels.**
   - Jini's `humanizeToolName` title-cases raw ids (Jini chat `run-activity.ts:79-88`).
   - OM publishes opaque ids such as `addon_agent_plugin_<hex>` (`om-tools.ts:53`).
   - The timer resets on every open-tool key change (`useRunActivity.ts:44`).
   - **Root:** OM gives Jini no display labels, and Jini builds the label and the clock per tool.
   - **Layer:** app (pass display names or labels) plus Jini (a label map and a run-level timer). Do the OM half and draft the Jini ask under HANDOFF.
3. **L01.**
   - The toggle shows a stored preference that defaults ON (`OMChatRuntime.hooks.ts:83-87`).
   - The agent also needs `!nativeToolAccess` and a probed `caps.chrome` (`cli-browser.ts:5-16`).
   - Restricted mode allows only read tools, with no navigate or computer (`cli-browser.ts:10,23`).
   - **Root:** the toggle doesn't reflect whether the launch gate passed or what the tools allow. Fix: show the real state with a one-line reason, and allow navigation when the gate passes. Check the owner rule "never block Claude in Chrome".
   - **Layer:** app.
4. **E03.**
   - `projection-changed` covers only `'campaigns' | 'brand'` (`projection-invalidation.ts:4`).
   - `setLocale` is called only from the Settings tile (`workspace-language.hooks.ts:22`).
   - **Root:** there is no push or refetch path from a server-side language write to the client i18n provider. Fix: add a language/settings projection and call `setLocale` on change.
   - **Layer:** app.
5. **E08/E09/H16.**
   - Draft and confirm are separate tools (`brand.ts:31-33`), and the page shows "Confirm revision {n}" (`BrandProfile.tsx:39`).
   - The brand tab is not a published screen (`page-tab-handles.ts:9`; absent from `shared/navigation`).
   - Refresh is skipped while busy, pending, dirty or watchedCard (`BrandProfile.hooks.ts:209`).
   - **Root:** a confirm-gated revision model exposed verbatim to the user, with an unpublished tab.
   - **Layer:** app.
6. **D01.**
   - `om_creative_generate` has no provider-readiness check (`om-tools/creative.ts:20-27`, `composition/creative.ts:155-160`).
   - The call hits the 120 s `toolsCallDeadlineMs` (`om-client/index.ts:18`).
   - `modelRequest` collapses errors to 'OM callback unavailable' (`index.ts:164`).
   - `cli-attempt.ts:19,103` ends with `code: null` and no message, so Jini falls back to its generic text.
   - **Root:** there is no readiness gate, and the failure cause is dropped. Fix both.
   - **Layer:** app.
7. **K07.**
   - The cookie profile persists (`browser.ts:64`, `chrome.ts:8-15`, `browser-host.ts:20`).
   - Tabs are owned per task (`tab-registry.ts:52-53`).
   - Nothing remembers signed-in sites for a new chat, and tab ids are an in-memory counter (`connection.ts:26`).
   - **Root:** there is no cross-chat memory of signed-in sites.
   - **Fix:** let the AI see which sites the profile is signed in to, or the recent URLs, so a new chat can reopen them. Hide raw tab ids.
   - **Layer:** app.
