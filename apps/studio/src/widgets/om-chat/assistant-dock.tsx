import { useContext } from 'react';
import { agentHandleSegment } from '@jini-ai/core/agent-handles';
import type { ComponentProps, ContextType } from 'react';
import { ChatSettingsDialog, ConversationList, defaultConversationListHooks, ConversationTitle, createMidRunMessagePoster, createTypedAnswerPoster, JiniChatProvider, useT as useChatT } from '@jini-ai/chat/react';
import { ChatPane } from '@jini-ai/chat/react/chat-pane';
import { ConfirmDialog } from '@jini-ai/admin/react';
import { AdminKitProvider, useAdminKit, type KitChatPaneProps, type KitChatSettingsDialogProps, type KitConversationListProps } from '@jini-ai/admin/react/kit';
import { bindAssistantDockShell, type AssistantDockBinding } from '@jini-ai/admin/shell/components/AssistantDock/AssistantDock.binding';
import { DockCleanupHeader } from '@jini-ai/admin/shell/components/AssistantDock/DockCleanupHeader';
import { DockHeader } from '@jini-ai/admin/shell/components/AssistantDock/DockHeader';
import { DockLeadingAccessory } from '@jini-ai/admin/shell/components/AssistantDock/DockLeadingAccessory';
import { dockSettingsMenuSections } from '@jini-ai/admin/shell/components/AssistantDock/dock-header-rules';
import { RemixIcon, useT } from '@jini-ai/ui';
import { InfoTip, Select } from '@jini-ai/ui/admin-widgets';
import { Button, Switch, TextArea } from '@jini-ai/ui-kit/react';
import { redactChatText } from '../../features/chat-run/index.js';
import { selectChange } from '../../shared/ui/select-change.js';
import { translateAssistantLabel } from './dock-chrome.hooks.js';
import { focusShortcutDraft } from './dock-draft.hooks.js';
import { ApiKeysDialog } from './ApiKeysDialog.js';
import { assistantTitleKey, dockStateDeps, dockStateHooks, dockStateOverrides } from './assistant-dock-state.hooks.js';
import { DockHost, useDockHost } from './dock-host.hooks.js';
import { StudioChatContext, useStudioChatPane } from './dock-transcript.hooks.js';

type PaneBinding = AssistantDockBinding['pane'];
const absent = () => null;
const noDockFetch: typeof fetch = async () => { throw new Error('This dock uses the Studio API.'); };
const noDeepLink = () => {};

const AssistantDock = bindAssistantDockShell({
  state: { kit: { ChatPane: StudioPane }, hooks: dockStateHooks, deps: dockStateDeps },
  pane: {
    kit: { JiniChatProvider, ConversationTitle: StudioTitle, ChatSettingsDialog,
      ChatCleanupPanel: absent, ChatCleanupSelectionActions: absent, PushToTalkMicButton: absent, chat: { useT: useChatT } },
    hooks: {
      useDockChatCleanup: () => ({ listHooks: undefined, open: false, selectedIds: [], select: noDeepLink, togglePin: noDeepLink, visibleConversations }),
      useWiredAssistantSubagentsSettings: () => ({ tooltipKey: useDockHost().runtime.subagents ? 'This chat can use subagents' : null }),
    },
    deps: {
      createAdminTypedAnswerPoster: ({ fetch }) => createTypedAnswerPoster({ baseUrl: '', fetch, toolName: 'ask_choice' }),
      createMidRunMessagePoster, fetch: noDockFetch, baseUrl: '', onSecretRedacted() {},
      translateAiAssistant: translateAssistantLabel,
      // Studio does not offer installation from the composer.
      skillInstallConfirmationHost: {} as PaneBinding['deps']['skillInstallConfirmationHost'],
      voiceInputEnabled: false, isDesktopAdmin: () => false, assistantTitleKey,
      folderWindowNoteKey: '', localCliDataAttribute: 'data-om-local-cli',
    },
  },
}, {
  state: dockStateOverrides,
  pane: {
    kit: { DockLeadingAccessory: StudioLeadingAccessory, DockCleanupHeader: StudioHeader,
      ChatSettingsDialog: StudioSettings, ConfirmDialog: StudioConfirmDialog, SkillInstallConfirmation: absent },
    deps: {
      dockSettingsMenuSections: (input, { display }) => dockSettingsMenuSections(input, { display }),
    },
  },
});

/** One surface owns the conversation, independently of its placement in the Studio shell. */
export function StudioChatSurface({ props, chat }: NonNullable<ContextType<typeof DockHost>>) {
  return <DockHost.Provider value={{ props, chat }}><StudioChatContext.Provider value={chat.binding}>
    <AssistantDock query={null} useConversationDeepLink={noDeepLink} />
  </StudioChatContext.Provider></DockHost.Provider>;
}

/** The bound pane owns the transcript key. Studio keeps its draft memory, single transport and queue. */
function StudioPane(bound: KitChatPaneProps) {
  const { props, chat } = useContext(DockHost)!;
  const { pane } = chat;
  return <ChatPane {...bound} {...pane} conversationId={null} agentControl={undefined}
    deliverTypedAnswer={undefined} deliverMidRunMessage={undefined} subscribeToSurfaces={undefined}
    runtimeAccess={undefined} uploadAttachments={pane.uploadAttachments}
    redactUserText={redactChatText} useChatPaneHook={useStudioChatPane} agentHandle="chat"
    composerSlots={{ ...bound.composerSlots, footerLeadingAccessory: props.open && <ServerEffort /> }} footer={<StudioStatus />} />;
}

/** Jini owns the header and its menus. The history slot supplies server-side search and busy state. */
function StudioHeader(props: ComponentProps<NonNullable<PaneBinding['kit']['DockCleanupHeader']>>) {
  const kit = useAdminKit();
  return <AdminKitProvider kit={{ ...kit, chat: { ...kit.chat, ConversationList: StudioConversationList },
    components: { ...kit.components, InfoTip: StudioHeaderTip } }}>
    <DockCleanupHeader {...props} DockHeader={DockHeader} runtime={undefined} />
  </AdminKitProvider>;
}

function StudioConversationList(props: KitConversationListProps) {
  const { history, busy } = useDockHost();
  return <ConversationList {...props} conversations={props.conversations.map(history.historyTitle)} hooks={defaultConversationListHooks}
    onSearch={history.onSearch} emptyState={history.emptyState} createDisabled={busy}
    onRename={busy ? undefined : props.onRename} onDelete={busy ? undefined : props.onDelete} />;
}

function StudioConfirmDialog(props: ComponentProps<typeof ConfirmDialog>) {
  return <ConfirmDialog {...props} agentMayConfirm={false} />;
}

function StudioHeaderTip(props: ComponentProps<typeof InfoTip>) {
  return <InfoTip {...props} agentHandle={props.agentHandle === 'assistant-subagents-indicator' ? false : props.agentHandle} />;
}

function visibleConversations({ conversations }: Parameters<NonNullable<ComponentProps<typeof DockHeader>['conversationTools']>['visibleConversations']>[0]) {
  return conversations;
}

function StudioTitle(props: ComponentProps<typeof ConversationTitle>) {
  const { busy } = useDockHost();
  return <ConversationTitle {...props} disabled={busy || props.disabled} />;
}

function StudioLeadingAccessory(props: ComponentProps<typeof DockLeadingAccessory>) {
  const selectedPluginHandles = props.pluginChips.map(pluginHandle).join(' ');
  return selectedPluginHandles ? <div data-chat-addons={selectedPluginHandles}><DockLeadingAccessory {...props} /></div>
    : <DockLeadingAccessory {...props} />;
}

function pluginHandle({ pluginRefId }: { pluginRefId: string }) {
  return agentHandleSegment({ value: pluginRefId });
}

/** Studio's advanced settings add work mode, the runtime browser preference, and API keys. */
function StudioSettings(bound: KitChatSettingsDialogProps) {
  const { props, chat } = useContext(DockHost)!;
  const t = useT();
  return <>
    {props.open && bound.open && <ChatSettingsDialog {...bound} open displaySections={chat.watch.section ? [...bound.displaySections, chat.watch.section] : bound.displaySections} displayExtra={<div className="jini-chat-cleanup">
      {chat.runtime.nativeBrowser && <Switch {...chat.runtime.nativeBrowser} />}
      <Button ref={chat.keys.ref} className="jini-chat-cleanup-toggle" onPress={chat.keys.show} agentHandle="chat-api-keys" attrs={{ 'aria-haspopup': 'dialog' }}>
        <RemixIcon name="key-2-line" size={18} />{t('API keys')}
      </Button>
    </div>} />}
    {props.open && chat.keys.open && <ApiKeysDialog api={props.api} runtime={props.runtime} close={chat.keys.close} leave={chat.keys.leave} />}
  </>;
}

function StudioStatus() {
  const t = useT();
  const { draftEditor, watch, attachmentNotice, state, secureText, modeText, navigationText, statusNotice } = useDockHost();
  return <>
    {draftEditor && <div className="om-unavailable-draft"><TextArea ref={focusShortcutDraft} label={t('Message draft')} rows={3} {...draftEditor} /></div>}
    <div className="om-chat-status" role="status">
      {watch.status && <p>{t(watch.status)}{watch.destination && <> · {t(watch.destination)}</>}</p>}
      {watch.status === 'This action is available in background.' && <Button onPress={watch.background} agentHandle="chat-watch-background">{t('Run in background')}</Button>}
      {watch.status === 'Watch paused' && <Button onPress={watch.resume} agentHandle="chat-watch-resume" attrs={{ 'data-watch-resume': '' }}>{t('Resume watch')}</Button>}
      {attachmentNotice && <div className="jini-chat-pane__error" role="alert">{attachmentNotice}</div>}
      {state.secureNotice && <p role={state.secureRefused ? 'alert' : undefined} className={state.secureRefused ? 'om-chat-refusal' : undefined}>{secureText}</p>}
      {modeText && <span>{modeText}</span>}{navigationText && <p>{navigationText}</p>}{statusNotice && <p>{statusNotice}</p>}
    </div>
  </>;
}

function ServerEffort() {
  const { serverEffort } = useDockHost();
  const t = useT();
  return serverEffort?.options.length ? <div className="om-chat-effort">{t('Reasoning')}
    <Select {...serverEffort} onChange={selectChange({ change: serverEffort.onChange })} aria-label={t('Server model reasoning')} agentHandle="chat-server-effort" translate={t} />
  </div> : null;
}
