# OM-13 audit: Audience page out of "Soon"

- **Item:** open-marketing-77 #13, kind feature, size L, touches UI. Route: Studio → Audience.
- **Acceptance:** Audience lists contacts and leads together with search, a detail panel, edit, add/remove tag and delete (delete behind the approval card). Leads page links there. Add the list/search/delete service methods and AI tools that are missing. Tests.
- **Audited checkout:** `savant/om-13-c1215` at `3410b783c` (2026-12-16). Audit only: no source file was changed.
- **Base note:** the project lead says `om/demo-fixes-1215` (`24e7edf2e`) holds 15 fixes not on main. This checkout does not contain that commit (`git merge-base --is-ancestor 24e7edf2e HEAD` fails). The only differences it makes in this item's area are `apps/studio/src/pages/leads/ui/LeadsPage.tsx`, `leads-i18n.ts`, `apps/server/src/om-tools/lead-entry.ts` and `packages/contracts/src/api/index.ts` (verified with `git diff HEAD origin/om/demo-fixes-1215`). Line numbers below are from this checkout; implementation should start from the branch the lead directs.

## Verdict

**NEEDS owner decisions before implementation.** The page itself is buildable with the existing navigation, tool-dispatcher and approval primitives, and the leads backend already covers list/get/history/stage/tags. But three acceptance words do not map to existing capability:

- **search** exists only as exact filters for leads and exact identifier lookup for contacts; there is no text search, and contact identifiers cannot be read back by the UI at all.
- **edit** cannot target an existing contact: `upsert` matches by identifier, never by `subjectId`, so adding an email to the selected contact can silently create a second contact.
- **delete** has no completing path: the only canonical deletion is the privacy erasure workflow, and its `advance` step is never called by the running server, so a request blocks processing forever without purging anything.

Two smaller mismatches: contacts have no tags (tags are lead-only), and the Leads page lives under Activity, so "Leads page links there" needs a link-topology decision.

## What already works (and should be reused)

- Contacts owns normalization, HMAC digests, merge lineage, tombstones and no-revival (`features/contacts/src/service.ts`, `features/contacts/src/rules.ts:58-74`; purge tests `features/contacts/tests/service.test.ts:147-155`).
- Leads owns a bounded, paginated inbox with tag, stage, source, campaign, lead-id and time filters, plus an immutable stage ledger and a tag ledger (`features/leads/src/schemas.ts:28-35`, `features/leads/src/sql.ts:59-72`, `features/leads/migrations/0001_leads.sql:23-26`, `features/leads/migrations/0003_lead_tags.sql`).
- Destructive tools always get an exact owner card and never reuse a retained grant (`apps/server/src/om-tools/dispatch.ts:263-267`, `apps/server/src/om-tools/approval.ts:25-38`).
- The shared operation runner already surfaces server cards in the shell dialog for any page (`apps/studio/src/shared/api/tool-operation.ts:28-52,101-134`, `apps/studio/src/app/shell/Shell.tsx:64-67`).
- `/calendar` is a working example of a non-legacy Studio route: a literal in the contracts union rather than a planned page (`packages/contracts/src/api/index.ts:17`, `apps/studio/src/app/shell/Shell.tsx:58`, `apps/studio/tests/calendar-page.test.ts:62-77`).

## Acceptance map

| Acceptance | Exists today | Missing |
| --- | --- | --- |
| Audience page out of "Soon" | `/audience` is a planned placeholder (`packages/contracts/src/api/index.ts:14`, `apps/studio/src/pages/planned/ui/PlannedPage.tsx:11-21`) | Real route, page, shell render, tests |
| Lists contacts | Repo `get`/`findByDigest` only (`features/contacts/src/ports.ts:6-15`) | Repo `list`, service `get`/`list`, tool |
| Lists leads | `om_leads_list` (`apps/server/src/om-tools/contacts.ts:74-75`) | Subject filter, UI, erased-row policy |
| Search | Lead exact filters (`features/leads/src/schemas.ts:28-32`), contact `resolve` (`features/contacts/src/service.ts:110-118`) | Lead text search, contact exact-identifier search UI, unified search semantics |
| Detail panel | `om_leads_get`/`om_leads_history` (`apps/server/src/om-tools/contacts.ts:76-79`); contacts return `Subject` only | Contact `get`, linked-leads read, Studio panel |
| Edit | Lead stage change; contact upsert/merge | Attach identifier by subject, manual-profile edit, contact timezone edit |
| Add/remove tag | Lead tools only (`apps/server/src/om-tools/lead-tags.ts:12-27`) | Studio controls; contact tags (or an explicit lead-only rule) |
| Delete behind approval card | `om_privacy_request_erasure` is destructive (`apps/server/src/om-tools/contacts.ts:55-56`) but never advances | Advance worker/route, per-record semantics, UI wiring through `toolOperations` |
| Leads page links there | Leads is an Activity tab (`apps/studio/src/app/shell/Shell.tsx:55`, `apps/studio/src/pages/sections/ui/SectionPages.tsx:22-28`) | Link and canonical-home decision |
| Service methods + AI tools | See above | contacts list/get/search/attach/delete; leads search/delete; tools + examples |
| Tests | Feature suites exist for contacts and leads | Audience page tests, new port-suite cases, tool tests, e2e coverage |

## Findings

### A. Routing and page shell

#### A1 · MEDIUM · `/audience` is a planned placeholder encoded in five places
**Evidence:** `packages/contracts/src/api/index.ts:14` (planned enum includes `/audience`), `:17` (union; `/calendar` is a literal), `apps/studio/src/shared/navigation/index.ts:134` (ROUTES entry), `:163` (AUDIENCE group), `:185` (SOON_TARGETS spreads the planned options), `apps/studio/src/pages/planned/model/sketches.ts:8` (`'/audience': 'list'`), `apps/studio/src/app/shell/Shell.hooks.ts:93,215-219` (planned target and Soon label), `apps/studio/src/app/shell/Shell.tsx:57` (renders `PlannedPage`), `apps/studio/tests/planned-pages.test.ts:14-20,22-25,27-33,35-51`.
**Root:** route membership is defined by the planned enum rather than a page registry, so shipping the page requires coordinated edits in contracts, navigation, sketches, shell and tests.
**Impact:** any partial edit leaves the page either "Soon" or unreachable; the planned test asserts the exact enum options (`planned-pages.test.ts:23`).
**Fix:** remove `/audience` from `plannedNavigationTargetSchema`, add `z.literal("/audience")` to `studioNavigationTargetSchema` (mirror `/calendar`), delete the sketch key (the total `Record` makes this a compile error until done), render `AudiencePage` explicitly in Shell, and update the planned test. `screen-context.ts:44-45` then starts reporting the page automatically.

#### A2 · LOW · "Audience" copy lives in the planned dictionary
**Evidence:** `apps/studio/src/pages/planned/planned-i18n.ts:4-...` contains "Audience", "Soon", the description and "This page is not open yet."; the navigation label is source text at `apps/studio/src/shared/navigation/index.ts:134`.
**Root:** one dictionary covers all planned pages.
**Impact:** none today; the keys stay valid because other planned pages and navigation still use them (`development/scripts/i18n-check.mjs:94-109` only rejects keys absent from source).
**Fix:** leave the shared keys; add Audience-only strings to the new `audience-i18n.ts` and register it in `apps/studio/src/app/shell/i18n/studio-dictionaries.ts:27-32`.

### B. Contacts backend

#### B1 · HIGH · ContactService has no get, list, search or delete
**Evidence:** `features/contacts/src/types.ts:36-41` (frozen API: upsert, resolve, merge, identifiersFor), `features/contacts/src/service.ts:27-37` (same four), `features/contacts/src/ports.ts:6-15` (repo: findByDigest, get, upsert, merge, identifiersFor, purgeIdentifiers). No `list` exists in either adapter (`features/contacts/src/sql.ts:24-61`, `features/contacts/src/memory.ts:15-47`).
**Root:** the contacts slice was built for identity resolution and conversion sharing, not for owner-facing browsing; reads were only ever needed by digest.
**Impact:** the Audience cannot show contacts, and the delete service method the acceptance asks for does not exist.
**Fix:** add repo `list` (canonical roots only) plus service `get`/`list`; decide search and delete shapes via owner decisions D1/D3.

#### B2 · HIGH · Adding an identifier to an existing contact is impossible by subject ID
**Evidence:** `features/contacts/src/service.ts:80-99`; matching is by identifier (`matches`, `:85`), and when nothing matches the service creates a new subject with a fresh ID (`:92`). `upsert` takes only identifiers and timezone (`features/contacts/src/types.ts:37`).
**Root:** the identity API is keyed by identifiers, so the caller must already know one of the subject's identifiers to update it; the UI only knows the subject ID.
**Impact:** an "edit contact" action that adds an email to the selected contact either fails or creates a duplicate person. This is a data-integrity risk, not just a UX gap.
**Fix:** add an explicit `attach`/`update` method taking `subjectId` plus new identifiers (and optional timezone), validating that the subject is a canonical root, then reusing `prepareIdentifiers` and `repo.upsert` with the loaded subject. Collisions with another subject must stay typed conflicts.

#### B3 · HIGH · The UI cannot display a contact's email or phone
**Evidence:** the sharing projection returns destination hashes for stable kinds, not values (`features/contacts/src/rules.ts:97-113`, `:130-133`); the local suppression port always denies, so even `identifiersFor` returns `forbidden` in the product (`apps/server/src/composition/identity.ts:46-47,74-76`); the contact tools return only `Subject` (`apps/server/src/om-tools/contacts.ts:19-24,30-34`).
**Root:** contacts deliberately treats raw identifiers as write-only PII; the only read projection is the outbound sharing path, which is denied locally.
**Impact:** a detail panel can show subject ID, created time, timezone, merged lineage and linked lead names, but never "alice@example.com". Any plan that assumes showing or editing an address must add a new bounded owner read first.
**Fix:** owner decision D2. Either the panel is metadata-only (cheapest, no privacy change), or add a purpose-built owner read (for example masked values with an explicit reveal) that does not reuse the destination sharing path and is covered by privacy review and tests.

#### B4 · MEDIUM · No index supports a workspace-scoped contact list
**Evidence:** `features/contacts/migrations/0001_contacts.sql:2-15` (creation_order is the global PK, unique on owner/workspace/subject), indexes at `:15,30-35` are pointer/digest/subject only.
**Root:** contact reads were always by digest or subject ID.
**Impact:** `WHERE owner_id=? AND workspace_id=? AND erased=0 ORDER BY creation_order` scans the global PK order until enough rows match; correctness is fine, latency grows with other workspaces.
**Fix:** add a contacts migration (next integrator-assigned version; the manifest currently ends at v37 in this checkout, `apps/server/src/composition/migrations.ts:1-40`) with `(owner_id, workspace_id, merged_into, erased, creation_order)` or a partial index for live roots. Update `features/contacts/tests/sql-fixture.ts` and the manifest in the same unit. This unit is separable from correctness.

#### B5 · MEDIUM · `get` hides erased state and returns merged members as roots
**Evidence:** `features/contacts/src/sql.ts:26-34` returns `loaded.value?.subject` and drops the `erased` flag computed in `hydrate` (`:127-133`); `features/contacts/src/memory.ts:18-22,50-62` has the same shape. `Subject` has no erased field (`features/contacts/src/types.ts:20-28`).
**Root:** erased state is an internal repository concern; only `identifiersFor` and writes check it.
**Impact:** a list built naively from `contact_subject` would include erased people and merged duplicates. The UI would show deleted contacts as live.
**Fix:** the list query filters `merged_into IS NULL AND erased=0` (or returns an explicit erased flag if the owner wants a "recently deleted" view). Add shared-suite cases for both.

#### B6 · LOW · Direct purge is a partial erasure
**Evidence:** `purgeIdentifiers` clears values/clicks/timezone, keeps stable digests and marks erased (`features/contacts/src/sql.ts:212-226`, `features/contacts/src/memory.ts:150-168`); it does not touch policy, leads, forms, web-events or measure. The canonical flow is the privacy participant inventory (`apps/server/src/composition/privacy.ts:49-70`).
**Root:** each feature owns its data; only the privacy orchestrator can erase across owners.
**Impact:** a "delete" button that only calls contacts purge would silently leave the person's leads, touches and policy evidence intact.
**Fix:** route deletion through privacy (D3), or make a per-record delete explicitly scoped and labelled as such.

### C. Leads backend

#### C1 · HIGH · No per-lead delete; purge is subject-wide and erasure-only
**Evidence:** `features/leads/src/ports.ts:20` (`purgeSubject`), `features/leads/src/service.ts:41`, `features/leads/src/sql.ts:45-48`, `features/leads/src/memory.ts:110-119`; its only product caller is the privacy participant (`apps/server/src/composition/privacy.ts:69`).
**Root:** lead deletion was treated as personal-data erasure, which is subject-scoped, not row-scoped.
**Impact:** the Audience cannot offer "delete this lead" with the current API. It can only offer "delete this person and all their data".
**Fix:** owner decision D3. Either the UI's delete = privacy erasure (recommended), or add `LeadsService.erase({ context, leadId })` backed by a repo method that marks one lead erased, detaches the subject and clears the manual profile while keeping the immutable event ledger.

#### C2 · MEDIUM · No text search and no subject filter in the lead list
**Evidence:** `features/leads/src/schemas.ts:28-32` (stage, page, tag, leadId, source, campaign, createdAt only); `features/leads/src/lead-filters.ts:11-18`; SQL at `features/leads/src/sql.ts:59-72`; `source` matches only `manual_profile.source` (`lead-filters.ts:16`, `sql.ts:65`).
**Root:** the inbox was designed for exact operator filters, not free text.
**Impact:** Audience search cannot find a lead by name, and a contact detail panel cannot list "leads for this contact" even though `lead_subject` is indexed (`features/leads/migrations/0001_leads.sql:15`).
**Fix:** extend `listSchema.query` with `query?: string` (bounded, trimmed) and `subjectId?: opaqueId`; filter `manual_profile.name/source` for text and `subject_id` for the panel in both adapters (`lead-filters.ts`, `sql.ts`, `memory.ts`), with shared-suite cases. Keep exact filters unchanged.

#### C3 · MEDIUM · The lead list includes erased leads
**Evidence:** `features/leads/src/lead-filters.ts:11-18` has no erased check (only the campaign filter excludes erased at `:8`); the Studio deliberately renders erased rows as disabled (`apps/studio/tests/leads.test.tsx:54-65`).
**Root:** erased rows were kept visible for operator reconciliation of the privacy flow.
**Impact:** after any delete, the "deleted" lead still appears in the Audience and Leads lists, which reads as a failed delete.
**Fix:** add an `includeErased` option (default false) to the list schema or filter in the Audience UI, and state the reconciliation view explicitly. Tests must cover both.

#### C4 · LOW · Lead rows can never be physically deleted
**Evidence:** `lead_stage_event` has a foreign key to `lead` and no-delete triggers (`features/leads/migrations/0001_leads.sql:21-26`); the projection CHECK requires erased rows to have a null subject (`:12`).
**Root:** the stage ledger is append-only evidence.
**Impact:** plan language must say "erase", not "remove the row"; history remains readable (`features/leads/tests/port-suite.ts:103-113`).
**Fix:** document the semantics in the tool capability text and the page copy; no schema change.

### D. AI tools

#### D1 · HIGH · The contact tool surface is resolve/upsert/merge only
**Evidence:** `apps/server/src/om-tools/contacts.ts:19-24`; privacy request/status at `:55-58`; registrations at `apps/server/src/om-tools/index.ts:71,76`.
**Root:** the tools mirror the service API, which has no reads or deletes.
**Impact:** the assistant cannot list contacts or delete one; the Audience page would be more capable than the assistant, violating the repo rule that a capability closes HTTP + Studio + CLI together (`development/COMMON.md:127`).
**Fix:** after B1/B2, add `om_contacts_list`, `om_contacts_get`, `om_contacts_attach` (write) and a delete tool (destructive, D3). Keep outputs `Subject`-shaped (no raw identifiers) unless D2 changes that.

#### D2 · HIGH · No lead search or delete tools
**Evidence:** lead tools at `apps/server/src/om-tools/contacts.ts:74-89` (list, get, history, set_stage, tags, evidence); `om_leads_list` is `leadListInputSchema.omit({ context: true })` at `:74`.
**Root:** same mirroring: the service exposes no search or row delete.
**Impact:** the assistant cannot find leads by name or delete one.
**Fix:** the list schema extension in C2 automatically upgrades `om_leads_list`; add `om_leads_delete` (or route through `om_privacy_request_erasure`) once D3 is decided. Add `input-examples` entries (`apps/server/src/om-tools/input-examples.ts:48-50,66-75,101-102`).

#### D3 · MEDIUM · `om_contacts_merge` is uncarded despite being identity-destructive
**Evidence:** `apps/server/src/om-tools/contacts.ts:23-24` declares policy `write`; the server test expects no card (`apps/server/tests/om-tools.test.ts:1291-1293`). The queue brief `development/queue-1210/briefs/ai-guide-1.md:31` asks for destructive + resolve-before-merge.
**Root:** merge was modelled as a local write, but it rewrites identity ownership irreversibly.
**Impact:** an Audience "merge" action would run without an exact card, inconsistent with the acceptance's delete-behind-card intent and with the existing privacy/merge policy work.
**Fix:** separate unit: change merge to `policy: 'destructive'` with a `prepareReview` freezing both resolved subjects; update the server test to expect a card and an `allowedChoices` set without always-allow (the Studio already rejects broad choices for destructive cards, `apps/studio/src/features/approve/model/rules.ts:10-18`).

#### D4 · MEDIUM · Every new tool needs coverage evidence, not just code
**Evidence:** the tool-coverage gate requires behavior evidence for each executable tool or an allowlist TODO (`development/e2e/tool-coverage/report.mjs:39-46`, `development/e2e/tool-coverage/allowlist.json:1` is `{}`); playbook tool claims are also checked (`report.mjs:11-31`).
**Root:** the product treats an undocumented/untested tool as a capability gap.
**Impact:** adding five tools without e2e scenarios or an approved allowlist entry will fail the gate; the allowlist cannot grow silently (base comparison in `gate.mjs`).
**Fix:** budget e2e scenarios (or an owner-approved allowlist with a TODO) per new tool in the same delivery; update the playbook references in the same unit.

#### D5 · LOW · Tool-generated links hard-code Activity
**Evidence:** `apps/server/src/om-tools/lead-links.ts:5-12` builds `#activity?tab=leads...` for tag receipts and verified-lead results.
**Root:** Activity was the only lead destination when the tools were written.
**Impact:** after Audience ships, assistant links keep sending the owner to the old tab.
**Fix:** one link helper per destination; change it once at G1.

### E. Delete and approval

#### E1 · BLOCKER · The privacy erasure request never advances in the running server
**Evidence:** `PrivacyService` has `requestErasure`, `advance`, `status` (`features/privacy/src/types.ts:27-31`); the composition exposes `advance` (`apps/server/src/composition/privacy.ts:97-102`); no caller exists anywhere in `apps/server/src` (only the comment `apps/server/src/om-tools/contacts.ts:50` says "advance remains its server worker's responsibility"). Feature tests call it directly (`features/privacy/tests/service.test.ts:20,29,62-80`).
**Root:** the erasure worker/job was never wired into server composition; the tool only creates the request and the processing block.
**Impact:** the only canonical delete path blocks the person's processing forever but purges nothing. Wiring the Audience delete to `om_privacy_request_erasure` as-is would ship a delete that never deletes.
**Fix:** add a durable, scoped advance runner (server job or an owner route with an explicit "continue deletion" control) that calls `privacy.advance` until complete, with progress surfaced by `om_privacy_status`. This is a prerequisite for any delete acceptance, even before the Audience UI.

#### E2 · HIGH · The existing Leads page write pattern is unsafe for destructive calls
**Evidence:** `LeadsPage` calls `api.tool` directly for writes (`apps/studio/src/pages/leads/model/leads.hooks.ts:78-93`) and treats anything but `completed` as failure (`:22`). Destructive dispatch returns `pending` with a card (`apps/server/src/om-tools/approval.ts:40-54`), and only the shared operation runner polls and publishes cards for the shell dialog (`apps/studio/src/shared/api/tool-operation.ts:28-52,101-134`; `apps/studio/src/app/shell/Shell.tsx:64-67`).
**Root:** the Leads page predates destructive actions; direct `tool` calls are fine only for uncarded writes.
**Impact:** a delete implemented like `om_leads_add` would return pending, show nothing, and report "unavailable"; the owner could never approve it.
**Fix:** the Audience delete (and any destructive action) must go through `api.toolOperations.run` (via `useAddonOperation`, `apps/studio/src/shared/api/addon-operation.hooks.ts:7-21`) so the shell dialog owns the card. Add a test that asserts a card appears and the delete does not run before approval.

#### E3 · LOW · No friendly approval summary for contact/lead deletion
**Evidence:** `apps/studio/src/widgets/om-chat/approval-summary.rules.ts:25-30` maps only conversation delete, media trash/purge and creative generation.
**Root:** the summary table is opt-in per tool.
**Impact:** the card still works (`approvalTitle` falls back to "Confirm destructive action", `apps/studio/src/features/approve/model/approval-text.ts:34-40`) but is vague about what is deleted.
**Fix:** add entries with the contact/lead label and subject ID, and translations in `approve-i18n.ts`.

#### E4 · INFO · Fresh card per destructive call is enforced
**Evidence:** `apps/server/src/om-tools/approval.ts:25-38` refuses retained grants for destructive/spend.
**Impact:** good; keep it. The Audience must not try to reuse a prior delete approval.

### F. Studio UI

#### F1 · HIGH · There is no contacts UI, and leads are Activity-only
**Evidence:** the only contact surface is the message composer's phone lookup (`apps/studio/src/pages/addons/model/message-composer.hooks.ts:92`); leads render inside Activity (`apps/studio/src/app/shell/Shell.tsx:55`, `apps/studio/src/pages/sections/ui/SectionPages.tsx:22-28`); Audience is `PlannedPage`.
**Root:** the page was never built; each domain page grew inside its existing section.
**Impact:** this is the whole feature: a new page with two data sources, a panel and actions.
**Fix:** plan units U10-U12 below.

#### F2 · MEDIUM · The Leads UI has no detail panel, tag controls, delete or pagination
**Evidence:** `apps/studio/src/pages/leads/ui/LeadsPage.tsx:10-16` (first 50 only), `:34-50` (stage select is the only action), `apps/studio/src/pages/leads/model/leads.hooks.ts:18-25` (one page read, no cursor use).
**Root:** the inbox was a minimal triage view; rich operations were left to the assistant/CLI (`LeadsPage.tsx:10` comment).
**Impact:** the Audience detail panel and tag editing are new UI, not a move of existing UI.
**Fix:** build the panel and tag controls in the Audience page first, then link from Leads (G1) rather than duplicating them.

#### F3 · MEDIUM · The Studio lead schema drops `subjectId` and `createdAt`
**Evidence:** `apps/studio/src/shared/api/lead-oauth.ts:5-10`; the backend Lead has both (`features/leads/src/schemas.ts:12`).
**Root:** the inbox only needed presentation fields.
**Impact:** a lead row cannot start a subject-scoped delete or show its date; the demo branch already adds date rendering, so this converges with existing work.
**Fix:** extend `leadDisplaySchema` (additive) and update its fixtures (`apps/studio/tests/support/leads.ts:7-10`).

#### F4 · LOW · Audience tabs must be registered for agent handles
**Evidence:** `apps/studio/src/shared/ui/page-tab-handles.ts:7-16` allowlist; the shell test asserts every rendered tab has a write handle (`apps/studio/tests/shell.test.ts:420-424`).
**Root:** tab handles are a fixed allowlist to keep agent actions enumerable.
**Impact:** adding PageTabs to Audience without updating the allowlist fails the shell test and hides the tabs from the agent.
**Fix:** add the Audience tab IDs in the same unit as the page.

#### F5 · MEDIUM · Every new string needs 21 translations and dictionary registration
**Evidence:** 22 locales (`packages/contracts/src/values/index.ts:4-27`); parity is enforced by `apps/studio/tests/i18n.test.ts:27-30` through `development/scripts/i18n-check.mjs`; identical-English needs a reviewed exception (`i18n-check.mjs:33-36,84-92`); dictionaries register in `apps/studio/src/app/shell/i18n/studio-dictionaries.ts:27-32`.
**Root:** the product ships all locales for every page.
**Impact:** a page with many labels is a large translation task and a common red-CI cause.
**Fix:** keep the new copy small and shared (reuse "Tags", "Search", "Delete", etc. where possible), add `audience-i18n.ts`, and register it.

#### F6 · LOW · Sample mode has no leads or contacts data
**Evidence:** `apps/studio/src/shared/api/sample.ts:241-252` returns `invalid` for unknown tools; `setLeadStage` is unavailable (`:47`); the sample snapshot has no audience rows (`apps/studio/src/shared/api/sample-data.ts:77-107`).
**Root:** sample mode is a demo fixture, not a full backend.
**Impact:** in the demo the Audience page would show "unavailable", unlike Calendar's guided note.
**Fix:** either add small sample fixtures for list/search (preferred for a UI feature) or render an explicit sample notice; test whichever is chosen.

#### F7 · LOW · The route description promises "customers" that do not exist
**Evidence:** `apps/studio/src/shared/navigation/index.ts:134`; no customer entity exists, only `external_customer_id` identifiers (`features/contacts/src/types.ts:4`).
**Root:** aspirational copy.
**Impact:** user-facing overpromise.
**Fix:** reword to "contacts and leads" or build a customer concept (out of scope).

### G. Links and copy

#### G1 · MEDIUM · Five code paths hard-code `#activity?tab=leads`
**Evidence:** `apps/studio/src/pages/leads/ui/LeadsPage.tsx:20`, `apps/studio/src/pages/leads/model/inbox-filters.ts:21-23`, `apps/studio/src/pages/leads/model/leads.hooks.ts:98`, `apps/studio/src/pages/measure/model/measure.hooks.ts:58`, `apps/server/src/om-tools/lead-links.ts:5-12`.
**Root:** Activity was the only lead home, so each producer built the URL locally.
**Impact:** if Audience becomes canonical, links will split between two lists; if Activity stays canonical, "Leads page links there" is the only new link.
**Fix:** owner decision D6, then one shared href builder (Studio) and one in the server tool layer; update all five call sites and their tests.

#### G2 · MEDIUM · Assistant guidance still says Audience is unavailable and leads are under Activity
**Evidence:** `content/agent-plugins/om-playbook/skills/om-playbook/references/audience.json:1-8` (status "not built yet", no tools), `activity.json:5` ("Open Activity → Leads"), `contacts.json:5-11` (tools list), `SKILL.md:6` ("planned ... Say 'not built yet'"). The site guide has no audience topic (`apps/server/src/site-guide-references.ts:4-22`).
**Root:** the playbook mirrors the product's placeholder state.
**Impact:** the assistant will tell owners the page does not exist and route them away; playbook claims also feed the tool-coverage gate.
**Fix:** update the Audience reference with the shipped tools and workflows, adjust Activity/Contacts copy, and decide whether Audience joins `siteGuideRoutes`. Tests: `apps/server/tests/site-guide.test.ts:390-413`, `apps/server/tests/addon-tools.test.ts:273-282`.

## Owner decisions (blocking)

| ID | Question | Recommended answer |
| --- | --- | --- |
| D1 | What does search match? | Exact email/phone/customer ID for contacts (reuse `resolve`), bounded text over manual name/source/tag for leads, exact subject/lead ID. No substring search over stored PII. |
| D2 | What does the contact detail panel show? | Metadata only (subject ID, created, timezone, lineage, linked leads, tags) for v1; no raw identifier. A masked/reveal owner read is a later, separately reviewed privacy change. |
| D3 | What does delete mean? | "Delete person and their data" = the privacy erasure request, with the advance runner fixed first (E1). If a row-scoped "delete lead" is wanted, it erases one lead only and the copy must say the contact remains. |
| D4 | Do contacts get tags? | No for v1: tags stay lead metadata; the Audience shows lead tags on lead rows. A contact tag store is a new migration and a separate feature. |
| D5 | What is editable? | Contact: attach identifier + timezone (B2). Lead: stage (exists), tags (exists), manual profile (new, owner only). No identifier removal outside erasure. |
| D6 | Where do leads live? | Audience becomes the management home; keep Activity → Leads as a triage alias for one release with a link to Audience, then redirect. Update all `#activity` builders at once. |
| D7 | Make `om_contacts_merge` destructive now? | Yes (D3 above; it is the same irreversible identity class as delete). |

If any answer differs from the recommendation, the affected units below change shape but not their dependencies.

## Fix plan in small independent units

Each unit is independently reviewable and starts with a failing test. No unit edits another unit's files. Migration versions are integrator-assigned.

### U0 · Decisions (blocking, no code)
Record D1-D7 in the plan or an ADR note. Everything below assumes the recommended answers.

### U1 · Contacts repo list (+ index migration)
- **Files:** `features/contacts/src/ports.ts`, `sql.ts`, `memory.ts`, `rules.ts`, `tests/contract/port-suites.ts`, `tests/sql-fixture.ts`, `migrations/0002_contact_list.sql`, `apps/server/src/composition/migrations.ts`.
- **Red test:** shared port suite: two subjects in one workspace, one in another; list returns only live canonical roots in creation order with a working cursor; erased and merged members are excluded; cancellation and malformed cursors fail typed.
- **Notes:** filter `merged_into IS NULL AND erased=0`; keep the cursor opaque (`creationOrder:subjectId` or subject ID with a documented order). The index is a separate commit if the integrator wants the correctness unit first.

### U2 · Contacts service get/list
- **Files:** `features/contacts/src/types.ts`, `service.ts`, `tests/service.test.ts`.
- **Red test:** `get` rejects foreign scope and erased roots; `list` validates repo output (reuse `checkedSubject`), honors cancellation, and never returns merged members.
- **Notes:** no identifiers in the DTO.

### U3 · Contacts attach by subject ID (edit)
- **Files:** `features/contacts/src/types.ts`, `service.ts`, `rules.ts`, `tests/service.test.ts`.
- **Red test:** attach a new email to an existing subject by ID; the subject ID is unchanged; a second subject owning that email yields a typed `conflict`; erased and merged subjects are refused; timezone-only update works.
- **Notes:** load the root, validate canonical, normalize the batch, prepare digests with the active key, call `repo.upsert` with the loaded subject. Do not extend `upsert` semantics.

### U4 · Contact detail read (only if D2 chooses more than metadata)
- **Files:** `features/contacts/src/types.ts`, `service.ts`, `rules.ts`, tests, server composition suppression port.
- **Red test:** a masked value is returned only for the owner context and an explicit purpose; the destination sharing path is unchanged and still denied locally.
- **Notes:** privacy review required; do not reuse `projectIdentifiers`.

### U5 · Delete completion (privacy advance)
- **Files:** `apps/server/src/composition/privacy.ts` or `workers.ts`, `apps/server/src/inbound/owner.ts` + `cli/http.ts` if owner-triggered, tests in `apps/server/tests/`.
- **Red test:** after `om_privacy_request_erasure`, one advance run reaches `purgeLocal` and the contacts/leads participants observe erased rows; a second run is idempotent; a participant failure keeps the block and reports failed; no vendor effect.
- **Notes:** this is the prerequisite for any delete that keeps the privacy invariants. Keep it scoped and durable; do not loop unbounded inside one HTTP request.

### U6 · Row-scoped lead erase (only if D3 asks for it)
- **Files:** `features/leads/src/schemas.ts`, `ports.ts`, `service.ts`, `sql.ts`, `memory.ts`, tests.
- **Red test:** erase one lead: it disappears from the default list, its history remains readable, the contact is untouched, replay is idempotent, foreign scope is forbidden; purgeSubject still works.
- **Notes:** no schema change; a new narrow schema `{ context, leadId }`.

### U7 · Lead search and subject filter
- **Files:** `features/leads/src/schemas.ts`, `lead-filters.ts`, `sql.ts`, `memory.ts`, `tests/port-suite.ts`, `apps/studio/src/shared/api/lead-oauth.ts`.
- **Red test:** text matches manual name/source case-insensitively, never form answers; `subjectId` filter returns that person's leads only; both compose with stage/tag and paginate; erased rows follow `includeErased`.
- **Notes:** parameterize SQL; bound the query length.

### U8 · Server tools
- **Files:** `apps/server/src/om-tools/contacts.ts`, `lead-tags.ts` only if needed, `index.ts`, `input-examples.ts`, tests `apps/server/tests/om-tools.test.ts` and `catalog-composition.test.ts`.
- **Red test:** each new tool exists in the catalog; read tools return no raw identifiers; attach is owner/write; delete is destructive: first call returns pending with a card, no effect; after an owner answer it completes; a foreign scope is forbidden.
- **Notes:** one tool per commit if possible. Update `input-examples.ts` in the same commit. Add e2e coverage or an approved allowlist entry per tool (D4).

### U9 · Un-plan the route
- **Files:** `packages/contracts/src/api/index.ts`, `apps/studio/src/pages/planned/model/sketches.ts`, `apps/studio/tests/planned-pages.test.ts`, `apps/studio/src/app/shell/Shell.tsx`.
- **Red test:** the planned-pages test drops the Audience entry; a new shell test asserts clicking Audience shows the real page and no `[data-planned-sketch]`, mirroring `calendar-page.test.ts:62-77`.
- **Notes:** add `z.literal("/audience")` to the union (not `navigationTargetSchema`, which would require a snapshot row, `apps/studio/src/shared/api/validation.ts:13-16`).

### U10 · Audience page shell and tabs
- **Files:** `apps/studio/src/pages/audience/{index.ts, audience-i18n.ts, model/, ui/}`, `apps/studio/src/shared/ui/page-tab-handles.ts`, `apps/studio/src/app/shell/i18n/studio-dictionaries.ts`, `apps/studio/tests/shell.test.ts`, new `apps/studio/tests/audience-page.test.tsx`.
- **Red test:** the page renders two sections (Contacts, Leads), each tab has a handle, the search box is labelled, an empty state is honest, and no data is fetched for a malformed response.
- **Notes:** keep handlers in hooks/rules, not in `.tsx` bodies (`development/COMMON.md:38-41`). Tabs: `contacts`, `leads` (D6).

### U11 · Audience list, search and detail panel
- **Files:** `apps/studio/src/pages/audience/model/*.hooks.ts`, `ui/*.tsx`, tests.
- **Red test:** list renders contacts and leads; search by exact email resolves a contact; search by lead name filters leads; selecting a row opens the panel with metadata and linked leads; a foreign/malformed tool output is rejected; 50-row cap.
- **Notes:** use `om_contacts_list`/`om_contacts_get`/`om_leads_list`; merge by `subjectId`; show lead tags and manual labels only.

### U12 · Audience edit, tags and delete
- **Files:** the same page modules plus `apps/studio/src/shared/api/http.ts` only if a new owner route is needed.
- **Red test:** attach identifier refreshes the panel; tag add/remove calls `om_leads_tag_add/remove` and reflects the receipt; delete calls `toolOperations.run`, the shell dialog shows the card, nothing is deleted before approval, and the row refreshes after.
- **Notes:** the delete must be carded (E2). Reuse `useAddonOperation`.

### U13 · Links
- **Files:** `apps/studio/src/pages/leads/ui/LeadsPage.tsx`, `model/inbox-filters.ts`, `model/leads.hooks.ts`, `apps/studio/src/pages/measure/model/measure.hooks.ts`, `apps/server/src/om-tools/lead-links.ts`, their tests.
- **Red test:** every generated lead link points at the decided home; the Leads page shows the link to Audience.
- **Notes:** one builder; no duplicated strings.

### U14 · Guidance, sample data and coverage
- **Files:** `content/agent-plugins/om-playbook/skills/om-playbook/references/{audience,activity,contacts}.json`, `SKILL.md`, `apps/server/src/site-guide-references.ts` (if Audience is added), `apps/studio/src/shared/api/sample.ts` + `sample-data.ts`, `development/e2e/scenarios/` (or an approved allowlist entry).
- **Red test:** the playbook reference names only catalog tools; the site-guide test covers the new topic if added (`apps/server/tests/site-guide.test.ts:390-413`); sample mode shows fixtures; the tool-coverage report passes.
- **Notes:** last, after the tools exist.

## Dependency order

```
U0 → U1 → U2 → U3 → U5 → U8 → U9 → U10 → U11 → U12 → U13 → U14
                    ↘ U7 ↗
U4 (only if D2) after U2
U6 (only if D3) after U5
```

U1-U3, U5, U7 can run in parallel across owners; U9 can land alone (route becomes real but empty) only if U10 follows in the same release.

## Test matrix

| Layer | New/updated tests |
| --- | --- |
| Contacts repo | `features/contacts/tests/contract/port-suites.ts` list/purge/erased cases; `tests/adapters.test.ts` |
| Contacts service | `features/contacts/tests/service.test.ts` get/list/attach/delete |
| Leads repo | `features/leads/tests/port-suite.ts` search, subject filter, erase, includeErased |
| Server tools | `apps/server/tests/om-tools.test.ts`, `catalog-composition.test.ts`, `site-guide.test.ts`, `addon-tools.test.ts` |
| Studio | new `apps/studio/tests/audience-page.test.tsx`; updates to `planned-pages.test.ts`, `navigation.test.ts`, `shell.test.ts`, `i18n.test.ts`, `leads.test.tsx` |
| Contracts | no new schema expected if the audience list reuses feature DTOs; if a new DTO is added, `packages/contracts` tests |
| E2E/coverage | `development/e2e/scenarios/` for list/search/delete, or an approved allowlist entry |

## Verification commands (for the implementation, not run here)

```bash
corepack pnpm om:check
pnpm --filter @open-marketing/contacts test
pnpm --filter @open-marketing/leads test
pnpm --filter @open-marketing/server test -- om-tools catalog-composition site-guide addon-tools
pnpm --filter @open-marketing/studio test -- audience-page planned-pages navigation shell i18n leads
pnpm --filter @open-marketing/contacts typecheck
pnpm --filter @open-marketing/leads typecheck
pnpm --filter @open-marketing/studio typecheck
pnpm --filter @open-marketing/server typecheck
```

The CI runner rule limits this to the touched files/packages; the full `om:check:ci` belongs to the integration gate.

## Could not verify

- `om/demo-fixes-1215` behavior beyond the diff: it rewrites the Leads row markup (`LeadsPage.tsx`) and adds `timeZone` to the calendar contract; line numbers in `LeadsPage.tsx` will shift after rebasing.
- Whether a future worker for `privacy.advance` exists outside this checkout: none was found in this tree, but this checkout is not `main`'s tip (`origin/main` is `e6a6491a3`).
- Product intent for "customers" (F7): no customer entity exists anywhere in this checkout.
- Real-world contact volumes: the list index recommendation is based on query shape, not a measured table size.
