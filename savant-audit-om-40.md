# Item 40 audit: replace OM's hand-built chat dock with Jini's bound AssistantDock

Plan/audit only. No source file was changed. Audited checkout: `e6a6491a3` (= `origin/main`, branch `savant/om-40-c1215`).
Evidence below is file:line in this checkout. `apps/studio/node_modules/@jini-ai/admin` was read from the
pinned install (`@jini-ai/admin` 0.7.23, `apps/studio/package.json:26`) to confirm the exported binding;
`node_modules` is gitignored and no workspace source was touched.

## 1. Executive summary

The premise in `ADS-memory/todos.md:30` ("OM hand-assembles the Jini dock: own header + 175-line
chat.css instead of Tovu's bound dock") is **partly stale**. On this checkout OM already composes the
dock through Jini's binding:

- `bindAssistantDockShell(...)` is called at `apps/studio/src/widgets/om-chat/assistant-dock.tsx:39-65`.
- The header is Jini's `DockCleanupHeader` + `DockHeader` (`assistant-dock.tsx:85-94`, `:61-62`);
  OM no longer has a from-scratch header.
- `chat.css` is now 192 lines (`apps/studio/src/widgets/om-chat/chat.css`), and it already carries
  overrides for Jini chat 0.7.20 (`chat.css:176-192`) while the pinned chat package is 0.7.20 and
  admin is 0.7.23 (`apps/studio/package.json:30,26`).

What is genuinely left of the "hand-built" dock:

1. **A binding bypass in the pane layer.** `StudioPane` spreads Jini's bound `ChatPane` props and
   then overrides/disables six of them (`assistant-dock.tsx:74-82`), including the typed-answer and
   mid-run posters that the binding builds from OM's own deps (`assistant-dock.tsx:50-51`).
2. **The runtime picker is re-implemented on top of the binding's seams** instead of using Jini's
   own `useExecutionConfig` / `useByokRuntime` / `useLocalCliSelection`
   (`assistant-dock-state.hooks.ts:42-53,77-84`; `OMChatRuntime.hooks.ts:11-69`).
3. **~100 lines of CSS restyle Jini internals**, much of it duplicating Jini's own `dock.css`,
   plus a composer-footer block that now contradicts Jini 0.7.23's documented one-row design.

So the job is not a rewrite. It is (a) moving the remaining OM overrides onto the binding's
documented seams/ports, and (b) deleting CSS that Jini already owns, with visual verification.

Severity scale: **High** = binding bypass or capability loss; **Medium** = duplicated/divergent
wiring or a workaround that fights the pinned package; **Low** = cleanup or stale workaround;
**Info** = correct as-is, documented for the plan.

## 2. Evidence corrections

| Claim in the item | What the checkout shows | Severity |
| --- | --- | --- |
| Evidence is `ADS-memory/todos.md` line 50 | The dock finding is `ADS-memory/todos.md:30`, not 50. It also names the old `bindAssistantDock`/`bindDockChatPane` and a 175-line `chat.css`. | Info |
| "OM hand-assembles the Jini dock: its own header" | Header is Jini's `DockCleanupHeader`/`DockHeader` via the binding (`assistant-dock.tsx:61-62,85-94`). OM only wraps title/list/tip. | Medium |
| "chat.css (~175+ lines) ... now carries a composer-footer override for Jini chat 0.7.20" | True: 192 lines; footer override at `chat.css:176-192` explicitly cites 0.7.20. Admin is pinned 0.7.23 (`apps/studio/package.json:26`), so the override must be re-validated against the current package. | Medium |
| "Jini ships ... `execution-config.hooks`, `byok-runtime.hooks`, `local-cli-selection.hooks` (CAPABILITIES ~305-309)" | Confirmed exactly at `.savant-task-tool/CAPABILITIES.md:305-309`; the port types are also indexed at `.savant-task-tool/HOST-PORTS.md:230-235`. | Info |

## 3. Findings

### F1. `StudioPane` bypasses the bound pane props (High)

`apps/studio/src/widgets/om-chat/assistant-dock.tsx:74-82`:

```
<ChatPane {...bound} {...pane} conversationId={null} agentControl={undefined}
  transport={bound.transport} runContext={runContext}
  deliverTypedAnswer={undefined} deliverMidRunMessage={undefined} subscribeToSurfaces={undefined}
  runtimeAccess={undefined} ... />
```

- `deliverTypedAnswer` / `deliverMidRunMessage` are built by Jini's `bindDockChatPane` from OM's own
  deps `createAdminTypedAnswerPoster` and `createMidRunMessagePoster` (`assistant-dock.tsx:50-51`;
  Jini `DockChatPane.js:12-19`), then discarded here. That is dead wiring and a contradiction: OM
  pays for the posters and throws the result away.
- `subscribeToSurfaces`, `runtimeAccess`, `conversationId` and `agentControl` are Jini-provided
  props (`dock-pane-props.js:76-99`; `dock-pane-props.js:99` for `agentControl`). OM discards all
  four.
- `transport={bound.transport}` is redundant: `pane.transport` (from `OMChatPane.hooks.ts:123-134`)
  is already spread over `bound` and is the same object Jini would pass.
- `agentControl={undefined}` is a capability gap, not just cleanup: Jini's own comment
  (`dock-pane-props.js:81-98`) explains that without it the daemon still claims `chat.*`
  capabilities, the browser drops the invocations, and they park until the 30s tool timeout.
  Tovu wires it; OM does not pass an `agentBridge` anywhere.

Fix plan: keep only overrides that are real OM ports. Decide per prop:
`conversationId` (OM session owns it), `subscribeToSurfaces` (OM has its own page-surface bridge in
`features/chat-run/model/frontend-binding.ts`), `agentControl` (wire the OM bridge or hide the
chat.* capability at the server), `deliverTypedAnswer`/`deliverMidRunMessage` (either use Jini's
posters or delete the deps and document why OM's approval card handles typed answers).
`runtimeAccess` should come from the binding's `useRuntimeAccess` port (`assistant-dock-state.hooks.ts:94`)
instead of being nulled.

### F2. Runtime picker is OM-owned on top of Jini's seams (Medium)

OM overrides the three hooks the item names:

- `useExecutionConfig` is fully replaced (`assistant-dock-state.hooks.ts:42-53`), returning
  `setExecutionConfig: noop` and a ref synced in an effect (`:49-50`).
- `useByokRuntimeSeam` (`:77-80`) and `useLocalCliSelectionSeam` (`:81-84`) are replaced.
- The actual picker logic is `OMChatRuntime.hooks.ts:11-69` plus `runtime.rules.ts` (155 lines).

Jini 0.7.23 ships the real implementations and binding factories: `bindExecutionConfig`
(`execution-config.hooks.d.ts:102-126`, with `DockExecutionConfigPort` at `:38-44`),
`useByokRuntime` (`byok-runtime.hooks.d.ts:55-68`) and `useLocalCliSelection`
(`local-cli-selection.hooks.d.ts:49-65`). These already own hydration, write-back through one
persist chokepoint, normalization echoes and the "don't persist an unreadable fallback" rules.

Fix plan: implement the Jini port interfaces against OM's `StudioApiPort`/`ChatSession` and inject
them through `bindExecutionConfig`, `useByokRuntime`, `useLocalCliSelection`. Keep `runtime.rules.ts`
as the OM DTO -> Jini inventory adapter (it is product data, not dock chrome). This removes the
three overrides and most of `OMChatRuntime`.

### F3. `hasStoredAdminKey` has the wrong meaning (Medium)

`assistant-dock-state.hooks.ts:52` returns `hasStoredAdminKey: picker.apiModeAvailable`, and
`OMChatRuntime.hooks.ts:64` defines `apiModeAvailable: choices.length > 0` ("a server model exists").
Jini's contract (`execution-config.hooks.d.ts:16-22`) is "a BYOK credential is stored server-side;
`null` until the GET settles". So OM can enable the API row with no usable credential, and the
picker's "not configured" state can never be honest. If OM keeps the override, it must feed a real
credential fact; if it moves to `bindExecutionConfig`, the port's `loadCredential` supplies it.

### F4. chat.css duplicates Jini's own dock.css (Medium)

Jini's `dock.css` is imported at `OMChatPane.tsx:12` and styles the same elements OM restyles.
Examples (OM rule -> Jini rule):

| OM `chat.css` | Jini `dist/.../AssistantDock/dock.css` (source shipped in the package) | Verdict |
| --- | --- | --- |
| `:3-9` panel background/shadow/isolation | `:3-18` `.admin-chat-dock` | Duplicate; OM keeps only the grid/sticky layout |
| `:31-34` `::before` backdrop | `:20-29` | Duplicate |
| `:35-54` `--jini-chat-*` bridge | `:38-64` bridges `--jini-theme-chat-*` then generic `--jini-bg*`/`--jini-text*` | Consolidate into theme tokens |
| `:56-59` header padding/title | `:234-240` | Duplicate/conflicting |
| `:65-84` conversation menu | `:761-783` | Duplicate but OM changes width/geometry |
| `:85-94` settings menu | `:784-831` | Near-identical duplicate |
| `:99` empty state | `:271-276` | Duplicate |
| `:121-130` jump button | `:117-130` | Duplicate/conflicting offsets |

Each of these should be deleted or reduced to the one property OM actually wants to differ,
verified by screenshot before deletion.

### F5. Composer-footer overrides contradict Jini 0.7.23 (Medium)

`chat.css:176-192` forces `flex-wrap: wrap` (`:190`) and `min-width: 0` on the accessory/trailing
groups (`:179,183,187,192`). Jini's injected pane CSS says the opposite on purpose:

- `@jini-ai/chat/dist/react/features/chat-pane/styles.js:753-767`: "One row at every width ...
  nothing moves to a second line", `flex-wrap: nowrap`.
- `styles.js:994-1002`: accessories keep `min-width: min-content`, because "a zero minimum let them
  overflow this wrapper onto Send/Stop".
- `styles.js:1299-1302`: the runtime label is already clamped and breakable, so its min-content is
  one character and the trailing group's floor is the trigger's 4.5em.

OM added these because a long runtime label still pushed Send out of the 380px dock (commit
`e6a6491a3` message: "accessories 268 inside a 241 trailing box"). The overrides may still be
needed, but wrapping reverses Jini's current documented behavior and `min-width:0` re-opens the
exact overflow Jini guards against. Fix plan: keep only the label-level truncation, verify at
320/380px in a browser, and file the residual overflow upstream rather than growing the override.

### F6. Header overrides that are really Jini gaps (Low/Medium)

- `StudioTitle` (`assistant-dock.tsx:129-136`, `dock-title.hooks.ts`, `dock-title.rules.ts`) exists
  because "Jini's ConversationTitle always repeats its label as the tooltip" (comment `:128`).
- `StudioConversationList` (`assistant-dock.tsx:96-101`) adds server-side search, empty state and
  busy gating. Jini's `DockConversationTools` (`DockHeader.d.ts:17-22`) exposes list props but no
  `onSearch`/`emptyState`, so OM has to replace the list through the kit.

These are legitimate short-term overrides; the plan should carry them as upstream requests, not
rewrite them locally again.

### F7. A CSS hack hides a menu section that the binding already suppresses (Low)

`chat.css:92` hides `[aria-labelledby="dock-settings-agent-plugins"]` with `body:has(#om-chat)`.
OM's `dockSettingsMenuSections` override drops the `agentPlugins` argument
(`assistant-dock.tsx:63`), and Jini only renders that section when `agentPlugins` is passed
(`dock-header-rules.js:93-104`). The selector is therefore likely stale. Verify, delete, and cover
with a menu assertion.

### F8. Theme tokens are bridged in three places (Low)

`chat.css:35-54` bridges OM `--jini-panel-*` tokens into `--jini-chat-*`;
`themes/glass.css:31-32,64-65` sets `--jini-chat-*` directly; Jini `dock.css:38-64` already bridges
`--jini-theme-chat-*` and generic `--jini-bg*`/`--jini-text*`. One source of truth should be
`--jini-theme-chat-*` in the theme layer; then both the chat.css bridge and the glass duplicates go
away.

### F9. Approvals are OM-specific and should stay (Info)

OM registers `om.approval` in the dock renderer registry (`dock-transcript.hooks.ts:148-160`) and
renders `ChatApproval`/`ApprovalCard` (`ChatApproval.tsx`, `approval-summary.rules.ts`). Jini's own
AG-UI approval path is deliberately inert in OM (`assistant-dock-state.hooks.ts:107`:
`agUiApprovals: { answersExchange: no, answer: asyncNo }`). This is correct: approvals are OM
server-owned cards. The only cleanup is to remove the inert deps or wire a real exchange; do not
replace the cards.

### F10. Notices are OM-specific, with one relocation candidate (Info)

`StudioStatus` (`assistant-dock.tsx:168-183`) is passed through `ChatPane`'s `footer` prop
(`@jini-ai/chat` `types.d.ts:446`) and composes watch status, attachment quota, secure refusal,
"No AI connected", mode and navigation notices. Jini does not own these product facts. One unit can
check whether `attachmentNotice` belongs in the pane's existing composer error surface instead of
the footer; the rest stays.

### F11. `useChatAgentPlugins` is hardcoded (Low)

`assistant-dock-state.hooks.ts:71` returns `{ mode: 'auto', update: noop, saveFailed: false }`.
That is a product decision (OM has no per-chat plugin mode), but it should be commented as such and
covered by the F7 menu assertion so a future Jini default cannot silently re-enable the control.

### F12. `conversationId={null}` is deliberate but should be documented at the binding (Low)

`assistant-dock.tsx:73` says the bound pane owns the transcript key. Passing `null` disables Jini's
conversation-scoped props (`dock-pane-props.js` `optionalChatPaneProps`), which is consistent with
OM's transport/session owning conversation identity. Keep, but record it in the binding file so a
future migration doesn't "fix" it accidentally.

### F13. Tests coupled to the CSS must move with it (Low)

- `apps/studio/tests/shell.test.ts:31` mounts `widgets/om-chat/chat.css` as a fixture.
- `apps/studio/tests/chat-line-breaks.test.tsx:13-14` asserts the `white-space: pre-line` rule in
  `chat.css`. The line-break rule (`chat.css:174-175`) is deliberate OM behavior and must survive
  any CSS cleanup.
- `apps/studio/tests/dock-parity-wiring.test.ts` covers the bound flows (cleanup, archive, skill
  install, folders, reply length, prompt bus). These are the regression net for every migration
  unit below.

## 4. Mapping: each OM dock part -> Jini binding/hook

Binding reference: `AssistantDock.binding.d.ts:82-103`; seams in
`AssistantDock.state.hooks.d.ts:28-139`; pane in `DockChatPane.d.ts:14-82`.

### 4.1 Header

| OM part | Where | Jini owner | Disposition |
| --- | --- | --- | --- |
| Header row, switcher, gear, subagents indicator | `assistant-dock.tsx:85-94` wrapping `DockCleanupHeader`/`DockHeader` | `pane.kit.DockCleanupHeader` + `DockHeader` (`DockCleanupHeader.d.ts:29-51`, `DockHeader.d.ts:23-71`) | Keep wrapper; only pass what differs |
| Title button + rename | `assistant-dock.tsx:129-136`, `dock-title.*` | `kit.ConversationTitle` / `DockCleanupHeaderProps.ConversationTitle` | Keep until Jini stops repeating the tooltip (upstream) |
| Conversation list with search/empty/busy | `assistant-dock.tsx:96-101` | `DockConversationTools.listProps` (`DockHeader.d.ts:17-22`) + `kit.chat.ConversationList` | Keep; upstream `onSearch`/`emptyState` |
| InfoTip subagent tweak | `assistant-dock.tsx:107-109` | `kit.components.InfoTip` via AdminKit | Keep |
| Runtime switches visibility | `assistant-dock.tsx:92` | `visibleAssistantRuntimePreferences` (`AssistantDock.state.hooks.d.ts:141`) | Keep override |
| Extra gear section (watch) | `assistant-dock.tsx:90-92`, `dock-chrome.hooks.ts:176-188` | `additionalSettingsMenuSections` (`AssistantDock.d.ts:56-57`) | Correct use of the binding |
| Header CSS | `chat.css:56-59,65-93` | Jini `dock.css:234-240,761-831` | Delete duplicates after screenshots |

### 4.2 Runtime picker

| OM part | Where | Jini owner | Disposition |
| --- | --- | --- | --- |
| Execution config state/ref/mode switch | `assistant-dock-state.hooks.ts:42-53` | `bindExecutionConfig` (`execution-config.hooks.d.ts:102-126`) | Replace with OM `DockExecutionConfigPort` |
| BYOK model discovery + write-back | `:77-80`, `OMChatRuntime.hooks.ts:41-47` | `useByokRuntime` (`byok-runtime.hooks.d.ts:55-68`) | Replace; port `listModels` |
| Local CLI selection + write-back | `:81-84`, `OMChatRuntime.hooks.ts:24-36` | `useLocalCliSelection` (`local-cli-selection.hooks.d.ts:49-65`) | Replace; port resolution helpers |
| Execution policy/visibility | `:74-75` | `useDockExecutionPolicy` (`AssistantDock.state.hooks.d.ts:70-85`) | Keep shaped to OM policy |
| Runtime inventory (scan/rescan/daemon) | `runtime-inventory.hooks.ts:8-22`, `:94` | `useRuntimeAccess` (`AssistantDock.state.hooks.d.ts:114`) | Keep; inject into Jini hook |
| Agent placeholder list | `:95` | `useAgentsPlaceholder` (`:115`) | Keep |
| Auth warning | `dock-composer.hooks.ts:30-42` | `useSelectedAgentAuthWarning` (`:116`) | Keep |
| DTO -> picker mapping | `runtime.rules.ts` (155 lines) | none (product data) | Keep |
| Standalone model choices | `runtime.rules.ts:151-155` | `useByokRuntime` models | Feed through the port |
| Runtime popover/dropup CSS | `chat.css:106-117,176-192` | `@jini-ai/chat` styles | Re-evaluate against 0.7.23 |

### 4.3 Composer

| OM part | Where | Jini owner | Disposition |
| --- | --- | --- | --- |
| Pane wrapper / session binding | `assistant-dock.tsx:74-82`, `dock-transcript.hooks.ts:35-62` | `kit.ChatPane` + `ChatPane.useChatPaneHook` | Keep; it is OM's session adapter |
| Transport | `OMChatPane.hooks.ts:123-134` | `useAssistantTransport` (`AssistantDock.state.hooks.d.ts:100`) | Keep as port |
| Attachment upload/validation/quota | `OMChatPane.hooks.ts:100-174` | `useAttachmentUploaderSeam`/`useAttachmentValidatorSeam` (`:102-108`) | Keep as ports |
| Messages hook | `dock-composer.hooks.ts:24-28` | `useMessages` (`:134`) | Keep |
| Discovery select | `dock-composer.hooks.ts:14-20` | `useDiscoverySelect` (`:124`) | Keep |
| Voice input | `dock-composer.hooks.ts:22`, `dock-voice.hooks.ts`, `DockMicButton.tsx` | `useComposerVoiceInput` (`:126-129`) | Keep |
| Folder picker/drop | `dock-folders.hooks.ts`, `assistant-dock-state.hooks.ts:100,109` | `useDropBridge`/`useNativeFolderPicker` (`:132-133`), `nativeFolderPickerDeps` (`:151`) | Keep as ports |
| Draft memory / prefill / focus | `dock-draft.hooks.ts` | none (host behavior) | Keep |
| Token paste guard | `token-paste.hooks.ts` | none (host behavior) | Keep |
| Reply length | `dock-reply.hooks.ts:14-28` | `useAssistantRuntimePreferences` (`:56`) | Keep |
| Run context (+reply length, folder hint) | `dock-reply.hooks.ts:31-36` | `useContext` (`:135`) | Keep |
| Composer capabilities | `dock-addons.hooks.ts` | `useComposerCapabilitiesSeam` (`:117-119`) | Keep |
| Footer status | `assistant-dock.tsx:168-183` | `ChatPane.footer` (chat `types.d.ts:446`) | Keep |
| Composer footer CSS | `chat.css:134-141,176-192` | chat `styles.js:753-767,994-1002` | Shrink (F5) |

### 4.4 Approvals

| OM part | Where | Jini owner | Disposition |
| --- | --- | --- | --- |
| `om.approval` ext renderer | `dock-transcript.hooks.ts:155`, `ChatApproval.tsx` | `useDockRendererRegistry` (`assistant-dock-state.hooks.ts:67`) | Keep |
| Approval summary rules | `approval-summary.rules.ts` | none (OM domain) | Keep |
| AG-UI approval exchange | `assistant-dock-state.hooks.ts:107` | `agUiApprovals` (`AssistantDock.state.hooks.d.ts:143`) | Remove inert deps or wire real exchange |
| Approval batch CSS | `chat.css:100-105` | none (OM card) | Keep |

### 4.5 Notices

| OM part | Where | Jini owner | Disposition |
| --- | --- | --- | --- |
| Watch/cancel/status notice | `dock-chrome.hooks.ts:157-174`, `assistant-dock.tsx:173-181` | `ChatPane.footer` | Keep |
| Attachment quota notice | `OMChatPane.hooks.ts:83-98,253` | pane error surface | Evaluate relocation |
| Secure refusal | `assistant-dock.tsx:178` | none | Keep |
| "No AI connected" setup link | `assistant-dock.tsx:179`, `chat.css:171-173` | none | Keep |
| Runtime readiness notice | `OMChatRuntime.hooks.ts:68`, `runtime.rules.ts:101-127` | `useExecutionConfig` consumers | Keep text, move state |
| Page activation error | not rendered | Jini `DockChatPane.js:36` | OM returns `null` prewarm (`assistant-dock-state.hooks.ts:76`), so nothing to show |

### 4.6 chat.css rule groups

| Lines | Subject | Classification | Plan |
| --- | --- | --- | --- |
| 1-10 | Shell grid, aside placement | Host layout | Keep |
| 11-30 | `.chat-fab` | Host styling (Jini ships no FAB CSS) | Keep; upstream request |
| 31-34 | Panel backdrop | Duplicate of dock.css:20-29 | Delete |
| 35-54 | Chat token bridge | Theme integration | Move to `--jini-theme-chat-*`, then delete |
| 55-59 | Pane/body/header/title | Mostly duplicate dock.css:234-240 | Trim |
| 60-64 | Header icon buttons | Jini internals | Keep only if visually needed; upstream |
| 65-84 | Conversation menu | Duplicate dock.css:761-783 + OM width | Keep width only; upstream |
| 85-94 | Settings menu | Near-duplicate dock.css:784-831 | Delete |
| 95-98 | OM status footer | OM product | Keep |
| 99 | Empty state | Duplicate dock.css:271-276 | Delete |
| 100-105 | Approval card | OM renderer | Keep |
| 106-117 | Runtime popover, attachment chip, runtime status | Jini internals | Keep if still needed; upstream |
| 118-133 | Jump button + message wrapping | Partial duplicate dock.css:117-130 | Trim |
| 134-141 | Send button colors | Global OM button rules vs Jini | Keep; upstream |
| 142-145 | Responsive sheet | Host layout | Keep |
| 148-154 | Settings dialog tokens | Theme integration | Keep |
| 156-170 | API keys dialog + op status | OM surfaces | Keep |
| 171-173 | Setup link | OM product | Keep |
| 174-175 | Markdown line breaks | Deliberate OM behavior (tested) | Keep |
| 176-192 | Composer footer | Fights Jini 0.7.23 | Shrink (F5) |

## 5. OM ports that must be injected

| Binding seam | Current OM source | Port to supply after migration |
| --- | --- | --- |
| `state.hooks.useExecutionConfig` | `assistant-dock-state.hooks.ts:42-53` | `DockExecutionConfigPort` (`loadConfig`, `loadCredential`, `now`) + `applyChange`/`persistWrite` from `ChatSession.selectRuntime` |
| `state.hooks.useByokRuntimeSeam` | `:77-80` | `createPort().listModels`, provider presets/icons |
| `state.hooks.useLocalCliSelectionSeam` | `:81-84` | `readAgentsSnapshot`, `resolveChatPaneSelection`, `readSavedSelection`, `withSelection` (`local-cli-selection.hooks.d.ts:49-65`) |
| `state.hooks.useAssistantTransport` | `:90` | `ChatSession.transport` (already) |
| `state.hooks.useChatsSeam` | `:85-89` | OM history/session adapter |
| `state.hooks.useAttachmentUploaderSeam` / `useAttachmentValidatorSeam` | `:91-92` | OM attachment API |
| `state.hooks.useRuntimeAccess` | `:94` | `useStudioRuntimeInventory` |
| `state.hooks.useDockAgentPermissions` | `:73` | OM CLI permission settings |
| `state.hooks.usePrewarm` | `:76` | none today (`null`) |
| `state.hooks.useSelectedAgentAuthWarning` | `:96` | OM runtime auth probe |
| `state.hooks.useDropBridge` / `deps.nativeFolderPickerDeps` | `:100`, `:109` | Desktop folder bridge / browser picker |
| `state.hooks.useSkillInstall` + `pane.deps.skillInstallConfirmationHost` | `:93`, `assistant-dock.tsx:53` | OM add-on install operation |
| `pane.hooks.useDockChatCleanup` | `assistant-dock.tsx:46` | OM cleanup client (`dock-cleanup.ts`) |
| `pane.deps.createAdminTypedAnswerPoster` / `createMidRunMessagePoster` | `assistant-dock.tsx:50-51` | Either use them or delete |
| `state.deps.agUiApprovals`, `selectedAgentWarning`, `createExecutionPort`, `resolveAssistantConversationTitle`, `assistantTitleKey` | `assistant-dock-state.hooks.ts:106-116` | Keep as OM facts; remove inert entries |

## 6. What stays OM-specific, and why

- **Session and transport**: OM's runs, SSE, tool gate, queue and conversation storage are OM's
  (`OMChatPane.hooks.ts:123-134`; `dock-transcript.hooks.ts:35-62`).
- **Draft memory, prefill, token-paste guard, attachment quota**: host behavior with no Jini port
  (`dock-draft.hooks.ts`, `token-paste.hooks.ts`, `OMChatPane.hooks.ts:79-174`).
- **Approval cards and summary rules**: OM's server-owned approval model, not Jini's AG-UI path.
- **API keys dialog**: OM's credential/add-on API (`ApiKeysDialog.tsx`, `api-keys.rules.ts`).
- **Watch mode, chat cleanup/disposition/archive**: OM conversation semantics
  (`dock-chrome.hooks.ts:176-188`, `dock-disposition.hooks.ts`, `DockDisposition.tsx`).
- **Folder references**: OM sends references, not filesystem access (`dock-folders.hooks.ts:49-56`).
- **Skill install through OM add-ons**: `dock-skills.hooks.ts`.
- **Runtime DTO mapping and readiness copy**: `runtime.rules.ts`.
- **FAB placement/storage**: `dock-chrome.hooks.ts:63-100`; Jini ships the button but no CSS.
- **Shell layout (`<aside>`)**: host composition (`OMChatPane.tsx:44-47`).
- **Status footer, setup link, line-break CSS, redaction, i18n dictionaries**.

## 7. Migration plan: small independent units

Each unit should be its own commit with a reproducing test where behavior can change. Owner rule:
no suites/builds/linters locally; these run in cloud CI.

- **U1 (docs):** Correct `ADS-memory/todos.md:30` to the current state (binding already used;
  remaining work is pane bypass + CSS), and record Jini 0.7.23 as the audit version. Risk: none.
- **U2 (CSS baseline):** Capture dock screenshots in every OM theme at 320/380/desktop widths
  before touching CSS. Risk: none; it is the regression baseline.
- **U3 (CSS dedupe 1):** Delete `chat.css:85-94` and `:99` (settings menu, empty state). Verify
  with U2 screenshots and `dock-parity-wiring.test.ts`. Risk: minor visual drift.
- **U4 (CSS dedupe 2):** Reduce `chat.css:31-34` and `:3-9` to host layout only (`grid-column`,
  sticky, height, border); let `.admin-chat-dock` own panel chrome. Risk: backdrop/panel look in
  glass themes.
- **U5 (theme tokens):** Add `--jini-theme-chat-*` to the theme layer, delete `chat.css:35-54` and
  `themes/glass.css:31-32,64-65` duplicates. Risk: theme-wide chat color changes; check every theme.
- **U6 (footer):** Re-scope `chat.css:176-192` to the model label only (or remove), add a
  browser regression at 320/380px, and file the residual overflow upstream. Risk: Send pushed out
  of the dock, or fixed effort/icon controls overflow (Jini's own warning).
- **U7 (stale hack):** Delete `chat.css:92` if the gear menu no longer renders the agent-plugins
  section; add a menu assertion. Risk: low.
- **U8 (pane bypass):** Decide and implement each prop in `assistant-dock.tsx:74-82`:
  remove redundant `transport`; keep `conversationId={null}` with a comment; either wire
  `agentControl` from OM's `frontend-binding.ts` or explicitly disable `chat.*` server-side;
  delete or use `deliver*` deps; route `runtimeAccess` from the binding. Risk: high for chat.*
  behavior; keep the existing `dock-parity-wiring` tests green and add one per decision.
- **U9 (execution config):** Implement `bindExecutionConfig` with an OM port and delete
  `assistant-dock-state.hooks.ts:42-53` plus the `executionConfigRef` effect. Risk: runtime
  selection write-back regresses; cover with `chat-parity.test.ts` runtime cases.
- **U10 (BYOK + local CLI):** Move `:77-84` to Jini's hooks with OM ports, and fix
  `hasStoredAdminKey` semantics (F3). Risk: picker hydration/echo loops; Jini's own normalization
  rules are the spec.
- **U11 (header upstream carry):** Keep `StudioTitle`/`StudioConversationList`; write the two Jini
  requests (title tooltip; `onSearch`/`emptyState` in `DockConversationTools`).
- **U12 (notice relocation):** Test moving `attachmentNotice` from `StudioStatus` into the pane's
  error surface; keep the footer otherwise.
- **U13 (approvals):** Remove inert `agUiApprovals` deps or wire a real exchange; no card changes.
- **U14 (cleanup):** Update `shell.test.ts:31` and `chat-line-breaks.test.tsx:13-14` fixtures if CSS
  files move; ensure the `pre-line` rule remains.

## 8. Risks

- **Visual regressions across 8 themes** - highest risk. Mitigate with U2 screenshots per unit.
- **Runtime picker write-back** - OM's session writes are serialized and guarded
  (`chat-parity.test.ts` covers overlapping saves); Jini's ledger adds hydration/echo rules. Move
  one seam at a time (U9 then U10).
- **Send/Stop hit targets** - shrinking the footer can re-open the overflow Jini guards against
  (`styles.js:994-1002`).
- **Chat capability loss** - `agentControl` (F1) affects `chat.*` tool calls; changing it without a
  server-side counterpart can leave calls parked for 30s.
- **CSS-coupled tests** - `shell.test.ts` and `chat-line-breaks.test.tsx` read `chat.css` directly.

## 9. Not verified

- No browser was run (and per the owner rule no test suite, build, typecheck or linter was run), so
  every "delete this CSS rule" item needs a visual check before it lands.
- The residual footer overflow on 0.7.23 was not reproduced; only the CI box log quoted in
  `e6a6491a3`'s commit message and Jini's own comments were available.
- Tovu's live dock was not available in this checkout; "match Tovu" was assessed through Jini's
  packaged binding, which `CAPABILITIES.md:305` lists as used by Tovu.
- Whether `chat.*` invocations actually reach OM's frontend session in production was not
  exercised; the risk statement relies on Jini's comment in `dock-pane-props.js:88-98`.
