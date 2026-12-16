# OM-15 audit: hand controls for AI-only actions

Audit only. No source file was edited. This document is the deliverable.

## 0. Environment and method

- Checkout: `savant/om-15-c1215` at `3410b783c`. It does **not** contain the `om/demo-fixes-1215` tip `24e7edf2e` (verified with `git merge-base --is-ancestor`); I did not change branches. The base note's `ad03f59bb` is not in this checkout.
- No test suite, build, typecheck or lint was run (owner rule for tonight). Findings come from reading the code.
- The referenced "unbuilt audit #3, #4, #12, #13, #15" list is not in this checkout (searched `ADS-memory/`, `development/`, `handoffs/`; only `savant-task-out/prompt.md` mentions it). I therefore map the evidence to the four explicit acceptance criteria.
- `node_modules` is absent, so the external `@jini-ai/*` package APIs (notably CMS media metadata) could not be inspected. Where a conclusion depends on them it is marked **unverified**.

Severity scale used: **Critical** = authority/spend/data-loss risk; **High** = acceptance cannot be met or a naive implementation would create unsafe authority; **Medium** = acceptance partial or a real UX/maintainability gap; **Low** = naming, copy or polish.

## 1. Verdict at a glance

| Acceptance | State today | Main blocker |
| --- | --- | --- |
| (a) Creative → Generations "New image" form calling `om_creative_generate` (quote, then approval card), plus cancel and retry | **Absent** | No quote-before-card surface; no form; `om_creative_cancel` has no caller anywhere in Studio; retry has no projected input |
| (b) Activity → Operations cancel and retry (`om_jobs_cancel`, `om_runs_cancel`) | **Absent** | No jobs/runs list in Studio; activity rows carry no `runId`; retry has no server tool or authority model |
| (c) Dashboard tiles "Make an ad" / "Create an image or video" open forms instead of prefilling chat | **Not implemented**; current behavior is chat prefill and is asserted by a test | No shared form-opening mechanism; "Make an ad" has no form at all |
| (d) Media folders and tags (crop can wait) | **Partial for folders (read-only), absent for tags** | `MediaDetails` is closed to four fields; no folder assignment; tags do not exist at any layer |

Cross-cutting conclusion: **the Generations and Operations canvases are demo-only.** In connected mode the server never sends the `pages` projection they render, so even the existing read-only cards (and any card-level cancel/retry) cannot appear. The form-only parts of (a) can be built without it; the list controls in (a) and (b) cannot.

## 2. Cross-cutting findings

### X1 · High · Studio domain pages are modeled but never supplied by the server

Evidence:

- `apps/server/src/cli/http.ts:17-23` - the owner snapshot wire schema `studioSnapshot` is a `z.strictObject` with `workspace, mode, metrics, rows, messages, cards, allowance, contributions`; it has **no `pages` field**. The comment says "Shell-only snapshot; unwired domain pages are omitted."
- `apps/server/src/inbound/owner.ts:213-237` - `readStudioSnapshot` builds the value with `rows`, `messages`, `cards`, `allowance`, `contributions`; it never sets `pages`.
- `apps/server/src/om-tools/workspace.ts:72-73` - `om_studio_snapshot` returns the same `readStudioSnapshot`, so the tool path is equally shell-only.
- `apps/studio/src/shared/api/validation.ts:17-24` - the Studio parser accepts `pages: snapshotPagesSchema.optional()`.
- `apps/studio/src/widgets/workspace-canvas/ui/WorkspaceCanvas.hooks.ts:91,93` - `creative`/`operations` models are `pages ? ... : null`.
- `apps/studio/src/widgets/workspace-canvas/ui/WorkspaceCanvas.tsx:79` - the Generations tab falls back to `CanvasEmptyState` whenever `canvas.emptyState` is set (which it is when `pages` is absent); `:92` renders "Domain details unavailable" if the operations model is somehow reached without pages.
- `apps/studio/src/shared/api/sample-data.ts:105` - `pages` exists only in the sample snapshot. `apps/studio/tests/domain-pages.test.ts:20-34` gets its pages from `createSampleStudioApi`, i.e. the demo fixture.

Impact: creative generations/assets, operations activity and page-based media assets never render against a real server. Any control added to `GenerationCard`/`ActivityCard` is unreachable in production until this changes.

5 Whys:
1. Why do the controls not exist? The cards are read-only.
2. Why? The page models are null in connected mode.
3. Why? The server snapshot omits `pages`.
4. Why? The server's wire contract has no `pages` field; the pages schema lives only in Studio.
5. Why? The page model was built against the sample fixture and never promoted into the owner snapshot contract, and no single owner owns the wire shape.

`Root:` the Studio page read-model and the server snapshot contract diverged; the server contract was never extended, so every domain-page control is demo-only.

### X2 · High · There is no quote-before-approval surface for creative generation

Evidence:

- `features/creative/src/lifecycle.ts:14-35` - `requestGeneration` computes the quote (`:21-24`) and the safety assessment (`:25-30`) only *inside* the generation request, after the tool call has already been dispatched/approved.
- `apps/server/src/om-tools/creative.ts:36-40` - the `om_creative_generate` receipt is `{generationId, operationId, asyncOperationId, status, source, label}`; **no quote**.
- `apps/server/src/om-tools/creative.ts:43-48` - `om_creative_status` includes `quotedCost` only for the sandbox provider.
- `features/safety/src/state.ts:90-101` - the assessment returns `quoteId/allowanceRevision/dispatchDay/kind/reason`; it does not carry the amount.
- `features/safety/src/confirmation.ts:42-55` - the card is built from `EffectRequest.arguments`; `approvalReviewCopySchema` (`packages/contracts/src/api/index.ts:40-44`) only adds `reviewTitle/reviewFacts`.
- `apps/studio/src/widgets/om-chat/approval-summary.rules.ts:25-30,41-47` - the summary would print `quotedCost` if it were in the card input, but the creative input (`apps/server/src/om-tool-types.ts:47-48`: `prompt, surface, model, rightsEvidenceId, deadlineAt`) has no cost field.
- `apps/studio/src/widgets/workspace-canvas/ui/WorkspaceCanvas.hooks.ts:144-157` - the Generation card's Quote/Estimated/Actual texts come from the `pages` projection, which is never sent (X1).

Impact: acceptance (a) explicitly asks for "quote, then the approval card". Today the quote is not available before the card, and in connected mode it is not available after it either.

### X3 · High · `om_creative_generate` is declared a generic write, not a generation effect

Evidence:

- `apps/server/src/om-tools/creative.ts:19-20` - `effects: ['write']`, `policy: 'write'`.
- `apps/server/src/om-tool-types.ts:66-72` - `toolPolicy` maps `generation` effects to the generation policy; `['write']` yields `write`.
- `apps/server/src/om-tools/dispatch-operation.ts:52-65` - the frozen operation is classified `write` (`:57`).
- `apps/server/src/om-tools/approval.ts:43-46` - only `generation`/`spend` operations go through `safety.prepareApproval`; a write gets a generic confirmation card.
- `apps/server/src/om-tools/invocation.ts:74-100` - `prepareFinancial` (which would bind the quote and reclassify to generation/spend) returns early for a write.
- `features/safety/src/confirmation.ts:95-106` - dispatch authority requires `stored.card.classification === required.classification` (`:104`). A write card cannot authorize a generation/spend dispatch.
- `apps/server/tests/catalog-composition.test.ts:667` - the sandbox path is expected to queue intent "without a card"; `:646` covers the successful worker path.

Impact: the zero-cost sandbox path deliberately avoids a card, but if the allowance assessment ever returns `exact_spend` (over allowance / unknown cost), the later generation dispatch cannot match the write card. This is the structural reason a "quote then approval card" flow does not exist: one tool mixes a free sandbox effect with a financially assessed generation.

`Root:` `om_creative_generate` declares only a `write` effect, so the dispatcher never binds its quote or presents a generation card; the generation assessment happens after approval, where the write card can no longer authorize it.

### X4 · High · Operations cancel/retry has no complete data source or retry authority

Evidence:

- `apps/studio/src/shared/api/snapshot-pages.ts:47-50` - an activity item has `operationId`, `jobId`, `auditId`; there is **no `runId`**.
- `apps/server/src/inbound/owner.ts:225-233` - the server's `rows.activity` are accepted sandbox form subjects, not jobs or runs.
- `apps/server/src/om-tools/assistant.ts:102-108` - the run catalog exposes `om_runs_events` and `om_runs_cancel` only; there is no run list.
- `apps/server/src/runs.ts:22-25,31-38` - durable run rows exist (`om_assistant_runs`), but the owner port is only start/events/cancel.
- `features/jobs/src/scoped.ts:10-16,37-41` - the owner-facing job projection deliberately omits the payload; `cancel` cancels only pending, never-claimed work.
- `features/jobs/src/scoped.ts:65-75` - cancel is a CAS on `state='pending' AND attempts=0`, returning `{cancelled:false}` otherwise.
- No retry tool exists: searching `apps/server/src/om-tools` for retry finds only dispatch/operation comments, no catalog definition.

Impact: (b) cancellation is implementable for jobs by `jobId` and for runs only when a `runId` is known; retry cannot be implemented client-side because the original job input is not exposed and the state machine has no owner-triggered retry.

### X5 · Medium · Dashboard tiles are hard-wired to chat prefill

Evidence:

- `apps/studio/src/widgets/workspace-canvas/ui/Overview.hooks.ts:15-22` - the three actions are `{label, hint, prompt}`.
- `apps/studio/src/widgets/workspace-canvas/ui/Overview.hooks.ts:115` - `press: () => onPrompt({ text: t(action.prompt) })`.
- `apps/studio/src/app/shell/Shell.hooks.ts:138-154` - `openPrompt` sets the chat prefill and opens the chat dock.
- `apps/studio/src/app/shell/Shell.tsx:91-92` - Overview is wired to `onPrompt={shell.openPrompt}`.
- `apps/studio/tests/overview.test.ts:65-84` - the current contract is asserted: clicking a tile opens the editable assistant draft and does not send.

Impact: (c) is an intentional behavior change of a tested contract, not a bug fix. The test must be updated in the same PR (not deleted or loosened).

### X6 · Medium · The media metadata surface is closed at four fields; tags do not exist

Evidence:

- `packages/contracts/src/api/index.ts:85-93` - `mediaItemSchema` has `folderId` (optional, `:87`) but `mediaDetailsSchema` has only `title, alt, caption, credit` (`:90`).
- `features/media-library/src/validation.ts:62` - the feature's `detailsSchema` is the same four optional fields.
- `features/media-library/src/jini-media.ts:85-91` - `updateDetails` forwards only those fields to the CMS metadata write.
- `apps/studio/src/widgets/workspace-canvas/ui/media-admin-port.ts:34-37,57-61` - the Studio port maps only title/alt/caption/credit.
- `apps/studio/src/widgets/workspace-canvas/ui/media-admin.hooks.ts:113,127-133` - the editor hides every `media.editor.*` field but those four.
- `features/media-library/migrations/0001_media_evidence.sql` - OM's evidence table kind is constrained to `provenance, link, cost, crop`; there is no tag table.
- Repo-wide search for `tags` in media contracts/feature/server/Studio returned nothing.

Impact: folders can be displayed and filtered server-side but not managed; tags require new storage, contract, tool and UI.

### X7 · Medium · Every new UI string must be added to a 22-locale dictionary

Evidence:

- `apps/studio/tests/pages-i18n.test.ts:83-92` - every literal `t()` lookup in the scanned folders must exist in the feature dictionary (Spanish is the completeness proxy).
- `apps/studio/tests/pages-i18n.test.ts:118-125` - every locale must have exactly the same key set and placeholders.
- `apps/studio/src/widgets/workspace-canvas/workspace-canvas-i18n.ts` - the workspace-canvas dictionary already carries hundreds of keys per locale.
- `apps/studio/src/app/shell/i18n/studio-dictionaries.ts` - the merged dictionary is assembled from feature dictionaries.

Impact: each new control multiplies into ~22 translations. Plan for one dedicated i18n unit per PR and prefer reusing existing strings where meaning matches.

### X8 · Low · "Activity → Operations" does not map to an existing tab

Evidence: `apps/studio/src/pages/sections/ui/SectionPages.tsx:22-28` defines the Activity page tabs as Leads, Alerts, Activity. `OperationsCanvas` (`apps/studio/src/widgets/workspace-canvas/ui/OperationsCanvas.tsx:12`) serves `measure | connections | plugins | activity`; there is no "Operations" tab. This audit treats the Activity tab as the intended surface.

### X9 · Low · Sample mode cannot exercise the new creative/job tools

Evidence: `apps/studio/src/shared/api/sample.ts:235-253` registers handlers only for add-on/conversation/browser-ish actions; an unknown tool call returns `invalid`. Sample `tool` has no `om_creative_generate`, `om_creative_cancel`, `om_jobs_list` or `om_jobs_cancel`.

Impact: UI tests must inject a custom `StudioApiPort` (as `apps/studio/tests/overview.test.ts:29-63` already does) or the form must show a "connect to the server" state in sample mode like `BrandProfile` (`apps/studio/src/widgets/workspace-canvas/ui/BrandProfile.tsx:11-14`).

## 3. Area A - Creative → Generations

### Findings

- **A1 · High · No "New image" form.** `apps/studio/src/widgets/workspace-canvas/ui/WorkspaceCanvas.tsx:73-81` renders Brand profile and Generations; Generations contains only `CreativeMediaCanvas`. `apps/studio/src/widgets/workspace-canvas/ui/CreativeMediaCanvas.tsx:10-26` has no form or action; `:27-35` is a display card.
- **A2 · High · No quote before the card.** See X2.
- **A3 · High · No cancel control.** `om_creative_cancel` is defined at `apps/server/src/om-tools/creative.ts:31-32`, but searching `apps/studio/src` finds no caller at all. The card has no button.
- **A4 · High · No retry, and no input to retry with.** The generation projection (`apps/studio/src/shared/api/snapshot-pages.ts:9-19`) carries title/brief/status/money/approvalCardId, not the original `prompt/surface/model/rightsEvidenceId/deadlineAt`. A list card cannot reconstruct a safe retry. Retrying with the same operation ID is a replay/conflict (`apps/server/src/composition/creative.ts:147`), and retrying with a new ID is a new charge.
- **A5 · High · The generation list never arrives in connected mode.** See X1.
- **A6 · Medium · Card association is list-only.** `apps/studio/src/widgets/workspace-canvas/ui/WorkspaceCanvas.hooks.ts:151` attaches an approval only when `status === "review"` and the snapshot happens to contain the matching card; `CreativeMediaCanvas.tsx:33` then renders it. There is no in-form operation/card reconciliation like `BrandProfile.hooks.ts:123-156`.
- **A7 · Medium · Sample mode has no creative handler** (X9), so the form needs an explicit sample state.
- **A8 · Medium · Rights evidence has no source.** The tool requires `rightsEvidenceId` (`apps/server/src/om-tool-types.ts:47-48`), but there is no rights-evidence store or picker in Studio. A free-text ID would let the owner assert rights silently; the form must not invent one.

### Fix plan (small independent units)

#### A-1 · Server: add a read-only `om_creative_quote`
- Files: `apps/server/src/om-tools/creative.ts`, `apps/server/src/om-tool-types.ts` (binding method if needed), `apps/server/tests/catalog-composition.test.ts` (or `om-tools.test.ts`).
- Behavior: input is `creativeToolInputSchema`; reuse `binding.prepareEffect` and `binding.safety.assessGeneration`; return `{quoteId, estimated, upperBound, pricingEvidenceId, expiresAt, classification, reason}`. Never persist a generation, enqueue a job or present a card.
- Tests: sandbox returns a USD zero upper bound and `within_allowance`; an expired `deadlineAt` fails; after the call there are zero `creative_generation_request` and `creative.generate` job rows; no card is created.
- Why independent: read-only server tool, no UI or shared contract change.

#### A-2 · Studio: quote step in the form hook
- Files: new `apps/studio/src/widgets/workspace-canvas/ui/NewGenerationForm.hooks.ts`; new test `apps/studio/tests/creative-controls.test.tsx`.
- Behavior: submit prompt → call `om_creative_quote` with the exact input; display server money/classification; keep the quote text and expiry; enable Generate only while the quote is unexpired. Never compute money client-side.
- Tests: exact call sent; "$0.00" and the classification shown; Generate disabled before the quote; expired quote blocks Generate and says to request a new one.
- Depends on A-1.

#### A-3 · Studio: Generate control with inline card
- Files: `NewGenerationForm.hooks.ts`, `NewGenerationForm.tsx`, mount in `WorkspaceCanvas.tsx:79` (Generations tab), export in `apps/studio/src/widgets/workspace-canvas/index.ts`.
- Behavior: follow the `BrandProfile.hooks.ts:123-225` pattern - dispatch `om_creative_generate` once with a new operation ID, read `api.operation`, fetch the exact card with `api.approvalCard`, render `ApprovalCard` inline, reconcile on decision, never blindly re-POST. Keep `generationId` on completion. Sample mode shows the connect notice (like `BrandProfile.tsx:11-14`).
- Tests: exact tool call and input; pending result + card renders; approving sends the exact `ApprovalResponse`; no second POST after an unknown outcome; completed result shows generation ID and status.
- Depends on A-2.

#### A-4 · Studio: Cancel generation
- Files: `NewGenerationForm.hooks.ts`.
- Behavior: call `om_creative_cancel {generationId}` for a pending form-owned generation; display the returned state; never claim a refund; keep succeeded generations non-cancellable.
- Tests: exact call; `state: cancelled` shown; button hidden after success; failure keeps the ID and shows a retryable message.
- Depends on A-3.

#### A-5 · Studio: Retry generation with a fresh identity and quote
- Files: `NewGenerationForm.hooks.ts`.
- Behavior: only after a terminal failed/cancelled state and only with the form-owned input; go back through the quote step; use a new operation ID. Unknown outcomes require reconciliation first.
- Tests: operation IDs differ between attempts; retry re-quotes; no retry while pending/unknown; no reuse of a cancelled operation ID.
- Depends on A-4.

#### A-6 · Server + Studio: project creative generations so list cards can act
- Files (choose one):
  - Option 1 (recommended, architecturally aligned): add optional `pages` to `studioSnapshot` (`apps/server/src/cli/http.ts`), fill `pages.creative` in `readStudioSnapshot` (`apps/server/src/inbound/owner.ts`) using `CreativeRepoPort.list` (`features/creative/src/ports.ts:9-15`), and keep the Studio schema (`snapshot-pages.ts`) as the shape. Add a `creative` projection revision if auto-refresh is wanted.
  - Option 2 (smaller, but splits the read model): a new read tool `om_creative_list` returning bounded `{id,title,status,quote,approvalCardId,request}` rows.
- Tests: server snapshot contains only the owner's bounded generations with no payload leakage; Studio parses it; list cards render in connected mode (`domain-pages.test.ts` gets a connected case instead of sample-only).
- Depends on nothing from A-1..A-5 but needed for list-level controls.

#### A-7 · Studio: list-level Cancel/Retry
- Files: `CreativeMediaCanvas.tsx`, `WorkspaceCanvas.hooks.ts` (attach `api/runtime` to the view like `DraftView` already does at `:33`).
- Behavior: Cancel for pending/review; Retry only when the projected request input is present; reuse A-4/A-5 hooks so there is one implementation.
- Tests: list card cancel/retry use the projected IDs; retry uses a new ID.
- Depends on A-6 and A-4/A-5.

#### A-8 · Studio: i18n for all new strings
- Files: `apps/studio/src/widgets/workspace-canvas/workspace-canvas-i18n.ts` (all locales).
- Tests: `pages-i18n.test.ts` completeness.

#### A-9 · Studio: sample-mode and rights-evidence states
- Files: `NewGenerationForm.tsx`.
- Behavior: sample mode shows "Connect to your workspace server"; rights evidence is an explicit owner-supplied reference with a warning, or a picker once a rights store exists (**owner decision**, see §8).
- Tests: sample renders no form fields; no generate without a rights reference.

## 4. Area B - Activity → Operations

### Findings

- **B1 · High · No job/run controls.** `OperationsCanvas.tsx:56-61` renders an activity card with three code lines; no buttons. `:35` even says recorded approvals do not confirm execution.
- **B2 · High · No jobs list in Studio.** `om_jobs_list` exists (`apps/server/src/om-tools/activity.ts:36-37`) but has no Studio caller; only `om_jobs_get` is used by Measure (`apps/studio/src/pages/measure/model/measure.hooks.ts:44,206`).
- **B3 · High · No runs list and no run identity in activity.** See X4.
- **B4 · High · Retry has no capability or authority model.** See X4; the job payload is not projected, so the Studio cannot re-enqueue the same work.
- **B5 · Medium · Cancel semantics are narrow.** `om_jobs_cancel` only cancels pending, never-claimed jobs (`scoped.ts:65-75`) and returns `{cancelled:false}` otherwise; the UI must explain that, not show a generic error.
- **B6 · Medium · `om_runs_cancel` authority varies.** `apps/server/src/om-tools/assistant.ts:91-100`: a standalone owner gets policy `read` (no card); a run-bound caller gets `exactApproval`. The control must not assume one click always cancels.
- **B7 · Low · Naming.** See X8.

### Fix plan

#### B-1 · Studio: Jobs panel (read)
- Files: new `apps/studio/src/widgets/workspace-canvas/ui/OperationsControls.hooks.ts`/`.tsx`; mount in the Activity tab (`SectionPages.tsx:27` / `OperationsCanvas.tsx:34-38`).
- Behavior: `om_jobs_list {limit: 25}` via `api.tool`; validate output with a local zod schema (`jobId, operationId, handler, state, attempts, availableAt, createdAt`); Refresh and Load more; a failure keeps the rows and shows a message (same style as `AlertsFeed.hooks.ts:103-121`).
- Tests: rows render; exact list call; malformed page rejected intact; failure does not render an empty feed.

#### B-2 · Studio: Cancel job
- Files: `OperationsControls.hooks.ts`.
- Behavior: `om_jobs_cancel {jobId}` through `useAddonOperation` (the tool runs without a card for an owner: `dispatch.ts:263-267`), then refresh. Show `cancelled:false` as "already running or finished; it cannot be cancelled here".
- Tests: exact call; disabled while busy; `cancelled:false` copy; refresh after success.

#### B-3 · Server: owner run list
- Files: `apps/server/src/om-tools/assistant.ts` (new `om_runs_list` read definition), `apps/server/src/runs.ts` (bounded owner-scoped query over `om_assistant_runs`), tests.
- Behavior: return `{runId, status, expiresAt, conversationId}` newest-first, bounded; never return prompts, settings or context.
- Tests: foreign-scope run not listed; bounded page; terminal statuses retained.

#### B-4 · Studio: Runs panel + Cancel run
- Files: `OperationsControls.hooks.ts`.
- Behavior: list via B-3; cancel via the existing `api.cancel({runId, reason:'owner'})` (`apps/studio/src/shared/api/http.ts:342-344`, which already maps to `om_runs_cancel`). Show `requested` vs `cancelled` distinctly (same wording as `session.ts:300-309`).
- Tests: cancel calls the existing port with the run ID; both receipt statuses shown; no cancel for terminal runs.

#### B-5 · Retry (owner decision)
- Options: (i) no retry control; link to chat; (ii) a server `om_jobs_retry` that transitions only failed idempotent handlers to pending with an audit record and a fresh operation ID; never for `reconcile`/`dispatching`/unknown; (iii) a UI "Retry in chat" that opens the assistant without pretending to know the original request.
- Recommendation: (iii) for this item; (ii) is a jobs state-machine feature with its own safety review.
- Tests (for iii): retry opens the assistant; no job mutation.
- Marked **NEEDS** in §8.

#### B-6 · Studio: i18n for the new controls.

## 5. Area C - Dashboard tiles

### Findings

- **C1 · Medium · Tiles prefill chat today** (X5). This is the tested contract (`overview.test.ts:65-84`).
- **C2 · Medium · No shared form-opening mechanism.** `NavigationController.select` accepts only a target (`apps/studio/src/features/navigate/model/controller.ts:49-56`), while tab state is read from the hash query (`apps/studio/src/shared/ui/PageTabs.hooks.ts:16-20,26-43`). Overview and Creative are separate subtrees with no shared dialog state.
- **C3 · High · "Make an ad" has no form to open.** Studio has campaign detail/edit/duplicate/delete (`CampaignDetail.hooks.ts:53-72`) but no campaign creation form; the create tool is `om_campaign_save_local` (`apps/server/src/om-tools/campaigns.ts:33-39`).
- **C4 · Low · The third tile ("See how my ads are doing") is outside the acceptance** and should keep its current chat behavior.
- **C5 · Medium · The existing test must change.** The item authorizes the behavior change, but the plan must update `overview.test.ts:65-84` deliberately rather than delete it.

### Fix plan

#### C-1 · Studio: open the New image form from the Dashboard
- Files: `Overview.hooks.ts`/`Overview.tsx`, `WorkspaceCanvas.tsx`/`PageTabs.hooks.ts` (read a one-time `new` query), or a shared dialog in `Shell.tsx`.
- Recommended behavior: the tile navigates to `#creative?tab=generations&new=image`; the Generations tab opens the shared form once and clears `new` from the hash. This keeps one form instance and gives a deep link.
- Tests: clicking "Create an image or video" reaches Creative → Generations with the form visible; the assistant dock is not opened; the composer draft is unchanged.

#### C-2 · Studio: update the Dashboard action test
- Files: `apps/studio/tests/overview.test.ts:65-84`.
- Behavior: split the matrix: the two changed tiles assert navigation/form; the third tile keeps the prefill assertion (`:86-98` remains valid for setup).
- Tests: no assertion is weakened for the unchanged tile; the changed tiles assert no `api.start`.

#### C-3 · Studio: New campaign form (owner decision on scope)
- Files: new `NewCampaignForm.hooks.ts`/`.tsx`, mount at `#campaigns?new=ad`.
- Behavior: minimal paused save via `om_campaign_save_local {state:'paused', campaign:{...}, dailySpendCap?}` (`campaigns.ts:33-39`), using the existing campaign edit fields (`CampaignDetail.rules.ts`) and media picker (`CampaignDetail.hooks.ts:104-116`). Never deploy or spend.
- Tests: tile opens the form; save sends the exact tool input; no deploy/activate call; validation errors stay in the form.
- If the owner does not want a campaign form in this item, keep the tile as chat prefill and record the deviation. **NEEDS**.

## 6. Area D - Media folders and tags

### Findings

- **D1 · Medium · Folder is read-only in the UI.** `MediaItem.folderId` is in the contract (`packages/contracts/src/api/index.ts:85-88`) and projected by the server (`apps/server/src/inbound/media.ts:20-25`); `om_media_list` can filter by folder (`apps/server/src/om-tools/media.ts:52-57`); the feature query supports it (`features/media-library/src/types.ts:32`); Studio even indexes it for search (`media-admin.hooks.ts:29`) and the search placeholder promises folder search (`MediaLibrary.hooks.ts:43`). But `MediaDetails` has no folder (`contracts api:90`), the feature rejects one (`features/media-library/src/validation.ts:62`), the CMS adapter forwards only four fields (`jini-media.ts:85-91`), and the Studio port/editor drop everything else (`media-admin-port.ts:34-37,57-61`; `media-admin.hooks.ts:113,127-133`).
- **D2 · Medium · No folder create/rename/assign surface.** The only folder write is the PDF Library import (`features/media-library/src/library-files.ts:52-61`, `import-upload.ts:14,32-33`).
- **D3 · High · Tags do not exist at any layer.** No contract field, no column/table (`features/media-library/migrations/0001_media_evidence.sql` fixes evidence kinds), no tool, no UI.
- **D4 · Medium · The Studio list ignores the folder query.** `media-admin-port.ts:43-52` takes `_query` and loads every active and trashed page.
- **D5 · Low · The UI promises folder search but exposes no folder control** (`MediaLibrary.hooks.ts:43`).

### Fix plan

#### D-1 · Contract/feature: allow folder assignment (verify the CMS boundary first)
- Files: `packages/contracts/src/api/index.ts:90`, `features/media-library/src/validation.ts:62`, `features/media-library/src/jini-media.ts:85-91`, `apps/server/src/inbound/media.ts:86-92`, `apps/server/src/om-tools/media.ts:58-60`.
- Behavior: if `updateMediaMetadata` accepts `folderId` (**unverified without node_modules**), extend `mediaDetailsSchema`/`detailsSchema` with an optional `folderId` and pass it through. If not, add a dedicated port method + `om_media_folder_set` tool backed by the CMS folder API (also unverified). **NEEDS** an owner/implementer decision after checking the installed Jini version.
- Tests: memory + SQL service tests; update details with a folder then list with `folder` returns it; invalid folder names rejected.

#### D-2 · Studio: folder filter in Media
- Files: `MediaLibrary.hooks.ts` (find bar/toolbar), `media-admin-port.ts:43-52`.
- Behavior: pass the selected folder into the list query (server filter) or filter loaded rows; show folder chips only when folders exist; keep the two existing tabs.
- Tests: two folders filter correctly; clearing returns all; search still matches filename/caption/folder.

#### D-3 · Studio: folder field in the media editor
- Files: `media-admin.hooks.ts:113,127-133`, `media-admin-port.ts:34-37`.
- Behavior: expose `media.editor.folder` as a select of known folder names; save through `saveDetails`.
- Tests: edit saves the folder with the other details; a refusal keeps the draft (mirror `media-library.test.ts:255-266`).

#### D-4 · Storage decision for tags (**NEEDS**)
- Options: (i) CMS metadata if the installed Jini supports tags; (ii) an OM-owned table, e.g. `om_media_tags(owner_id, workspace_id, media_id, tag, created_at)` with a migration, because OM already owns media evidence tables and the CMS boundary may not support tags.
- Recommendation: (ii) until the CMS API is verified; it keeps tags owner-scoped and doesn't change canonical media.

#### D-5 · Tags service/tool
- Files: `features/media-library/*` (port + service), `apps/server/src/om-tools/media.ts`, migration if D-4(ii).
- Behavior: `om_media_tags_set {assetId, tags}` (bounded list, normalized), include tags in `mediaItemSchema` list output. Tags are owner-scoped metadata, not file content.
- Tests: memory + SQL round trip; duplicate/oversized tags rejected; foreign workspace fails; list includes tags.

#### D-6 · Tags UI
- Files: `MediaLibrary.tsx`/hooks, `media-admin.hooks.ts` (editor field), toolbar filter chips.
- Tests: add/remove tags in the editor; filter by tag; empty and refusal states.

#### D-7 · i18n for folders and tags.

## 7. Suggested PR split and sequencing

| PR | Contents | Depends on |
| --- | --- | --- |
| PR 1 | A-1, A-2, A-3, A-4, A-5, A-8, A-9 (form-only image control with quote, card, cancel, retry) | none |
| PR 2 | A-6, A-7 (generation list) + B-1, B-2, B-3, B-4, B-6 (Operations jobs/runs) | PR 1 for shared form hooks; A-6 before A-7 |
| PR 3 | C-1, C-2, C-3 (Dashboard tiles; C-3 owner decision) | PR 1 for the image form |
| PR 4 | D-1..D-7 (folders and tags) | CMS boundary check |

Independent units inside each PR can land separately; the file sets above overlap only within a unit's own hook/component, so two jobs should not edit the same file concurrently.

## 8. Decisions needed (NEEDS)

1. **Quote surface (X2/A-2):** approve a new read-only `om_creative_quote` tool (recommended), or approve changing `om_creative_generate` to a generation-policy tool with a zero-cost fast path (larger, touches dispatch classification). Do not compute the quote in the browser.
2. **Rights evidence (A8):** where does `rightsEvidenceId` come from for an owner-created generation? Today there is no rights store. Options: explicit owner attestation text, a picker over media provenance rights IDs (needs a read tool), or block the form until a rights surface exists.
3. **"Make an ad" (C3):** build a minimal paused campaign form (`om_campaign_save_local`) or keep the tile as chat prefill? The acceptance says "open those forms"; only the image form is specified.
4. **Retry semantics (B-5):** no retry control / "Retry in chat" / a new server `om_jobs_retry` state transition. The last option needs safety review because it can re-run effects.
5. **Tags storage (D-4):** CMS metadata vs an OM-owned tag table.
6. **Folder assignment (D-1):** depends on the installed Jini CMS API; verify `updateMediaMetadata` accepts `folderId` or add a dedicated folder port.

## 9. Existing tests that the plan will touch

- `apps/studio/tests/overview.test.ts:65-84` - tile prefill contract changes for two tiles (C-2). `:86-98` stays.
- `apps/studio/tests/domain-pages.test.ts:20-34` - sample-only pages; new connected-mode cases are needed for A-6/B-1.
- `apps/studio/tests/media-library.test.ts:233-235` - the exact four-field `saveDetails` object will grow if D-1/D-3 land.
- `apps/studio/tests/pages-i18n.test.ts:83-92,118-125` - every new string must be added to every locale.
- `apps/server/tests/catalog-composition.test.ts:646,667,746,778` - creative sandbox behavior must stay green; A-1 adds a quote-only test beside them.
- `apps/studio/tests/http-api.test.ts:55-72,91-101` - the operation reconciliation pattern the form must follow.

## 10. AI-only capability inventory (no screen today)

| Tool / ability | Existing screen | Note |
| --- | --- | --- |
| `om_creative_generate` | chat only | no page form (A1) |
| `om_creative_status` | chat only | no page caller |
| `om_creative_cancel` | **none** | no Studio caller at all (A3) |
| `om_jobs_list` / `om_jobs_get` / `om_jobs_cancel` | Measure uses `om_jobs_get` only | no jobs screen (B2) |
| `om_runs_events` / `om_runs_cancel` | chat Stop for the current run (`session.ts:290-310`) | no run list (B3) |
| `om_media_list` folder filter | Media list, but studio port ignores the query | D4 |
| `om_media_crop` | none | acceptance allows crop to wait |
| `om_measure_grants_list` / `om_measure_grant` / `om_measure_revoke_grant` | none | `OperationsCanvas.tsx:21` says grant editing awaits integration |
| `om_campaign_save_local` | **none** | campaign edit exists, create does not (C3) |
| `om_allowance_set` / paid-sending limits | Settings allowance controls | good precedent (`GenerationLimit.hooks.ts:37-107`) |
| `om_brand_save_draft` | Creative → Brand profile | good precedent for form + card (`BrandProfile.hooks.ts`) |
| `om_alerts_acknowledge` | Activity → Alerts | good precedent for a list action (`AlertsFeed.hooks.ts:132-150`) |

## 11. Explicitly unverified

- The installed `@jini-ai/cms/media` API for folder/tag metadata (`node_modules` absent). D-1/D-4 depend on it.
- The "unbuilt audit" numbered list; only the prompt references it.
- The `om/demo-fixes-1215` base; this checkout is at `3410b783c` and I did not switch branches.
- Runtime behavior of any plan unit: no tests or builds were run tonight by owner rule.
