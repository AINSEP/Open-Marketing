## 3. Leads list shows the import tag twice
- repo + base: om/demo-fixes-1215 @ 24e7edf2e (after 7331c6927)
- kind: UI bug
- evidence: demo take leadsimport-s1 (demo-e969 development/demo-video/.work/leadsimport-s1), "every tag shows twice". Likely cause: apps/studio/src/pages/leads/ui/LeadsPage.tsx:44 renders `lead.manual.source` as a chip, and :45 renders every tag as a chip. A CSV import sets the source and the tag to the same value, so it appears twice. Confirm against the take's frames.
- acceptance: an imported lead shows each value once (drop the source chip when it equals a tag, or show the source as plain text), covered by a Studio test.
- size: S
- touches UI: yes. Route: Studio → Leads, after chat "Import the leads from sunrise-leads.csv" with that CSV attached.
- do-not-touch: none

## 7. Chart provider bundles were built against an older Jini chart-spec schema
- repo + base: main
- kind: bug
- evidence: content/plugins/charts-echarts and charts-chartjs client bundles use a strict spec without `totals` (also check `axes` and `format`). Demo take chart-1215c, specs in runs.json.
- acceptance: rebuild both bundles against Jini 0.7.22 in CI, never locally; update the digests. Chart replay tests pass.
- size: S
- touches UI: yes. Route: Studio → Playground, chat "chart weekly spend and clicks".
- do-not-touch: none

## 11. Halt account: a real button, and the remote pause must actually run
- kind: bug + UI
- evidence: item 5 audit (reports/om-5*): the remote Meta pause worker never runs; `om_halt_account` only records the halt. Settings and Campaign safety say "Halt submission awaits server integration" (apps/studio/src/**/CampaignSafetyCanvas.tsx:23) and "Settings editing awaits server integration" (:33).
- acceptance: the halt worker runs and pauses the remote campaigns (e2e against development/e2e/fake-services Meta: halt ends with the remote campaign paused). A visible "Pause all ads" button on Campaign safety that calls the same service. Ad-spend allowances editable on that page (same path as `om_allowance_set`). Remove both "awaits server integration" lines.
- size: M
- touches UI: yes. Route: Studio → Campaigns → Campaign safety.

## 12. Campaigns: pause, resume, rename, duplicate, delete by hand
- repo + base: om/campaign-copy-1215 (adds View/Edit and the ad copy; 8acb39502 or newer)
- kind: feature
- evidence: 2026-12-09 unbuilt audit #1 (ADS-memory/reports/2026-12-09-om-unbuilt-audit.md). The backend has save, get, create paused, propose launch, launch and reconcile only.
- acceptance: service methods and AI tools for pause, resume, rename, duplicate and delete (delete and any spend-starting resume go through the existing approval card); buttons on the campaign details page; tests per action, including the remote vendor call through the existing agent-plugin ports.
- size: M–L
- touches UI: yes. Route: Studio → Campaigns → open a campaign.

## 13. Audience page out of "Soon"
- kind: feature
- evidence: unbuilt audit #6. Contacts backend has upsert, resolve and merge only; leads live under Activity.
- acceptance: Audience lists contacts and leads together with search, a detail panel, edit, add/remove tag and delete (delete behind the approval card). Leads page links there. Add the list/search/delete service methods and AI tools that are missing. Tests.
- size: L
- touches UI: yes. Route: Studio → Audience.

## 14. Reports page out of "Soon": saved reports and CSV export
- kind: feature
- evidence: unbuilt audit #9; measure results exist (`om_measure_results`, `om_measure_report_cac`), no export or saved report.
- acceptance: save a Measure view as a named report, list and reopen saved reports, export CSV. AI tools for the same. Tests.
- size: L
- touches UI: yes. Route: Studio → Reports.

## 15. Hand controls for AI-only actions (batch)
- kind: feature
- evidence: unbuilt audit #3, #4, #12, #13, #15 and "AI-only abilities with no screen".
- acceptance: (a) Creative → Generations gets a "New image" form that calls the same path as `om_creative_generate` (quote, then the approval card), plus cancel and retry; (b) Activity → Operations gets cancel and retry (`om_jobs_cancel`, `om_runs_cancel`); (c) Dashboard tiles "Make an ad" and "Create an image or video" open those forms instead of prefilling chat; (d) Media gets folders and tags (crop can wait). Tests per control.
- size: L (split into four PRs if needed)
- touches UI: yes.

## 16. Search and filter on Campaigns, Activity, Creative and Leads
- kind: feature
- evidence: unbuilt audit #2; only Media has search and sort (MediaLibrary.tsx:28-33). Reuse the Media pattern and Jini table/search components first.
- acceptance: text search plus a status filter on each page, tested.
- size: M
- touches UI: yes.

## 17. Dead ends and stale copy
- kind: UI bug
- evidence: unbuilt audit: System → Connections (`/connect`) is a "Soon" page while real connecting is Add-ons → Integrations; the core Plugins canvas is read-only ("Install, update and revoke controls await server integration", OperationsCanvas.tsx:29); "awaits server integration" lines in CreativeMediaCanvas.tsx:15,:20 and OperationsCanvas.tsx:24.
- acceptance: Connections opens Integrations; the dead Plugins canvas is removed or links to Add-ons; no "awaits server integration" text remains unless the control is built in item 11 or 15. Test that no Studio route renders that phrase.
- size: S
- touches UI: yes.

## 21. Database part 2: the AI can create tables and add rows
- base: main (e6a6491a3 or later; om/data-describe-1215 is merged, so `om_data_describe` exists).
- kind: feature
- evidence: owner 12-15: "I want the AI to add new tables and add data, through tool calls". Jini @jini-ai/cms collections tools (`collections_content_type_define`, `collections_entry_create`, list, cleanup…) are app-generic; jini-43 confirmed the host binds the authorization and active-principal ports scoped to the workspace.
- acceptance: OM wires the Jini collections agent plugin with a workspace-scoped authorization port; the AI can define a content type, add, list, update and delete entries; delete goes through the approval card; `om_data_describe` lists collections too. e2e: chat creates a "Influencers" collection, adds two rows, lists them.
- size: M
- touches UI: no (chat only), plus a read-only list under Playground or Data if cheap.

## 24. Cloud AI tests on Savant (manual CI lane: OpenCode in the real Studio chat)
- repo + base: main
- kind: CI feature. Owner request relayed by Tovu 95e7c8, 12-15; Tovu is adopting the same plan.
- evidence: .github/workflows/e2e.yml already has a `workflow_dispatch`-only `live` job (environment `e2e-live`, inputs `scenario` and `max_usd`). It runs HTTP-provider cases through `development/e2e/run.mjs --live`. The harness already has an `opencode` CLI runtime: development/e2e/cli-runtimes.mjs uses model `subq/subq-savant-1.4`, and `run.mjs --scenario <id> --runtime opencode` drives the real Studio chat with Playwright. The 20 planned AI cases are in development/e2e/hard/scenarios.mjs. Their witnesses check saved state (DB projections, tool receipts, cards), not the model's words.
- acceptance:
  (a) Extend the existing manual lane; don't add a second workflow. Add a `runtime: opencode` path that installs OpenCode with `npm i -g opencode-ai`, uses the `SUBQ_API_KEY` secret only through env, never echoes it and needs no CLI login, then runs the selected case, or all hard/ cases, one at a time with `--runtime opencode`.
  (b) Make the CLI lane runnable headless under Xvfb in CI (today it is "local only"; keep the local headed default).
  (c) Hard caps: 25 turns per scenario, 15 minutes per scenario, and 60 minutes for the job (`timeout-minutes`).
  (d) On failure, upload the chat transcript, evidence.json, screenshots and the trace SQLite as artifacts.
  (e) The job summary is a table of case → pass or fail → first wrong step.
  (f) Never runs on push or pull_request. The repo is PUBLIC, so the owner added the repository secret SUBQ_API_KEY on 12-15; read it only as `${{ secrets.SUBQ_API_KEY }}` passed to OpenCode by env, never echoed, and skip cleanly when it is absent.
  (g) Add cases toward about 20, from recent AI bugs where hard/ lacks them: Higgsfield's large tool catalog (generate an image, one paid call, quote first), halt/pause all ads, campaign pause/resume/edit, the chart edit replacing the card in place, and leads import. Each checks saved state.
  (h) The README's "Manual cloud live lane" section documents it.
- size: M
- touches UI: no
- do-not-touch: development/demo-video/**, Studio source
- note: the secret already exists (repository level). The workflow must not print it.

---
# Wave 3 (open-marketing-77, 2026-12-15 evening). Same rules as wave 2: check Jini first, reproducing test first for bugs, 5 Whys, `Root:` line, tsrs/oxlint only, CI judges. Status of 11–23: none done; 20 obsolete; 21 held until om/data-describe-1215 reaches main (om-integrator is merging it now).

## 30. A failed or silent AI turn explains itself, and switching runtime recovers (Gemini no-reply)
- repo + base: main
- kind: bug (owner 2026-12-05, todos.md line 620)
- evidence: Gemini (Antigravity) sometimes ends a tool-heavy turn with no reply; the dock shows nothing useful.
- acceptance: a turn that ends with no assistant text, or with a runtime error, shows a short plain-language explanation and a "Try again with another AI" action that switches the runtime and resends. A scripted e2e uses a fake runtime that returns an empty turn. No vendor names in core; the message names the runtime by its display label.
- size: M
- touches UI: yes

## 32. HubSpot as the first CRM (owner decision 12-11)
- repo + base: main
- kind: feature
- evidence: owner 12-11, "HubSpot first CRM". There's no CRM plugin in content/agent-plugins.
- acceptance: first check @jini-ai/agent-plugins and Tovu for a HubSpot or CRM plugin and import it as is if one exists (owner rule: never fork). Otherwise add content/agent-plugins/hubspot-crm behind OM's existing capability and manifest shape, with no vendor names in core: connect (private-app token stored through the existing credential store), sync contacts both ways with Audience contacts, push lead status. Fake-service tests. Approval card only for bulk writes and deletes.
- size: L
- touches UI: Integrations entry only

## 38. Approval "Allow" on a local setting reports "Choice could not be confirmed" though the setting saved
- repo + base: main
- kind: bug
- evidence: ADS-memory/todos.md line 61 (ai-stress 12-03). Allow on the `om_assistant_settings_set` approval card showed "Choice could not be confirmed · refresh from the server before retrying" (`apps/studio/src/features/approve/ui/ApprovalCard.hooks.ts:71`, the `failed` state). The setting did save, but the operation row stayed in status 'dispatching'. Item 18 removes the card for this local setting. This item is the general bug underneath: a successful approved dispatch can leave its operation in 'dispatching', and the card then reads it as failed.
- what is wrong: find where an approved operation moves from 'dispatching' to its terminal status (server approval/dispatch path: `rg -n "'dispatching'" apps/server/src packages`). Make the terminal update happen in the same transaction as, or after, the tool's success, and make the card's confirm read the terminal status, not a timed-out request.
- expected: an approved operation that succeeds ends in a terminal success status and the card shows it as done. Add a server unit test: approve, dispatch, succeed → the operation is terminal.
- size: M
- touches UI: small (card state mapping only)
- do-not-touch: none

