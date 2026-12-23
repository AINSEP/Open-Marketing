import { Badge, Button, ConfirmDialog, Dialog, IconButton, Menu, Notice, Select, Spinner, Switch, Tabs, TextArea, TextField, useConfirmController } from '@jini-ai/ui-kit/react';
import { useNativeDialog } from '@jini-ai/ui-kit/react/native';
import { SecretInput, useAgentHandle, useMediaProvidersTab, sortProvidersByConfigured, isEntryPresent, isMarkerOnlyEntry, maskedKeyLabel,
  isProviderBaseUrlInvalid, invalidBaseUrlProviderIds, Icon, useT, SETTINGS_DIALOG_DICTIONARIES, DEFAULT_NOTIFICATIONS_PREFERENCES,
  RemixIcon, Toast, I18nProvider, SettingsDialogShell, CodeWithLines, CodeWrapToggle, useCodeWrap,
  useTabbedDialog, useCopyToClipboard, findActiveTab, resolveInitialActiveTabId, readableTextColor,
  nextConfigForAgentSelect, nextConfigForAgentModel, nextConfigForAgentReasoning, resolveSelectedPreset, createExecutionHttpAdapter, requireExecutionResponseData,
  useExecutionCredential, useWiredCopyToClipboard, createBrowserViewerClipboard, folderPathsFromDataTransfer, useI18n, resolveAccentColor, normalizeAccentColor,
  sourceDisplayLabel, SearchableModelSelect, FileDropzone } from '@jini-ai/ui';
import { startVisibleInterval } from '@jini-ai/ui/visible-interval';
import { useAgentPluginFileTree } from '@jini-ai/admin/agent-plugins/react';
import { ErrorNotice, useDirtyGuard, useFocusTrap, useSettlementGeneration, UNREACHABLE_RETRY_DELAYS_MS,
  LOCAL_BACKUP_PRINCIPAL_ID, useSerialWrites, hasPermission, standingDraftRecoveryMessage, createStandingDraftLocalBackup,
  createFailureChannel, canAcceptRefresh, mergeSaveStates, SAVE_DEBOUNCE_MS, useSettingsSlice, useStandingDraftAutosave, retryWhileUnreachable } from '@jini-ai/ui/panel-kit';
import { InfoTip, Lightbox, Select as WidgetSelect, useInfoTip, usePanelPosition, useSelectDropdown, openLightboxDialog,
  closeLightboxDialog, SeeMore, useDebouncedHtmlPreview, resolveSelectTriggerLabel, infoTipBubbleStyle } from '@jini-ai/ui/admin-widgets';
import { TabBar, useTabBarKeyboard, resolveTabBarTabIndex } from '@jini-ai/ui/tab-strip';
import { buildSandboxProxyDataUrl } from '@jini-ai/ui/mcp-ui/surfaces';
import { PreviewModalShell } from '@jini-ai/ui/preview-modal-shell';
import { applyAdminTheme, defaultAdminTheme, resolveColorScheme } from '@jini-ai/ui/theme';
import { useCachedLoader, useCursorPages, useFetchMutation, useFetchQuery, useFetchQueryScope, useInvalidate } from '@jini-ai/ui/fetch-query';
import { ChatPane, ChatSettingsDialog, JiniChatProvider, ConversationList as ChatConversationList, defaultConversationListHooks, ChatSettingsSegmented, McpUiSurfaceCard, A2uiSurfaceCard, createDaemonAttachmentUploader,
  useT as useChatT, createExtEventRendererRegistry, createLastConversationStore, createAssistantChatsClient, createMidRunMessagePoster, createTypedAnswerPoster, useFabPosition, resolveChatPaneSelection,
  mcpUiSurfaceSlotKey, midRunUserMessageSlotKey, MCP_UI_EXT_EVENT_NAME, MID_RUN_USER_MESSAGE_EXT_EVENT_NAME } from '@jini-ai/chat/react';
import type { ConversationListHooks } from '@jini-ai/chat/react';
import type { ChatPaneComposerHandle } from '@jini-ai/chat/react/chat-pane';
import { SECRET_REDACTED_NOTICE, CREDENTIAL_CARD_GUIDANCE, conversationTitleForDisplay, deriveConversationTitle, isTerminalRunStatus } from '@jini-ai/chat/core';
import { createA2uiActionPoster, createConditionalHistoryRead, createChatAttachmentValidator } from '@jini-ai/chat/transports/http';
import { createAgentInventorySnapshot } from '@jini-ai/chat/browser/agent-inventory';
import { adminSurfaceFrameAttributes, readAdminSurfaceTheme, adminSurfaceThemeMessage, adminSurfaceInitMessage, adminSurfaceActionResponse, createAdminSurfaceMount,
  openAdminSurfaceLink, readAdminSurfaceResize, validateAdminSurfaceMessage } from '@jini-ai/agent-plugins/admin-surfaces';
import { isProviderSettingRequired } from '@jini-ai/plugins/host';
import type { AdminKit, KitChatPaneProps, KitConversationListProps } from '@jini-ai/admin/react/kit';
import { createElement, useCallback, type RefObject } from 'react';

function useAdminLocale() {
  return useI18n().locale;
}

/** The AdminKit switcher forwards optional host hooks as an opaque object. */
function ConversationList({ hooks, ...props }: KitConversationListProps) {
  return createElement(ChatConversationList, { ...props, hooks: conversationListHooks({ hooks }) });
}

function conversationListHooks({ hooks }: { hooks: KitConversationListProps['hooks'] }): ConversationListHooks {
  if (hooks && 'useConversationListView' in hooks && typeof hooks.useConversationListView === 'function'
    && 'useT' in hooks && typeof hooks.useT === 'function') return hooks as ConversationListHooks;
  return defaultConversationListHooks;
}

// Remove these two adapters when @jini-ai/admin's kit chat types include the save result and composer stopRun.
const createKitAssistantChatsClient: AdminKit['chat']['createAssistantChatsClient'] = (required, optional) => {
  const client = createAssistantChatsClient(required, optional);
  return { ...client, useAssistantChats(input, options) {
    const chats = client.useAssistantChats(input, options);
    const persist = chats.persistUserTurn;
    const persistUserTurn = useCallback(async (turn: Parameters<typeof persist>[0]) => { await persist(turn); }, [persist]);
    return { ...chats, persistUserTurn };
  } };
};

// ChatPane only writes this ref, with a handle that has everything the kit's type lists plus stopRun.
function KitChatPane({ composerHandle, ...props }: KitChatPaneProps) {
  return createElement(ChatPane, { ...props, composerHandle: composerHandle as RefObject<ChatPaneComposerHandle | null> | undefined });
}

const htmlEditorUnavailable = 'Visual HTML editing is unavailable in Open Marketing.';

// Remove these fallbacks when the dock can bind only the AdminKit members it uses.
function UnavailableHtmlEditor() {
  return createElement(Notice, { tone: 'warning', children: htmlEditorUnavailable });
}

function unavailableHtmlEditor(): never {
  throw new Error(htmlEditorUnavailable);
}

function unavailableArtifactMarkdown(): never {
  throw new Error('Admin artifact Markdown rendering is unavailable in Open Marketing.');
}

export const studioAdminKit: AdminKit = {
  components: { Button, IconButton, TextField, TextArea, Select, Switch, Dialog, ConfirmDialog, Tabs, Menu, Notice, Spinner, Badge,
    InfoTip, Lightbox, WidgetSelect, TabBar, HtmlEditor: UnavailableHtmlEditor, ErrorNotice, Icon, SecretInput,
    RemixIcon, Toast, I18nProvider, SettingsDialogShell, CodeWithLines, CodeWrapToggle, PreviewModalShell,
    SeeMore, SearchableModelSelect, FileDropzone },
  hooks: { useAdminLocale, useAgentHandle, useFocusTrap, useDirtyGuard, useSettlementGeneration, useConfirmController, useNativeDialog, useT,
    useTabBarKeyboard, useSerialWrites, useCodeWrap, useAgentPluginFileTree, useInfoTip, usePanelPosition, useSelectDropdown, useTabbedDialog, useCopyToClipboard,
    useExecutionCredential, useSettingsSlice, useStandingDraftAutosave, useWiredCopyToClipboard, useCursorPages, useI18n, useDebouncedHtmlPreview },
  query: { useFetchQuery, useFetchMutation, useInvalidate, useCachedLoader, useFetchQueryScope },
  mediaProviders: { useMediaProvidersTab, rules: { sortProvidersByConfigured, isEntryPresent, isMarkerOnlyEntry, maskedKeyLabel,
    isProviderBaseUrlInvalid, invalidBaseUrlProviderIds } },
  theme: { applyAdminTheme, resolveColorScheme, defaultAdminTheme },
  values: { SETTINGS_DIALOG_DICTIONARIES, DEFAULT_NOTIFICATIONS_PREFERENCES, UNREACHABLE_RETRY_DELAYS_MS, LOCAL_BACKUP_PRINCIPAL_ID,
    buildSandboxProxyDataUrl, openLightboxDialog, closeLightboxDialog, resolveTabBarTabIndex, hasPermission, standingDraftRecoveryMessage,
    createStandingDraftLocalBackup, createFailureChannel, resolveInitialActiveTabId, findActiveTab,
    adminSurfaceFrameAttributes, readAdminSurfaceTheme, adminSurfaceThemeMessage, adminSurfaceInitMessage, adminSurfaceActionResponse, createAdminSurfaceMount,
    openAdminSurfaceLink, readAdminSurfaceResize, validateAdminSurfaceMessage, isProviderSettingRequired,
    readableTextColor, canAcceptRefresh, mergeSaveStates, SAVE_DEBOUNCE_MS, startVisibleInterval, nextConfigForAgentSelect, nextConfigForAgentModel,
    nextConfigForAgentReasoning, resolveSelectedPreset, createExecutionHttpAdapter, requireExecutionResponseData, retryWhileUnreachable, createBrowserViewerClipboard,
    folderPathsFromDataTransfer, findEditorBlockOpening: unavailableHtmlEditor, isEditorSourceError: unavailableHtmlEditor,
    resolveAccentColor, normalizeAccentColor, resolveSelectTriggerLabel,
    infoTipBubbleStyle, renderMarkdownToSafeHtml: unavailableArtifactMarkdown, sourceDisplayLabel },
  chat: { useT: useChatT, createMidRunMessagePoster, createTypedAnswerPoster, createA2uiActionPoster,
    useFabPosition, resolveChatPaneSelection, conversationTitleForDisplay, deriveConversationTitle, mcpUiSurfaceSlotKey, isTerminalRunStatus,
    createExtEventRendererRegistry, createLastConversationStore, createAssistantChatsClient: createKitAssistantChatsClient, createAgentInventorySnapshot, createConditionalHistoryRead,
    createChatAttachmentValidator, ChatPane: KitChatPane, ChatSettingsDialog, JiniChatProvider, ConversationList, ChatSettingsSegmented, McpUiSurfaceCard, A2uiSurfaceCard,
    createDaemonAttachmentUploader, midRunUserMessageSlotKey, MCP_UI_EXT_EVENT_NAME, MID_RUN_USER_MESSAGE_EXT_EVENT_NAME, SECRET_REDACTED_NOTICE, CREDENTIAL_CARD_GUIDANCE },
};
