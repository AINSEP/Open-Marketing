# BUILD BRIEF: website withdrawal only (trim of conversions-plan.md, checked against 09f8ee98)
Read ADS-memory/cloud-round-1105/RULES.md and development/COMMON.md §13. Rules: feature slices, index.ts only; DI through ports; fn(required, optional?); cognitive complexity <=10, nesting <=3; library-first, rule-of-two; one approval rule; no vendors in core; nothing stored about a visitor before consent; regression test per bug fix. Spends nothing, calls no vendor, no migration, no shared contract change.
Plan estimated +760-1,290 lines. This brief is about 40 production lines plus tests.

## Verdicts
| # | Plan item | Verdict | Why (code) |
|---|---|---|---|
| 1 | Wire conversion producer, loader, worker | DEFER | Cannot send on the only boot we have. Mode is read_only or paused_campaigns (index.ts:670), never `production`; dispatch refuses otherwise (agent-plugin-backends.ts:879, :923, :982); local-auth.ts:132 says local boot has no production variant; COMMON §11 requires an always-on server. No plugin has an admitted conversion capability (checked every plugin.json; the meta-ads conversion row is false). Waits on the hosted server |
| 2a | Record withdrawal on DELETE /c | KEEP, smaller | Real: public.ts:81 clears the cookie and writes nothing. Consent rule applies now, whatever conversions do |
| 2b | Gate UA/URL enrichment on consent | CUT for now | Unreachable at boot: identity.ts:77 wires contacts' sharing check to always deny, so withWebsiteContext (identity.ts:86, :103) never runs. Goes on the deferred checklist below |
| 3 | Pass message intent to plugins | DEFER | Real that intent stops at agent-plugin-backends.ts:178 and :295 omits it. No harm today: om_message_send is off in both boot modes (:142), holdout is hard-coded false (projection.ts:49, identity.ts:72), and consent is checked for both intents (gates.ts:67). Waits on messaging being opened |
| 4 | Google lead-form contract and card | DEFER | Real gap (launch/index.ts:37, google-ads/HANDOFF.md). Website leads already work without it (HANDOFF W20). Waits on Google Ads proven live and an intake decision. Do not put a Google-shaped form in the neutral contract before a second platform needs it |

## Build: record withdrawal
Order:
1. features/web-events/src/ports.ts, sql.ts, memory.ts: add one repo read `readVisit({ context, visitId })`, reusing sql.ts:141. Add it to tests/port-suite.ts so memory and SQL share one case. Export through existing index.ts only if needed.
2. apps/server/src/inbound/public.ts:81 `withdraw` becomes async:
   - No cookie, duplicate cookies, or a token that fails `visits.tokens.verify` (expired, foreign): clear the cookie, 204. Nothing can be linked.
   - Valid token: read the visit. `subjectId` null: clear, 204. Never create a contact to withdraw.
   - Bound subject: `identity.policy.snapshot`, then for each granted consent with `scope: 'destination'`, `identity.policy.appendEvidence` with `kind: 'withdrawal'`, `status: 'withdrawn'`, `sourceId` = visitId. identity.ts:57 already takes the subject lane.
   - Evidence ID: sha256 of [workspaceId, visitId, target, purpose], so a retry is safe (same pattern as forms.ts:36).
   - Clear the cookie and return 204 only after all appends succeed. On failure return 503 and keep the cookie so the client can retry.
3. Leave channel consents (email, SMS) alone. No deletion of touches: retention is a separate decision.

Keep it in one small helper in public.ts or identity.ts. No new service, port family, or Jini change.
## Tests to add
apps/server/tests/public-ingress.test.ts, next to :57 (that test stays for the no-cookie case):
- Bound visit: destination measurement consent becomes withdrawn, channel consent stays granted, later `policy.snapshot` shows it, cookie cleared.
- Unbound visit: no contact, no evidence, 204.
- Expired or forged token: no evidence, 204.
- Replay: same evidence ID, no duplicate, 204.
- Append failure: 503 and no clearing Set-Cookie.
Red first. Cloud only.
## Checklist for the deferred items (do not build now)
Conversions, when a hosted server exists:
- Replace the always-deny check at identity.ts:77 with the real sharing gate.
- Bind the worker's `conversions` dep at index.ts (workers.ts:153 is ready); replace the refusing enqueue at index.ts:344.
- Copy the wiring shape from apps/server/tests/agent-plugin-jobs.test.ts:195-236.
- First trigger: one consented form event. Add one test: withdrawn subject gets no UA/URL.
- Remove the vendor name in forms.ts:166 (`target: 'meta'`, sandbox seed, legacy debt).
Message intent, when messaging opens (about 20 lines):
- Pass `intent` at agent-plugin-backends.ts:296; add it to MessageEntry and both strict plugin schemas (Twilio ignores it).
- WhatsApp refuses transactional plus MARKETING at broadcast.ts:104. Recompute fingerprints.
- Cut the plan's "bind category to the quote": pricingEvidenceId at broadcast.ts:108 already hashes category.
- SMS: the exact card shows the intent and the owner approves it; no extra classifier.

## Overlaps
- None with binding-trim.md: this touches public.ts and web-events, that touches meta-ads and agent-plugin-backends.ts:1093.
- backend-trim.md item A is a prerequisite for conversions, not for this job. Merge this job with backend-trim.md to save credits.
- J1 (cards) has merged, so the plan's J1 warning no longer applies. A live chat job owns apps/studio/src/widgets/om-chat; not touched here.

## Owner decisions
1. Conversions wait for hosting. Recommend yes. The alternative, a production mode on a desktop with a public tunnel, breaks COMMON §11.
2. Withdrawal scope. Recommend ad-platform (destination) consents only, leaving email and SMS consent alone.
3. The visit token lasts one hour (public.ts:75, Max-Age=3600), so a withdrawal after that can't be linked to a contact. Recommend accepting this for now: no stored first-party ID is the stricter privacy choice, and the cookie is still cleared. Revisit with hosting.

## Could not verify
- That Jini's banner calls DELETE /c on every revoke; the comment at public.ts:80 says so, and I did not read the Jini client.
- That a real form plus visit produces a bound visit end to end; the code path is forms.ts:46-47, not run.
