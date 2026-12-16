# OM-23 audit: the 12-08 owner-request list

- Date: 2026-12-16
- Kind: audit / plan only. No source file was edited; this report is the only new file.
- Main audited: `origin/main` at `e6a6491a3` (the checkout HEAD `3410b783c` is an ancestor of it). The `ad03f59bb` main named in the job notes is not present in this checkout.
- Method: read-only code and history inspection. No test suite, build, type check or linter was run (owner rule for this run).
- The task's evidence has two sources: the "Owner-request audit (2026-12-08 …)" OPEN lines and the `OM-QA-*` OPEN lines in `OWNER-REPORTED BUGS`. The first source is not present in this checkout; see Finding A. The second is audited in full below.

## Finding A (HIGH): the 12-08 owner-request audit section does not exist in this checkout

`ADS-memory/todos.md` contains the `OWNER-REPORTED BUGS` section (`ADS-memory/todos.md:4-44`) but no `Owner-request audit (2026-12-08 …)` section, and no line mentioning 2026-12-08.

Evidence:

- `git grep -in "owner.request" origin/main` -> no match anywhere in the main tree.
- `git log --all -S "Owner-request audit" -- ADS-memory/todos.md` -> no commit ever contained that string (3811 commits, 239 refs in this checkout).
- `ADS-memory/todos.md` on main is 573 lines; line 4 starts `OWNER-REPORTED BUGS`, and the next sections are the Tovu iron-rule follow-ups (`:46`), owner ideas (`:62`), the redesign notes (`:74`) and the 10-28 status notes (`:206`).
- The last change to `ADS-memory/todos.md` on main is `f381c83e7` (2026-12-08); nothing since then records new owner requests or their audit.

The section therefore exists only outside the repository (most likely in the owner's local, uncommitted `todos.md`). Its OPEN lines cannot be classified as still open / fixed / obsolete from this checkout, and guessing them would be fabrication.

Fix plan (small units):

1. Attach the owner's current local `ADS-memory/todos.md` (or just the 12-08 section) to the job, then re-run this audit against it.
2. Or re-scope the item to the `OM-QA-*` list only, which is audited below.
3. Process: commit owner-request lines to `ADS-memory/todos.md` when they are created, so a CI checkout can audit them.

The only 12-08 owner-request material that is in the repo is the ten cloud briefs `development/cloud-briefs/2026-12-08-fix1.md` … `-fix10.md` (see the appendix). They are not the missing line list.

## Result summary for the OM-QA-* OPEN lines

| ID | Line | Status on main | Fix commit | Severity |
| --- | --- | --- | --- | --- |
| OM-QA-C10-WORKSPACE | `ADS-memory/todos.md:6` | fixed | `a27218cf6` (12-11) | low (stale line) |
| OM-QA-CI25 | `ADS-memory/todos.md:7` | still open (quarantined) | none | medium |
| OM-QA-TOOL-COVERAGE | `ADS-memory/todos.md:8` | done / obsolete | `317fde296` (12-11) | low (stale line) |
| OM-QA-O47 | `ADS-memory/todos.md:9` | fixed | `d6b8e49d3` (12-11) | low (stale line) |
| OM-QA-O35 | `ADS-memory/todos.md:10` | fixed | `6bae7c690` (12-11) | low (stale line) |
| OM-QA-B6 | `ADS-memory/todos.md:12` | fixed | `ccc6263f6` (12-11) | low (stale line) |
| OM-QA-J1 | `ADS-memory/todos.md:13` | fixed | `50e48d95f` (12-08) | low (stale line) |
| OM-QA-CI02 | `ADS-memory/todos.md:14` | still open (quarantined) | none | medium |
| OM-QA-V1 | `ADS-memory/todos.md:15` | fixed | `af50d010f` (12-11) | low (stale line) |
| OM-QA-V2 | `ADS-memory/todos.md:16` | fixed | `af50d010f` (12-11) | low (stale line) |
| OM-QA-O21 | `ADS-memory/todos.md:19` | fixed | `5861c0190` (12-11) | low (stale line) |
| OM-QA-O29 | `ADS-memory/todos.md:20` | fixed | `9fe95306f` (12-11) | low (stale line) |

Every listed fix commit is an ancestor of `origin/main` (verified with `git merge-base --is-ancestor`). Ten of twelve lines are stale; two describe real, still-quarantined flakes.

## Per-item findings

### 1. OM-QA-C10-WORKSPACE — fixed by `a27218cf6`

Line: `ADS-memory/todos.md:6` ("Google Workspace's installed credential card uses an unsupported save kind, making the connection status return invalid input. Reproducer: case 53-workspace").

- `a27218cf6` (2026-12-11) removed `knownRed: OM-QA-C10-WORKSPACE` from `development/e2e/scenarios/53-workspace.json`. Before the fix the scenario carried `knownRedReason: "Connection status for google-workspace: Owner API failed at /api/addons/v1/integrations/oauth/status (400"`.
- The fix added per-card URL overrides: `content/agent-plugins/google-workspace/host-overlay.json:8-15` (`cardUrls` for `google-workspace-sign-in` and `google-workspace-oauth-client`), the schema at `apps/server/src/composition/agent-plugin-overlay.ts:11` and the projection at `:43`.
- The reproducer is `development/e2e/scenarios/53-workspace.json:8` (`connectMatrix` for `google-workspace`), whose status call is `development/e2e/connection-matrix.mjs:3`.
- Accuracy note: the todo line says "unsupported save kind", but the fix's 5 Whys shows the real cause was invalid URL shapes (a fragment in the registry help URL, a token path in the client base URL). The save kind was projected correctly by `oauthClientCard`. Recommend correcting the line while marking it fixed.

Fix plan: mark the line `FIXED a27218cf6` with the URL-shape cause; keep it until the owner sees it (per the list's own rule).

### 2. OM-QA-CI25 — still open (mitigated by quarantine)

Line: `ADS-memory/todos.md:7` (periodic `alerts.evaluate` tick races the Marketplace no-mutation test).

- The quarantine described in the line is real and still the only mitigation: `development/e2e/checkpoints.mjs:40-41` quarantines job/attempt rows for cases 25 and 62-watch, and `snapshotUserJobs` at `:50-58` excludes only `alerts.evaluate` rows.
- No root-cause fix exists. On 2026-12-15 `e6a6491a3` had to extend the same quarantine from case 25 to `62-watch`, i.e. the wall-clock tick still lands mid-turn in long cases.
- External-effect checks still run: only the worker's own job/attempt rows are excluded (`checkpoints.mjs:58`).

Fix plan (independent units):

1. Make the periodic tick deterministic in e2e (seed the next run in the future or control the clock at the harness boundary) instead of quarantining rows.
2. Or disable the periodic alert worker for no-mutation scenarios through the public composition boundary.
3. Keep the current quarantine until 1 or 2 is green, then delete it.

### 3. OM-QA-TOOL-COVERAGE — done / obsolete

Line: `ADS-memory/todos.md:8` (add behavior evidence for each tool in `allowlist.json`, remove its exception).

- `development/e2e/tool-coverage/allowlist.json:1` is now `{}`: no exceptions remain.
- The gate still enforces the rule: `development/e2e/tool-coverage/gate.mjs:7-22` (uncovered tools fail) and `:24-29` (any exception must have a todo, must not be new, and must be removed once tested).
- The last exception (`om_message_preview`) was removed by `317fde296` (2026-12-11, "test(e2e): verify the assistant message segment preview"). The report reads the allowlist at `development/e2e/tool-coverage/report.mjs:47` and applies the gate at `:51`.

Fix plan: mark the line DONE with `317fde296`; re-open only if a future tool needs a new exception.

### 4. OM-QA-O47 — fixed by `d6b8e49d3`

Line: `ADS-memory/todos.md:9` (reload after a lost start acknowledgment reattaches the chat but drops the unsent draft; case 52).

- `d6b8e49d3` (2026-12-11) removed `knownRed: OM-QA-O47` from `development/e2e/scenarios/52-draft-reattach.json`. Its 5 Whys: the draft lived only in the mounted composer; recovery restored the chat ID and transcript without composer text. Root: "Studio lacked a safe draft store tied to the recovered conversation identity."
- The reproducer still runs the draft round-trip: `development/e2e/chat.mjs:230-237` fills the draft, reloads with a dropped start receipt, and waits for the same draft text in the reattached chat. Scenario: `development/e2e/scenarios/52-draft-reattach.json:17`.
- The implementation is the conversation-scoped draft store: `apps/studio/src/widgets/om-chat/dock-draft.hooks.ts:17,76` and `apps/studio/src/widgets/om-chat/dock-transcript.hooks.ts:43` (`useConversationDraft`).

Fix plan: mark the line FIXED `d6b8e49d3`; keep until the owner sees it.

### 5. OM-QA-O35 — fixed by `6bae7c690`

Line: `ADS-memory/todos.md:10` (keyboard activation of Show API key leaves the input masked; case 56).

- `6bae7c690` (2026-12-11) "Let keyboard users reveal API keys". Root: Studio forced a controlled `revealed={false}` without wiring a state change.
- Evidence in source: `apps/studio/src/shared/integrations/CredentialFields.tsx:8` no longer has the `masked` option and `:31` passes `SecretInput` through without `revealed`; `apps/studio/src/widgets/om-chat/ApiKeysDialog.tsx:62,106` no longer pass `masked`.
- The regression test was tightened in the same commit: `apps/studio/tests/api-keys-modal.test.ts:123-133` (reveal changes the input to `type=text`, save remasks it). Reproducer: `development/e2e/scenarios/56-keysUi.json` -> `keysUi` step.

Fix plan: mark the line FIXED `6bae7c690`; keep until the owner sees it.

### 6. OM-QA-B6 — fixed by `ccc6263f6`

Line: `ADS-memory/todos.md:12` (a browser handoff has a completed waiting receipt but chat omits its titled link; case 49).

- `ccc6263f6` (2026-12-11) "Show the waiting browser handoff in chat" removed `knownRed: OM-QA-B6` from `development/e2e/hard/browser-trust.mjs`. Root: "Preserve the scoped tab title and render the waiting receipt as a link to that tab's handback control."
- The case now asserts resume in the same run: `development/e2e/hard/browser-trust.mjs:125-140`.
- The rendering is `apps/studio/src/widgets/om-chat/dock-transcript.hooks.ts:156,164-167`: the `om.browser-handoff` event renders "Waiting for you in Browser · <titled link>" with the tab title.

Fix plan: mark the line FIXED `ccc6263f6`; keep until the owner sees it.

### 7. OM-QA-J1 — fixed by `50e48d95f`

Line: `ADS-memory/todos.md:13` (Prefer watch saves the brand draft without staging the visible fields; case 50).

- `1178decd9` (12-08 09:46) added the line and the case carried `knownRed: OM-QA-J1, knownRedReason: "Watch did not stage the saved voice on screen"`.
- `50e48d95f` (12-08 20:44) removed that `knownRed` from `development/e2e/hard/browser-trust.mjs:145-150` and added a 1.4 s visible-preview wait before the brand save (`apps/studio/src/features/chat-run/model/watch.ts:27,167-168`). The save is also gated on the staged form matching (`watch.ts:154-169`), and the dispatcher only continues after the Studio sequence returns `ready` (`apps/server/src/om-tools/dispatch.ts:157-177`).
- The witness still asserts staging before persistence: `development/e2e/watch-witness.mjs:24,30,34-38`.

Fix plan: mark the line FIXED `50e48d95f`; keep until the owner sees it.

### 8. OM-QA-CI02 — still open (quarantined)

Line: `ADS-memory/todos.md:14` (Desktop Chrome intermittently unavailable for a local account fixture; case 02).

- The quarantine remains on main: `development/e2e/scenarios/02-tiktok-chrome.json:5` (`"quarantine": "Unexpected chat run status: interrupted after om_browser_tabs (unavailable)"`). The quarantine is applied in `development/e2e/run.mjs:411-415`.
- No commit claims to fix the intermittent desktop-Chrome unavailability. Later browser work (`4a3bf33d0`, `442a9c4fa`, `703c07a18`) covers local-auth credentials and dialog settling, not this launch failure, and the quarantine was never removed.

Fix plan (independent units):

1. Capture the driver's exact failure reason for the `om_browser_tabs (unavailable)` run and log it in the failure page (currently only the generic status is kept).
2. If it is a launch race, add a bounded retry at the browser launch boundary (composition), not in the test.
3. If it is the Chromium install flake, extend the existing bounded retry in `121632010`.
4. Remove the quarantine in the same change that proves it green twice.

### 9. OM-QA-V1 — fixed by `af50d010f`

Line: `ADS-memory/todos.md:15` (light first-use sweep finds internal dispatch language and a blank Playground without an enabled action).

- `1775a873c` (12-08) introduced `knownRed: OM-QA-V1, knownRedReason: "Empty state has no Open the assistant action"` in `development/e2e/scenarios/36-all-routes-light.json`.
- `af50d010f` (2026-12-11) removed both fields and fixed the causes: the Playground empty state now has an enabled button (`apps/studio/src/pages/playground/Playground.tsx:15-17`, "Open the assistant"), and transport vocabulary is translated at the presentation boundary. No `knownRed` remains in scenario 36.
- The jargon check that found "dispatch" is still enforced: `development/e2e/visual-dom.mjs:6` (jargon regex) and `:23` (internal-copy finding). The empty-state action check is `development/e2e/visual-sweep.mjs:12-16,20-28`.

Fix plan: mark the line FIXED `af50d010f`; keep until the owner sees it.

### 10. OM-QA-V2 — fixed by `af50d010f`; focus check now enforced

Line: `ADS-memory/todos.md:16` (dark sweep: same missing Playground action, contrast, and focus return after closing Settings and API keys).

- Same `knownRed` history in `development/e2e/scenarios/37-all-routes-dark.json`; removed by `af50d010f` (12-11).
- Contrast remains enforced for every visible text node (`development/e2e/visual-dom.mjs:24,39-49`).
- The focus-return check is now an assertion, not just an observation: `development/e2e/visual-sweep.mjs:42-55` closes API keys and Settings and waits for focus on the invoking buttons; it runs for the dark sweep at `:70`.

Fix plan: mark the line FIXED `af50d010f`; keep until the owner sees it.

### 11. OM-QA-O21 — fixed by `5861c0190`

Line: `ADS-memory/todos.md:19` (Claude Code is installed and signed in, but choosing it shows "Assistant selection could not be saved" and Codex stays selected).

- `411a57a1a` (12-08) added the line; `development/e2e/scenarios/41-picker.json` carried `knownRed: OM-QA-O21, knownRedReason: "Timed out waiting for saved picker runtime claude"`.
- `5861c0190` (2026-12-11) "Resolve current CLI discovery before saving a runtime pick" removed the `knownRed`. Root: "Runtime saves treated a stale discovery placeholder as an explicit model ID."
- The witness now proves the exact behavior: `development/e2e/picker-fixture.mjs:63` asserts exactly one automatic selection and one successful manual save, no approval card, and `:79` polls the saved runtime. Scenario: `development/e2e/scenarios/41-picker.json:8`.

Fix plan: mark the line FIXED `5861c0190`; keep until the owner sees it.

### 12. OM-QA-O29 — fixed by `9fe95306f`

Line: `ADS-memory/todos.md:20` (the gear menu is missing Auto, Prefer watch and Prefer background).

- `411a57a1a` (12-08) added the line; `development/e2e/scenarios/42-dock-review.json` carried `knownRed: OM-QA-O29, knownRedReason: "waiting for getByRole('menuitemradio', { name: 'Auto'"`.
- `9fe95306f` (2026-12-11) "Restore work mode choices in the chat gear menu" removed the `knownRed`. Root: "The Studio header omitted the work-mode section from Jini's additionalSettingsMenuSections."
- The section is forwarded at `apps/studio/src/widgets/om-chat/assistant-dock.tsx:91`; the labels are built in `apps/studio/src/widgets/om-chat/dock-chrome.hooks.ts:180`. The reproducer is the `watchSurfaces` step at `development/e2e/scenarios/42-dock-review.json:100` (`development/e2e/journeys.mjs:48`).

Fix plan: mark the line FIXED `9fe95306f`; keep until the owner sees it.

## Cross-cutting findings

### B (MEDIUM): the owner-facing bug list stopped being maintained on 12-08

Ten of the twelve audited lines are stale: the fixes landed (mostly in the 12-11 wave) but `ADS-memory/todos.md` was not updated. The last edit to the file on main is `f381c83e7` (2026-12-08), while `a27218cf6`, `af50d010f`, `6bae7c690`, `5861c0190`, `9fe95306f`, `ccc6263f6`, `d6b8e49d3` and `317fde296` all landed later and none touches it. The list's own rule says `OPEN -> IN PROGRESS -> FIXED (commit, verified how)`, so an OPEN line now means "the owner has not seen it" rather than "it is broken", and the two real flakes (CI25, CI02) are indistinguishable from the ten fixed ones.

Fix plan (small units):

1. For each fixed item above, change `[OPEN, OM-QA-X]` to `[FIXED <commit>, OM-QA-X]` with the verification, and keep the line until the owner confirms.
2. Keep CI25 and CI02 as OPEN with their quarantine references.
3. Add a short "last audited <date>, main <commit>" header line so the next audit knows the baseline.

### C (LOW): line wording drifted from the actual causes

The C10-WORKSPACE line names a "save kind" problem while the fix was URL-shape validation (`a27218cf6`). Correct the line when marking it fixed so the owner is not misled about what changed.

## Appendix: the 12-08 briefs that are in the repo (context, not the missing list)

`development/cloud-briefs/2026-12-08-fix1.md` … `-fix10.md` are the ten 12-08 demo-fix briefs. All ten items are merged into main (merge commits include `1a810e265`, `9f902a5a3`, `bdaa3bba3`, `3ea15489e`, `a5a46b03a`, `23b4c3bb2`, `c26ff7652`, `edcc1d0e6`, `f39546323`). `fix5` also lists the tracked reds that this audit covers: 19-precision, OM-QA-V1, V2, O21, O29, O47, C10-WORKSPACE, O35, B6, J1. That list matches the OM-QA lines above, but it is not the missing "Owner-request audit" section and does not carry its OPEN lines.

## What could not be verified

- The content of the missing 12-08 owner-request audit section (Finding A).
- Whether the two quarantined flakes (CI25, CI02) reproduce today; that needs cloud CI runs, which this run is not allowed to start.
- Owner acceptance for the ten fixed items; the list deliberately keeps them until the owner sees them.
