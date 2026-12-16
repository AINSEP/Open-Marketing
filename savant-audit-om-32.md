# OM-32 audit: HubSpot as the first CRM

- Item: 32, owner decision 12-11, kind feature, size L, "touches UI: Integrations entry only".
- Checkout: branch `savant/om-32-c1215` at `3410b783c` (CI checkout; the item's base is main).
- Mode: audit/plan only. No source file was edited; no test, build, typecheck or lint was run (owner rule for tonight).
- Verdict: **Build it in OM, but the HubSpot plugin is the small part.** `@jini-ai/agent-plugins` 0.7.19 ships no HubSpot or CRM plugin to import. Tovu could not be checked in this CI checkout, so that prerequisite stays open (U0). The real work is a generic CRM sync feature plus two missing feeds in contacts/leads, an audience-sharing policy action, and an owner decision about write authority for unattended sync.

---

## 1. Method and limits

Read: `AGENTS.md`, `CLAUDE.md`, `development/COMMON.md`, `development/JOBS.md`, the authoritative architecture report, `features/{contacts,leads,credentials,plugins,safety,policy,privacy,jobs}`, `packages/contracts`, `apps/server` composition/inbound/om-tools, `apps/studio` add-on pages, and the plugin packages under `content/agent-plugins`.

Limits of this checkout:

- No `node_modules` is installed, so the installed `@jini-ai/agent-plugins` export map could not be read directly.
- `/Users/la/Programming/Tovu` does not exist here; the Tovu repository is not part of this checkout.
- The Jini 0.7.19 plugin catalog was still readable from the partial Jini clone in `.savant-task-tool` (HEAD `e1c3bc8f90a315a83667a0164ef5204967da3003`, file `packages/plugin-catalog/catalog.json`), which is authoritative enough for the Jini half of the reuse check.
- No vendor call, live migration, spend or destructive effect was attempted.

## 2. Reuse check (owner rule: never fork)

### 2.1 Jini

`@jini-ai/agent-plugins` is pinned at 0.7.19 (`apps/server/package.json:22`, `features/plugins/package.json:25`, `pnpm-lock.yaml:1494`). The 0.7.19 catalog lists 46 agent plugins; none has the path/name `hubspot`, `crm`, or any CRM synonym. Closest entries:

| Catalog entry | What it is | Why it is not the item |
|---|---|---|
| `composio` | Generic hosted MCP connector; its description names HubSpot among "1000+ apps" | Browser sign-in to Composio, no OM credential store, no typed capabilities, no Audience contact sync or lead-status push |
| `commerce`, `shopify`, `stripe` | Commerce/storefront skills and MCP | Commerce, not CRM; no contact/lead sync contract |
| `google-forms`, `formspree` | Form capture | No CRM object model or two-way sync |

There is no HubSpot/CRM plugin to import as-is from Jini 0.7.19.

### 2.2 Tovu

Not available in this checkout (no `/Users/la/Programming/Tovu`, no Tovu git remote). Per the owner rule, this check is **blocking before any code**: if Tovu has a HubSpot/CRM plugin, import it as-is with a `package-source.json` and stop this build plan. See U0.

### 2.3 Open Marketing

`content/agent-plugins/` has no HubSpot or CRM package (the vendor list is ads/messaging/model/browser/SEO/calendar/workspace). There is no `features/crm`. The only CRM-adjacent records are Contacts (identity) and Leads (lead inbox), both internal.

### 2.4 Conclusion

Proceed with an OM-authored plugin unless U0 finds a Tovu implementation. The owner rule "never fork" is satisfied: nothing matching exists to reuse.

## 3. Existing pieces the HubSpot work can reuse (positive findings)

| Piece | Evidence | Reuse |
|---|---|---|
| Plugin layout, bundling and install | `apps/server/src/composition/addons.ts:948-978` reads `content/agent-plugins/<id>`; `package.json:23` (`om:build-plugins`); `development/scripts/build-agent-plugins.mjs:5-15` | A new `content/agent-plugins/hubspot-crm` is bundled automatically |
| Jini-imported plugin pattern | `content/agent-plugins/calendar/package-source.json:1` (`registryPackage`) resolved at `apps/server/src/composition/addons.ts:889-891`, `:960` | Only relevant if U0 finds a Jini/Tovu package |
| Private-app token connect | `packages/contracts/src/addons/index.ts:180-198` (`api-key` = exactly one secret field named `token`); `apps/server/src/integration-connection-card.ts:49-52`; `apps/server/src/integrations.ts:136-147`; `apps/server/src/cli/addons.ts:17`, `:152` | The existing credential store, HTTP route, CLI (`om integrations connect --token-stdin`) and Studio card already support this |
| Integrations entry | `apps/studio/src/pages/addons/ui/IntegrationsPage.tsx:93-124`; `apps/server/src/composition/addons.ts:493-500` | A manifest with `credentialCards` appears with no new page |
| Manifest/capability shape | `content/agent-plugins/resend-email/plugin.json:9-25`; `packages/contracts/src/capabilities/index.ts:96-124`, `:152-176` | Declarations, bindings, fingerprints and `createCapabilities` are established |
| Typed backend capability | `content/agent-plugins/meta-ads/io.github.ainsep.openmarketing/src/audiences.ts:23-52`; `apps/server/src/composition/agent-plugin-backends.ts:444-470`, `:804-824` | Server-side typed calls with injected fetch/credentials |
| Job outbox | `features/jobs/index.ts`; `apps/server/src/composition/agent-plugin-backends.ts:1699-1720` | Durable, idempotent batch execution and reconciliation |
| Exact approval cards | `features/safety/src/types.ts:30-42`; `features/safety/src/confirmation.ts:42`, `:57`; `apps/server/src/om-tools/approval.ts:29-38` | Cards, retained grants, destructive never reuses |
| Fake-service test style | `content/agent-plugins/resend-email/io.github.ainsep.openmarketing/tests/dispatch.test.ts:5` and `fixtures.ts:17`; `content/agent-plugins/meta-ads/io.github.ainsep.openmarketing/tests/audiences.test.ts:42-48` | Injected fetch/dispatch doubles, no live vendor |
| Consent gate primitives | `features/policy/src/gates.ts:84-96` (`shareability` already handles audience intent); `features/measure/src/adapters/capabilities.ts:82-100` | The audience gate exists; only the dispatch action kind is missing |

## 4. Findings

Severity: **Blocker** = cannot start; **High** = acceptance cannot be met without it; **Medium** = design/ownership risk; **Low** = detail.

### F1 [Blocker] Tovu reuse check is unverifiable here

- Evidence: the CI checkout has no Tovu repository; `AGENTS.md:4` only references the local Tovu path. The Jini half is verified: 46 agent plugins in the 0.7.19 catalog, none CRM.
- Impact: the owner's "never fork" rule cannot be cleared.
- Fix: U0 before any code. If Tovu has one, import it as-is and discard the rest of this plan.

### F2 [High] The shared capability catalog has no CRM or contact-sync capability

- Evidence: `packages/contracts/src/capabilities/index.ts:70-71` is a closed capability-ID enum; the catalog at `:96-124` has no contact read/upsert/delete and no lead-status push. The only audience write is `audience.member.add.v1` at `:121-123` (`{ audienceId, emailSha256 }`).
- Impact: the HubSpot plugin has nothing typed to implement or bind for two-way contact sync. Arbitrary MCP tools would bypass the typed capability/evidence path the server uses for worker calls.
- Fix: U3, with the schemas kept vendor-neutral.

### F3 [High] Contacts has no enumeration or change feed, so OM-to-CRM sync cannot see contacts

- Evidence: `features/contacts/src/types.ts:36-41` exposes only `upsert`, `resolve`, `merge`, `identifiersFor`; `features/contacts/src/ports.ts:6-15` has digest lookup and per-subject reads only; `features/contacts/migrations/0001_contacts.sql:2-12` stores `created_at` but no `updated_at` or change log; `features/contacts/index.ts:1-7` exports nothing else.
- Impact: there is no way to list contacts to push, detect edits/merges/erasures, or checkpoint a cursor. Only contacts already known by subject ID can be pushed.
- Fix: U4 (NEEDS contacts owner/integrator).

### F4 [High] Leads has no workspace-wide stage-event feed, so lead-status push cannot be incremental

- Evidence: `features/leads/src/ports.ts:8-20` (repo) and `:25` (service); `features/leads/src/schemas.ts:28-36` (`list` filters have no updated-since, `history` requires one `leadId`); `features/leads/migrations/0001_leads.sql:16-22` stores stage events with a JSON payload and no indexed event time.
- Impact: polling `list` by `createdAt` misses stage changes; `history` needs every lead enumerated first. A status push would be a full scan or stale.
- Fix: U5, or the reduced scope in U5b if the owner accepts a full-scan MVP.

### F5 [High] The only public plugin webhook consumer accepts messaging STOP/observation events, not CRM events

- Evidence: `apps/server/src/inbound/messaging-webhooks.ts:12-16` defines only `stop` and delivery/reply observations; `:57-72` rejects anything else with 400; `:78-92` is the fixed `/hooks/agent-plugins/:pluginId/:connectionId/:accountId` route. The generic `ingestWebhook` exists (`apps/server/src/composition/agent-plugin-backends.ts:781-798`) but only returns raw events.
- Impact: HubSpot contact/property webhooks cannot enter OM today. Inbound sync must poll (reads), or a new generic consumer must be added.
- Fix: U5/U9 poll first; a CRM webhook consumer is an optional later unit.

### F6 [High] No audience-sharing policy action, so a CRM push has no canonical consent gate

- Evidence: `features/policy/src/dispatch.ts:21-25` accepts only `conversion_sharing` and `messaging`; `dispatchDecision` at `:56-70` has no audience branch. `features/policy/src/gates.ts:84-96` already implements `shareability` for audience intent, and `features/policy/src/types.ts:35-40` already models `ShareDestination` with `intent: "audience" | "measurement"`.
- Impact: pushing contacts to HubSpot cannot be authorized through the same evidence path that conversions use.
- Fix: U6: add `audience_sharing` to the action union and route it to `shareability(..., intent: "audience")`.

### F7 [High] No production ContactSuppressionPort adapter; the composed server denies all sharing

- Evidence: `apps/server/src/composition/identity.ts:76` hard-codes `suppression.assess() => { allowed: false }`; `features/contacts/src/ports.ts:17-20` is the port; the only real shareability adapter is measure-specific (`features/measure/src/adapters/capabilities.ts:82-100`).
- Impact: `ContactService.identifiersFor` can never return identifiers in the running server, even with consent. A CRM push would fail closed forever.
- Fix: U6: a server adapter that loads policy/lineage and calls `dispatchDecision` with the new audience action.

### F8 [High] Unattended sync authority is unresolved; the ServiceGrant runtime does not exist

- Evidence: `development/COMMON.md:67` describes ServiceGrant for audience syncs; `development/needs/integration.md:23` and `:139` say the runtime is deferred. `features/safety/src/types.ts:30-42` exposes no grant method; only exact cards and dispatch permits.
- Impact: "approval card only for bulk writes and deletes" cannot hold for a background sync. Today only owner-present, bounded batches are authorizable; single writes can reuse a retained grant (`apps/server/src/om-tools/approval.ts:29-38`), destructive and spend cards never do.
- Fix: U1 owner decision. Option B (interactive bounded sync) needs no grant; Option C (continuous sync) needs the deferred runtime.

### F9 [High] External-copy erasure is not modeled; a HubSpot push creates a copy OM's privacy flow cannot remove

- Evidence: `features/privacy/src/types.ts:6` already has an `externalRemoval` phase; `apps/server/src/composition/privacy.ts:40` states "No external removal is claimed beyond this fixed local sandbox's data inventory"; `:65-70` registers seven local participants and no CRM.
- Impact: erasure would purge OM data while the HubSpot copy survives, or the request would stay blocked forever. Both need an owner decision.
- Fix: U11 (NEEDS privacy integrator and owner).

### F10 [Medium] "Audience contacts" has no UI; `/audience` is only a planned sketch

- Evidence: `packages/contracts/src/api/index.ts:14` (planned targets), `apps/studio/src/pages/planned/model/sketches.ts:8` (`'/audience': 'list'`), `apps/studio/src/shared/navigation/index.ts:134`.
- Impact: sync status, conflicts and history have no surface. "Integrations entry only" is acceptable only if the integration row reports status; otherwise owners cannot see what synced.
- Fix: U15: put a minimal status/conflict count on the existing Integrations row; building the Audience page is out of scope.

### F11 [Medium] Account-kind projection has no CRM concept

- Evidence: `packages/contracts/src/addons/index.ts:13` allows only `ad` and `social`; `apps/server/src/composition/addons.ts:493-500` infers them from `campaign.`/`organic.` capability prefixes.
- Impact: a CRM plugin is visible only under the "all" tab (`apps/studio/src/pages/addons/model/packages.hooks.ts:144`), and a CRM capability gets no account kind. A connection-only design avoids account binding but not the grouping.
- Fix: U9: prefer connection-only capabilities with a portal ID read; add a CRM kind only if the owner wants one (contracts change).

### F12 [Medium] Plugin packages are outside the pnpm workspace, so dependencies must come from the root install

- Evidence: `pnpm-workspace.yaml:1-4` lists only `apps/*`, `packages/*`, `features/*`; `pnpm-lock.yaml` has no `content/agent-plugins` entries; `ADS-memory/reports/handoffs/2026-10-15-om-final-dump-from-3a.md:121` confirms plugins are not workspace members; CI still runs each plugin test when it has a `package.json` (`.github/workflows/tests.yml:146-160`).
- Impact: the HubSpot plugin may use only dependencies already present at the root (contracts, zod, vitest, typescript, esbuild) or the integrator must add root dependencies. A new `features/crm` also needs `apps/server/package.json` and lockfile changes.
- Fix: U12 + the integrator NEEDS lines in §6.

### F13 [Medium] "No vendor names in core" is review-only, not mechanically enforced

- Evidence: `development/scripts/boundaries.mjs:77` bans only a few vendor SDK specifiers outside plugins; there is no name scan.
- Impact: HubSpot strings can leak into features/apps without a failing check.
- Fix: U14: a focused test that scans core source for the vendor name, plus review.

### F14 [Low] A static private-app token card can hold only one secret field named `token`

- Evidence: `packages/contracts/src/addons/index.ts:189-197`.
- Impact: portal ID or other settings must be discovered by a read, or the card must use `app-credentials`/`plugin-secret`. This is a design constraint, not a blocker.
- Fix: U12: use `api-key` plus an account-info read, or `app-credentials` if the owner wants to paste the portal ID.

## 5. Design options

### Option A: agent-tool-only HubSpot plugin (reuse Composio or write MCP tools)

Connect works, and HubSpot-to-OM import is possible. It **fails the rest**: the agent has no tool that returns raw contact email/phone (`apps/server/src/om-tools/contacts.ts:15-24` exposes resolve/upsert/merge only; `features/contacts/src/types.ts:36-41` keeps identifiers behind a destination/purpose-bound service call), and there is no lead change feed. OM-to-HubSpot and reliable lead-status push are impossible agent-side. Rejected as incomplete.

### Option B: bounded, owner-initiated CRM sync (recommended first slice)

```text
HubSpot API <-> hubspot-crm plugin capabilities
                        |
                 features/crm sync engine ---- repo: links, cursor, conflicts, tombstones
                        |
             caller-owned ports (server adapters)
                        |
        contacts / leads / policy / safety / jobs / privacy
```

- Typed vendor-neutral capabilities in `packages/contracts` (list, upsert, batch upsert, delete, lead-status push, account discover).
- `features/crm` owns the link table, checkpoints, conflict rules and batch planning; it imports no other feature (see `development/scripts/boundaries.mjs:64`), only contracts, so the server adapts contacts/leads/policy/safety/jobs.
- Pull (HubSpot to OM) is a local write, no card. Push (OM to HubSpot) is one exact card per bounded batch; deletes always get a fresh card; matching single writes can reuse a retained grant.
- No ServiceGrant dependency. Limitation: no continuous/unattended sync.
- Meets "sync contacts both ways" and "push lead status" for owner-started runs, and "card only for bulk writes and deletes".

### Option C: continuous two-way sync under a ServiceGrant

The full acceptance, but blocked on the deferred runtime (`development/needs/integration.md:23`). Do it after B and only with an owner-approved exact versioned definition, caps and dispatch-time rechecks.

## 6. Fix plan in small independent units

Each unit is independently reviewable. Every fix commit must start from a reproducing test, carry a 5 Whys and a `Root:` line (owner rule). Shared-root files are integrator-owned; feature directories belong to their JOBS.md owners.

### Phase 0: verification and decisions

**U0 Reuse verification (blocking, no code).**
Run on a machine with the Tovu checkout and installed Jini package:
`rg -n -i "hubspot|crm" /Users/la/Programming/Tovu` and inspect `node_modules/@jini-ai/agent-plugins` exports for a CRM subpath.
If found: add `content/agent-plugins/hubspot-crm/package-source.json` like `content/agent-plugins/calendar/package-source.json:1` and stop. If not: proceed.
Done when: the Tovu result is recorded in this file (or the handoff).

**U1 Owner decision pack (blocking).** Exact questions:
1. Authority: interactive batches (Option B) now, or wait for ServiceGrant (Option C)?
2. Conflict policy: which side wins for email/phone, CRM properties and lead status? Is a conflict queue owner-reviewable?
3. Lead-status mapping: which HubSpot property (`hs_lead_status`, `lifecyclestage`, other) receives which OM stage (`new|qualified|won|disqualified|spam`)?
4. Delete propagation: OM erasure/merge to HubSpot delete or do-not-process?
5. Destination/purpose IDs and consent copy for audience sharing.
6. Should the plugin be enabled by default (Integrations entry)?
Files: `development/needs/integration.md` (append NEEDS), owner decision record.

**U2 Architecture and ownership record.** Add CRM to the target architecture's feature list (`ADS-memory/reports/2026-10-01-om-target-architecture-v2.md:469-983`), plugin sections (`:1303`), UI map (`:1115`) and privacy inventory. Assign the contacts/leads/policy/contracts changes to their owning jobs. Integrator-owned.

### Phase 1: shared contracts

**U3 CRM capability family** in `packages/contracts/src/capabilities/index.ts` (exported at `packages/contracts/src/index.ts:61`):
- `crm.account.discover.v1` (read, connection-only): portal/account identity and timezone.
- `crm.contacts.list.v1` (read): `{ cursor?, limit<=100, since? }` -> bounded contacts with external ID, normalized email/phone, mapped properties, archived flag, `nextCursor`.
- `crm.contact.upsert.v1` (write): one contact.
- `crm.contacts.sync-batch.v1` (write): bounded array (<=100) with per-item results, for the one bulk card.
- `crm.contact.delete.v1` (destructive): one external ID.
- `crm.lead-status.push.v1` (write): external ID, mapped status, occurred-at, reason.
Tests: schema boundary tests (caps, strict objects, digest formats, no vendor fields); effect floors; reserved/unknown IDs fail. Dep: U1.

### Phase 2: feeds and policy in existing features

**U4 Contacts change feed** (`features/contacts/**`, NEEDS contacts owner): `ContactService.listChanged({ after, limit })` plus an append-only `contact_change` ledger (upsert/merge/purge) and migration `0002`. Memory and SQL share one suite; merge lineage resolves to the canonical subject; erased subjects surface as tombstones. Dep: U2.

**U5 Leads stage feed** (`features/leads/**`, NEEDS leads owner): `LeadsService.listStageEvents({ after, limit })` over an indexed event time, migration `0004` adding the column/index; events remain ID-only evidence. Alternative **U5b** (owner may accept): full-scan `list` + per-lead `history`; no schema change, worse cost and no deletes.

**U6 Audience-sharing policy action** (`features/policy/**` + server adapter, NEEDS policy integrator): add `audience_sharing` to `features/policy/src/dispatch.ts:21-25`, branch to `shareability(..., intent: "audience")` in `dispatchDecision` (`:56-70`), and replace the deny-only `ContactSuppressionPort` at `apps/server/src/composition/identity.ts:76` with a policy-backed adapter (load snapshot + complete lineage, same pattern as `features/measure/src/adapters/capabilities.ts:82-100`). Tests: consent granted/withdrawn, holdout, suppression, erasure pending/erased, foreign scope.

### Phase 3: new CRM feature

**U7 `features/crm` skeleton and pure rules.** Public `index.ts`, `src/types.ts`, `src/ports.ts`, `src/rules.ts` (diff, conflict classification, cursor and batch caps), no other-feature imports. Tests: pure rule cases including merge lineage, archived vendor rows, duplicate email, replay.

**U8 CRM repository, memory + SQL, one shared suite.** Migration `0001_crm.sql`: `crm_sync_definition`, `crm_contact_link` (subjectId <-> externalId, external revision, local revision, state), `crm_checkpoint`, `crm_conflict`, `crm_run_receipt`, append-only by trigger. Port suite runs against both adapters. Tests: scope isolation, CAS on revision, idempotent replay, tombstone, restart.

**U9 Sync planner/executor.** Plan pull and push batches from the feeds and links; cap batches; never re-push an unchanged row; backoff and unknown-outcome reconciliation; one run at a time per connection. Uses injected ports only. Tests with memory doubles.

**U10 Approval/dispatch integration.** Build one `EffectRequest` for a push batch (exact arguments = bounded batch), prepare the card through safety, execute each item under `withDispatch`; mark bulk apply `exactApproval`, keep deletes destructive, allow retained grants only for matching single writes. Tests: card only for bulk/delete, retained grant for single, changed batch invalidates, halt/race, unknown outcome not retried.

**U11 Privacy participant.** `CrmPrivacyPort` plus registration in `apps/server/src/composition/privacy.ts:65-70`; `externalRemoval` calls the plugin delete (or records the owner's chosen block) before local purge; retained suppression survives. Tests: removal success, unavailable token blocks, no double purge.

### Phase 4: HubSpot plugin (vendor code only here)

**U12 Plugin package `content/agent-plugins/hubspot-crm`.** `plugin.json` (namespace extension, `enabled`, `admitted`, `credentialCards` with `saveKind: "api-key"` and `baseUrl: https://api.hubapi.com`, probe URL, `tokenPattern` if verified; capability declarations), empty `mcp.json`, `io.github.ainsep.openmarketing/capabilities.json`, `assets/icon.svg`, `skills/hubspot-crm/SKILL.md`, `LICENSE`, `NOTICE`, `PROVENANCE.md`, `package.json` (only root-available deps, `test`/`typecheck`/`build` scripts), `tsconfig.json`. No vendor name outside this directory.

**U13 HubSpot client and codecs.** Injected fetch, bounded responses (<=1 MiB), cursor pagination, property allowlist, normalized email/phone, archived handling, typed error mapping (401/403 -> forbidden, 429 with Retry-After -> retryable unavailable, 5xx -> unavailable, malformed -> protocol_mismatch), never echo token or PII.

**U14 Capability handlers + fake-service suite.** In-memory HubSpot fake (contacts CRUD, pagination, duplicate email, archived, property validation, 401/403/429/5xx, oversized/malformed body, batch partial failure, delete, lead-status update). Shared suite for the fake and the real fetch path; manifest/fingerprint tests in the `meta-ads` style (`content/agent-plugins/meta-ads/io.github.ainsep.openmarketing/tests/manifests.test.ts:19-30`); a core scan test for the vendor name (F13). No live call.

### Phase 5: server composition and surfaces

**U15 Composition, tools and Integrations status.** Bind `features/crm` in `apps/server/src/composition/index.ts`; add `om_crm_*` tools (reads plus exact-approval apply tools); register the worker/handler; HTTP and CLI status routes; a minimal sync status/conflict count in the existing Integrations row (no new page). Keep `accountKinds` unchanged unless the owner asks for a CRM kind (F11). Dep: U3-U14.

**U16 Server integration tests with the fake plugin.** Real SQLite + memory contacts/leads + fake HubSpot capability: pull import, push plan -> card -> dispatch, single-write grant reuse, bulk card, delete card, consent denial, erasure participant, restart/reconcile, no raw identifier in audit/logs. No vendor effect.

**U17 Verification and handoff.** Run package-scoped tests/typecheck/build for `@open-marketing/crm`, `contacts`, `leads`, `policy`, the HubSpot plugin and the touched server tests; then `corepack pnpm om:check` in cloud CI. Record CHANGED FILES, TESTS, CONTRACTS, MIGRATIONS, RISKS, NEEDS, HANDOFF. Nothing runs tonight.

## 7. NEEDS lines (for the integrator / queue)

```text
NEEDS contracts: add CRM capability IDs (account discover, contacts list, contact upsert, contacts sync-batch, contact delete, lead-status push) in packages/contracts/src/capabilities/index.ts and export them from packages/contracts/src/index.ts.
NEEDS contacts: bounded ContactService.listChanged plus an append-only contact_change ledger and migration 0002.
NEEDS leads: workspace-wide LeadsService.listStageEvents with an indexed event time and migration 0004 (or owner accepts full-scan U5b).
NEEDS policy: audience_sharing action in features/policy/src/dispatch.ts and a server ContactSuppressionPort adapter backed by dispatchDecision/shareability.
NEEDS privacy: register the CRM sync erasure participant; owner decides whether pending external removal blocks the request.
NEEDS safety: ServiceGrant runtime only if the owner chooses continuous sync; otherwise exact batch cards with retained grants.
NEEDS integrator: apps/server dependency @open-marketing/crm, pnpm-lock.yaml, apps/server composition/workers/inbound registration, and any root dependency the HubSpot plugin needs.
NEEDS owner: decide authority model, conflict policy, lead-status mapping, delete propagation, destination/purpose IDs, and default enablement.
```

## 8. Test plan (written now, run in cloud CI)

- Plugin fake-service suite: pagination, properties, duplicate email, archived, 401/403/429/5xx, malformed/oversized bodies, batch partial failure, delete, lead status, redaction, idempotent upsert.
- Manifest suite: portable schema, namespace extension, credential card parse, capability fingerprints match handler sources, vendor name absent from core.
- `features/crm` shared suite: diff/conflict/cursor/replay/tombstone/merge-lineage/batch caps on memory and SQL.
- Server integration: plan -> exact card -> dispatch, pull import, single grant reuse, bulk card, delete card, consent denial, halt, restart reconciliation, privacy removal.
- Policy: audience_sharing allow/deny for consent, holdout, suppression, erasure lineage.
- Contacts/leads: their existing suites extended with the new feed cases.
- No live HubSpot, no spend, no destructive vendor effect.

## 9. Verification commands (cloud CI)

```text
corepack pnpm --dir content/agent-plugins/hubspot-crm test
corepack pnpm --dir content/agent-plugins/hubspot-crm typecheck
corepack pnpm --filter @open-marketing/crm test
corepack pnpm --filter @open-marketing/contacts test
corepack pnpm --filter @open-marketing/leads test
corepack pnpm --filter @open-marketing/policy test
corepack pnpm --filter @open-marketing/server test -- crm
corepack pnpm om:check
```

## 10. Risks and open questions

- HubSpot API drift: private-app scopes, rate limits, associations, contact merges changing IDs. Keep all of it in the plugin skill with primary-source evidence and typed errors.
- PII exposure: identifiers may cross the plugin boundary only under a destination/purpose check; audit records stay ID/digest-only.
- Erasure: an external copy that cannot be removed must block, not silently complete.
- Conflict loops: two-way sync can ping-pong without a field-ownership policy (U1).
- Card fatigue: a bulk card per batch plus delete cards is the agreed shape; continuous sync would change it.
- U0 outcome: if Tovu has a HubSpot plugin, this plan is replaced by an as-is import.
- ServiceGrant: if the owner requires unattended sync now, the item is blocked on the deferred runtime, not on the HubSpot plugin.
