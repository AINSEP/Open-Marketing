import { useEffect, useRef } from 'react';
import { isTerminalRunStatus } from '@jini-ai/chat/core';
import type { ExecutionConfig } from '@jini-ai/core/contracts/execution';
import { useConfirmRequest } from '@jini-ai/admin/react';
import type { AssistantDockBinding, AssistantDockBindingOptions } from '@jini-ai/admin/shell/components/AssistantDock/AssistantDock.binding';
import type { useAgentFailureSurface } from '@jini-ai/admin/shell/components/AssistantDock/AgentFailureCard.hooks';
import { DEFAULT_ASSISTANT_RUNTIME_PREFERENCES } from '@jini-ai/admin/shell/components/AssistantDock/assistant-runtime-preferences';
import { dockText, useDockChatI18n } from './dock-chrome.hooks.js';
import { useDockHost } from './dock-host.hooks.js';
import { chatPermissions, connectAccountItem } from './OMChatPane.hooks.js';

type Binding = AssistantDockBinding['state'];

const noop = () => {};
const no = () => false;
const nothing = () => undefined;
const asyncEmpty = async () => [];
const asyncNull = async () => null;
const asyncNoop = async () => {};
const asyncNo = async () => false;
export const assistantTitleKey = 'Open Marketing assistant';

const dockLabels: Record<string, string> = { Chats: 'Chat history', Settings: 'Chat settings',
  'Hello! Ask me to help with your site.': 'Hello! Ask me to help with your marketing.' };

function useChrome() {
  const chatI18n = useDockChatI18n();
  return { locale: chatI18n.locale, chatI18n, t: ({ key }: { key: string }) => dockText({ key: dockLabels[key] ?? key, ...chatI18n }) };
}

function useConversationDelete() {
  const deletion = useConfirmRequest({});
  const { fab } = useDockHost();
  useEffect(() => {
    if (!fab.open && deletion.dialog.open) deletion.dialog.onCancel();
  }, [fab.open, deletion.dialog.open, deletion.dialog.onCancel]);
  return deletion;
}

const useExecutionConfig: Binding['hooks']['useExecutionConfig'] = () => {
  const { runtime: picker } = useDockHost();
  const executionConfig: ExecutionConfig = {
    mode: picker.executionMode === 'api' ? 'byok' : 'local-cli',
    byok: { protocol: 'openai', providerId: null, apiKey: '', baseUrl: '', model: picker.byokRuntime.model ?? '' },
    localCli: { agentId: picker.selection.agentId ?? null },
  };
  const executionConfigRef = useRef(executionConfig);
  useEffect(() => { executionConfigRef.current = executionConfig; }, [executionConfig]);
  return { executionConfig, executionConfigRef, setExecutionConfig: noop, configLoaded: true,
    hasStoredAdminKey: picker.apiModeAvailable, handleExecutionModeChange: picker.changeMode };
};

// Studio owns run receipts and the verified picker inventory. Jini renders the projected failures.
const useStudioFailureSurface: typeof useAgentFailureSurface = input => {
  const { runtime } = useDockHost();
  return { transport: input.transport, runtimeAccess: input.runtimeAccess, initialMessages: input.initialMessages,
    actions: { agents: runtime.agents, switchAgent({ agentId }) {
      if (runtime.agents.some(agent => agent.id === agentId && agent.available === true)) runtime.change({ agentId });
    } } };
};

/** Ports unused by Studio stay inert. All run, history and configuration writes belong to the session. */
export const dockStateHooks: Binding['hooks'] = {
  useChrome, useExecutionConfig,
  useDockRendererRegistry: () => ({ registry: useDockHost().registry, mcpUiToolCaller: nothing }),
  useAdminBrowserAgentSettings: () => ({ enabled: false }),
  useChatSettingsDialog: () => useDockHost().settings,
  useChatDisplayPreferences: () => useDockHost().display.controller,
  useChatAgentPlugins: () => ({ mode: 'auto', update: noop, saveFailed: false }),
  useAssistantRuntimePreferences: () => ({ preferences: DEFAULT_ASSISTANT_RUNTIME_PREFERENCES, update: noop, saveFailed: false }),
  useDockAgentPermissions: ({ t, openSettings }) => ({ ...chatPermissions, unavailableReason: t(chatPermissions.unavailableReason ?? ''),
    nativeToolPolicy: undefined, onMoreSettings: openSettings }),
  useDockExecutionPolicy: ({ controller }) => ({ ...controller, visibility: 'available', note: null,
    runtimeAccess: port => port, agents: ({ agents }) => agents, selectionChange: ({ change }) => change }),
  usePrewarm: () => null,
  useByokRuntimeSeam: () => {
    const { runtime } = useDockHost();
    return { byokRuntime: { ...runtime.byokRuntime, model: runtime.byokRuntime.model ?? '' }, handleByokModelChange: runtime.byokChange };
  },
  useLocalCliSelectionSeam: () => {
    const { runtime } = useDockHost();
    return { localCliSelection: runtime.selection, handleLocalCliSelectionChange: runtime.change };
  },
  useChatsSeam: () => {
    const { history, pane } = useDockHost();
    return { ...history, initialMessages: pane.initialMessages, onMessagesChange: noop,
      ensureConversationId: asyncNull, persistUserTurn: asyncNoop };
  },
  useAssistantTransport: () => useDockHost().pane.transport,
  useAttachmentUploaderSeam: () => useDockHost().pane.uploadAttachments ?? asyncEmpty,
  useAttachmentValidatorSeam: () => async attachments => attachments,
  useSkillInstall: () => ({ pending: null, busy: false, error: null, cancel: noop, confirm: noop, proposeFiles: asyncNoop, fail: noop }),
  useSkillUploader: ({ uploadAttachments }) => uploadAttachments,
  useRuntimeAccess: () => ({ listAgents: asyncEmpty, rescanAgents: asyncEmpty, daemonOnline: asyncNo }),
  useAgentsPlaceholder: () => useDockHost().runtime.agents,
  useSelectedAgentAuthWarning: ({ runtimeAccess }) => ({ warning: null, runtimeAccess }),
  useComposerCapabilitiesSeam: () => ({ composerCapabilities: useDockHost().composerCapabilities }),
  useDiscoverySelect: ({ composerCapabilities, addPluginRef }) => async ({ item, source }) => {
    if (item.id === connectAccountItem.id) {
      window.location.hash = '#/addons/agent-plugins';
      return source === 'slash' ? { draft: '' } : {};
    }
    const plugin = composerCapabilities.byItemId.get(item.id);
    if (plugin?.pluginRefId) addPluginRef?.(plugin.pluginRefId);
  },
  useComposerVoiceInput: () => ({ composerHandle: useDockHost().pane.composerHandle!, insertTranscript: noop }),
  useAssistantPromptRequests: noop,
  useDropBridge: () => ({ notice: null, dismiss: noop, retry: noop, handleDropCapture: noop, insertFolderPath: noop, showPathHint: noop }),
  useNativeFolderPicker: () => ({ available: false, picking: false, pickFolder: noop }),
  useMessages: () => noop,
  useContext: ({ pluginRefIds }) => {
    const { composerCapabilities } = useDockHost();
    return () => ({ frontendTabId: '', pluginInstructions: pluginRefIds?.flatMap(id => {
      const plugin = composerCapabilities.byPluginRefId.get(id);
      return plugin ? [plugin.item.label + ' (' + id + ')'] : [];
    }) });
  },
  useConversationRefreshSignal: nothing,
};

export const dockStateDeps: Binding['deps'] = {
  agUiApprovals: { answersExchange: no, answer: asyncNo }, translateMedia: ({ key }) => key, legacyManifestNames: [],
  createExecutionPort: () => ({ detectLocalAgents: asyncEmpty, rescanLocalAgents: asyncEmpty }),
  selectedAgentWarning: () => null, nativeFolderPickerDeps: { probe: asyncNo, pick: async () => ({ path: null }), isDialogAlreadyOpen: no },
  MESSAGE_CHANGE_DEPS: { isTerminalRunStatus }, publishMessages: noop,
  resolveAssistantConversationTitle: ({ chats, fallback }) => {
    const title = chats.conversations.find(chat => chat.id === chats.activeId)?.title;
    return title || chats.initialMessages.find(message => message.role === 'user')?.content.slice(0, 80) || fallback;
  },
  defaultAssistantChatsPort: { loadMessages: asyncEmpty }, lookupOwnedConversation: asyncNo, assistantTitleKey,
};

export const dockStateOverrides: NonNullable<AssistantDockBindingOptions['state']> = {
  hooks: { useConfirmRequest: useConversationDelete, useAgentFailureSurface: useStudioFailureSurface },
};
