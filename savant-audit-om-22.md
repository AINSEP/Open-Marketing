# Item 22 audit: Automations and Inbox

Audit only. No source file was changed.

- Open Marketing checkout: `savant/om-22-c1215` at `3410b783c64a7ba6da47817b90a7aa6c4c398543`.
- Jini reference: the local `.savant-task-tool` checkout is a partial Jini repository at
  `e1c3bc8` (`@jini-ai/daemon` 0.7.23). Jini citations below are written `Jini:<path>:<line>`
  and were read with `git show` from that checkout.
- OM pins Jini at `@jini-ai/daemon`/`@jini-ai/ui`/`@jini-ai/admin` 0.7.19 and
  `@jini-ai/platform` 0.7.12 (`apps/server/package.json:37,41,77`,
  `apps/studio/package.json:26,33,36,37`, `package.json:31`). The Jini reference above is
  newer than the pins, so "Jini ships" below means "ships at Jini HEAD", with the pin risk
  called out where it matters.
- `node_modules` is not installed in this checkout, so the exact 0.7.19 export set could not
  be inspected. That is recorded as an unverified item, not assumed.

Verdict:

| Plan | Jini reuse available | OM-specific gap | Implementation size |
|---|---|---|---|
| Automations | Strong. Jini ships a durable routine scheduler, cron/DST schedule math, routine HTTP routes, an admin routine screen and routine contracts. | No automation model, storage, action registry, grant/cap binding, worker slot, tools or page in OM. | L (about 9 units, 3-4 build jobs) |
| Inbox | Partial. Jini ships the mail engine, provider feedback ingress, newsletter confirm/unsubscribe routes and admin mail screens; it ships no conversation inbox or reply engine. | No inbox item model, ingestion store, reply dispatch, provider reply capability, mail feedback mount or page in OM. | L (about 10 units, 4 build jobs) |

Severity scale: **P0** blocks any implementation, **P1** changes architecture or safety and
must be settled in the first job, **P2** changes scope or schedule and must be settled
before the affected unit, **P3** polish or later.
Size scale: **S** one small unit, **M** one ordinary unit, **L** a unit needing its own job
or several dependencies.

Both plans have the same structural root:

> Root: the two capabilities are declared in navigation and the assistant guide, but no
> owning feature slice, public contract, durable store or worker slot exists for either;
> the Jini pieces that do exist were never bound into OM.

---

## 1. Cross-cutting findings

| ID | Sev | Finding | Evidence |
|---|---|---|---|
| X1 | P2 | Both pages are deliberate placeholders today: "Soon" in the sidebar and a `ComingSoonPanel` page. | `packages/contracts/src/api/index.ts:14` (`plannedNavigationTargetSchema`); `apps/studio/src/shared/navigation/index.ts:135-136,185`; `apps/studio/src/pages/planned/ui/PlannedPage.tsx:14-18`; `apps/studio/src/pages/planned/model/sketches.ts:9-10`; `apps/studio/src/app/shell/Shell.tsx:57` |
| X2 | P1 | Neither feature has an owning slice, contract, migration or tool. `features/` has no `inbox` or `automations`, the capability enum has no inbox/automation ids, and the migration manifest ends at v37 with no routine/inbox/mail table. | `packages/contracts/src/capabilities/index.ts:70-71`; `apps/server/src/composition/migrations.ts:5,42-43`; `apps/server/migrations/` (11 server files, none for inbox/automation/mail) |
| X3 | P1 | The one jobs worker registry is full: the job union has exactly 9 handlers and the registry is capped at 9. Any new automation job handler needs a cap change or one generic handler. | `apps/server/src/composition/workers.ts:23-43,258` |
| X4 | P2 | Version skew: Jini HEAD adds `once`/`cron` routines and `missedRun` in 0.7.23, while OM pins daemon 0.7.19. The exact 0.7.19 routine surface is unverified here. | `Jini:packages/daemon/CHANGELOG.md:1-11`; `apps/server/package.json:77` |
| X5 | P1 | OM's import boundary forbids `@jini-ai/daemon` outside `serve.ts`/`workers.ts` (and only the inert `scheduler` subpath there), so a feature or `om-tools` module cannot import Jini's routine engine directly. | `development/scripts/boundaries.mjs:78-80` |
| X6 | P2 | Jini's schedule-picker React components exist in source but are not a public `@jini-ai/ui` export, so OM cannot import them today. | `Jini:packages/ui/src/features/schedule-picker/index.ts:17-21`; `Jini:packages/ui/package.json` has no `schedule-picker` subpath (searched all exports) |
| X7 | P3 | The assistant guide currently says both features do not exist. It must change in the same unit that opens each page, or the assistant will contradict the UI. | `content/agent-plugins/om-playbook/skills/om-playbook/references/inbox.json:4-5`; `.../automations.json:4-5` |
| X8 | P2 | This audit could not check the installed 0.7.19 packages. Every Jini reuse claim below needs one `node_modules/@jini-ai/*` check in the first implementation job. | No `node_modules` in the checkout; `pnpm-lock.yaml` alone cannot show exports |

---

## 2. Plan A: Automations

### A.1 What Jini already ships

Jini's scheduler is not an agent plugin. At Jini HEAD there is no plugin named
`scheduler` in `packages/agent-plugins`, in the plugin catalog, or in OM's
`content/agent-plugins`. The scheduler is the daemon's routines module
(`Jini:packages/daemon/src/index.ts:127-132`) plus its contracts and UI. If the owner's
12-14 note meant a different artifact, it is not in either checked-out repository.

| Jini capability | Evidence | What OM gets |
|---|---|---|
| Schedule contract: hourly, daily, weekdays, weekly, once, cron, each with an IANA timezone | `Jini:packages/core/src/contracts/site/routines.ts:3-10` (public export `Jini:packages/core/package.json:998`) | A vendor-neutral schedule shape OM can store and show without inventing one |
| DST-safe next-run math, cron parser, wall-clock/timezone helpers | `Jini:packages/daemon/src/routines/schedule.ts:143`; `.../cron.ts:29`; `.../timezone.ts:20,83,116,141` | The hard, test-covered part: repeated hours, spring-forward gaps, 23-hour days |
| Durable routine engine: slot claim, leases, pause/edit, missed-run policy, run history | `Jini:packages/daemon/src/routines/scheduler.ts:102` (`RoutineService`); `.../durable-scheduler.ts:14,478`; `.../missed-slots.ts` | A proven scheduler OM would otherwise reimplement |
| Storage port and SQLite schema for routines, runs, leases, grants/limits/spend | `Jini:packages/daemon/src/routines/routine-store.ts:65,254`; `.../sql/migrations/0001_jini_routines_v1.ts:13-35`; `.../0003_jini_routine_jobs.ts:20-52` | A reference schema and a port shape (see finding A5 for the fit problem) |
| Routine HTTP CRUD, run-now, run history, OpenAPI | `Jini:packages/daemon/src/http/routines.ts:283,298,323,351,541,551,564`; `Jini:packages/server/openapi/routines.yaml:1-40` | Route shapes and validation copy for OM's own HTTP/MCP parity |
| Admin routine screen with schedule picker hook, row actions, unavailable states | `Jini:packages/admin/src/screens/routines/Routines.tsx:103`; exported at `Jini:packages/admin/package.json:731-736` | A composable screen OM Studio could mount or mirror |
| Four routine agent-tool metadata entries (list/create/set-enabled/delete) | `Jini:packages/core/src/tool-metadata/routines.ts:7-38` | Approval classes and search copy, but not the tool implementations |
| Schedule-picker React components | `Jini:packages/ui/src/features/schedule-picker/index.ts:17-21` | Reusable in principle; not exported publicly (X6) |
| Newsletter campaign/list/send pipeline and unsubscribe routes | `Jini:packages/user-management/package.json:62-64,95-111`; `Jini:packages/user-management/src/newsletter/README.md` | Email actions and sequence/broadcast semantics if Automations grows beyond one-shot actions |
| Mail delivery, purpose gates, activity and suppression | `Jini:packages/platform/src/mail/index.ts:1-30` | Safe delivery for "email me the report" actions |

What Jini does **not** ship:

- The automation proposal/template/ingestion backend. Jini's own porting proposal says
  these three modules (1,225 lines) were never ported (`Jini:ADS-memory/reports/proposals/PROP-http-route-packs-automation-routines-2026-07-21.md:13,19`).
- Implementations of the four routine agent tools; only metadata exists (tree-wide search of
  `routine_create`/`routine_list` finds only `Jini:packages/core/src/tool-metadata/routines.ts`).
- A public schedule-picker export (X6).
- An OM-style automation: a typed action with policy, caps and a service grant. Jini routines
  are "prompt + target project/conversation + schedule" (`Jini:packages/daemon/src/routines/types.ts:41-65,93-120`).

### A.2 What OM has today

| Existing piece | Evidence | Relevance |
|---|---|---|
| The page is a placeholder | X1 evidence above | No UI to extend |
| Durable jobs outbox with `availableAt`, leases, retry, deferred completion | `features/jobs/src/types.ts:5-21,32-40` | The execution substrate an automation could enqueue into |
| A serial worker pump over that outbox | `apps/server/src/composition/workers.ts:243-300` | Already the one worker loop |
| Host timer port is composed | `apps/server/src/composition/serve.ts:2,63`; `apps/server/src/composition/workers.ts:286` | Scheduling primitives are available at composition only |
| Proto-automations, each hard-coded | Organic post schedules (`apps/server/src/composition/organic-schedules.ts:92-146`, queued with `availableAt` at `:93-95`); alerts every 15 minutes and a weekly report (`apps/server/src/alerts/jobs.ts:12,40,93,103,109,133-134`); email manual review (`apps/server/src/composition/email-drafts.ts:83-95`) | Proves the need, but each is bespoke and owner-defined routines would duplicate them |
| Jini agent plugin binding precedent | Calendar (`apps/server/src/composition/calendar.ts:19-40`; `apps/server/src/composition/index.ts:435`) | Shows how OM consumes a Jini plugin, including its TODO that the pin does not ship it yet (`calendar.ts:19`) |
| Policy, audit, measurement grants | `features/policy/index.ts:2`; `features/measure/index.ts:8,23`; `features/audit/index.ts:1` | Building blocks for a grant, but not a service grant |
| No automation tools | `apps/server/src/om-tools/` (tool inventory has no automation tool); `content/agent-plugins/om-playbook/skills/om-playbook/references/automations.json:4-5` says "not built yet" | Nothing to reuse |

### A.3 OM-specific gaps

| ID | Sev | Finding | Evidence | Resolution |
|---|---|---|---|---|
| A1 | P1 | No automation domain model. Nothing defines trigger, typed action, version, caps or enabled/paused state. Jini's routine is agent-prompt-centric and cannot carry OM's typed actions or approval policy. | `Jini:packages/daemon/src/routines/types.ts:41-65`; `Jini:packages/core/src/contracts/site/routines.ts:38-58`; no OM model exists | A1 unit: OM contract with a typed action union and a `RoutineSchedule` field |
| A2 | P1 | The worker registry is full at 9 handlers, so a `automation.due` handler cannot be added without changing the cap or consolidating handlers. | `apps/server/src/composition/workers.ts:23-43,258` | A4 unit: add the handler and raise/restructure the cap with a test that all handlers still register |
| A3 | P1 | No service-grant or unattended-workflow authority. The engineering contract requires a once-approved exact versioned definition with caps rechecked at every dispatch, but OM only has measurement grants and budget authorization. | `development/COMMON.md:65-68` (contract item 10 ServiceGrant amendment); `features/measure/index.ts:8,23`; `features/policy/src/types.ts:47` | A6 unit: grant record bound to automation revision, cap and action; policy recheck at dispatch |
| A4 | P1 | Jini's routine engine cannot be imported where an automation feature would live, because of OM's own boundary rule. Reuse must be composed in `serve.ts`/`workers.ts`, moved into a shared package by owner decision, or requested upstream. | `development/scripts/boundaries.mjs:78-80` | A0 unit: record the decision; preferred: reuse the public `@jini-ai/core` contract and ask Jini to move the pure schedule math to core |
| A5 | P2 | Jini's routine store is a synchronous port, while OM's SQL is an async unit of work; Jini's run rows also assume project/conversation/agent-run ids. A direct bridge is host wiring, not a drop-in. | `Jini:packages/daemon/src/routines/types.ts:137-152`; `Jini:.../sql/migrations/0001_jini_routines_v1.ts:21-28`; `features/jobs/src/types.ts:32-40` | A2/A3: OM-owned automation and run tables; Jini only for schedule math and contract |
| A6 | P2 | Schedule-picker UI is not public, so the Studio editor must be built or Jini must export it. | X6 evidence | A8 unit plus Jini ask J1 |
| A7 | P2 | The pinned Jini lacks the newest routine features (`once`, `cron`, `missedRun`). | X4 evidence | A0 unit: verify 0.7.19; decide whether to bump |
| A8 | P2 | No automation tools, HTTP routes, CLI parity, run history or audit projection. | `packages/contracts/src/capabilities/index.ts:70-71`; `apps/server/src/inbound/route-parity.ts` (no automation route) | A7 unit |
| A9 | P2 | No Studio page beyond the placeholder, and the guide says "not built". | X1, X7 evidence | A8 unit |
| A10 | P3 | Three bespoke due-time mechanisms already exist (organic posts, alerts, email reviews). A fourth must not become a second queue. | `apps/server/src/composition/workers.ts:335` ("no new scheduler"); A.2 rows | A4: one handler on the existing outbox; no second pump |
| A11 | P3 | No retention or erasure rule for automation definitions, prompts and run history. | `features/privacy` registry exists; no automation participant | A9 unit |

### A.4 Recommended shape

1. **Reuse the Jini contract, not the Jini daemon wiring.** Store schedules as
   `RoutineSchedule` from `@jini-ai/core/contracts/site/routines` (public, and already
   allowed in OM feature code).
2. **Reuse the hard time math through one composition-owned adapter.** The pure
   `nextRunAtForSchedule`/cron parser lives in `@jini-ai/daemon`, which features cannot
   import. Either Jini moves those pure functions to core (ask J2), or a
   `apps/server/src/composition/automations.ts` file implements a narrow
   `AutomationSchedulePort` with the same DST vectors copied from Jini's tests.
3. **Execute on OM's durable outbox.** One `automation.due` job computes the next slot and
   enqueues it in the same transaction, following the alerts pattern
   (`apps/server/src/alerts/jobs.ts:103-109`). This keeps one queue and one worker pump
   (contract item 12, `development/COMMON.md:92-95`).
4. **Typed action registry with caller-owned ports.** Each action (notify owner, send a
   report email, run a saved prompt, publish a scheduled post) binds an existing OM service
   and declares its policy and cap. No vendor name enters core.
5. **Grant before unattended effect.** The automation revision is the exact definition; the
    grant stores its digest and caps; every dispatch rechecks revision, cap and policy.

### A.5 Fix plan in small independent units

Each unit is independently shippable and has a failing test first, per the owner rule.

| Unit | Outcome | Depends | Size | First failing test |
|---|---|---|---|---|
| A0 | Pin check plus a one-page decision: which Jini routine exports exist at 0.7.19, whether to bump, and where the schedule adapter lives under the boundary rule. No code. | none | S | A dependency-probe test that imports each chosen Jini subpath and fails loudly if any is missing |
| A1 | Public automation contract: id, name, `RoutineSchedule`, typed action union, enabled/paused, revision, caps. Strict Zod, no vendor fields. | A0 | S | Schema round-trip; unknown action rejected; revision required |
| A2 | `features/automations` slice with memory and SQL repos for definitions and runs, one shared port suite, one migration pair. | A1 | M | Both adapters pass the same suite; cross-workspace read denied |
| A3 | `AutomationSchedulePort` adapter: next run from a schedule, DST and cron vectors mirrored from Jini's tests. Pure, injected clock. | A1, A0 | M | Spring-forward gap, fall-back repeat, 23-hour day, cron |
| A4 | One `automation.due` job handler on the existing outbox; transactional next-slot enqueue; lease and restart tests. Raise or restructure the 9-handler cap. | A2, A3 | M | One due run only; restart does not duplicate; stale lease cannot run |
| A5 | Action registry and two actions: notify owner, send report email through the existing alert mail path. Each is a caller-owned port. | A4 | M | Policy denial stops the action; unknown action fails closed |
| A6 | Grant and caps: once-approved exact revision, per-run and per-window caps, recheck at dispatch, audit entry. | A5 | M | Changed revision refuses; cap exhausted refuses; audit records both |
| A7 | Tools and parity: `om_automations_list/get/create/update/pause/resume/run_now/delete` and run history, plus route-parity and CLI entries. | A2, A6 | M | Owner scope enforced; catalog parity; pause stops a due run |
| A8 | Studio page replacing the placeholder: list, editor with schedule fields, pause/resume, run history; i18n; guide update. | A7 | M | E2E empty state, create, pause, and the guide no longer says "not built" |
| A9 | Retention and privacy: register an erasure participant, bounded run-history retention, purge test. | A2 | S | Erasure removes definitions and runs, keeps audit receipt |
| A10 | End-to-end and AI-task acceptance: "email me last week's numbers every Monday" creates one automation, runs once, refuses when paused. | A8, A6 | S | The AI task ends with a saved automation, not a claim that it ran |

Total: **L**. Suggested split: job 1 = A0-A4 (engine and storage), job 2 = A5-A7
(actions, grants, tools), job 3 = A8-A10 (UI, privacy, acceptance).

### A.6 Risks and owner decisions

Risks: a second scheduling loop if Jini's `RoutineService` timers are embedded; a grant model
that quietly becomes a blanket approval; and worker-cap changes that weaken the one-outbox
invariant. Mitigations are in A4/A6 and the boundary note A4.

Owner decisions needed (A.6):

1. Is v1 **schedule-only**, or also event triggers (form submitted, lead created, campaign
   changed)? The page copy only promises saved routines.
2. Which actions are in v1? Recommended: notify owner and send report email only. Post
   publishing and campaign changes already have their own exact-card paths.
3. Bump `@jini-ai/daemon` to 0.7.23 for `once`/`cron`/`missedRun`, or stay on 0.7.19?
4. May the boundary exception widen for one dedicated `automations.ts` composition file, or
   should the pure math wait for a Jini core export?

---

## 3. Plan B: Inbox

### B.1 What Jini already ships

| Jini capability | Evidence | What OM gets |
|---|---|---|
| Mail engine: provider registry, resolution, purpose gates, rate limits, delivery policy, sender identity, activity, suppression, templates | `Jini:packages/platform/src/mail/index.ts:1-30`; `Jini:packages/platform/CHANGELOG.md` mail entries | Outbound reply delivery and suppression plumbing |
| Inbound provider feedback (`POST /hooks/mail/:providerId`) for bounces and complaints, with signature checks, replay dedupe and suppression writes | `Jini:packages/platform/src/mail/feedback.ts:2-50`; `.../feedback-route.ts:1-40`; `Jini:packages/user-management/src/public-http/routes/mail/feedback.ts:4,36` | The one real inbound mail path; OM does not mount it today |
| Newsletter confirm/unsubscribe public routes and send pipeline | `Jini:packages/user-management/package.json:62-64,95-111`; `Jini:packages/user-management/src/newsletter/README.md` | Unsubscribe handling and broadcast/sequence mechanics for email |
| Admin mail screens: activity, segments, provider, sender, templates | `Jini:packages/admin/package.json:293-320,657-669`; `Jini:packages/admin/src/screens/email/README.md` | Reusable email settings/activity UI |
| In-app notifications inbox and preferences | `Jini:packages/rn-app-modules/package.json:16-18`; `Jini:packages/rn-app-modules/src/notifications/core/inbox.ts:2-14`; `Jini:packages/ui/src/features/notifications/index.ts:1-5` | A native-mobile inbox model, not a web inbox |
| Peer mailbox for local agent sessions | `Jini:packages/mcp/src/server/mailbox.ts:19,257,414` | Agent-to-agent mail, not a customer inbox |
| Site comments provider registry | `Jini:packages/capability-providers/package.json:16`; `Jini:packages/capability-providers/README.md` | Website comment threads, a different concern from social replies |

What Jini does **not** ship: a unified customer/social inbox, an `inbox.list`/`inbox.reply`
capability, a web notifications inbox, or a reply adapter for social/GBP channels. The
notifications module is React Native (`Jini:packages/rn-app-modules/package.json:16-18`),
and the only inbound mail handler stores provider feedback, not customer replies
(`Jini:packages/platform/src/mail/feedback.ts:2`).

### B.2 What OM has today

| Existing piece | Evidence | Relevance |
|---|---|---|
| The page is a placeholder | X1 evidence | No UI |
| The guide says there is no unified inbox | `content/agent-plugins/om-playbook/skills/om-playbook/references/inbox.json:4-5` | Current honest product state |
| Signed messaging callbacks store only STOP suppression; delivery and reply observations are discarded | `apps/server/src/inbound/messaging-webhooks.ts:15-16,54,60,80`; mounted at `apps/server/src/inbound/public.ts:250` | The closest inbound channel, deliberately non-retaining |
| Email drafts and a scheduled manual review, explicitly "not an inbox" | `apps/server/src/composition/email-drafts.ts:83-95,102` | Mail compose exists; no read side |
| Lead inbox (a lead list with stages and tags) | `features/leads/index.ts:1`; `features/leads/src/ports.ts:4-6`; `features/leads/migrations/0001_leads.sql:14` | A different "inbox": people, not messages |
| Google Business Profile plugin read-only, no reviews | `content/agent-plugins/google-business-profile/README.md:72` | No review ingestion or reply |
| Browser is the current path for social actions | `features/browser/index.ts:1-2`; browser playbook | A reply can be attempted, but account verification and exact approval are manual |
| Consent, suppression and policy evidence | `features/policy/index.ts:2`; `features/policy/src/validation.ts` | The authority a reply must consult |
| Forms and web events capture contacts | `features/forms/index.ts:1`; `features/web-events/index.ts:1-2` | Identity sources an inbox item could link to |
| Prior approved inbox plan was never shipped | `development/queue-1210/LOG.md:11`; `development/queue-1210/briefs/ins-j4-inbox.md:24-28,125-134,170-171` | Design input only; its contracts (`inbox.list.v1`, `inbox.reply.v1`) do not exist |

### B.3 OM-specific gaps

| ID | Sev | Finding | Evidence | Resolution |
|---|---|---|---|---|
| B1 | P1 | No inbox item model or contract. There is no list/reply capability, item identity, dedupe key or thread key. | `packages/contracts/src/capabilities/index.ts:70-71`; `development/queue-1210/LOG.md:11`; prior shape at `development/queue-1210/briefs/ins-j4-inbox.md:24-28` | B1 unit: OM-local item DTO and store; declare a plugin capability only when a provider implements it |
| B2 | P1 | Inbound replies are deliberately thrown away. Nothing persists a customer message, so there is nothing to display or answer. | `apps/server/src/inbound/messaging-webhooks.ts:15-16,54` | B3 unit: persist observations as scoped inbox items keyed by provider event id, keeping STOP suppression unchanged |
| B3 | P1 | Mail feedback is not mounted and OM has no mail ledger/suppression tables. Bounces and complaints from a mail provider never reach OM, so mail replies would be deliverability-unsafe. | `apps/server/src/inbound/route-parity.ts:89` (only the agent-plugin callback is exempt); `apps/server/src/composition/migrations.ts:5,42-43`; Jini route at `Jini:packages/user-management/src/public-http/routes/mail/feedback.ts:4,36` | B2 unit: mount the Jini feedback route and bind its inbox/suppression repos (Jini-first reuse) |
| B4 | P1 | No reply dispatch path. The capability catalog has no reply capability, GBP is read-only, social plugins are ad-only, and a browser reply has no server-verified account binding. | `content/agent-plugins/google-business-profile/README.md:72`; `packages/contracts/src/capabilities/index.ts:70-71`; `features/browser/index.ts:1-2` | B5 unit: one reply intent, exact card, account re-read, policy recheck, outbox idempotency |
| B5 | P2 | No message-to-subject identity or threading. Contacts exist, but nothing links an inbox author to a contact across channels. | `features/contacts/index.ts:1`; no inbox table | B1/B3: optional subject link through the contacts service, never a new CRM |
| B6 | P2 | No consent or suppression check at reply dispatch. Policy exists, but no reply action consumes it. | `features/policy/index.ts:2`; `development/COMMON.md:65-68` | B5: recheck sendability and suppression immediately before egress |
| B7 | P2 | No retention or erasure rule for message content, which is more sensitive than a lead row. | `features/privacy/index.ts:1-2`; no inbox participant | B8 unit: retention window and erasure participant |
| B8 | P2 | No UI: the page is planned, the prior plan's read/unread state and cache were cut, and there are no tabs. | X1 evidence; `development/queue-1210/briefs/ins-j4-inbox.md:170-171` | B7 unit: Comments/Messages tabs, list, detail, reply composer |
| B9 | P2 | Jini's notifications inbox is React Native only, so Studio cannot reuse it. New-item signalling must use OM's alert feed or a web list. | `Jini:packages/rn-app-modules/package.json:16-18`; `apps/server/src/alerts/` | B9 unit: reuse `server_alert_notice`; do not port the RN module |
| B10 | P3 | Reusable admin mail activity/suppression screens are not surfaced anywhere in OM. | `Jini:packages/admin/package.json:293-320,657-669` | Optional settings unit after B2 |

### B.4 Recommended shape

1. **OM owns the item and reply model** because Jini has no inbox engine. The prior plan's
   shape is the starting point, but its contracts must be re-reviewed, not copied blindly.
2. **Jini owns mail delivery and provider feedback.** Mount
   `POST /hooks/mail/:providerId` with Jini's `createMailFeedbackRoute` and bind its
   inbox/suppression repositories. This is the clearest Jini-first win in either plan and
   also closes a current deliverability hole.
3. **Ingest before replying.** Inbound observations from the existing messaging callback
   and provider plugins become items; replies are the last unit, not the first.
4. **Every reply is an exact effect.** Card with verified account, item excerpt, exact text
   and public/private, re-read at approval and dispatch, policy and suppression rechecked,
   one outbox job with an idempotency key.
5. **Browser is an explicit fallback**, not a silent path: verify the account first, or hand
   off to the owner.

### B.5 Fix plan in small independent units

| Unit | Outcome | Depends | Size | First failing test |
|---|---|---|---|---|
| B0 | Re-review and freeze the inbox DTO: item kinds, identity, visibility, permalink, replied state, scope binding. Decide which capability ids to declare, and only when a provider exists. | none | S | Schema rejects another connection's item id; round-trip |
| B1 | `features/inbox` slice: memory and SQL item/reply-intent stores, one shared port suite, migrations. | B0 | M | Both adapters pass; cross-workspace denied; dedupe by provider event id |
| B2 | Mount Jini mail feedback and bind suppression storage; bounce/complaint tests with a signed fixture | B1 | S | Bad signature 401; replay dedupes; hard bounce suppresses all mail lanes |
| B3 | Persist messaging callback reply/delivery observations as inbox items; keep STOP handling byte-identical | B1 | M | A reply is stored once; a STOP still suppresses and creates no reply item |
| B4 | Provider inbox adapter(s): Google Business Profile reviews first (list and reply), fixture HTTP tests | B1, B5 | M | A review maps to one item; an account mismatch refuses |
| B5 | Reply dispatch: `inbox.reply.v1`, exact card, account re-read, policy/suppression check, outbox job | B1 | M | Approve calls once; decline zero; suppression refuses after approval |
| B6 | Policy binding for replies: sendability, suppression, consent purpose, audit | B5 | S | Withdrawn consent refuses; audit records both outcomes |
| B7 | Studio `/inbox` page: Comments/Messages tabs, filters, item detail, reply composer with card; i18n; guide update | B1, B5 | M | E2E empty state, list, reply card, decline; guide no longer says "no unified inbox" |
| B8 | Retention and erasure: register participant, bounded retention, purge test | B1 | S | Erasure deletes content, keeps a suppression receipt |
| B9 | New-item signal through the existing alert notice feed | B3 | S | One notice per item, no duplicate on retry |
| B10 | End-to-end and AI-task acceptance: "reply to my latest Google review" ends with a card, nothing posted before approval | B4, B5, B7 | S | The AI task never claims a reply before approval |

Total: **L**. Suggested split: job 1 = B0-B3 (contract, store, mail feedback, inbound
persistence), job 2 = B4-B6 (provider, reply dispatch, policy), job 3 = B7-B8 (UI, privacy),
job 4 = B9-B10 (signal, acceptance).

### B.6 Risks and owner decisions

Risks: storing customer text without retention/erasure (B7), a reply capability that bypasses
suppression (B6), and treating a browser click as a verified reply (B4/B5). The plan puts the
mail feedback fix early because it is both a reuse win and a current safety gap.

Owner decisions needed (B.6):

1. Which channels are v1? Recommended: Google Business Profile reviews plus email
   feedback/suppression. Social comments stay browser instructions until a provider exists.
2. Is Inbox allowed to store message text, or only metadata plus on-demand re-read? This
   decides B1 and B8.
3. Should the Jini mail feedback route ship even if no inbox work follows? Recommended:
   yes, as its own small safety fix.
4. Is a reply always an exact card, or may an owner-approved "always allow" exist for
   replies? The engineering contract's send/consent rules suggest exact only.

---

## 4. Jini asks (combined, in priority order)

| Ask | Why | Evidence |
|---|---|---|
| J1: Export the schedule-picker React components from `@jini-ai/ui` | Both plans need the same picker; it exists but is internal | `Jini:packages/ui/src/features/schedule-picker/index.ts:17-21`; no public subpath |
| J2: Move the pure routine schedule/cron/timezone math to `@jini-ai/core` | OM features cannot import `@jini-ai/daemon`, but the math is pure and already tested | `Jini:packages/daemon/src/routines/schedule.ts:143`; `cron.ts:29`; `timezone.ts:20`; `development/scripts/boundaries.mjs:78-80` |
| J3: Ship or explicitly host-own the four routine agent tools | Only metadata is published today | `Jini:packages/core/src/tool-metadata/routines.ts:7-38`; no implementations found |
| J4: A web (non-RN) notifications inbox, or confirm OM must use its alert feed | Jini's inbox is native-only | `Jini:packages/rn-app-modules/package.json:16-18` |
| J5: Inbound mail reply parsing (not just bounce/complaint) if email replies are in scope | Jini's feedback ingest handles delivery feedback only | `Jini:packages/platform/src/mail/feedback.ts:2` |
| J6: GBP review list/reply in the Jini GBP agent plugin, or an OM-owned capability | The plugin is read-only today | `content/agent-plugins/google-business-profile/README.md:72` |

J2 is the one ask that unblocks both plans. J1 only saves UI work. J3-J6 can be worked around.

## 5. Open owner decisions (summary)

| # | Decision | Plans affected |
|---|---|---|
| 1 | Schedule-only v1 or event triggers too? | Automations |
| 2 | v1 action allowlist | Automations |
| 3 | Bump Jini daemon to 0.7.23 or not | Automations |
| 4 | Widen the boundary exception or wait for Jini core math | Automations |
| 5 | v1 inbox channels | Inbox |
| 6 | Store message text or metadata only | Inbox |
| 7 | Ship the mail feedback mount independently | Inbox |
| 8 | Exact-card-only replies | Inbox |

## 6. What I could not verify

- The installed 0.7.19 exports of `@jini-ai/daemon`, `@jini-ai/ui`, `@jini-ai/admin` and
  `@jini-ai/platform`: this checkout has no `node_modules`. Every Jini reuse claim is against
  Jini HEAD (`e1c3bc8`, 0.7.23) and must be rechecked at the pin.
- Whether the routines module existed in 0.7.19 with the same exports. The 0.7.23 changelog
  is the only version evidence found.
- No test, build, typecheck or lint was run, per the owner's rule for this intake.
- The exact artifact the owner called "scheduler plugin" on 12-14. No plugin with that name
  exists in the OM or Jini checkouts; this audit treats the Jini routines module as the
  intended capability.
- Live provider behavior for GBP reviews and social replies; no credentials or vendor
  access exists in this environment.
