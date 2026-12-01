# Overnight 11-30 → 12-01: summary for the owner

Coordinator: open-marketing-81 (took over from om86 at 23:52). Full decision log: `ADS-memory/.local-artifacts/codex-runs/OVERNIGHT-1130-LOG.md`.

## Where things stand
- **Branch `om/overnight-1130`** is pushed to ainsep (base 296bf578). `main` is untouched. Commits: e3f26c95, ec800c81, dc599ff1, 84eff9d8 (final). Every changed package typechecks; lint is clean in changed files.
- **About 40 Codex build, plan and review jobs ran overnight, plus 10 stress runs** (pilot, S1–S8, T1). All are local and on GPT-6.2 Sol High.
- **Your 12-01 hard rule held after it was set.** Tests are WRITTEN but NOT RUN: every fix has a named regression marked "RED/GREEN: pending cloud". S5 and S2 had started before the rule and ran their plugin package tests; you said let them finish. Every changed package typechecks; INT2 checked all 31 projects.
- **Codex Cloud verification has NOT run yet.** The Codex Cloud composer held an unsent Tovu-session draft (audit task w2-223, "Tovu Build" env). I didn't touch it.
  - Your action: clear or send that draft.
  - Then start `codex-runs/cloud-verify-prompt-1201.md` in the Open-Marketing env on 6.2 Sol High (update the commit to the latest).

## What got fixed (highlights)
- **Spend and approval correctness:**
  - The exact card shows the real budget × flight exposure and the real targeting. Before, a $60/day campaign showed $0.01, and ages 25–55 went out as 18–65.
  - A halt mid-launch stops the next write.
  - Meta placement is no longer silently ignored.
  - One Higgsfield image approval can only send one image. Unknown-cost generation fails closed.
  - Expired cards return "expired".
- **Reliability:**
  - Native CLI chats no longer end "interrupted" (19 of 21 real runs did).
  - One 429 no longer burns all reporting retries.
  - A bad plugin ZIP can't block startup.
  - Hosted tools recover after a restart.
  - Saved CLI model and effort survive a restart.
- **Security:**
  - Resend no longer receives the webhook signing secret in the bearer.
  - Token saves need a matching credential form, and blank or malformed values are refused.
  - Uploaded plugins have immutable versions and integrity checks.
  - Vendor names are out of core code.
- **Chat parity with Tovu:**
  - PDF/CSV/TXT/MD/JSON attachments (10 MiB each, 10 per turn).
  - A fifth image is refused at drop.
  - Durable titles, history loading, restricted-permission display.
  - Tool search by skill or package.
- **Ads plugins:** data and diagnostic fixes across all 12 parked ad plugins, Google drift and refs, the two-vendors-same-account-ID identity fix (migration 0007, written only, never applied).
- **Lean code:** 8 refactors removed about 580 lines; complexity violations were fixed as found.

## Stress results worth knowing
- **S8, 4 full fake campaigns:** Meta paused launches work end to end with exact approval. Multi-channel campaigns, scheduled messaging, cross-channel budgets and the remote stop are not there yet.
- **S7, does the AI use plugins:** 60/60 activated, but only 18/60 were used correctly. That ran on the old build with the "interrupted" bug. **Re-run S7 after a rebuild** to get the real number.

## Decisions only you can make
1. Merge `om/overnight-1130` into `main` after a clean cloud run.
2. **Live controls:** campaign activation, remote stop/pause, cut-only mandate (G2 cut it from the gap proposals and S8 needs it).
3. A hard cross-channel budget cap. Multiple brands per workspace. Ad-set-level results.
4. Scheduled email/SMS/WhatsApp (09 says Later) and the messaging inbox (delivery and replies).
5. OAuth sign-in for uploaded plugins without a restart (a credentials rework).
6. Chat: folder drop, pinning chats (both need the **Jini 0.7.3** lockfile uplift), reply length, Agent Plugin modes Auto/Ask/Off, "prefer subagents".
7. Executable plugins' tools are descriptor-only today. Fund execution?
8. **Review the 10 staged gap proposals** (`ADS-memory/.local-artifacts/proposals/gaps-1201/`; NOT merged):
   - claims check, competitor research, localization, calendar, listing audit, weekly report email draft (skills)
   - hosted lead form, tracked link (needs a public origin)
   - "needs you" queue, website→brand draft
   Each README ends with your review questions.

## Message for Jini (JINI ASKs, send as one)
- **Chat:**
  - an upload quota seam
  - a host-scoped draft store
  - ConversationList cursor and load-more
  - a deep-link hook
  - a standalone model/effort picker
  - reasoning summaries
  - typed retry eligibility
  - responsive chat-sheet state
  - version-aware CLI flags
  - an attachment preview/download resolver (saved images can't be previewed today)
- **Chat (12-01 Playwright run):** a typed unknown-acceptance start error with no Retry; an opt-in panel-wide file drop; a read-only permissions view when the host supplies `unavailableReason` (ConversationList load-more above covers history past 25).
- **Documents:** a 50 MiB document policy, `.md`/`.markdown`, PDF page rendering.
- **Platform:** a `providerWire` model adapter (it retires OM's protocol shim), a strict CLI env selector.
- **Higgsfield (imported plugin):** terminal resource links, exact Retry-After on hosted reads, a verified price quote for generation.

## Known loose ends
- Amazon reporting stays parked: it needs a documented profile→reporting-account mapping.
- Mail settings: Studio's clear action after the last provider disappears, and a From-readiness field.
- Crash recovery across the SQL catalog and Jini's filesystem install journal.
- `dist/` builds are stale relative to the source. Run `npm run dev` (it rebuilds) only after you're happy, or use `--build`.
