# Open Marketing work queue 1210 (single Codex Cloud thread, in order)

Environment: Codex Cloud **"Open-Marketing AINSEP"**, **GPT-6.2 Sol High**. Repo: AINSEP/Open-Marketing (private). Owner decision 2026-12-10: one thread works through this list in order. There are no parallel waves.

## Runner instructions (read first; repeat for every entry, in order)

For entry N:
1. **Check dependencies.** Read `development/queue-1210/LOG.md` on main. If any entry in N's "Depends on" column is logged as SKIPPED, NEEDS or FAILED, log `N: SKIPPED (blocked by #k)` and go to the next entry.
2. **Fetch and branch.** Fetch `main` (ask for network escalation if the fetch is blocked) and create N's branch from it.
3. **Implement per the brief, tests first.** Read the whole brief at the path below and follow it exactly.
   - Write each test first, run it in this Cloud environment, and record that it fails before the change.
   - Then implement until it passes.
   - Use 5 Whys plus a `Root:` line on every fix commit.
   - Commits carry no co-author trailers.
   - Plan-only entries write only their plan file.
4. **Push** the branch.
   - Within 5 minutes, confirm that runs exist for the pushed SHA. If they don't, start them with `gh workflow run <tests|desktop-build|e2e>.yml --repo AINSEP/Open-Marketing --ref <branch>`.
   - Wait until **all three workflows (`tests`, `desktop-build`, `e2e`) are green on that SHA.**
5. **Rebase if needed.** If `main` moved, rebase onto the latest `main`, push (force-push of **the entry branch** only is fine), and wait again for all three workflows to be green on the new SHA.
6. **Fast-forward `main`** to the green SHA: `git push origin <sha>:main`. Fast-forward only, and **never force-push main**. If the fast-forward is refused, go back to step 5.
7. **Log it.** Append N's report to `development/queue-1210/LOG.md` on `main` in one docs-only commit (fast-forward push):
   - status (DONE / SKIPPED / NEEDS / FAILED);
   - branch and merged SHA;
   - CI run URLs;
   - the brief's report sections (CHANGED FILES, TESTS, CONTRACTS, MIGRATIONS, RISKS, NEEDS, HANDOFF, NET LINES).
8. Go to entry N+1.

**Stop and skip rules**
- If an entry needs an owner decision, or a collision blocks it, log `N: NEEDS` with the exact question or file, leave its branch pushed, and continue with the next entry that does not depend on it.
- If an entry fails CI 3 times (three fix-and-push rounds without all three workflows green), log `N: FAILED` with the failing job names and your 5 Whys, leave the branch pushed, and move on.
- Never force-push `main`. Never apply migrations to a live database. Never run vendor spend.
- If your context gets long, finish or cleanly park the current entry, log `HANDOFF: resume at entry N` with its state, and stop. The owner restarts the thread from that entry.

**Pre-flight: done.** Entry 1 lands the new contracts `traffic.summary.v1` and `sales.summary.v1` (insights items 9-11). Their Gemini Neon schema pass is folded into the entry 1, 4, 5 and 6 briefs, so entry 1 is cleared to start.

## Queue

> **CORRECTION (2026-12-10, coordinator; overrides anything below):** the published `@jini-ai/chat@0.7.12` does NOT contain `onForkFromMessage`. It is only in unreleased Jini source. Still bump every `@jini-ai/*` to the published **0.7.12**, which has the CMS/Admin media folders, the Resend plugin, the User Management mail tools and the Integrations custom-credentials exports. But **drop the fork prerequisite:** don't verify `onForkFromMessage` in Job 0, and in ai-guide-2 skip item 8 / Addendum C (fork) entirely. Fork is deferred until Jini publishes it. List it under NEEDS as a Jini ask, not as a blocker. Everything else in the j0 and ai-guide-2 briefs is unchanged.


| # | Entry | Brief | Branch | Depends on | Migrations |
|---|---|---|---|---|---|
| 1 | `j0-integrator` | `development/queue-1210/briefs/j0-integrator.md` | `om/j0-integrator-1210` | - | - |
| 2 | `ai-guide-1` | `development/queue-1210/briefs/ai-guide-1.md` | `om/ai-guide-1-1210` | 1 | - |
| 3 | `ai-guide-2` | `development/queue-1210/briefs/ai-guide-2.md` | `om/ai-guide-2-1210` | 1 | - |
| 4 | `ins-j1-results` | `development/queue-1210/briefs/ins-j1-results.md` | `om/ins-j1-results-1210` | 1 | v38 web-events 2 |
| 5 | `ins-j2a-google-analytics` | `development/queue-1210/briefs/ins-j2a-google-analytics.md` | `om/ins-j2a-google-analytics-1210` | 1, 4 | - |
| 6 | `ins-j2b-stripe-sales` | `development/queue-1210/briefs/ins-j2b-stripe-sales.md` | `om/ins-j2b-stripe-sales-1210` | 1, 4 | - |
| 7 | `mf-a` | `development/queue-1210/briefs/mf-a.md` | `om/mf-a-1210` | 1 | v39 leads 4 |
| 8 | `ins-j3-gbp` | `development/queue-1210/briefs/ins-j3-gbp.md` | `om/ins-j3-gbp-1210` | 1 | - |
| 9 | `ins-j4-inbox` | `development/queue-1210/briefs/ins-j4-inbox.md` | `om/ins-j4-inbox-1210` | 1 (8 for the live provider; fixtures otherwise) | v40 server 12 |
| 10 | `mf-b` | `development/queue-1210/briefs/mf-b.md` | `om/mf-b-1210` | 1 | v41 server 13, v42 server 14, v43 server 15 |
| 11 | `mf-c` | `development/queue-1210/briefs/mf-c.md` | `om/mf-c-1210` | 1, 7 | - |
| 12 | `ins-j6-saved-text` | `development/queue-1210/briefs/ins-j6-saved-text.md` | `om/ins-j6-saved-text-1210` | 1, 3 | v44 server 16 |
| 13 | `ins-j7-privacy` | `development/queue-1210/briefs/ins-j7-privacy.md` | `om/ins-j7-privacy-1210` | 1, 7 | v45 policy 2, v46 privacy 2 |
| 14 | `plan-campaign-create-form` | `development/queue-1210/briefs/plan-campaign-create-form.md` | `om/plan-campaign-create-form-1210` | - | - (plan only) |
| 15 | `plan-newsletters-sequences` | `development/queue-1210/briefs/plan-newsletters-sequences.md` | `om/plan-newsletters-sequences-1210` | 10 | - (plan only) |
| 16 | `plan-media-tags-crop` | `development/queue-1210/briefs/plan-media-tags-crop.md` | `om/plan-media-tags-crop-1210` | 10 | - (plan only) |
| 17 | `plan-hide-dev-surfaces` | `development/queue-1210/briefs/plan-hide-dev-surfaces.md` | `om/plan-hide-dev-surfaces-1210` | - | - (plan only) |
| 18 | `plan-seo-data` | `development/queue-1210/briefs/plan-seo-data.md` | `om/plan-seo-data-1210` | 4 (Results provider blocks) | - (plan only) |
| 19 | `plan-competitor-watch` | `development/queue-1210/briefs/plan-competitor-watch.md` | `om/plan-competitor-watch-1210` | - | - (plan only) |
| 20 | `stress-fixes-sonnet` | `development/queue-1210/briefs/stress-fixes-sonnet.md` | `om/stress-fixes-sonnet-1210` | 1, 2, 3, 7 | - |

Entries 14-19 are plan-only. Entries 18 and 19 are agent plugins, not core features; team roles are out of scope. Each writes `development/queue-1210/plans/<entry>.md` for a later Claude trim and Gemini schema pass, and changes no code.

## Migration versions in this queue

The manifest ends at v37 (server local 11) before entry 1. The reserved versions follow queue order: v38 (entry 4), v39 (7), v40 (9), v41-v43 (10), v44 (12), v45-v46 (13). The applied history must be an ordered prefix (`apps/server/src/platform/jini-compat/db/src/migrations.ts:24-27,75`).

If an entry with migrations is skipped:
- the next migration entry takes the lowest unused number(s);
- every later one shifts down to match;
- the skipped entry gets numbers after the highest merged version when it is retried.

Never renumber anything already on main. Each entry appends only its own lines to `apps/server/src/composition/migrations.ts`.

## Later (not in this queue)
- Insights J8, reports and the weekly email: after entries 7 and 10, with its own plan review.
- Build jobs from the plans that entries 14-19 write.
