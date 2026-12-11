# 14 — Create a paused campaign from Studio

## 1. Jini reuse and gaps

Verified against Studio's installed Jini 0.7.11 (the pin on main) and checked against Jini's CAPABILITIES.md. No dependency bump is part of this plan.

| Need | Published export and installed evidence | Decision |
|---|---|---|
| Form controls | `@jini-ai/ui-kit/react`: `TextField`, `Select`, `Button`, `Notice`, `Spinner`; `apps/studio/node_modules/@jini-ai/ui-kit/dist/react/index.d.ts` | Reuse the primitives in an ordinary form. The published `@jini-ai/admin/forms/react` module (`apps/studio/node_modules/@jini-ai/admin/dist/forms/react/index.d.ts`) edits site form definitions/submissions through admin ports, not product records. Don't mount that module. |
| Dialog | `@jini-ai/ui-kit/react`: `Dialog`; same installed path. Admin's `ConfirmActionDialog` is exposed at `@jini-ai/admin/shell/components/ConfirmActionDialog`, verified in `apps/studio/node_modules/@jini-ai/admin/dist/shell/components/ConfirmActionDialog.d.ts`. | Use `Dialog` for the editor, the existing Campaign Detail/Jini leave guard for unsaved changes, and the existing OM approval card to authorize external effects. Admin's confirmation markup is for confirmation only, not a form or a second approval authority. |
| Daily-limit input | `@jini-ai/ui/number-stepper`: `NumberStepper` and `useNumberStepper`, `apps/studio/node_modules/@jini-ai/ui/dist/features/number-stepper/index.d.ts` | Reuse for positive, currency-aware amounts when exact minor-unit conversion is supported by the existing money helpers. Other fields are plain inputs. One screen does not need a multi-step wizard. |
| Form semantics | No published admin form that maps the OM neutral launch plan and validates a chosen account's manifest declarations. | **OM-only** — derive offered fields in a pure adapter, and compose the existing controls. **Ask Jini upstream** only if another product needs the same generic bounded capability-to-field adapter. Don't build a generic framework here (rules 2 and 8). |

## 2. Design

### Studio

1. On the Campaigns list or its empty state, show one primary button, **New campaign**. The dialog says “Save it here first. Nothing is sent and nothing spends.” Ask for a name and a goal. Preselect the sole eligible connected account, if any. With multiple accounts require an explicit choice or **Choose later**. Never infer a target from a previous campaign or from a vendor name.
2. Read the eligible account, supported neutral goal/fields and, where known, currency/timezone from the server's installed-plugin/ad-account projection. Render only bounded, recognized neutral field descriptors. Start with the smallest supported neutral goal (Traffic where supported) and account timezone if known. No fake billing facts, no assumed dates or money. If existing save validation requires a schedule, prefill visibly with a clock-injected workspace “today” and a short, editable local planning window, using the existing schedule/date conversion. “Daily limit” is optional and empty until entered. Never set a spend amount on the owner's behalf. Do not imply the local guard is a vendor-enforced hard daily cap.
3. **Save paused here** sends the existing paused-local payload. No account, image or destination is required when the existing local schema permits omission. If no account is connected or account fields cannot be read, keep the local-save path available, name the missing prerequisite, and link to Connections only for sending later. Fields no longer supported after an account change are discarded with a short explanation, never silently submitted. Preserve entered values on validation errors and suppress duplicate submits with one operation ID per attempt. Only a confirmed receipt opens Campaign Detail and refreshes the list. Show “Saved here · Not sent” and the same missing-item checklist as Campaign Detail. Use existing accessible focus return and labelled controls, with tooltips only for icon-only controls or useful extra information.
4. Detail owns subsequent editing, **Send paused**, and **Approve and launch**. Existing deployment still starts remotely paused and has its own exact card. Existing activation verifies live readiness and has a separate exact spend card. A cancelled card leaves the campaign local or paused as appropriate. Never couple these actions to Save, bypass guarded dispatch, or depend on queue entry 11 for the new form (rules 6, 10–12).

### Chat, HTTP and CLI

| Tool | Input → output | Authority |
|---|---|---|
| Existing `addons_list` and `integrations_list` | Existing page/scope inputs → installed plugin metadata and connected accounts. Start here for account ID and label. | Read-only, no credential values. |
| Proposed `om_campaign_create_options`, only if existing reads cannot project supported fields | `{ connectionId, accountId }` → account label, bounded neutral goal/field descriptors, optional known currency/timezone. Filter to one admitted owned account and its declared paused-deploy capability. No remote call on form load. | Read-only; same projection for Studio and assistant. |
| Existing `om_campaign_save_local` | `{ state: 'paused', campaign, dailySpendCap? }` → saved local campaign receipt and ID. Use the real tool, not the legacy synthetic `om_campaign_create_paused`. | Existing local-write policy. No new card for a purely local save. |
| Existing `om_campaign_get_local`, `om_campaigns_get` | `{ campaignId }` or `{ id }` respectively → local record or detail, state, revision and readiness. | Read-only. |
| Existing `om_campaign_deploy_paused`, then `om_campaign_activate` | Deployment takes the saved campaign ID and returns the existing grouped review/operation and reconciliation result. Activation takes campaign ID and confirmed paused deployment operation ID, then returns the existing exact card and operation status. | Existing exact server cards; no auto-deploy or auto-activate. |

For “make me a new Google campaign,” chat resolves the user's term against installed plugin/account labels (no vendor switch in core), gathers the same minimum fields and saves locally paused. It explains what is missing and only opens the existing card if the owner asks to send or start. Studio and CLI use the same authenticated `POST /api/tools/call` envelope; preserve `GET /api/tools/describe/:id`, the operation/card/answer routes, and `GET /api/campaigns/:id` for selection refresh. CLI examples are `om tools show om_campaign_save_local` and `om tools call om_campaign_save_local --input-file draft.json`, then the existing approval and operation commands if sending was explicitly requested. No new direct mutation endpoint or alternate CLI policy.

When shared `reviewCopy` is available, build it from frozen server intent, not client copy. Use “Send paused to ad platforms” with campaign, destination account, schedule and “Nothing spends yet”; activation uses “Approve and launch” with verified account, campaign, daily limit/currency, flight and exposure. Keep the existing grouped and activation review and argument digest unchanged. Because entry 1 is currently NEEDS, the create form can use the shipped cards without the additive copy builder until that seam lands. Preserve server-derived controls and exact confirmation (rule 10).

## 3. File list for the later build

| Layer | File | Work |
|---|---|---|
| Studio | `apps/studio/src/widgets/workspace-canvas/ui/WorkspaceCanvas.tsx` | Mount the accessible launch button beside the campaign list and empty state. |
| Studio | `apps/studio/src/widgets/workspace-canvas/ui/CampaignCreateForm.tsx` | New dialog composed of Jini controls and the existing selection/operation feedback. |
| Studio | `apps/studio/src/widgets/workspace-canvas/ui/CampaignCreateForm.hooks.ts` and `CampaignCreateForm.rules.ts` (same directory) | New controller for scoped options, stable submit, leave guard and selection, plus pure neutral-draft mapping and field visibility. Keep functions out of JSX bodies (rules 4, 5 and 7). |
| Studio | `apps/studio/src/widgets/workspace-canvas/workspace-canvas-i18n.ts` | Add plain labels and empty/error states. |
| Server, only for missing projection | `apps/server/src/om-tools/campaign-create-options.ts`, `index.ts` and `input-examples.ts` (same directory) | New read-only tool plus registration/example using injected, bounded account and manifest readers. |
| Server | `apps/server/src/om-tools/campaigns.ts` | Clarify paused local save discovery and enforce host-side scope for any supplied account choice, without requiring a vendor lookup for local-only drafts. |
| Server, after entry 1 | `apps/server/src/composition/campaigns.ts` (use the existing bound deployment definition) and `apps/server/src/composition/campaign-activation.ts` | Add only the frozen review builders if equivalent shipped card summaries are insufficient. |
| Wire, conditional | `packages/campaign-wire/src/index.ts`, `packages/campaign-wire/tests/create-options.test.ts` | Integrator-owned bounded options DTO and boundary tests, only if needed. |
| Test | `development/e2e/scenarios/campaign-create-form.json`, `campaign-create-chat.json` (same directory), `apps/studio/tests/campaign-create-form.test.ts`, `apps/server/tests/campaign-create-options.test.ts` | New red-first coverage listed below. |
| Docs | `content/agent-plugins/om-playbook/skills/om-playbook/references/routing-map.md` | If present and a new read tool is added, append its one route row; otherwise improve the existing catalog description only. |

No deletes. No new repository or runtime service. Preserve Campaign Detail, the `features/campaigns` service/validation and the memory/SQL conformance suite (rules 1, 3, 6 and 13).

## 4. Data and contracts

- Reuse `saveCampaignLocallySchema`, the neutral campaign shape, existing local daily-limit money type, existing outcome envelopes and activation evidence. No new persisted fields, tables or migrations.
- **Gemini schema review, conditional**: if public reads don't already carry it, add one closed, bounded campaign options DTO and one read-only tool. Allowlisted neutral field IDs plus eligibility/requiredness only, never arbitrary JSON Schema, vendor dispatch parameters, secrets or untrusted instructional copy. Prefer existing option/label metadata from each manifest. If an extension is necessary, add only optional declarations to the launch-capable plugin manifests, with one fixture and the shipped plugins' per-capability data. Gemini should confirm where that extension is parsed, that it binds to the host-selected account, and that absence preserves local-only save (rules 2, 9, 11).

## 5. Tests, written and observed red first in the later build

| First test | Current expected result | Proof |
|---|---|---|
| `development/e2e/scenarios/campaign-create-form.json` | Red: no New campaign action. | Owner can save without an account, open Detail, and see local paused status. A second fixture supplies a compatible account and checks option filtering, visible defaults, exact separate Send/Activate cards, cancel and zero outbound effects on Save. Run web and desktop with fixtures. |
| `development/e2e/scenarios/campaign-create-chat.json` | Red for parity of manifest-derived options and exact handoff; the existing bare local-save tool may already pass. | Script an assistant request and verify scoped resolve → local save → optional pause-deploy card only on explicit follow-up. Refuse unknown accounts and assert no vendor call before authorization. Reuse the fixture setup from `campaign-incomplete-draft.json` and `c1-google-campaign.json`; no live model or vendor. |
| `apps/studio/tests/campaign-create-form.test.ts` | Red: UI and submit controller absent. | Focus/labels, option change, partial drafts, retry preserving state, and duplicate click binding. |
| `apps/server/tests/campaign-create-options.test.ts` | Red if new projection/validation is needed. | Manifest bounds, account membership, unauthenticated/unbound refusal, equivalent CLI/HTTP/tool result, and local save not enqueueing a dispatch. |
| `features/campaigns/tests/save-local.test.ts`, `development/e2e/scenarios/campaign-detail-edit.json` | Baseline green; regression repeat. | Persisted revision, missing items and existing launch gates are unchanged. |

For the D09/D10 bug handoff draft: symptom — owner cannot create a campaign by form. Why 1: list has no create action. Why 2: current leaf renders existing campaign detail. Why 3: local save is exposed as a catalog tool, not through that leaf. Why 4: the edit controller requires an existing ID/revision. Why 5: the create form never received a mounted caller of the existing paused-local path. **Root: Studio did not expose the shipped paused-local save as a campaign creation flow. Layer: app.** Verify this chain against the future red E2E and carry it and a `Root:` line into the fix commit.

## 6. Risks

- A live provider may require data the local form does not have. Save locally; leave missing-required cues and let existing deployment validation explain how to send. Never invent eligibility, currency, political disclosures, limits or account identity.
- Arrival of later queue branches can change review builder names or route ownership. Refresh main and reuse the actual shipped contracts. If entry 1 is still parked, keep shipped card rendering without making a second seam.
- Exact review could be weakened by making Save imply Send. Keep the labels and server operations separate, test red-first, and assert no job, charge or external call on Save.

## 7. What is cut, estimate and delivery

Cut a wizard, template library, provider-specific controls in core, creating during onboarding, budget recommendations, multiple destinations at creation, new save endpoints, and any activation shortcut. Estimate **+250 to +350 net production lines** (excluding tests, docs and lockfile). Job A verifies and, if necessary, exposes the one scoped options read and closes chat/HTTP/CLI parity. Job B builds the Studio form, reuses Campaign Detail and the shipped card, and runs the shared fixture E2E. If current reads already suffice, combine both into one job.

## 8. Needs

None blocking plan review. Claude can trim the form and conditional projection. Gemini reviews any new options DTO/manifest declaration before implementation. Optional review-copy wiring follows entry 1 and does not block the form.
