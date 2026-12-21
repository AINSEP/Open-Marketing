# 5 Whys — live test run 12-20 (c9)

Inputs: `2026-12-20-live-test-bug-catalog.md` (items 1–16 + 17–86) and `2026-12-20-om-tool-gap-audit.md`.
Checked against main 84cc33cd9 (the agent tool layer, the playbook and the date-context grep were spot-checked by hand).

## R1. Wrong dates for relative times (79)
1. "Tomorrow 8am" landed on 2027-02-10. Why? The model guessed the date.
2. Why guess? Nothing in the run gives it today's date, time or timezone (the main grep finds nothing; `om_workspace_current` returns scope only, `om-tools/workspace.ts:13–20`).
3. Why not? Run-start context was built for scope and policy; time was assumed to be the CLI's job.
4. Why does the CLI not supply it? Codex/Claude CLIs each carry their own date (or none), inconsistently, and the playbook tells the model to "send scheduledAt as UTC epoch ms" without an anchor.
5. Root: **no host-owned clock in agent context.** Layer: app (OM run-start context), using Jini `Clock`.
Fix: inject `now` (ISO + epoch), the IANA zone and a local-weekday line into run-start context, and also return them from `om_workspace_current`. Add an AI test: "remind me tomorrow 8am" → the event is on now+1 day.

## R2. Not-found reported as failure; reasons lost (63, 72, 76, 84)
1. The user sees "OM tool call failed". Why? A miss maps to `unavailable`/`invalid_input` (`contacts.ts:24`, `composition/calendar.ts` ~L46).
2. Why does that become the generic text? `publishToolFailure` (`apps/agent/src/runtime/om-tools.ts:82`) replaces the reason with `toolFailureMessage(code)` unless a vetted `reason` is passed, and the callers don't pass one.
3. Why are there no reasons? The failure-detail schema was made strict to stop vendor leaks, and nobody added the safe common reasons (not found, already deleted, no connection).
4. Why is not-found an error at all? Read tools have no "empty result" shape, so a miss counts as a failure.
5. Root: **no not-found result kind and no safe reason catalog.** Layer: app (with a Jini check for an existing result shape).
Fix: reads return `{found:false}`. Add `not_found` to the failure detail allowlist and pass it through to the transcript. Fault injection (owner ask) uses the same seam: set `OM_FAULT=<tool>:<code>` to force a failure.

## R3. Tools exist but the model doesn't find them (71, 74, 77, 85, 23/83)
1. The model said "no scheduler / no draft saving / no form fallback". Why? The playbook told it so: `references/calendar.json` says "calendar page not built yet" and lists no `om_calendar_*`; `SKILL.md:6` calls /calendar planned.
2. Why stale? Playbook references are hand-written JSON and aren't regenerated when tools or pages ship.
3. Why no check? The tool-coverage gate checks capability→tool mapping, not playbook→tool truth.
4. Why does it matter so much? The model trusts the playbook over the tool list (it saw `om_posts_schedule` and still said there was no scheduler).
5. Root: **playbook is hand-maintained with no freshness gate.** Layer: app.
Fix: refresh the playbook references (calendar, forms, media, leads tags), and add a unit check that every tool named in references exists and every page marked "planned" is absent from the router.

## R4. False success claim on tags (73) — SERIOUS
1. The AI said it "verified both tags" without calling `om_leads_tag_add`. Why? It had updated the contact and assumed tags were part of it.
2. Why assume? Contacts hold identifiers only. Tags live on leads behind a second tool, and there's no single "person" read that shows both (`features/contacts/src/rules.ts:12`, `lead-tags.ts:15`).
3. Why two records? Contacts (identity/consent) and leads (pipeline) were split as separate slices, with no join tool.
4. Why didn't anything catch the claim? The answer text isn't checked against the tool calls made. There's no witness for "verified" claims in chat.
5. Root: **contact/lead split with no joined read, plus unverified success narration.** Layer: app (architecture) and Jini (a claim-vs-receipt guard could be generic).
Fix: (a) a read-only `om_people_get` join (contact + leads + tags). This is architectural, so it needs the three-way debate. (b) Playbook rule: say "verified" only after a read-back tool. (c) An AI test for this exact case.

## R5. Raw ids shown as labels (6, 22, 27, 36, 61, 65, 86)
1. Chips show `meta-ads`, `higgsfield-media`. Why? The UI renders `id` when `name` is missing.
2. Why missing? Usage events carry `{id,name}`, but several producers send only the id, and the fallback is silent.
3. Root: **no shared id→display-name resolver; each surface falls back by hand.** Layer: app (check Jini admin-shell for a label resolver first).
Fix: one `displayName(kind,id)` from the plugin/add-on catalogs, used by chips, cards, the calendar and the toasts.

## R6. Approval card vs narration out of sync (49, 65, 76)
1. The narration says "approve the card" while the card isn't there, or the card vanishes. Why? Card visibility follows the operation state stream; narration is model text written earlier.
2. Why does the card vanish? The card unmounts on run end/refresh instead of staying as a decided record.
3. Root: **the card's life is tied to the live run, not to the approval record.** Layer: app (Jini chat card host may own it; check first).
Fix: cards render from the approvals store (pending/approved/denied) and persist in the transcript.

## R7. Generated files land outside Media (23, 83)
1. The image was written to ~/Downloads and linked by path; A2UI refused it. Why? There's no tool to put a local file into Media; `om_media_import` takes URLs only (`om-tools/media.ts:36`).
2. Why not? Human upload is a binary-ingress route exempt from tool parity.
3. Root: **no agent-side media ingest.** Layer: app (check Jini media-providers first).
Fix: `om_media_import_file` (path inside the run workspace) → asset id + display URL; the playbook says always import before showing.

## Serious items without a shared root
- 21/30: chart spec failures → mostly fixed by the ECharts default (#105/#106 merged); re-verify with the CSV pie test.
- 38/42 approve-button cookie → owner decision pending.
- 63 Higgsfield failure + 64 log spam → R2 (reasons) plus a log rate-limit; vendor side unconfirmed.
- 67 lost prompt on restart / 66 wrong conversation → the chat draft and the active conversation id aren't persisted per workspace; one fix in the chat store (Jini chat-ui first).
- 53 halt has no resume/UI state → safety has only `halt` (`features/safety/src/ports.ts:15`); needs a `resume` plus a banner. A safety-policy change, so it needs an owner one-liner.

## Batch plan
- **Now (one Codex Cloud batch, draft PR):** R1, R2 + fault injection, R3, R5, R6 (if not Jini-owned), 66/67, the #109 test fixes, and the small CSS (chat width, padding, toast with X, catalog banner, package-files dialog, Brand colours editable on every route).
- **After a three-way debate (architecture):** R4a `om_people_get`, R7 media ingest, draft posts (calendar and organic schedule are two unlinked stores), send-to-tag segments, forms publish UI.
- **Owner one-liners:** halt resume (53), approve cookie (38/42).
