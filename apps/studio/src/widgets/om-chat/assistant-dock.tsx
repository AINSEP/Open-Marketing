import { useContext } from 'react';
import { agentHandleSegment } from '@jini-ai/core/agent-handles';
import { REPLY_LENGTH_OPTIONS } from '@jini-ai/core/contracts/agents/reply-length';
import type { ComponentProps, ContextType } from 'react';
import { ChatSettingsDialog, ConversationList, ConversationTitle, ConversationTitleEditor, createMidRunMessagePoster, createTypedAnswerPoster, defaultConversationListHooks, JiniChatProvider, useT as useChatT } from '@jini-ai/chat/react';
import { ChatPane } from '@jini-ai/chat/react/chat-pane';
import { ConfirmDialog } from '@jini-ai/admin/react';
import { AdminKitProvider, useAdminKit, type KitChatPaneProps, type KitChatSettingsDialogProps, type KitConversationListProps } from '@jini-ai/admin/react/kit';
import { bindAssistantDockShell, type AssistantDockBinding } from '@jini-ai/admin/shell/components/AssistantDock/AssistantDock.binding';
import { DockCleanupHeader } from '@jini-ai/admin/shell/components/AssistantDock/DockCleanupHeader';
import { DockHeader } from '@jini-ai/admin/shell/components/AssistantDock/DockHeader';
import { DockLeadingAccessory } from '@jini-ai/admin/shell/components/AssistantDock/DockLeadingAccessory';
import { ChatCleanupPanel, ChatCleanupSelectionActions } from '@jini-ai/chat/react/chat-cleanup/ChatCleanupPanel';
import type { WiredChatCleanup } from '@jini-ai/chat/react/chat-cleanup/chat-cleanup.hooks';
import { dockSettingsMenuSections } from '@jini-ai/admin/shell/components/AssistantDock/dock-header-rules';
import { CHAT_TOOL_CALL_OPTIONS } from '@jini-ai/admin/shell/components/AssistantDock/chat-display-preferences';
import { Toast, useT } from '@jini-ai/ui';
import { InfoTip } from '@jini-ai/ui/admin-widgets';
import { Button, Switch } from '@jini-ai/ui-kit/react';
import { redactChatText } from '../../features/chat-run/index.js';
import { translateAssistantLabel, useAssistantLabels } from './dock-chrome.hooks.js';
import { ApiKeysDialog } from './ApiKeysDialog.js';
import { assistantTitleKey, dockStateDeps, dockStateHooks, dockStateOverrides } from './assistant-dock-state.hooks.js';
import { DockHost, useDockHost, useDockHostProps } from './dock-host.hooks.js';
import { DockHeaderActions } from './DockHeaderActions.js';
import { DockArchiveSelected, DockDispositionHistory } from './DockDisposition.js';
import { StudioMicButton } from './DockMicButton.js';
import { useDockChatCleanup } from './dock-cleanup.hooks.js';
import { isDesktopAdmin } from './dock-folders.hooks.js';
import { skillInstallConfirmationHost } from './dock-skills.hooks.js';
import { useStudioRunContext } from './dock-reply.hooks.js';
import { useDockTitle } from './dock-title.hooks.js';
import { StudioChatContext, useStudioChatPane } from './dock-transcript.hooks.js';
import { renderSaveReply } from './SaveReply.js';
import { forkHandler } from './dock-fork.js';

type PaneBinding = AssistantDockBinding['pane'];
const noDockFetch: typeof fetch = async () => { throw new Error('This dock uses the Studio API.'); };
const noDeepLink = () => {};

const AssistantDock = bindAssistantDockShell({
  state: { kit: { ChatPane: StudioPane }, hooks: dockStateHooks, deps: dockStateDeps },
  pane: {
    kit: { JiniChatProvider, ConversationTitle: StudioTitle, ChatSettingsDialog,
      ChatCleanupPanel: StudioCleanupPanel, ChatCleanupSelectionActions: StudioCleanupSelectionActions,
      PushToTalkMicButton: StudioMicButton, chat: { useT: useChatT } },
    hooks: {
      useDockChatCleanup,
      useWiredAssistantSubagentsSettings: () => ({ tooltipKey: useDockHost().runtime.subagents ? 'This chat can use subagents' : null }),
    },
    deps: {
      createAdminTypedAnswerPoster: ({ fetch }) => createTypedAnswerPoster({ baseUrl: '', fetch, toolName: 'ask_choice' }),
      createMidRunMessagePoster, fetch: noDockFetch, baseUrl: '', onSecretRedacted() {},
      translateAiAssistant: translateAssistantLabel,
      skillInstallConfirmationHost, voiceInputEnabled: true, isDesktopAdmin, assistantTitleKey,
      toolCallOptions: CHAT_TOOL_CALL_OPTIONS, replyLengthOptions: REPLY_LENGTH_OPTIONS,
      folderWindowNoteKey: 'Folder window opened on the computer running Open Marketing', localCliDataAttribute: 'data-om-local-cli',
    },
  },
}, {
  state: dockStateOverrides,
  pane: {
    kit: { DockLeadingAccessory: StudioLeadingAccessory, DockCleanupHeader: StudioHeader,
      ChatSettingsDialog: StudioSettings, ConfirmDialog: StudioConfirmDialog },
    deps: { dockSettingsMenuSections: (input, { display }) => dockSettingsMenuSections(input, { display }) },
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
  const chat = useDockHost();
  const { pane } = chat;
  const { api, runtime } = useDockHostProps();
  const runContext = useStudioRunContext({ runContext: bound.runContext, replyLength: chat.reply.preferences.replyLength });
  return <ChatPane {...bound} {...pane} onForkFromMessage={chat.busy ? undefined : forkHandler(chat.binding)} conversationId={null} agentControl={undefined} transport={bound.transport} runContext={runContext}
    deliverTypedAnswer={undefined} deliverMidRunMessage={undefined} subscribeToSurfaces={undefined}
    renderMessageActions={renderSaveReply({ api, runtime })}
    runtimeAccess={undefined} onConfigureApi={undefined} uploadAttachments={pane.uploadAttachments ? bound.uploadAttachments : undefined}
    redactUserText={redactChatText} useChatPaneHook={useStudioChatPane} agentHandle="chat" footer={<StudioStatus />}
    runtimeModelMenuFooter={chat.runtime.providerKeys?.map(providerKeySwitch)} />;
}

function providerKeySwitch(props: ComponentProps<typeof Switch>) {
  return <Switch key={props.label} {...props} />;
}

/** Jini owns the header and its menus. The history slot supplies server-side search and busy state.
 * The subagents icon stays in the header: Jini would hide it because OM's permissions have a subagents row. */
function StudioHeader(props: ComponentProps<NonNullable<PaneBinding['kit']['DockCleanupHeader']>>) {
  const kit = useAdminKit();
  const { section } = useDockHost().watch;
  const translateAiAssistant = useAssistantLabels();
  return <AdminKitProvider kit={{ ...kit, chat: { ...kit.chat, ConversationList: StudioConversationList },
    components: { ...kit.components, InfoTip: StudioHeaderTip } }}>
    <DockCleanupHeader {...props} translateAiAssistant={translateAiAssistant} DockHeader={DockHeader} headerActions={<DockHeaderActions />}
      hideSubagentsIndicator={false}
      additionalSettingsMenuSections={section ? [...(props.additionalSettingsMenuSections ?? []), section] : props.additionalSettingsMenuSections}
      runtime={props.runtime && { ...props.runtime, visible: { useClaudeInChrome: false, preferSubagents: false } }} />
  </AdminKitProvider>;
}

function StudioConversationList(props: KitConversationListProps) {
  const { history, busy } = useDockHost();
  return <ConversationList {...props} conversations={props.conversations.map(history.historyTitle)} onTogglePin={undefined} hooks={defaultConversationListHooks}
    onSearch={history.onSearch} emptyState={history.emptyState} createDisabled={history.navigationDisabled} selectable={props.selectable && !busy}
    onRename={busy ? undefined : props.onRename} onDelete={busy ? undefined : props.onDelete} />;
}

function StudioConfirmDialog(props: ComponentProps<typeof ConfirmDialog>) {
  return <ConfirmDialog {...props} agentMayConfirm={false} />;
}

function StudioHeaderTip(props: ComponentProps<typeof InfoTip>) {
  return <InfoTip {...props} agentHandle={props.agentHandle === 'assistant-subagents-indicator' ? false : props.agentHandle} />;
}

type CleanupPanelProps = ComponentProps<PaneBinding['kit']['ChatCleanupPanel']>;

// The Admin binder carries a structural slice. Both slots receive the full state from useDockChatCleanup.
function StudioCleanupPanel({ cleanup, confirm }: CleanupPanelProps) {
  const { props } = useContext(DockHost)!;
  return props.api.deleteConversation && <>
    <ChatCleanupPanel cleanup={cleanup as WiredChatCleanup} confirm={confirm} />
    {cleanup.open && <DockDispositionHistory />}
  </>;
}

function StudioCleanupSelectionActions({ cleanup, confirm }: CleanupPanelProps) {
  return <><ChatCleanupSelectionActions cleanup={cleanup as WiredChatCleanup} confirm={confirm} />
    <DockArchiveSelected cleanup={cleanup as WiredChatCleanup} />
  </>;
}

/** Jini's ConversationTitle always repeats its label as the tooltip, so Studio draws the button and reuses Jini's editor. */
function StudioTitle({ title, displayTitle, onRename, disabled, report }: ComponentProps<typeof ConversationTitle>) {
  const { busy } = useDockHost();
  const t = useChatT();
  const rename = useDockTitle({ onRename });
  return rename.editing ? <ConversationTitleEditor report={report} title={title} onCancel={rename.cancel} onCommit={rename.commit} />
    : <button type="button" className="jini-conv-title-button" aria-label={t('Rename chat')} disabled={busy || disabled} onClick={rename.edit}>{displayTitle}</button>;
}

function StudioLeadingAccessory(props: ComponentProps<typeof DockLeadingAccessory>) {
  const selectedPluginHandles = props.pluginChips.map(pluginHandle).join(' ');
  const { folderLimit } = useDockHost();
  const t = useChatT();
  const accessory = <DockLeadingAccessory {...props} folderDrop={folderLimit ? { ...props.folderDrop, notice: null } : props.folderDrop} />;
  return <>
    {selectedPluginHandles ? <div data-chat-addons={selectedPluginHandles}>{accessory}</div> : accessory}
    {folderLimit && <p role="alert" className="jini-chat-pane__error">{t('You can attach up to 10 folder references to a message.')}</p>}
  </>;
}

function pluginHandle({ pluginRefId }: { pluginRefId: string }) {
  return agentHandleSegment({ value: pluginRefId });
}

/** Studio's advanced settings add work mode and the runtime browser preference. Also hosts the API keys dialog. */
function StudioSettings(bound: KitChatSettingsDialogProps) {
  const { props, chat } = useContext(DockHost)!;
  return <>
    {props.open && bound.open && <ChatSettingsDialog {...bound} {...chat.behavior} keepSubagentsRow open displaySections={chat.watch.section ? [...bound.displaySections, chat.watch.section] : bound.displaySections} displayExtra={<>{bound.displayExtra}<div className="jini-chat-cleanup">
      {chat.runtime.nativeBrowser && <Switch {...chat.runtime.nativeBrowser} />}
      {chat.screens.toggle && <Switch {...chat.screens.toggle} />}
    </div></>} />}
    {props.open && chat.keys.open && <ApiKeysDialog api={props.api} runtime={props.runtime} close={chat.keys.close} leave={chat.keys.leave} />}
  </>;
}

function StudioStatus() {
  const t = useT();
  const { watch, attachmentNotice, state, secureText, modeText, navigationText, statusNotice, runtime, chooseAnother } = useDockHost();
  const { recovery } = runtime;
  const blocked = !runtime.ready && !runtime.checking;
  const setupStatus = (!runtime.scanNotice && modeText) || t('No AI connected.');
  return <>
    <div className="om-chat-status" role="status">
      {/* The owner sees the work happen; watching needs no caption under the composer. */}
      {watch.status && watch.status !== 'Working on screen' && <p>{t(watch.status)}{watch.destination && <> · {t(watch.destination)}</>}</p>}
      {watch.status === 'This action is available in background.' && <Button variant="secondary" onPress={watch.background} agentHandle="chat-watch-background">{t('Run in background')}</Button>}
      {watch.status === 'Watch paused' && <Button variant="secondary" onPress={watch.resume} agentHandle="chat-watch-resume" attrs={{ 'data-watch-resume': '' }}>{t('Resume watch')}</Button>}
      {attachmentNotice && <div className="jini-chat-pane__error" role="alert">{attachmentNotice}</div>}
      {recovery && <Toast className="om-chat-recovery" role="alert" tone="error" ttlMs={0} message={recovery.message}
        onDismiss={runtime.dismissRecovery} onAction={recovery.retry} actionLabel={t('Try again with another AI')} />}
      {state.secureNotice && <p role={state.secureRefused ? 'alert' : undefined} className={state.secureRefused ? 'om-chat-refusal' : undefined}>{secureText}</p>}
      {blocked && <p className="om-chat-setup"><span>{setupStatus}</span> <button type="button" className="om-chat-setup-link" onClick={chooseAnother} data-agent-element="chat-choose-another-ai" data-agent-label={t('Set up AI')} data-agent-role="button">{t('Set up AI')}</button></p>}
      {runtime.scanNotice && <p role="alert">{runtime.scanNotice}</p>}
      {modeText && !blocked && !runtime.checking && !runtime.scanNotice && <span>{modeText}</span>}{navigationText && <p>{navigationText}</p>}{statusNotice && <p className="om-chat-run-notice">{statusNotice}</p>}
    </div>
  </>;
}
