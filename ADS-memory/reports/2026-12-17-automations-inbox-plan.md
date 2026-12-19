# Automations and Inbox plan (2026-12-17)

Scope: planning only, no code. Evidence: installed `@jini-ai/*` in `node_modules/.pnpm` (daemon 0.7.23, core 0.7.23, admin 0.7.23, agent-plugins 0.7.21, mcp 0.7.22, platform 0.7.12, integrations 0.7.20), CHANGELOGs/READMEs/`.d.ts`, plus OM source on `om/cloud-1217` (06d8898).

Limits of this review:
- Jini's own design note (`shared-scheduler-design-2026-12-14.md`) is not in this sandbox. The "phase 1 / phases 2-3" split below is read from the header of daemon migration `0003_jini_routine_jobs` and the 0.7.22/0.7.23 changelogs.
- No `CAPABILITIES.md` ships in any installed `@jini-ai/*` package, so exports and `.d.ts` are the source of truth.
- Jini's routine HTTP routes are not in any package OM installs. `@jini-ai/admin/screens/routines/routines-api` is only the client of them.

## 1. Headline

1. Automations: adopt Jini's scheduler as is. It already covers the hard part (DST-safe `once`/`cron`/presets, durable lease, missed-run policy, run history). OM supplies the run handler, the HTTP routes, the approval rule for unattended runs, and the Studio page. About 12-16 working days to a usable v1.
2. Inbox: Jini ships no inbound product. It has outbound mail seams, CMS comments (site comments, not social), and a local agent-to-agent mailbox. OM builds the inbox store and the inbound adapters. About 25-35 days, mostly in vendor plugins. Do it after Automations.
3. Do not merge `features/jobs` with Jini routines. `jobs` is the durable external-write outbox (already has `availableAt` due-time). Routines recur and start an agent turn. A routine may enqueue jobs. A job never creates a routine.

## 2. Automations

### 2.1 What Jini ships (exact names)

`@jini-ai/daemon` (0.7.23), exports `.`, `./scheduler`, `./routines/sql`, `./routines/sqlite`:
- `RoutineService` (`new RoutineService({ persistence, store })`). Pass `store`, or `once` routines stay enabled with no next run and log `ROUTINES_ONCE_WITHOUT_STORE`.
- `DurableScheduler`: holder lease with heartbeat and fenced renew-on-wake, so two daemons never fire the same slot (`insertRun` returns false for the loser). Options `graceMs`, `maxArmMs`, `leaseTtlMs`. Suspend detection (`sleptSinceLastLook`).
- Ports: `RoutinePersistence` (synchronous by design, host keeps a warm cache), `RoutineDurablePersistence`, `RoutineStore` (async CRUD plus run history, `expectedRevision` on update/delete), `RoutineRunHandler`, `RoutineAgentPauseGate.agentWorkAllowed`, `SchedulerPort` and `createTimeoutScheduler`.
- Reference store: `createInMemoryRoutineStore`. SQLite store: `./routines/sqlite` (`routine-store.sqlite`), migrations `0001..0003`.
- Types: `Routine` (`schedule`, `target: create_each_run | reuse`, `skillId`, `agentId`, `model`, `context {skillIds, pluginIds, mcpServerIds, connectorIds}`, `missedRun`, `tenant`, `creatorId`, `createdByKind: 'agent' | 'person'`, `revision`), `RoutineRun` (`status` includes `skipped`, `approvalState: none | waiting | approved | declined | expired`, `approvalRef`, `catchUp`, `slotAt`, `missedCount`, `lastSlotAt`).
- Schedules (core `./contracts/site/routines`): `hourly`, `daily`, `weekdays`, `weekly`, `once {at, timezone}` and `cron {expression, timezone}` (types in core 0.7.22, daemon behaviour in 0.7.23). Gap and fall-back rules: a wall time in a spring-forward gap fires at the transition instant; a repeated hour fires once.
- `missedRun`: `catch-up-one` (default) or `skip` (one `skipped` record with `missedCount`; a missed `once` is turned off).

`@jini-ai/core`: `./contracts/site/routines` (`RoutineSchedule`, `RoutineRow`, `RoutineRunSummary`), `./tool-metadata/routines`.

`@jini-ai/admin`: `./screens/routines/*` (`RoutinesMount`, `Routines`, `RoutineForm`, `Routines.hooks` -> `RoutinesController`, `routines-api`, `project-routine-row`). The screen is dark until a host release flag is on (`releaseEnabled` prop). Every hook is a required prop. It labels once/cron and shows "Skipped".

Phase 1 (shipped, 0.7.22-0.7.23): schedule kinds, `missedRun`, `tenant`, `missedCount`, `lastSlotAt`.
Phases 2-3 (NOT built): migration 0003 adds `job_json`, `limits_json`, `delivery_json`, `grants_json`, `spend_json`, `anchor_json` and tables `jini_routine_run_entries` and `jini_routine_spends`, but its header says they "stay empty until the later phases use them". Per the column names, those phases are job definition, run limits, result delivery, tool grants, and a per-period spend cap. Do not build on those columns or tables yet. Ask Jini for dates (section 2.5).

### 2.2 What OM has today

- `/automations` is a planned page: nav entry, sketch skeleton (`apps/studio/src/pages/planned`, `PlannedPage`, `ComingSoonPanel`), `plannedNavigationTargetSchema = /connect | /inbox | /automations`. The play-book reference `om-playbook/.../references/automations.json` says "not built yet. Do not claim an automation was enabled".
- No `RoutineService`, no routines tables, no routines HTTP routes in `apps/server` or `apps/agent` (rg found none). `apps/agent` uses `@jini-ai/daemon` only for `createAgentExecutor`, `createRunLifecycle`, `createInMemoryEventLog`.
- Due-time scheduling already exists: `features/jobs` (`enqueue({ availableAt })`, serial worker, fenced dispatch, authorization rechecked at dispatch), `apps/server/src/composition/organic-schedules.ts` (scheduled organic posts on top of jobs), `alerts/jobs.ts`, `saved-reports.ts`. These stay.
- Approval model: exact, human-answered approval cards; agents never answer them (todos 2026-11-05).
- ADS-memory todos list "routines and proposal cards" under Next. The owner's nav text: "Saved routines, like a report of last week's numbers sent to you every Monday."

### 2.3 Design

- New slice `features/automations` (feature slice, ports/DI, `(req, opt)` args, complexity <11). Public `@open-marketing/automations`: `createAutomationService({ store, clock, ids, authorization, runStarter, observer }, opt)`. It wraps Jini's `RoutineStore` in OM's scoped `Outcome` types. It never imports vendor names.
- Server composition (`apps/server/src/composition/automations.ts`, integrator-owned): build the Jini SQLite store and `RoutineService` and `DurableScheduler`. Start them only from the worker lifecycle (`workers.ts`), never at import. `tenant` = owner+workspace pair set by the host, never from a request. `holderId` = process id, so desktop and a future cloud leader never double-fire (matches the desktop/cloud sync todo: scheduled side effects run on one side only).
- `RoutineRunHandler` (OM adapter): starts a normal chat run through the existing agent port into a fresh conversation (`target: create_each_run`) and returns `completion`. Unattended runs use the same tool policy as chat. Any tool that needs an exact approval card stops with `approvalState: waiting` and a notification (alerts channel). It is not auto-approved and never answered by the agent. Expiry marks the run `skipped` or `failed` (decide in section 2.6).
- `RoutineAgentPauseGate` backed by OM's halt/kill switch (`features/safety` halt targets) so a global halt stops scheduled agent work.
- HTTP routes in `apps/server/src/inbound/` matching the admin client: list/create/PATCH (with `expectedRevision`)/DELETE (`?revision=`), run-now, history. Local-owner guard as for other owner routes.
- Studio: replace `PlannedPage` for `/automations` with `RoutinesMount` from `@jini-ai/admin/screens/routines/RoutinesMount`, `releaseEnabled` from OM's own flag, hooks bound in a `pages/automations` slice. Reuse the Jini form and schedule picker. OM adds only copy (i18n dictionaries) and a "needs your approval" badge on waiting runs.
- Chat: a tool `routines_create/list/update` (om-tools) so the agent can propose a routine. Creation by the agent sets `createdByKind: 'agent'` and always goes through one approval card showing schedule, prompt and what it may do. Jini's `createdByKind` gives the provenance for free.
- Defaults: `missedRun: 'skip'` for any routine whose prompt/context includes spend or publishing tools; `catch-up-one` for reports. Desktop sleep is the common case, so show skipped runs in the UI.
- Tests first (per bug rules and the feature rule): fake clock plus `createInMemoryRoutineStore` contract suite in `features/automations/tests`; a `development/e2e` scenario using fake-services (no vendor spend): create "weekly report" routine via chat, advance the fake clock, see the run, see it wait on an approval card, see a skipped run after a simulated sleep.

### 2.4 Gaps and sizes

| Gap | Size | Days |
|---|---|---|
| `features/automations` slice, scoped Outcome wrapper, memory + Jini-SQLite store, shared contract suite | M | 3 |
| Server composition: store, `RoutineService`, `DurableScheduler`, worker lifecycle, tenant, holder id, migration registration (no live migrations; integrator) | M | 2-3 |
| `RoutineRunHandler` to the agent port, completion mapping, approval-wait states, expiry | L | 4-5 |
| Halt/pause gate, notifications for waiting/failed runs | S | 1-2 |
| HTTP routes plus API schemas in contracts (integrator for shared contracts) | M | 2 |
| Studio `/automations` via `RoutinesMount`, i18n (4 locales), nav flag, remove planned sketch | M | 2-3 |
| Chat tools plus playbook reference update plus approval card text | S-M | 2 |
| e2e scenarios with fake clock | M | 2 |
Total about 12-16 days of one engineer. Collisions to route to the integrator: contracts/API schemas, lockfile/manifests, composition index, migrations.

### 2.5 Risks and asks to Jini
- Phases 2-3 (job/limits/delivery/grants/spend) are tables only. Until built OM enforces its own limits (run cap, no spend tools unattended). Ask Jini: publication date, whether `delivery` covers email/Slack targets (OM would use its outbound mail seam instead), and whether the spend ledger can take OM's money type.
- `RoutinePersistence` is synchronous; OM's SQL is async. Needs a warm cache bridge ("host-level integration wiring", per the daemon types). This is the largest technical risk; budget a spike (1 day) first.
- Admin `RoutinesMount` stays dark behind `releaseEnabled`; check it renders without the Jini server routes (OM supplies them).
- Jini routine HTTP route pack is not installed. If Jini publishes one later, prefer it over OM's.

### 2.6 Owner decisions needed
- Unattended run that reaches an approval card: wait N hours then expire, or skip at once?
- Whether agents may create routines without a card (recommend: no).
- Desktop-only first, or also the hosted edition (leader election via `holderId`)?

## 3. Inbox

### 3.1 What Jini ships
Searched all installed packages for inbound, inbox, IMAP, receive, webhook, reply.
- Outbound mail only: core `./contracts/mail` (`email-sender`, `ports`, `provider`, `smtp-payload`), `./contracts/site/platform-mail`, `./contracts/site/cms-mail`, `./tool-metadata/mail-status`. `@jini-ai/platform`: `toPluginHttpClient`, `fromPositionalMailer`, `toPositionalMailer`, `createProviderMailer`. `@jini-ai/agent-plugins`: `createMailContributions`, `createMailCatalog`, `createMailConfiguration`, `createMailSelection`, `createHostMailer`, `lifecycle/mail`, `lifecycle/host-tools`. `@jini-ai/admin` email screens (`EmailActivityTab`, `EmailSenderTab`, `MailStatusBanner`) are the outbound sender/status/activity UI.
- `@jini-ai/admin/comments` (+ `comments/adapters`): CMS site comments moderation. Not social comments or DMs.
- `@jini-ai/mcp` `createMailboxInbox` and `check_inbox`: local agent-to-agent peer mailbox. Not an owner inbox.
- `@jini-ai/integrations` 0.7.x: "callback inbox/path, loopback receiver" ports for OAuth callbacks only.
So there is no Jini inbound email, comment or DM package. "Inbox against Jini mail/inbound packages" can reuse outbound reply sending and the comments moderation UI patterns, nothing else.

### 3.2 What OM has today
- `/inbox` is a planned page ("Comments, messages and replies in one place.").
- `features/leads` is the lead inbox: lifecycle, stages, tags, `inboxPageSchema`, SQL repo; Studio `pages/leads`. Covers form and imported leads, not conversations.
- Webhook ingress `apps/server/src/inbound/messaging-webhooks.ts` (`POST /hooks/agent-plugins/:pluginId/:connectionId/:accountId`, signed, via `ingestWebhook`). It already parses `delivery` and `reply` observations but stores suppression (STOP) only. Replies are dropped on purpose today.
- Outbound: `resend-email` and `email-lifecycle` plugins, `alerts/email.ts`, `email-drafts.ts`. Policy (`features/policy`) gates consent and sendability; `features/contacts` identity.

### 3.3 Design
- Slice `features/inbox`: `InboxItem { id, channel, accountId, threadId, externalId (scoped by account), contactRef?, kind: comment | dm | email | review, direction, body (redacted), receivedAt, state: unread | read | replied | hidden }`, thread projection, append-only item log plus mutable state table. Ports: `InboxRepoPort`, `InboundPort` (plugin-supplied), `ReplyPort`. Memory + SQL share one suite.
- Inbound lands via plugins, not core. Each vendor plugin (under `content/agent-plugins`) normalises its webhook/poll into one neutral `InboundMessage` contract. Core has no vendor branches. Start with webhook-capable channels already in the plugin set; polling adapters (IMAP-style) are a second step.
- Replies: draft by the agent, one approval card per send, sent through the existing plugin send tool, checked by policy (consent, suppression, quiet hours). Never auto-reply. A routine (section 2) may summarise the inbox weekly.
- Privacy: bodies and handles are PII. Retention via `features/privacy`; redact in logs; link to `features/contacts`/`leads` when identity matches within one workspace (never across).
- Studio `pages/inbox` slice: list, thread, filters, unread count in nav, reply composer using the existing approval card. Leads inbox stays separate and links in.

### 3.4 Gaps and sizes
| Gap | Size | Days |
|---|---|---|
| `features/inbox` slice, contracts, memory+SQL repo, suite, migration (integrator) | M | 4-5 |
| Neutral `InboundMessage` contract in agent-plugin contract (shared; integrator) plus ingest wiring in `messaging-webhooks.ts` (store replies, not only STOP) | M | 3-4 |
| First email channel (inbound via provider webhook in the email plugin) | L | 5-7 |
| First social channel comments/DM (per vendor: API approval, app review, webhooks) | L | 6-10 each |
| Reply flow: draft, approval card, send, policy gate, receipts | M | 4 |
| Studio inbox page, i18n, unread badge, thread view | L | 5-6 |
| Identity link to contacts/leads, privacy/retention, redaction tests | M | 3 |
| e2e with fake-services (fake inbound webhook, fake reply sink) | M | 3 |
Total about 25-35 days for email plus one social channel; each further channel 6-10.

### 3.5 Risks
- Vendor API gating dominates the schedule (Meta app review, X paid tier, LinkedIn Community Management approval are already in the todos).
- Storing inbound messages is a new PII surface; needs the privacy slice and an owner retention decision.
- No Jini inbound package exists, so do not wait on one. If Jini adds one, swap the `InboundPort` adapter. Worth one line in the Jini asks list.

### 3.6 Order
Automations first (it needs no vendor approval and unlocks reports). Inbox email channel second. Social channels after their API approvals.
