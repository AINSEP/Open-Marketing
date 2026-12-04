import { ApiKeysDialog } from './ApiKeysDialog.js';
import { ChatPane } from '@jini-ai/chat/react/chat-pane';
import { ChatSettingsDialog, ChatSettingsSegmented, ChatSurfacesProvider, JiniChatProvider, ConversationTitle, useT as useChatT } from '@jini-ai/chat/react';
import type { ChatSurfaces } from '@jini-ai/chat/react';
import { ConfirmDialog } from '@jini-ai/admin/react';
import { ConversationList } from '@jini-ai/admin/react/kit';
import { ChatFab } from '@jini-ai/admin/shell/components/ChatFab/ChatFab';
import { DockHeaderTip } from '@jini-ai/admin/shell/components/AssistantDock/DockHeaderTip';
import { DockSettingsMenu } from '@jini-ai/admin/shell/components/AssistantDock/DockSettingsMenu';
import { SelectedAgentPluginTray } from '@jini-ai/admin/shell/components/AssistantDock/SelectedAgentPluginTray';
import { getAgentModelContext } from '@jini-ai/agentic/dom';
import { RemixIcon, useT } from '@jini-ai/ui';
import { Button, Switch, TextArea } from '@jini-ai/ui-kit/react';
import { InfoTip, Select } from '@jini-ai/ui/admin-widgets';
import { selectChange } from '../../shared/ui/select-change.js';
import { buildA2uiCatalogFromRegistry } from '@jini-ai/ui/a2ui';
import { DEFAULT_INTERACTIVE_UI_REGISTRY } from '@jini-ai/ui/interactive-ui';
import { McpUiHost } from '@jini-ai/ui/mcp-ui';
import '@jini-ai/ui/settings-dialog.css';
import '@jini-ai/chat/react/styles/chat-settings.css';
import '@jini-ai/admin/themes/default/chat.css';
import './chat.css';
import { chatPermissions, useOMChatPane, usePluginOMChatPane } from './OMChatPane.hooks.js';
import type { OMChatPaneProps, OMChatPaneModel } from './OMChatPane.hooks.js';
import { useDockChatI18n, useDockGearMenu } from './dock-chrome.hooks.js';
import { StudioChatContext } from './dock-transcript.hooks.js';
import { focusShortcutDraft } from './dock-draft.hooks.js';

export const chatSurfaces = {
  mcpUi: { Host: McpUiHost },
  interactiveUi: { defaultRegistry: DEFAULT_INTERACTIVE_UI_REGISTRY },
  a2ui: { catalogFromRegistry: buildA2uiCatalogFromRegistry },
  page: { getModelContext: getAgentModelContext },
} satisfies ChatSurfaces;

/** Keep the shell's dock/FAB and single session alive across close/reopen and navigation. */
export function OMChatPane(props: OMChatPaneProps) {
  return <ChatSurfacesProvider surfaces={chatSurfaces}>
    {props.charts ? <PluginChatPane {...props} charts={props.charts} /> : <FallbackChatPane {...props} />}
  </ChatSurfacesProvider>;
}
function PluginChatPane(props: OMChatPaneProps & { charts: NonNullable<OMChatPaneProps['charts']> }) {
  const chat = usePluginOMChatPane(props);
  return <ChatPaneView props={props} chat={chat} />;
}
function FallbackChatPane(props: OMChatPaneProps) {
  const chat = useOMChatPane(props);
  return <ChatPaneView props={props} chat={chat} />;
}
function ChatPaneView({ props, chat }: { props: OMChatPaneProps; chat: OMChatPaneModel }) {
  const { t, locale } = useDockChatI18n();
  const { watch } = chat;
  return <>
    <ChatFab {...chat.fab} />
    <aside id="om-chat" className="chat-panel om-jini-chat" data-draft-editor={!!chat.draftEditor} hidden={!props.open} aria-label={t('Assistant')} tabIndex={-1} ref={chat.panelRef} onKeyDown={chat.keyDown} onKeyDownCapture={chat.tokenPaste.keyDown} onClickCapture={chat.click}>
      {chat.mountPane && chat.pane.transport && <StudioChatContext.Provider value={chat.binding}>
        <JiniChatProvider i18n={{ t, locale }} transport={chat.pane.transport} extEventRendererRegistry={chat.registry}>
          <ChatPane key={chat.state.transcriptVersion} {...chat.pane}
            emptyState={<div className="jini-assistant-empty-state" role="status"><p>{t('Hello! Ask me to help with your marketing.')}</p></div>}
            header={props.open ? <DockControls chat={chat} /> : <></>}
            composerSlots={{ ...chat.pane.composerSlots, footerLeadingAccessory: props.open && <ServerEffort chat={chat} /> }}
            leadingAccessory={chat.selectedPlugins.length > 0 && <div data-chat-addons={chat.selectedPluginHandles}><SelectedAgentPluginTray useTHook={useChatT} chips={chat.selectedPlugins} onRemove={chat.removePlugin} /></div>}
            footer={<>{chat.draftEditor && <div className="om-unavailable-draft"><TextArea ref={focusShortcutDraft} label={t('Message draft')} rows={3} {...chat.draftEditor} /></div>}<div className="om-chat-status" role="status">
              {watch.status && <p>{t(watch.status)}{watch.destination && <> · {t(watch.destination)}</>}</p>}
              {watch.status === 'This action is available in background.' && <Button onPress={watch.background} agentHandle="chat-watch-background">{t('Run in background')}</Button>}
              {watch.status === 'Watch paused' && <Button onPress={watch.resume} agentHandle="chat-watch-resume" attrs={{ 'data-watch-resume': '' }}>{t('Resume watch')}</Button>}
              {chat.attachmentNotice && <div className="jini-chat-pane__error" role="alert">{chat.attachmentNotice}</div>}
              {chat.state.secureNotice && (chat.state.secureRefused ? <p role="alert" className="om-chat-refusal">{chat.secureText}</p> : <p>{chat.secureText}</p>)}{chat.modeText && <span>{chat.modeText}</span>}{chat.navigationText && <p>{chat.navigationText}</p>}{chat.statusNotice && <p>{chat.statusNotice}</p>}
            </div></>} />
          {props.open && <ConfirmDialog {...chat.history.deleteDialog} agentMayConfirm={false} />}
          {props.open && chat.settings.open && <ChatSettingsDialog open onClose={chat.settings.close} displaySections={chat.displaySections} permissions={{ ...chatPermissions, unavailableReason: t(chatPermissions.unavailableReason ?? '') }} t={t}
            displayExtra={<div className="jini-chat-cleanup">
              {chat.nativeBrowser && <Switch {...chat.nativeBrowser} />}
              <Button ref={chat.keys.ref} className="jini-chat-cleanup-toggle" onPress={chat.keys.show} agentHandle="chat-api-keys" attrs={{ 'aria-haspopup': 'dialog' }}><RemixIcon name="key-2-line" size={18} />{t('API keys')}</Button>
            </div>} />}
        </JiniChatProvider>
      </StudioChatContext.Provider>}
    </aside>
    {props.open && chat.keys.open && <ApiKeysDialog api={props.api} runtime={props.runtime} close={chat.keys.close} leave={chat.keys.leave} />}
  </>;
}

/** Bind Jini's header controls to Studio history and the shared quick-settings sections. */
function DockControls({ chat }: { chat: OMChatPaneModel }) {
  const t = useT();
  const historyLabel = t('Chat history'), settingsLabel = t('Chat settings');
  return <div className="jini-chat-pane__header">
    <div className="jini-chat-pane__heading"><h2 className="jini-chat-pane__title" title={chat.title}>{chat.state.conversationId
      ? <ConversationTitle key={chat.state.conversationId} title={chat.history.title} displayTitle={chat.title} onRename={chat.history.renameActive} disabled={chat.busy} />
      : chat.title}</h2></div>
    {chat.subagents && <span className="jini-chat-pane__subagents" role="status"><InfoTip label={t('This chat can use subagents')} placement="bottom" agentHandle={false} icon={<RemixIcon name="group-line" size={16} />} /></span>}
    <DockHeaderTip label={historyLabel}><ConversationList conversations={chat.history.items} activeConversationId={chat.state.conversationId} onSelect={chat.history.select} onCreate={chat.history.create}
      onRename={chat.busy ? undefined : chat.history.rename} onDelete={chat.busy ? undefined : chat.history.remove} confirmDelete={chat.history.confirmDelete}
      onSearch={chat.history.search} createDisabled={chat.busy} emptyState={chat.history.emptyState} triggerLabel={historyLabel} nativeTitle={false} /></DockHeaderTip>
    <DockHeaderTip label={settingsLabel}><DockSettingsMenu label={settingsLabel} sections={chat.menuSections} useTaxonomyRowMenuHook={useDockGearMenu} ChatSettingsSegmented={ChatSettingsSegmented} /></DockHeaderTip>
  </div>;
}

/** API effort remains selectable while Jini owns the local/API and model menus. */
function ServerEffort({ chat }: { chat: OMChatPaneModel }) {
  const t = useT();
  return chat.serverEffort?.options.length ? <div className="om-chat-effort">{t('Reasoning')}
    <Select {...chat.serverEffort} onChange={selectChange({ change: chat.serverEffort.onChange })} aria-label={t('Server model reasoning')} agentHandle="chat-server-effort" translate={t} />
  </div> : null;
}
