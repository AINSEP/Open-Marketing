# Trim: themes, tabs and page tools, 2026-11-05
Read-only review of source and installed packages; nothing was run. U = apps/studio/src, S = apps/server/src.

## Verdict: APPROVED WITH CUTS
The direction is right. The demo is about 150 lines plus one theme, not 450-750, because Jini's `TabBar` and OM's tab CSS already fit. Admission widens with one attribute and one line in `admitted`. **Blocker the plan and brief do not list:** UI-PARITY is live in worktree om/ui-parity, editing app/shell, pages, workspace-canvas and styles.css, and may rename classes a theme would target. Start the demo after it merges.

## Wrong or missing claims
Confirmed: `useTabBarKeyboard`, `resolveTabBarTabIndex`, `tabHandleProps`, `TabBar` (`@jini-ai/ui/tab-strip`) and `agentHandle` (`@jini-ai/agentic`), all 0.6.19; tokens test (theme-pack.test.ts:81); hash routing (controller.ts:29,53); allowlist (page-actions.ts:37, composition/index.ts:57,69); write policy on page.click/fill/select/navigate (S/ui-tools.ts `policy: capability.risk`).
1. **"Reuse `data-jini-part`" fails.** It exists only in Jini's ui-kit source, not in installed `@jini-ai/ui`, and ui-kit is not a Studio dependency.
2. **No `PageTabs` yet.** styles.css:566-567 already styles `[role=tablist]`/`[role=tab]` from tab tokens, and `TabBar` renders those roles. Only `aria-controls` is lost; name the panel with `aria-label`.
3. **`TabBar` carries no extra attributes** (only `handle`), so a helper cannot mark its tabs. Admission must accept `[role=tab]` itself.
4. **No location model or contract change for tabs.** Split on `?` in the controller; the browser port keeps its shape. Today `?tab=` is worse than ignored: on load the page falls back to Overview.
5. **Do not add `appearance` to `navigationTargetSchema`.** Zod 4 enum records are exhaustive, so S/cli/http.ts:22 and S/inbound/owner.ts:142 break, as does the `never` switch in WorkspaceCanvas.tsx. Add it to `studioNavigationTargetSchema` only.
6. **The Appearance link would do nothing.** Shell.hooks.ts:157 casts non-add-on targets and `select()` refuses them: return `undefined` unless `navigationTargetSchema` accepts the target. `canvasTarget` needs the same check, or Shell.tsx:26 shows "Opening your workspace…" forever.
7. **`pages/measure/ui/MeasureWorkspace.tsx` is the wrong layer.** No page imports another page; compose in app/shell. `AlertsFeed` is not yet exported from widgets/workspace-canvas/index.ts.
8. **Third Measure block omitted.** Shell.tsx:26 also mounts WorkspaceCanvas under Measure (grant, reports). Show it under Results only.
9. **`appearance.hooks.ts` needs no edit** for a shipped theme. **The tokens test need not weaken:** class rules go in a separate file with their own test.
10. **Media tabs have no data:** snapshot assets have no kind field (U/shared/api/validation.ts:25).
11. **Widening admission widens old grants.** An Always allow given when only Appearance was writable still matches, since revision `a5-1` is unchanged (om-tools.ts:563). Bump it.
12. **Upload is overstated** (500-800). It follows S/inbound/chart-assets.ts (113 lines). Estimate 300.

## Native controls: what now, and how admission widens
**The plan is right for OM today.** Default-on tagging in Jini primitives reaches nothing here, because Studio's controls are native. Hand-tag through a helper now; default-on waits for Jini and for any OM move to those primitives.
**Smallest mechanism:** `U/shared/ui/agent-controls.ts`, under 15 lines: `agentControl({ handle, label, role }, { local: true })` returns `agentHandle(...)` plus `data-om-agent-local` when local. Rows use existing `agentHandleSegment`. In `admitted`, resolve the element first, keep the `closest(...)` exclusions, then:
```ts
const LOCAL = 'input[data-om-agent-local],select[data-om-agent-local],textarea[data-om-agent-local],button[data-om-agent-local],summary[data-om-agent-local],[role=tab]';
if (input.write && !element.matches(LOCAL)) throw new Error('Use the OM catalog for this business action');
```
- **Default deny.** Untagged and non-local controls refuse, including Leads select (`setLeadStage`) and anything in approval, chat, A2UI or private subtrees.
- **`local: true` rule:** the handler changes only React state or runs a read-policy tool. Measure Load (`om_measure_results`) is local; Refresh (`om_measure_refresh`, write) is not.
- **Native tags only.** The `matches` list stops a tagged wrapper adopting an untagged child. COMMON §13 trigger: Jini's driver enforces this.
- **Business controls** may be tagged without `local` for discovery. A refused click sends the model to the catalog and its exact card (`om_leads_set_stage`, `om_measure_refresh`, `om_brand_save_draft`).
- **Why an attribute despite the plan's objection:** only trusted code renders in the admitted root (`dangerouslySetInnerHTML` is checked-in icons; A2UI and chat are excluded), and a forged tag only clicks its own forged element. It also deletes the Set in composition.
- **Rejected:** blocking API calls during an agent click. A handler that awaits first escapes the window, so it fails open.
Every write still needs a server card or grant; spend keeps its exact card; agents cannot answer approvals or reach secrets.

## Final jobs (briefs: cloud-only tests, typecheck/build allowed, no indexing, COMMON verbatim, Jini capability map)
**D: Demo, 90m, after UI-PARITY merges.**
- packages/contracts/src/api/index.ts (one literal in the studio union); U/shared/navigation/index.ts (Appearance in ROUTES and SYSTEM, new Lucide icon; preserve J5's uncommitted edit).
- U/features/navigate/model/controller.ts (split on `?`, stateless `getTab()`, `selectTab({ tab })`); U/composition/adapters/browser.ts (`write` takes optional tab, bounded `^[a-z][a-z-]{0,31}$`).
- U/app/shell/MeasureTabs.tsx +, MeasureTabs.hooks.ts + (Results, Tracking setup, Alerts; handles `measure-tab-*`; mount only the active panel; unknown tab means Results); Shell.tsx, Shell.hooks.ts (claims 6, 8; Settings keeps Events); AppearancePicker.tsx (seventh theme).
- U/widgets/workspace-canvas/index.ts, ui/WorkspaceCanvas.tsx (export AlertsFeed; drop it from Activity); U/styles.css (at most 3 lines of tab rules).
- U/themes/soft-lime.css + (tokens, both schemes), soft-lime.parts.css + (40 lines max), index.css, registry.ts.
- apps/studio/tests: navigation.test.ts, theme-pack.test.ts, shell.test.ts:260, any theme-list assertion.
- **Theme: mostly tokens plus a few parts.** Tokens give warm grey surfaces, heavy radii, pill tabs, lime primary. Parts give the lime frame, rounded canvas, white inactive pills, compact rail, using existing classes (`.shell`, `.sidebar`, `.workspace-main`, cards, `[role=tab]`). No new part attributes. Lime in `--jini-primary` only; `link` and `accent-strong` must pass the AA test, so use dark olive.
- Parts test: selectors start `:root[data-admin-theme="soft-lime"]`; none names `approval`, `om-chat`, `agent-private`; no `!important`, `url(`, `@import`.
- Accept by screenshot: Measure in all seven themes; approval card readable under Soft Lime; `#measure?tab=tracking` survives reload and Back.

**A: Agent controls on Measure, 60m, after D and the chat job's release; never alongside J2.**
- U/shared/ui/agent-controls.ts +, index.ts; U/features/chat-run/model/page-actions.ts (admission); U/composition/index.ts (delete `localWriteHandles`).
- Tags: U/app/shell/AppearancePicker.tsx, MeasureTabs.tsx if needed, U/pages/measure/ui/MeasurePage.tsx, U/pages/tracking/ui/TrackingPage.tsx, U/widgets/workspace-canvas/ui/AlertsFeed.tsx. Check each tool's policy in S/om-tool-coverage.ts before marking local.
- S/ui-tools.ts (bump revision; O3 if approved); S/om-tool-coverage.ts:96 if O3.
- apps/studio/tests/browser-tools.test.ts:80, agent-controls.test.ts +: with a recording API, drive every local handle and assert no write call; Refresh, Leads select, approval and private controls refuse. Agent path: navigate, click tab, fill, Load.

**R1: Tag rollout, 90m, after A.** About 60 handler sites: U/app/shell/{Shell,Events}.tsx; U/pages/leads/ui/LeadsPage.tsx (no `local`); U/widgets/workspace-canvas/ui/{BrandProfile,CampaignSafetyCanvas,CanvasEmptyState}.tsx; U/pages/addons/ui/{PackagePages,IntegrationsPage,ConversionGrants,MessageComposer}.tsx; agent-controls.test.ts. Fields local; save, send, install, delete not. Private forms stay untagged.

**R2: Tab rollout, 60m, after D, not alongside R1.** U/shared/ui/PageTabs.tsx + (second consumer justifies it; MeasureTabs moves on). Campaigns: Drafts, disabled Live and Stopped. Contacts route: Leads, disabled People and Forms; Leads leaves Activity. Files: U/shared/navigation/index.ts, contracts studio union, U/app/shell/Shell.tsx, Shell.hooks.ts, U/widgets/workspace-canvas/ui/WorkspaceCanvas.tsx, tests.

**U: Upload, 90m, last, after O1; no Jini wait.** Existing Agent Plugin: `plugin.json` plus `theme.css`, `adminTheme` under the OM extension; `om addons` installs and enables.
- S/admin-themes.ts +, S/inbound/admin-themes.ts +, S/composition/addons.ts, S/inbound/owner.ts; packages/contracts/src/themes/index.ts +, src/index.ts.
- U/shared/ui/appearance.hooks.ts, U/app/shell/AppearancePicker.tsx, U/shared/api, U/composition/index.ts (link lifecycle, `data-theme-source=uploaded`), U/themes/contract.md + (stable classes).
- Validation: 64 KiB cap; selectors scoped to the pack id; reject backslash, `url(`, `image-set(`, `src(`, `@import`, `@font-face`, `http`, `!important`, `content:`, and selectors naming approval, chat or private. Regex on comment-stripped text, fail closed. Packs are owner-trusted; this is not a security boundary.
- **Approval card, smallest protection:** about 8 lines in U/styles.css. Under `:root[data-theme-source=uploaded]`, literal readable colours with `!important` on `.approval-card`, descendants and buttons, plus `opacity:1`, `visibility:visible`. Themes cannot use `!important`; literals defeat bad tokens; shipped themes keep their look. A hostile ancestor rule can still hide it.

## Cuts
- `PageTabs` in the demo; `page-tabs.hooks.ts`, `page-tabs.css`, `studio-location.ts`; contracts location model; `themes/contract.md` in the demo.
- Agent page IDs (`measure-results`) and panel acknowledgement: navigate, then click the tab.
- Hidden panels: only the active one mounts. Cost: Measure's draft filters reset on tab switch.
- `MeasureWorkspace.tsx`; 150-250 lines of agent plumbing (now 15); Jini `publication` option (stale on re-render); tool hints on refused clicks.
- Live UI refresh after a catalog write: later. Media tabs: no kind data. Add-ons tabs: O4.
- Vertical tabs, saved layouts, drag, page creation, AG-UI, WebMCP, a new theme CLI command (`om addons` covers it).

## Order
1. Now: nothing from this plan. Live: chat parity, J3b, UI-PARITY.
2. UI-PARITY merges, then **D**. No file shared with J1-J4 (J1 edits contracts/agent and contracts/index.ts; D edits contracts/api).
3. Chat job releases page-actions.ts, composition/index.ts, browser-tools.test.ts. Then **A** and J2 one after the other, either order.
4. **R1**, then **R2**; **U** after O1.

## Jini requests for tovu-23 (none block)
1. `TabBar`: `tabId`/`panelId` linkage and per-tab attrs. Trigger to add `aria-controls` and drop `[role=tab]` from `LOCAL`.
2. Driver: private and human-only boundaries on wrapper adoption; refuse hidden, inert, `aria-disabled` writes; semantic secret flag. Trigger to drop OM's `matches` guard.
3. Default-on handles, `agentKey`, `AgentScope` in shared primitives, per the audit.
4. `@jini-ai/ui/theme` pack validation and removable stylesheet, only if Tovu admin wants uploads (rule of two).

## Owner decisions
- **O1 Themes with JS?** Recommend CSS-only; unrestricted plugins already cover code. Blocks U only.
- **O2 Class selectors beyond tokens?** Recommend yes, scoped, never on approval, chat or private surfaces.
- **O3 `page.navigate` without a card?** Today each page tool asks once per chat or Always allow. Recommend `read` policy for navigate only: it moves the owner's view through an allowlist with no outside effect. Click, fill, select stay `write`.
- **O4 Add-ons tabs?** Recommend no; the sidebar already shows those divisions.
- **O5 Empty tabs?** Recommend disabled Live, Stopped, People, Forms: shows the divisions without fake pages.

## Not verified (briefs check these)
`TabBar` under OM's global `button` border (expect a small CSS fix). A refused page write reaching the model with its message intact. Read policy of `om_web_events_snippet` and `om_tracking_readiness`. UI-PARITY's final class names (no commits when read).
