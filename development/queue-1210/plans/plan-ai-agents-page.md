# Shared AI Agents page

## Scope

Use the 2026-12-04 navigation decision for Studio’s primary links **Dashboard / Chat / AI Agents**. Add `#/ai-agents` under `apps/studio/src/pages/ai-agents`. Use `#/chat` to open the existing Chat dock and focus its composer. Keep feature destinations and add-on management reachable through their existing routes.

The page shows the owner’s assistants and runtimes, where they run, installation and sign-in status, and a **Start chat** action. Below that, show the workspace’s installed agent plugins and skills once, with their enabled state and links to manage them.

## Jini reuse verified on main `a1f7d87b`

Read Jini’s capabilities index and checked the public export maps, declarations, and relevant implementation in the versions pinned by Studio. Jini ships separate execution, skills, plugin, and chat surfaces. Tovu uses the execution surface and binds the Jini admin skills and plugin screens to its own ports. [Jini CAPABILITIES.md](https://github.com/AINSEP/Jini/blob/8677ba54efd3c9651f00c3c44d7686f7f6039076/CAPABILITIES.md) · [Tovu SettingsUi](https://github.com/AINSEP/Tovu/blob/17df63a9335d06dc9503457dee1ea39db02935b5/apps/admin/src/features/settings/SettingsUi.tsx)

| Public entry point | Exact exports and use |
| --- | --- |
| `@jini-ai/ui` 0.7.12 | `LocalCliAgentList` for the CLI picker and its cards, `AgentDiagnosticRow` for unavailable or unknown runtime details, and `useT` for Studio copy. Reuse the loaded `@jini-ai/ui/settings-dialog.css`. |
| `@jini-ai/chat/react/chat-pane` 0.7.15 | `useChatPaneRuntimeInventory` through Studio’s existing runtime binding for bounded scan/retry, and `ChatPane` through the existing Chat dock. |
| `@jini-ai/admin/shell/components/AssistantDock/AssistantDock.binding` 0.7.12 | `bindAssistantDockShell` through `OMChatPane` for the shared composer, conversation switcher, and settings. |
| `@jini-ai/agentic/core` 0.7.15 | `createNavigationTools` and `resolvePageNavigation` through Studio’s existing page registration. |
| `@jini-ai/agentic/skills/install` 0.7.15 | Retain `createSkillInstaller` through OM’s existing server add-ons composition. |

Jini’s `ExecutionTab` also includes BYOK and CLI environment settings. The page only needs its exported list and diagnostic pieces. Jini’s `SkillsTab`, admin `Skills` with agentic `useSkills`, and admin `bindAgentPlugins` are management surfaces. Reuse OM’s existing installed package list and inspection UI because those already share the owner’s add-on data, mutations, and composer integration. Studio’s shell owns routing and already uses the Jini dock binding. The admin `AdminShell` export serves Jini’s separate shell/session model.

## Implementation

1. **Route the page.** Add `/ai-agents` and `/chat` to the additive Studio route schema in `packages/contracts/src/api/index.ts` and the shared navigation registry. Mount the page in `Shell`, with localized labels, deep links, back/forward, and existing agent page discovery. Keep the page under the shared Studio shell for browser and desktop. Pass the page its data and actions from composition. Feature-package imports use public `@open-marketing/*` entries, and Jini imports live at the Studio UI or host boundary.
2. **List the owner’s runtimes.** Use `ChatSession.refreshRuntime` and the validated `AssistantSettingsStatus.runtimes` from `GET /api/assistant/settings`. The server already combines admitted plugin declarations, agent-host discovery, and configured model providers. Main’s manifests declare Codex CLI, Claude Code, Gemini (Antigravity), and OpenCode. Render these and future plugin-contributed CLI or model runtimes by advertised ID and label. Unsupported declarations can appear as unavailable with their reason. Keep all vendor-specific discovery and setup in plugins or host adapters.
3. **Show status and sign-in.** Bind the Jini CLI list to the existing runtime choices and Rescan action. Keep local selection in the page until Start chat. Use a compact list for model runtimes and for declared entries whose installation is still unknown. Show readiness separately from install and auth status, including scan pending, missing executable, sign-in required, unknown, and policy-limited states. Preserve the last good inventory on a failed refresh and show the failure. For a signed-out CLI, show sign-in instructions for the host where it runs and let the owner rescan after signing in. For a model runtime, link its plugin ID to the existing Connect/setup view at `#/addons/agent-plugins`. Use the existing credential status to distinguish missing credentials from an unavailable read.
4. **Share the installed catalog.** Extract the Installed portion of `pages/addons` for `agent-plugin` and `skill`, using the same paginated `StudioApiPort.addons.list` and add-on revision refresh. Show plugin-bundled skills on demand through existing package inspection metadata and list standalone skills by their installed ID. Use the current composer selection and dispatch path for enabled items across compatible runtimes. Keep install, enable, disable, and remove on the existing management routes. The workspace catalog stays the single source for Chat and this page.
5. **Start a chat with the selected runtime.** Reuse the picker’s choice and readiness rules. When the owner clicks **Start chat**, validate the selected runtime and model against the current catalog, then await `ChatSession.selectRuntime` through the existing settings path. Proceed once the session confirms the exact selection is ready. Open a fresh draft with `ChatSession.newConversation` and navigate to Chat with the selected runtime visible. The first send starts the run. Keep the current draft if the selection fails or a run is active, and guard double-clicks. Setup, discovery, and chat entry use existing owner permissions and server approval policy.

## Verify

- Direct navigation, back/forward, and Chat focus work in Studio and Desktop. Agent page discovery lists both destinations.
- Fixtures cover Codex CLI, Claude Code, Gemini (Antigravity), OpenCode, and an additional plugin runtime using the same mapping. Check missing, unknown, signed-out, disconnected, and ready states and a failed rescan.
- A standalone skill and a plugin-bundled skill appear in the shared inventory. Verify reuse in chats with two compatible runtimes and refresh after an add-on state change.
- Verify a CLI and a model runtime each open a fresh draft with the requested selection. Cover rejected saves, duplicate clicks, active runs, and sample mode using test adapters. Run `corepack pnpm om:check` and the affected Studio checks in the implementation change.
