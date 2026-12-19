# Assistant dock plan: Jini `bindAssistantDockShell` (2026-12-17)

Scope: planning only, no code. Evidence: `apps/studio/src/widgets/om-chat/` on `om/cloud-1217` (06d8898) and installed `@jini-ai/admin` 0.7.23, `@jini-ai/chat` 0.7.20, `@jini-ai/voice` 0.7.20.
Limit: Tovu is not available in this sandbox (it is a local path on the owner's machine). The Tovu feature list comes from OM's `ADS-memory/todos.md` (entries 2026-12-03) and from what Jini's admin package ships, since Tovu uses Jini's bound dock. Nothing here was compared with Tovu running live.

## 1. Headline: the migration has mostly happened

The brief assumes OM hand-builds its dock. On this branch it does not. `apps/studio/src/widgets/om-chat/assistant-dock.tsx` already calls `bindAssistantDockShell` from `@jini-ai/admin/shell/components/AssistantDock/AssistantDock.binding`. It was added on 2026-12-11 (commits 9fe9530, 9d0a5dd) and it passes the state, pane kit, hooks and deps. Jini's `DockCleanupHeader`, `DockHeader`, `DockLeadingAccessory`, `ChatCleanupPanel`, `ChatSettingsDialog`, `PushToTalkMicButton`, skill-install confirmation and the failure-card hook are all wired. So the todos entries that say OM lacks the dock, the cleanup panel, voice, folder button, skill-install confirmation and failure card (todos lines about 30 and 36, from 2026-12-03) are stale. They need re-verifying by screenshot, then closing.

What is left is trimming OM's own layer to the minimum:
- 41 files, about 3,300 lines in `om-chat/`, plus 197 lines of `chat.css`. Much of it is adaptation to Jini's binding seams (state hooks, i18n, draft memory, history), not a second dock.
- Target: keep only OM-specific behaviour. Realistic cut 25-35% of lines and about half of `chat.css`, and zero imports from Jini internals beyond the binding's published `exports`.

## 2. Jini surface used (exact names)

`@jini-ai/admin/shell/components/AssistantDock/`: `AssistantDock.binding` (`bindAssistantDockShell`, `AssistantDockBinding`, `AssistantDockBindingOptions`), `AssistantDock`, `AssistantDock.state.hooks` (`bindAssistantDockState`), `DockChatPane` (`bindDockChatPane`), `DockHeader`, `DockCleanupHeader`, `DockLeadingAccessory`, `DockSettingsMenu`, `dock-header-rules` (`dockSettingsMenuSections`), `FolderPathButton`, `FolderDrop*`, `AgentFailureCard` + `AgentFailureCard.hooks` (`useAgentFailureSurface`), `SlowRunNoticeCard`, `SubagentsIndicator`, `MessageOverflowModal`, `assistant-dock-i18n`, `chat-display-preferences`, `assistant-runtime-preferences`, `dock.css`; hooks `run-context.hooks`, `assistant-transport.hooks`, `composer-files.hooks`, `composer-discovery.hooks`, `use-chat-display-preferences.hooks`, `use-assistant-runtime-preferences.hooks`, `use-composer-send-stop-guard.hooks`, `use-selected-agent-auth-warning.hooks`, `messages-change.hooks`, `conversation-refresh.hooks`, `execution-config*.hooks`, `byok-runtime.hooks`, `local-cli-selection.hooks`. Plus `@jini-ai/admin/shell/components/ChatFab/ChatFab` and `hooks/use-dock-auto-rail.hooks`, `@jini-ai/admin/shell/hooks/use-assistant-chats.hooks`, `@jini-ai/chat/react` (`ChatPane`, `ConversationList`, `ChatSettingsDialog`, cleanup panel, `createMidRunMessagePoster`, `createTypedAnswerPoster`), `@jini-ai/voice/react` (`PushToTalkMicButton`).

Binding contract (from `AssistantDock.binding.d.ts`): `bindAssistantDockShell({ state: { kit, hooks, deps }, pane: { kit, hooks, deps } }, optionalArgs?)`. Anything with a default (`stateHooks`, `stateDeps`, `paneKit`, `paneDeps`) is optional. The second argument overrides pieces without forking. Host IO, translations, product identity, prewarm and voice policy are explicit ports.

## 3. File-by-file map

R = replaced by Jini, K = stays in OM, T = thin glue, trim only.

| OM file | Lines | Role | Jini replacement / verdict |
|---|---|---|---|
| `assistant-dock.tsx` | 188 | Binds the shell; Studio slots | T. This is the binding call. Keep, but each slot override should justify itself: `StudioPane` (single transport/queue), `StudioHeader` (history search/busy), `StudioTitle` (tooltip), `StudioLeadingAccessory` (folder limit), `StudioSettings` (work mode, API keys), `StudioStatus` (OM status line) are all OM product. `StudioConfirmDialog` (`agentMayConfirm={false}`) is a policy line, K. |
| `OMChatPane.tsx` | 56 | Portal, FAB, `ChatSurfacesProvider` | T. Keep surfaces (`mcpUi`, `interactiveUi`, `a2ui`, `page`). FAB uses Jini `ChatFab`. |
| `OMChatPane.hooks.ts` | 296 | Builds `OMChatPaneModel` | T/K. Trim what `useAssistantDockState` default hooks already do (`useAssistantEmptyState`, `useSelectedAgentAuthWarning`, composer guard). Keep server-owned session, queue and draft wiring. |
| `assistant-dock-state.hooks.ts` | 120 | State hook overrides (execution config, delete confirm, labels) | K for `useExecutionConfig` (OM `api` vs `byok` mapping) and `dockLabels` copy; check `useConversationDelete` against Jini default `useConfirmRequest`. |
| `dock-host.hooks.ts` | 12 | React context sharing OM ports with slots | K (the seam). |
| `dock-chrome.hooks.ts` | 202 | FAB position/storage, i18n adapter, product copy table | R for FAB position (`useFabPosition`, `FAB_EDGE_MARGIN` already used; `fixedFabPosition` pins it, drop drag if unwanted). K for `chatProductCopy` and `translateAssistantLabel` (OM wording: Trash vs delete, folder wording). |
| `om-chat-i18n.ts`, `i18n/` | 18 + dir | OM dictionaries for 4 locales | K. Merge as `hostDictionary` only. |
| `dock-cleanup.ts`, `dock-cleanup.hooks.ts` | 52 + 83 | `ChatCleanupClient` over Studio API (preview token, apply) | K behind Jini's `ChatCleanupPanel` / `useDockChatCleanup` seam. The client is OM's server contract. |
| `DockDisposition.tsx`, `dock-disposition.hooks.ts` | 36 + 97 | Archive and restore (archived/trashed) in the cleanup panel | K. Jini has no archive/restore; OM product. Propose upstream if wanted. |
| `dock-history.hooks.ts` | 36 | Server-side history search/busy for `ConversationList` | K (OM session is server-owned). Candidate for a Jini ask: `useAssistantChats` already exists in `shell/hooks`. |
| `dock-title.hooks.ts`, `dock-title.rules.ts` | 9 + 8 | Rename editor toggle, tooltip text | K, tiny. Becomes unnecessary if Jini's `ConversationTitle` stops repeating label as tooltip (ask). |
| `dock-draft.hooks.ts` | 166 | Draft memory across close, reload; composer focus | K. Jini has no draft persistence across lost start acks (OM-QA-O47). Keep `queuedMessageSelector` coupling in mind. |
| `dock-transcript.hooks.ts` | 180 | `useStudioChatPane`, unconfirmed message retention, failure display | K (server-owned transcript key); partly overlaps Jini `messages-change.hooks`. Review after upgrade. |
| `dock-reply.hooks.ts` | 36 | Reply length preference plus run context | T. Jini `use-assistant-runtime-preferences` and `REPLY_LENGTH_OPTIONS` already used; keep only the storage key and Studio default (`normal`). |
| `dock-composer.hooks.ts` | 53 | Discovery select, messages, auth warning, voice input glue | T. Wrappers over Jini hooks that add OM add-on hints. |
| `dock-addons.hooks.ts`, `DockAddonInstall.tsx` | 37 + 18 | Add-on capability list in composer; install receipt card | K (add-on registry is OM's). |
| `dock-skills.hooks.ts` | 64 | Skill-install confirmation host + install via validated add-on operation | K for `useDockSkillInstall` (OM add-on pipeline). The confirmation UI itself is Jini (`SkillInstallConfirmation`, `useSkillInstallConfirmation`). |
| `dock-folders.hooks.ts` | 77 | Native/Browser folder picker deps, `isDesktopAdmin`, references only (no fs grant) | K. UI is Jini (`FolderPathButton`, `FolderDrop*`, `useNativeFolderPicker`). OM sends references only, by design. |
| `dock-voice.hooks.ts`, `DockMicButton.tsx` | 20 + 10 | Mic button gating, copy | T. `PushToTalkMicButton` is Jini; OM supplies `runtime.voiceInput` (`browserVoiceInput`). Fold both files into one. |
| `cli-permissions.hooks.ts` | 32 | Server-owned CLI permissions into Jini settings panel | K (`useDockAgentPermissions` port). |
| `chat-display.hooks.ts` | 26 | Persist validated display values | K (storage callbacks). Todos note OM can drop `displayExtra` once Jini adds `partAttrs`. |
| `OMChatRuntime.hooks.ts`, `runtime-inventory.hooks.ts`, `runtime.rules.ts` | 101 + 22 + 191 | AI picker, inventory, retry on another AI | K. Picker UI is Jini; the inventory comes from OM's agent/plugin runtime. `retryWithAnotherRuntime` is OM's recovery card ("Try again with another AI"). |
| `ApiKeysDialog.tsx`, `.hooks.ts`, `api-keys.rules.ts` | 115 + n + 137 | API keys dialog in Chat settings | K (OM credentials, no secrets in chat). Check against Jini `use-other-credentials.hooks` and `byok-runtime.hooks` for overlap. |
| `token-paste.hooks.ts` | 48 | Intercept Send to save a pasted token first | K (secret-paste safety); Jini has no async pre-send seam (comment in file; ask). |
| `ChatApproval.tsx`, `approval-summary.rules.ts` | 15 + 97 | Exact approval card | K (policy). Never replace with Jini's confirm card. |
| `A2uiSurface.*`, `A2uiImage.tsx` | 3 files | Chart/A2UI surface host | K (charts). |
| `dock-markdown.rules.ts` | 40 | Heading compatibility for Chat 0.7.9, readable events | R when Chat supports six heading levels (file says remove then). Re-test on 0.7.20. |
| `sandbox-proxy-url.ts` | 10 | MCP-UI sandbox URL under desktop CSP | K. |
| `index.ts` | 6 | Public surface | K. |
| `chat.css` | 197 | Layout grid, FAB, header menus, conversation list, status, approval, keys dialog | Partly R. See section 5. |

Also outside the folder: `features/chat-run` (session, screen-context, page actions) stays; it is the OM server contract. `app/shell/Shell.tsx`, `Tooltips.hooks.ts` hold the dock slot.

## 4. What stays in OM and why
- Server-owned conversation and run state (`features/chat-run`): Jini's own session store is not used (the dock passes `conversationId={null}`, single transport and queue). Needed for audit, approvals and the cloud/desktop split.
- Exact approval cards and `agentMayConfirm={false}`: human-only approval is a hard product rule.
- Credentials: API keys dialog, token-paste guard, redaction (`redactChatText`).
- Add-ons/skills install through OM's validated operation.
- Archive/restore disposition, work mode (watch preference), folder references without filesystem grant, OM wording, four locales.

## 5. `chat.css`: what can go
The Jini `dock.css` (979 lines) and `themes/default/chat.css` already style the header, conversation menu/list, settings menu and message list. OM re-declares about 45 lines of `.jini-conv-*` and `.jini-dock-settings-menu` rules (lines about 60-94) and settings dialog tokens. Plan: delete each block, screenshot at 380px and 900px, restore only values that visibly differ, and express them as token overrides (`--jini-*`), not selectors. Keep: grid column, FAB position, `om-chat-*` status/recovery, approval, `om-keys-dialog`, the jump-button pin, and the runtime popover token mapping (OM theme). Result about 100-120 lines. The brief's "no pixel hand-tuning" lesson from the todos: change CSS values only.

## 6. Tovu chat features OM lacked (todos 2026-12-03) and current state

| Feature | In OM now | Source | Take it? |
|---|---|---|---|
| Cleanup panel | Wired: `ChatCleanupPanel`, `ChatCleanupSelectionActions`, OM client with preview token, plus archive/restore | `dock-cleanup*.ts`, `DockDisposition.tsx` | Done. Verify: age filter, confirm text says Trash, active chat never deleted. |
| Voice input | Wired: `PushToTalkMicButton` when `runtime.voiceInput` exists (`browserVoiceInput` in browser adapter) | `DockMicButton.tsx`, `dock-voice.hooks.ts`, `voiceInputEnabled: true` | Done. Verify on desktop (mic permission in Electron) and e2e with a fake transcriber. Needs a speech backend decision for hosted. |
| Folder button | Wired: `FolderPathButton`, `FolderDrop*`, native picker (desktop `omDesktopFolders.pickFolder`, browser `showDirectoryPicker`), 10-reference limit | `dock-folders.hooks.ts` | Take, as references only. OM does not grant filesystem access, so keep the OM copy that says so. |
| Skill-install confirmation | Wired: `SkillInstallConfirmation` + `skillInstallConfirmationHost`; install goes through OM add-on operation | `dock-skills.hooks.ts` | Take. Tied to the add-on trust rules: show what the skill can do before install; sample/unavailable states refuse. |
| Agent failure card | Wired via the default `useAgentFailureSurface` / `FailureSurfaceProvider`, plus OM's `recovery` ("Try again with another AI") | `assistant-dock-state.hooks.ts`, `dock-transcript.hooks.ts`, `StudioStatus` | Take. Check for duplicate cards (Jini's and OM recovery). Pick one; OM recovery is the one that switches runtime. |
| Cost/usage line, slow-run notice, subagent indicator | Jini defaults present (`SlowRunNoticeCard`, `SubagentsIndicator`); OM hides the subagent info tip | binding defaults | Keep defaults. |

Because these are all already wired, the risk is "wired but unproven". Add one e2e scenario per feature (fake services only), then close the todos entries.

## 7. Migration steps (small commits, each with a test first)
1. Re-verify: run desktop dev, screenshot the dock at 380px, compare with the owner's Tovu screenshots (`codex-runs/2026-10-24-jini-upgrade/owner-feedback-2254.md`). Update todos: close lines about 25, 30, 36; keep the genuine opens (O29 gear menu items, O47 draft, B6 browser handoff link, the 15s abort that empties the dock).
2. Write failing e2e/unit tests for the five features above in `development/e2e` (cleanup, mic with fake source, folder reference chip, skill confirm, failure card + retry another AI).
3. Remove duplicates in `chat.css` in blocks (section 5). One commit per block, screenshot each.
4. Fold `DockMicButton.tsx` and `dock-voice.hooks.ts`, `dock-title.*` into their callers; delete `dock-markdown.rules.ts` if Chat renders six heading levels.
5. For each OM hook that wraps a Jini default (`dock-composer`, `dock-reply`, parts of `assistant-dock-state`), delete it and pass nothing; the binding's `Defaulted<...>` types make the default optional. Run the studio tests for `om-chat`, typecheck and lint for `@open-marketing/studio` only.
6. File Jini asks (section 8) rather than patching around them. Never fork Jini.
7. Optional last: move `OMChatPane.hooks.ts` queue/draft logic into `features/chat-run` behind a port so the widget is pure view.

## 8. Asks to Jini
- `ConversationTitle`: tooltip separate from label (removes `StudioTitle`).
- Async pre-send seam on the composer (removes `token-paste` Enter/Send capture).
- Draft persistence across lost start ack, or an exposed draft store port.
- Archive/restore in `ChatCleanupPanel`.
- `ChatSettingsDialog` `partAttrs` (already filed per todos).
- Dedupe: one failure surface (Jini card) with an injectable "retry on another AI" action.

## 9. Risks
- Version drift: the binding uses 20+ deep paths of `@jini-ai/admin` and OM pins 0.7.23 / chat 0.7.20. A Jini minor can move a deep export; pin and run the studio dock tests on every Jini bump.
- OM's dock is not yet at parity visually until screenshots confirm. Do not change CSS values without them.
- Slot overrides (`StudioPane` passes `conversationId={null}`, unsets `agentControl`, `deliverTypedAnswer`, `runtimeAccess`) disable Jini seams on purpose. If a Jini upgrade changes those prop names, silent regressions are possible. Keep a test that asserts the OM transport is the only one.
- Known open dock bugs (todos): O29 gear menu items, O47 draft after lost ack, B6 handoff link, 15s abort empties the dock (`shared/api/http.ts`). Fix these first with reproducing tests; they are not migration work but they sit in the same files.
- Electron: mic permission, folder bridge `omDesktopFolders`, CSP sandbox for MCP-UI. Each needs a desktop-build check in CI.
- Effort: steps 1-6 about 5-7 days; step 7 optional 2-3 days.
