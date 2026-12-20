# OM tool-gap audit, 2026-12-20 (read-only)

**Principle audited:** every Studio button calls a shared service function, and the AI calls that same function as a tool (UI action → shared service ← AI tool).

**Audited code:** commit `cf96e8ec9` (Merge PR #108 `om/small-batch-1220b`). This is the build that was live-tested in `Open-Marketing-dev`. The checked-out branch `om/overnight-1130` (HEAD `e969f46f9`) is stale: it has no Calendar page, Audience page, `om_audience_segment_*`, `om_forms_*` or `om_reports_*`. I read a `git archive` copy of cf96e8ec9, so every `file:line` below is a path inside that commit (`git show cf96e8ec9:<path>`). Nothing was edited, built, tested or started. The dev worktree was not touched.

**Coverage limits:** I read the tool registry, the route-parity gate, the Studio↔tool bridge and the seed-gap sources in full. I did not open every Studio page component. Per-page rows for Dashboard, Playground, AI Agents, Appearance and Settings are built from an `rg` of tool-name literals in `apps/studio/src` and are marked **UNCONFIRMED** where I did not read the handler.

---

## 1. Summary

**Architecture is mostly sound.** Studio calls the same tool catalog as the AI. `apps/studio/src/shared/api/http.ts` ~L200–255 (`action`, `readOnlyTools`, `api.tool`) and `shared/api/tool-operation.ts` send everything through `POST /api/tools/call`. `apps/server/src/inbound/route-parity.ts` maps every mounted HTTP route to a tool or a documented exemption (`Reason` type, L6). Gap type 3 (different code paths) is therefore rare. Most gaps are missing capabilities, missing links between stores, and discoverability.

| Gap type | Count | Where |
|---|---|---|
| 1. UI action, no AI tool | 4 | G1–G4 below |
| 2. AI tool, no (or read-only) UI | 9 | §4 |
| 3. UI and AI on different code paths | 2 | G12, G13 |
| 4. Tool exists but the model can't find or use it | 9 | §5 |
| Missing capability (no UI and no tool) | 6 | G5–G10 |

The type 1 rows are G1 (appearance), G2 (media upload), G3 (page navigation) and G4 (calendar page fragment load). All are exempt or client-only.

### Top gaps

1. **Contacts/leads split.**
   - Contact = identifiers only: `features/contacts/src/rules.ts:12`, `om-tools/contacts.ts:28` (`om_contacts_upsert`, schema `identifiers[]` plus timezone).
   - Name and tags live on leads. `om_leads_add` takes name, source, consent, email|phone and no tags (`packages/contracts/src/api/manual-lead.ts:9–14`). Tags are a second call, `om_leads_tag_add` (`om-tools/lead-tags.ts:15`).
   - `repoCaptureSchema` forbids tags at capture (`features/leads/src/schemas.ts:47`).
   - No tool shows a contact with its lead and tags together. That explains the false "verified both tags" claim (item 73).
2. **No "send to tag/segment" path (item 77).** The only segment send is `om_audience_segment_send` (`om-tools/audience.ts:88`). It uploads consent-checked hashes to an existing ad-platform custom audience and is policy `destructive`. `om_email_draft_save` takes one `recipient` (`composition/email-drafts.ts:9–13`). No email or SMS fan-out tool exists.
3. **Playbook says the calendar isn't built.**
   - `content/agent-plugins/om-playbook/skills/om-playbook/references/calendar.json` has `"status": "Assistant scheduling available, calendar page not built yet"` and lists only `om_posts_*`.
   - `SKILL.md:6` says `/calendar` is "planned… Say 'not built yet'".
   - The page and `om_calendar_*` tools shipped. This is a direct cause of items 71 and 74 ("no draft saving or scheduler").
4. **Two schedulers, no link.**
   - Calendar events live in the Jini calendar plugin store (`composition/calendar.ts`, tables `agent_plugin_calendar_*`).
   - Scheduled organic posts live in `composition/organic-schedule-store.ts`.
   - The Calendar page bridges only `om_calendar_*` (`apps/studio/src/pages/calendar/model/calendar.ts:9–12`). The only Studio use of `om_posts_list` is the Reviews page (`pages/addons/model/reviews.hooks.ts:59`).
   - A "Draft · Lumen Beauty Instagram" entry is just a calendar event with that title. The plugin has no draft status (Jini `packages/agent-plugins/calendar/jini-agent-tools.json` has 5 tools, with no status or kind field). It is not a post draft. The AI therefore cannot "save an IG draft", because `om_posts_schedule` requires a full `publisher` (`composition/organic-schedule-types.ts:10–14`).
5. **No current date or timezone in the agent context (item 79).** CONFIRMED, see C3.
6. **AI cannot put a locally generated file into Media (items 83, 23).** `om_media_import` takes a source `url` plus `allowLocal` (`om-tools/media.ts:36`, `features/media-library/src/validation.ts:28`). `allowLocal` means local network, not a file path (`import-adapter.ts:134`). Human upload is `POST /api/media/upload`, exempt as `binary-ingress` (`route-parity.ts:79`) and has no tool. `om_browser_file_import` only takes a browser download handle (`browser-tools.ts:123,260`). `om_creative_generate` is a sandbox renderer (`om-tools/creative.ts:19`).
7. **Halt has no resume (item 53).** The safety service and ports expose only `halt` (`features/safety/src/ports.ts:15`, `service.ts:276`). `om_halt_account` is the only tool (`om-tools/safety.ts:83`). `SafetySnapshot.halted` exists (`features/safety/src/types.ts:18`), but nothing in `apps/studio/src` reads `halted`. UI, tool and service are all missing.
8. **Not-found is an error, not a result (items 72, 76, 84).** See C1.
9. **Brand visuals are read-only on one route.** `BrandProfile.tsx:46` shows "Colours, fonts and asset references (read-only)" unless `editVisuals`. Only `/settings/brand` passes it (`app/shell/Shell.tsx:84`). The other mount, the workspace canvas Brand page (UNCONFIRMED which route), is read-only. `om_brand_save_draft` writes the full kit (`om-tools/brand.ts:47`).
10. **Forms page can't publish.** `FormsSettings` calls `om_forms_list/get/edit` only (`pages/workspace-settings/forms-settings.hooks.ts:17–62`). `om_forms_publish/preview/submissions` (`om-tools/contacts.ts:64+`) have no UI. The playbook has `forms-events.json` but no fallback guidance (item 85).

---

## 2. Root-cause clusters (one fix closes many gaps)

**C1. Not-found maps to a failure.**
- Evidence:
  - `om_contacts_resolve` "Fails when… cannot be found (unavailable)" (`om-tools/contacts.ts:24`).
  - `composition/calendar.ts` `refusals.NOT_FOUND` → code `invalid_input` (~L46).
  - The agent run log collapses every failed tool to the fixed text "OM tool call failed." (`apps/agent/src/runtime/om-tools.ts:81–85`, `toolFailureMessage`). Only `invalid_command_arguments` and `invalid_envelope` get other fixed texts. The model receives the real diagnostic (comment L74), but the UI and run log show a generic failure, and the code is typed in `packages/contracts/src/agent/index.ts:40`.
- Root: reads signal absence by error, and one layer flattens all errors.
- Fix: read tools return `{found:false}`. Add a `not_found` code or a benign-absence class in the contract, and have `toolFailureMessage` map by code and render that.
- Closes items 72, 76, 84.

**C2. One contact record.**
- Evidence: contact=identifiers, lead=name+tags, so the AI needs 3 calls and has no cross-check.
- Fix: a read tool that joins contact+lead+tags by `subjectId` (e.g. `om_contacts_get`). Optional `tags` on `om_leads_add`/`om_contacts_upsert`. A verification step in the playbook ("re-read with `om_leads_get` before claiming tags").
- Closes seed gaps 1 and 2 in part, and item 73.

**C3. No injected current date/time/timezone.**
- Evidence:
  - `rg` over `apps/agent/src` and `apps/server/src` finds no date, timezone or "today" injected into agent instructions. Only `cli-bridge` and `cli-stdio` pass `instructions: cliBridgeInstructions`.
  - `om_workspace_current` returns only `context.scope`, i.e. ownerId and workspaceId, with no timezone and no clock (`om-tools/workspace.ts:13–20`).
  - The playbook only says to resolve dates from the request (`SKILL.md`, "resolve the actual account, dates, timezone").
  - `om_calendar_*` takes the server timezone, `config.timezone` (`composition/calendar.ts`, `bindCalendarTools`), but the model is not told it.
- Where it belongs: the run-start context assembly in the server's agent request, or `om_workspace_current` extended with `{now, timezone}`. Jini ships a canonical `Clock` (`@jini-ai/core/primitives`, CAPABILITIES.md L88); use it, never `Date.now()`. Calendar tool descriptions should also say "default timezone is X".
- Closes item 79.
- UNCONFIRMED: the CLI-provider path (Claude/Codex CLIs) may carry its own date.

**C4. Playbook is stale against shipped pages and tools.**
- Evidence: `calendar.json` status (above) lists no `om_calendar_*`; `SKILL.md:6` lists `/calendar` as planned. `om_forms_publish` has no fallback guidance. `om_audience_segment_*` is in `audience.json` (UNCONFIRMED content).
- Fix: regenerate the references from the tool catalog. `apps/server/dist/om-tool-coverage.js` already holds the generated inventory.
- Closes item 71, item 74 and item 85 in part.

**C5. Id → label resolver (items 61, 65).** Raw ids appear in step labels because tool inputs carry ids and no tool returns a display name. Fix: one resolver at the step-label layer. UNCONFIRMED: I did not read `chat-run`.

**C6. Two registries for "skills" (item 56).**
- The Skills page lists `addons_list` kind=skill (`pages/addons/model/packages.hooks.ts`, `readInstalledAddons`).
- Built-in and plugin skills (`om-playbook`, `meta-ads`) come from `composition/agent-plugin-overlay.ts` and `agent-plugin-backends.ts`, a separate source.
- Fix: the Skills page unions both sources with an "built-in" badge.

---

## 3. Per-page table

Citations are in cf96e8ec9. "Shared" = UI and AI hit the same registered tool (Y).

| Page | Action | UI handler | AI tool | Shared | Gap | Fix |
|---|---|---|---|---|---|---|
| Leads | list/add/set stage | `leads.hooks.ts:20,87` | `om_leads_list/add/set_stage` | Y | – | – |
| Audience | list contacts | `audience.hooks.ts:43` | `om_contacts_list` | Y | – | – |
| Audience | list/members/delete segments | `audience.hooks.ts:44–46,130` | `om_audience_segments_list`, `_members`, `_delete` | Y | – | – |
| Audience | add/remove tag | `audience.hooks.ts:104,135` | `om_leads_tag_add/remove` | Y | – | – |
| Audience | **save segment** | none found in Studio (UNCONFIRMED) | `om_audience_segment_save` (`audience.ts:39`) | – | 2 | Add "Save segment" UI. |
| Audience | send segment | `audience.hooks.ts` (send) | `om_audience_segment_send` (`audience.ts:88`) | Y | missing capability | Email/SMS segment send: G5. |
| Audience | undo tag | none | `om_leads_tag_undo` | – | 2 | – |
| Audience | upsert contact, merge | none | `om_contacts_upsert/merge` | – | 2 | – |
| Forms | list/get/edit | `forms-settings.hooks.ts:17,33,51,62` | `om_forms_list/get/edit` | Y | – | – |
| Forms | **publish / preview / submissions** | none | `om_forms_publish/preview/submissions` | – | 2 | Add Publish and Submissions to `/settings/forms`. |
| Brand | confirm/draft | `BrandProfile.hooks.ts:25–41,257` | `om_brand_get/confirmed/save_draft/confirm` | Y | – | – |
| Brand | colours/fonts | read-only `<pre>` (`BrandProfile.tsx:46`) on non-`/settings/brand` | `om_brand_save_draft` | – | 2 | Render `BrandVisualFields` on both routes. |
| Campaigns | update/duplicate/delete/pause | `CampaignDetail.hooks.ts:71–99` | same `om_campaign_*` | Y | – | – |
| Campaigns | deploy paused/activate/reconcile | `WorkspaceCanvas.hooks.ts:110,243` | `om_campaign_deploy_paused/activate/reconcile_deployment` | Y | – | – |
| Campaigns | create paused / save local / propose launch | none | `om_campaign_create_paused/save_local/propose_launch` | – | 2 | UNCONFIRMED whether a UI create flow uses `save_local`. |
| Safety | halt all ads | `PauseAllAds.hooks.ts:28` | `om_halt_account` | Y | missing | **No resume anywhere**: G6. |
| Calendar | create/edit/delete event | plugin fragment → `calendarInvoke` (`pages/calendar/model/calendar.ts:27–33`) → `om_calendar_*` | `om_calendar_*` | Y (same tool) | – | Errors: C1. |
| Calendar | page load | `GET /api/addons/v1/calendar-page` (`route-parity.ts`, `bytes-download`) | none | – | 1 | Acceptable (exempt). |
| Calendar | scheduled organic posts | not shown on page | `om_posts_*` | – | 3 | Show `om_posts_list` items on the Calendar (G7). |
| Reviews | email drafts / posts list / cancel | `reviews.hooks.ts:25,58–59,104,108` | `om_email_drafts_list`, `om_posts_list`, `om_email_review_cancel` | Y | – | – |
| Reviews | schedule/reschedule/cancel post | none | `om_posts_schedule/reschedule/cancel` | – | 2 | Needs a publisher connection. |
| Messaging | preview/send | `message-composer.hooks.ts` | `om_message_connections/preview/send`, `om_contacts_resolve` | Y | – | – |
| Messaging | mail provider | `integrations.hooks.ts:48` | `om_mail_provider_set` | Y | – | – |
| Media | list/trash/restore/purge/batch/details | `http.ts:302–304`, `media-trash.hooks.ts`, `media-batch.hooks.ts:40–41` | `om_media_*` | Y | – | – |
| Media | **upload file** | `POST /api/media/upload` | none (`media_import` is URL-only) | – | 1 | G2 / item 83. |
| Media | crop, record provenance | none found | `om_media_crop/record_provenance/evidence` | – | 2 | UNCONFIRMED. |
| Creative | generate/status/cancel | `NewGeneration.hooks.ts:46–63` | `om_creative_*` | Y | – | – |
| Measure | results/refresh/default account | `measure.hooks.ts`, `measure-account.ts` | `om_measure_*` | Y | – | – |
| Measure | conversion grants | `conversion-grants.hooks.ts` | `om_measure_grants_list/grant/revoke_grant` | Y | – | – |
| Measure | create link, fatigue, experiment, CAC | none | `om_measure_create_link/creative_fatigue/experiment_*/report_cac` | – | 2 | – |
| Reports | list/get/export/delete | `reports.hooks.ts:74–98` | `om_reports_*` | Y | – | – |
| Reports | save | none found | `om_reports_save` (`reports.ts:15`) | – | 2 | – |
| Tracking | snippet, readiness | `tracking.hooks.ts` | `om_web_events_snippet`, `om_tracking_readiness` | Y | – | – |
| Jobs | list/cancel | `JobControls.hooks.ts:26,31` | `om_jobs_list/cancel` | Y | – | – |
| Settings | allowances | `GenerationLimit.hooks.ts` | `om_allowance_*`, `om_paid_sending_allowance_*` | Y | – | – |
| Settings | language, assistant settings | `om_workspace_language_set`, `om_assistant_settings_set` (UNCONFIRMED handler) | same | Y | – | – |
| Appearance | theme pack | client `appearance-storage.ts` | `om_appearance_theme_pack` | UNCONFIRMED | 1 or 3 | G1. |
| Browser | tabs/act/handoff | `browser.hooks.ts`, `http.ts:382–386` | `om_browser_*` | Y | – | – |
| Add-ons | install/enable/uninstall | `packages.hooks.ts`, `dock-skills.hooks.ts:40` | `addons_*` | Y | – | – |
| Skills | list | `addons_list` kind=skill | none for built-ins | – | 3 | C6. |
| Connect | secrets/OAuth | `integrations.hooks.ts`, `plugin-oauth.hooks.ts` | `integrations_*` | Y | – | `secret-once`, `human-act` exempt. |
| Playground, AI Agents, Dashboard | – | not read | – | – | UNCONFIRMED | – |

---

## 4. Tools without UI (candidates; each from a negative `rg` over `apps/studio/src`)

- Contacts and leads: `om_contacts_upsert`, `om_contacts_merge`, `om_leads_get`, `om_leads_history`, `om_leads_import/import_preview/import_commit`, `om_leads_qualify_verified`, `om_leads_verified_list`, `om_leads_tag_undo`. UNCONFIRMED: the import tools may be driven by the UI through `/api` routes mapped in `route-parity.ts`.
- Audience: `om_audience_segment_save`.
- Forms: `om_forms_publish`, `om_forms_preview`, `om_forms_submissions`.
- Posts: `om_posts_schedule/reschedule/cancel`, `om_posts_image_review/image_snapshot/image_destination_get`.
- Email: `om_email_schedule_review`, `om_email_readiness`.
- Campaigns: `om_campaign_create_paused`, `om_campaign_save_local`, `om_campaign_get_local`, `om_campaign_propose_launch`.
- Measure: `om_measure_create_link`, `om_measure_creative_fatigue`, `om_measure_experiment_readout/sample_size`, `om_measure_report_cac`.
- Media: `om_media_import`, `om_media_crop`, `om_media_record_provenance`, `om_media_evidence`.
- Safety and other: `om_safety_status`, `om_privacy_request_erasure/status`, `om_web_events_touches/bind_visitor`, `om_data_describe`, `om_studio_snapshot`, `om_collection_*`/`om_content_types`.

---

## 5. Discoverability issues

| Issue | Evidence | Change |
|---|---|---|
| Calendar reference says "page not built", lists no `om_calendar_*` | `references/calendar.json`, `SKILL.md:6` | Update status, add `om_calendar_*`, say that `om_posts_schedule` needs a publisher connection and that calendar events are separate. |
| `om_posts_schedule` capability line "Queue an organic social post for review" hides the required `publisher {tool, connectionId, accountId, arguments}` | `om-tools/organic-posts.ts:9`, `organic-schedule-types.ts:10–14` | Say "needs a connected publisher; for a note without a publisher use `om_calendar_create_event`". |
| `om_contacts_upsert` description doesn't say that name and tags are on leads | `om-tools/contacts.ts:28` | Add a Don't-use-when line pointing to `om_leads_add` and `om_leads_tag_add`. |
| `om_leads_add` doesn't say tags need a second call | `om-tools/lead-entry.ts:14` | Add that to Returns/Side effects (or accept `tags`). |
| Tag/segment tools aren't reachable from "send to tag" phrasing | `om_audience_segment_send` is ad-platform only (`audience.ts:88`) | Add search `queries` for "send to a tag" that returns "unavailable here; use `om_message_send` per contact". |
| Not-found reads are errors | C1 | Description "Fails when… cannot be found" becomes "Returns found:false". |
| `om_media_import` description doesn't say it can't take a file path | `om-tools/media.ts:36` | Add "URL only. For a generated file, there is no import path: tell the owner to upload in Media." Better to fix G2. |
| `om_workspace_current` lacks time and timezone | `om-tools/workspace.ts:13–20` | C3. |
| Forms fallback not offered | item 85, `forms-events.json` | Add `om_forms_publish` as the fallback for lead capture. |
| Page-driving fallbacks (Page Find Elements / Page Click) | item 72 | Every page with `agentHandle` fields but no matching tool is a candidate: Audience, Playground, Skills, Brand visuals (until fixed). The Jini navigation tools are `createNavigationTools` in `composition/page-navigation.ts`. |

---

## 6. Gaps list (G-ids)

- **G1** Appearance is client-only (`appearance-storage.ts`) with `om_appearance_theme_pack` as a separate tool. UNCONFIRMED whether they share storage.
- **G2** Media upload is human-only (`route-parity.ts:79`). No AI path for local files (item 83).
- **G3** Page navigation is Jini agentic tools, not `om_*` (by design).
- **G4** Calendar page load via a bytes route (exempt, by design).
- **G5** No segment/tag → email/SMS send tool.
- **G6** No resume/un-halt in the service, tool or UI.
- **G7** Calendar page doesn't show scheduled organic posts. No unified schedule.
- **G8** No draft-post store (only email drafts via `om_email_draft_save`).
- **G9** No contact+lead+tags joined read.
- **G10** No `{now, timezone}` in agent context.
- **G11** Skills page lists only add-on packages, not built-in skills.
- **G12** Brand visuals: UI read-only on one route, writable by AI.
- **G13** UI and AI error wording differ: generic "OM tool call failed." vs real diagnostic on the model path.

## 7. Jini check (`/Users/la/Programming/Jini/CAPABILITIES.md`, read-only)

- A canonical `Clock`/`Scheduler` port exists (`@jini-ai/core/primitives` L88, `@jini-ai/daemon/scheduler` L147). Use it for C3 and any reminders. OM scheduling should come from Jini's scheduler (owner 12-14).
- The calendar is already a Jini plugin (`@jini-ai/agent-plugins/calendar`). Do not rebuild it in OM. The draft and post-link gaps are OM adapter work (G7, G8).
- I found no Jini export for a not-found result class or a contact+lead join. I did not search every row: UNCONFIRMED. These are OM-specific, per the gap rule (OM-specific → keep in OM).
