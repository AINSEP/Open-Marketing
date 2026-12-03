import { ApiKeysDialog } from './ApiKeysDialog.js';
import { ChatPane } from '@jini-ai/chat/react/chat-pane';
import { ChatSettingsDialog, ChatSurfacesProvider, JiniChatProvider, ConversationList, ConversationTitle, defaultConversationListHooks } from '@jini-ai/chat/react';
import type { ChatSurfaces } from '@jini-ai/chat/react';
import { getAgentModelContext } from '@jini-ai/agentic/dom';
import { Icon, RemixIcon, UiKitProvider, useI18n, useT } from '@jini-ai/ui';
import type { KitSecretInputProps } from '@jini-ai/ui/react-kit';
import { secretControlAttrs } from '@jini-ai/core/agent-handles';
import { buildA2uiCatalogFromRegistry } from '@jini-ai/ui/a2ui';
import { DEFAULT_INTERACTIVE_UI_REGISTRY } from '@jini-ai/ui/interactive-ui';
import { McpUiHost } from '@jini-ai/ui/mcp-ui';
import '@jini-ai/ui/settings-dialog.css';
import './chat.css';
import { chatPermissions, StudioChatSession, useWatchControls, useOMChatPane, usePluginOMChatPane, useStudioSecretReveal } from './OMChatPane.hooks.js';
import type { OMChatPaneProps, OMChatPaneModel } from './OMChatPane.hooks.js';
import { ChatFab } from './ChatFab.js';

export const chatSurfaces = {
  mcpUi: { Host: McpUiHost },
  interactiveUi: { defaultRegistry: DEFAULT_INTERACTIVE_UI_REGISTRY },
  a2ui: { catalogFromRegistry: buildA2uiCatalogFromRegistry },
  page: { getModelContext: getAgentModelContext },
} satisfies ChatSurfaces;

/** Keep the shell's dock/FAB and single session alive across close/reopen and navigation. */
export function OMChatPane(props: OMChatPaneProps) {
  return <ChatSurfacesProvider surfaces={chatSurfaces}><StudioChatSession.Provider value={props.session}>
    {props.charts ? <PluginChatPane {...props} charts={props.charts} /> : <FallbackChatPane {...props} />}
  </StudioChatSession.Provider></ChatSurfacesProvider>;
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
  const { t, locale } = useI18n();
  const watch = useWatchControls(props);
  return <UiKitProvider kit={{ components: { SecretInput: StudioSecretInput }, hooks: { useOverlayContainer: chat.overlayContainer, useSecretReveal: useStudioSecretReveal } }}>
    <ChatFab {...chat.fab} open={props.open} />
    <aside id="om-chat" className="chat-panel om-jini-chat" hidden={!props.open} aria-label={t('Assistant')} tabIndex={-1} ref={chat.panelRef} onKeyDown={chat.keyDown} onKeyDownCapture={chat.tokenPaste.keyDown} onClickCapture={chat.click}>
      {chat.mountPane && <JiniChatProvider i18n={{ t, locale }} transport={chat.pane.transport} extEventRendererRegistry={chat.registry}>
          <ChatPane key={chat.state.transcriptVersion} {...chat.pane}
            emptyState={<div className="om-chat-empty-state" role="status"><p>{t('Hello! Ask me to help with your marketing.')}</p></div>}
            header={<ChatHeader chat={chat} />}
            leadingAccessory={<><ServerEffort chat={chat} /><SelectedPlugins chat={chat} />
              {props.watch && <select aria-label={t('Assistant work mode')} value={watch.preference} onChange={watch.change}>
                <option value="auto">{t('Auto')}</option><option value="watch">{t('Prefer watch')}</option><option value="background">{t('Prefer background')}</option>
              </select>}</>}
            footer={<div className="om-chat-status" role="status">
              {watch.status && <p>{t(watch.status)}{watch.destination && <> · {t(watch.destination)}</>}</p>}
              {watch.status === 'This action is available in background.' && <button type="button" onClick={watch.background}>{t('Run in background')}</button>}
              {watch.status === 'Watch paused' && <button type="button" data-watch-resume onClick={watch.resume}>{t('Resume watch')}</button>}
              {chat.attachmentNotice && <div className="jini-chat-pane__error" role="alert">{chat.attachmentNotice}</div>}
              {chat.state.secureNotice && (chat.state.secureRefused ? <p role="alert" className="om-chat-refusal">{chat.secureText}</p> : <p>{chat.secureText}</p>)}{chat.modeText && <span>{chat.modeText}</span>}{chat.navigationText && <p>{chat.navigationText}</p>}{chat.statusNotice && <p>{chat.statusNotice}</p>}
            </div>} />
          {chat.settings.open && <ChatSettingsDialog open onClose={chat.settings.close} displaySections={chat.displaySections} permissions={{ ...chatPermissions, unavailableReason: t(chatPermissions.unavailableReason ?? '') }} t={t} />}
      </JiniChatProvider>}
    </aside>
    {props.open && chat.keys.open && <ApiKeysDialog api={props.api} runtime={props.runtime} close={chat.keys.close} />}
  </UiKitProvider>;
}

/** Native control for Jini's host kit. Jini's attribute filter keeps it out of agent addressing. */
function StudioSecretInput({ label, toggleLabels, toggleAttrs, revealed, onRevealedChange, ...input }: KitSecretInputProps) {
  const t = useT();
  const reveal = useStudioSecretReveal({ value: input.value, labels: toggleLabels ?? { show: t('Show {label}', { label }), hide: t('Hide {label}', { label }) } }, { revealed, onRevealedChange });
  return <span className="jini-secret">
    <input {...secretControlAttrs({ attrs: input })} aria-label={input['aria-label'] ?? label} type={reveal.inputType} autoComplete="new-password" spellCheck={false} />
    <button {...secretControlAttrs({ attrs: toggleAttrs ?? {} })} type="button" className="jini-secret-toggle" aria-label={reveal.toggleLabel} title={reveal.toggleLabel} disabled={input.disabled} onClick={reveal.toggle}>
      <Icon name={reveal.revealed ? 'eye-off' : 'eye'} size={18} />
    </button>
  </span>;
}

function ChatHeader({ chat }: { chat: OMChatPaneModel }) {
  const t = useT();
  return <header className="jini-chat-pane__header om-chat-header">
    <div className="jini-chat-pane__heading"><h2 className="jini-chat-pane__title" title={chat.title}>{chat.state.conversationId
      ? <ConversationTitle key={chat.state.conversationId} title={chat.history.title} displayTitle={chat.title} onRename={chat.history.renameActive} disabled={chat.busy} />
      : chat.title}</h2></div>
    {chat.subagents && <span className="om-chat-subagents" role="img" tabIndex={0} aria-label={t('This chat can use subagents')} title={t('This chat can use subagents')}><RemixIcon name="group-line" size={18} /></span>}
    <button className="om-chat-icon" type="button" onClick={chat.keys.show} aria-label={t('API keys')} aria-haspopup="dialog"><RemixIcon name="key-2-line" size={18} /></button>
    <div className="om-chat-history"><ConversationList hooks={defaultConversationListHooks} conversations={chat.history.items} activeConversationId={chat.state.conversationId} onSelect={chat.history.select} onCreate={chat.history.create} onRename={chat.history.rename} onDelete={chat.history.remove} onSearch={chat.history.search} createDisabled={chat.busy} emptyState={chat.history.emptyState} triggerLabel={t('Chat history')} /></div>
    <button className="om-chat-icon" type="button" onClick={chat.settings.show} aria-label={t('Chat settings')} title={t('Chat settings')}><RemixIcon name="settings-3-line" size={18} /></button>
    <button className="om-chat-icon" type="button" onClick={chat.toggle} aria-label={t('Close assistant')} title={t('Close assistant')}><RemixIcon name="close-line" size={18} /></button>
  </header>;
}
function SelectedPlugins({ chat }: { chat: OMChatPaneModel }) {
  const t = useT();
  return chat.selectedPlugins.length ? <div className="om-chat-plugins" aria-label={t('Selected add-ons')}><span>{t('Using:')}</span>{chat.selectedPlugins.map(renderPlugin)}</div> : null;
}
function renderPlugin(plugin: OMChatPaneModel['selectedPlugins'][number]) {
  return <button type="button" key={plugin.id} onClick={plugin.remove} aria-label={plugin.removeLabel}>{plugin.label} ×</button>;
}

/** API effort remains selectable while Jini owns the local/API and model menus. */
function ServerEffort({ chat }: { chat: OMChatPaneModel }) {
  const t = useT();
 return chat.serverEffort?.options.length ? <label className="om-chat-effort">{t('Reasoning')} <select aria-label={t('Server model reasoning')} value={chat.serverEffort.value} onChange={chat.serverEffort.change} disabled={chat.serverEffort.disabled}>{chat.serverEffort.options.map(renderEffort)}</select></label> : null;
}
function renderEffort(option: { id: string; label: string }) { return <option key={option.id} value={option.id}>{option.label}</option>; }
