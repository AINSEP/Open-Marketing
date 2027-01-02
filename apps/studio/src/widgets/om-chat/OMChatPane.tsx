import { lazy, Suspense } from 'react';
import { createPortal } from 'react-dom';
import { ChatSurfacesProvider, type ChatSurfaces, type McpUiHostProps } from '@jini-ai/chat/react';
import { ChatFab } from '@jini-ai/admin/shell/components/ChatFab/ChatFab';
import { getAgentModelContext } from '@jini-ai/agentic/dom';
import { useT } from '@jini-ai/ui';
import { mediaContentUrlPattern } from '@open-marketing/contracts';
import { buildA2uiCatalogFromRegistry } from '@jini-ai/ui/a2ui';
import { DEFAULT_INTERACTIVE_UI_REGISTRY } from '@jini-ai/ui/interactive-ui';
import '@jini-ai/ui/settings-dialog.css';
import '@jini-ai/chat/react/styles/chat-settings.css';
import '@jini-ai/admin/themes/default/chat.css';
import '@jini-ai/chat/react/styles/conversation-list.css';
import '@jini-ai/chat/react/styles/todo-card.css';
import '@jini-ai/admin/shell/components/AssistantDock/dock.css';
import './chat.css';
import { fixedFabPosition, useOMChatPane, usePluginOMChatPane, useQuietTitle } from './OMChatPane.hooks.js';
import type { OMChatPaneProps, OMChatPaneModel } from './OMChatPane.hooks.js';
import { waitingForApproval } from './dock-chrome.hooks.js';
import { StudioChatSurface } from './assistant-dock.js';
import { ScreenSurfaceContext } from '../../features/screen-engines/index.js';

/** Only same-origin content from this workspace's Media library can load in chat. */

// Keep the embedded app runtime out of startup until a card needs it.
const LazyMcpUiHost = lazy(async () => {
  const { McpUiHost } = await import('@jini-ai/ui/mcp-ui');
  return { default: McpUiHost };
});

function DeferredMcpUiHost(props: McpUiHostProps) {
  return <Suspense fallback={null}><LazyMcpUiHost {...props} /></Suspense>;
}

export const chatSurfaces = {
  mcpUi: { Host: DeferredMcpUiHost },
  interactiveUi: { defaultRegistry: DEFAULT_INTERACTIVE_UI_REGISTRY },
  a2ui: {
    catalogFromRegistry: buildA2uiCatalogFromRegistry,
    allowImageUrl({ url }) { return mediaContentUrlPattern.test(url); },
  },
  page: { getModelContext: getAgentModelContext },
} satisfies ChatSurfaces;

/** Keep the shell dock mounted after it first opens, across close/reopen and navigation. */
export function OMChatPane(props: OMChatPaneProps) {
  return <ChatSurfacesProvider surfaces={chatSurfaces}>
    {props.charts ? <PluginChatPane {...props} charts={props.charts} /> : <FallbackChatPane {...props} />}
  </ChatSurfacesProvider>;
}

function PluginChatPane(props: OMChatPaneProps & { charts: NonNullable<OMChatPaneProps['charts']> }) {
  return <ChatPaneView props={props} chat={usePluginOMChatPane(props)} />;
}

function FallbackChatPane(props: OMChatPaneProps) {
  return <ChatPaneView props={props} chat={useOMChatPane(props)} />;
}

function ChatPaneView({ props, chat }: { props: OMChatPaneProps; chat: OMChatPaneModel }) {
  const t = useT();
  return <>
    {!props.fullPage && <AssistantToggle slot={props.toggleSlot} fab={chat.fab} />}
    <aside id="om-chat" className={props.fullPage ? "chat-page om-jini-chat admin-chat-dock" : "chat-panel om-jini-chat admin-chat-dock"} data-shell-region={props.fullPage ? undefined : "chat-dock"} hidden={!props.open} inert={!props.open} data-awaiting-approval={waitingForApproval(chat) || undefined} aria-label={t('Assistant')}
      tabIndex={-1} ref={chat.panelRef} onKeyDown={chat.keyDown} onKeyDownCapture={chat.keysCapture} onClickCapture={chat.click}>
      <ScreenSurfaceContext.Provider value={chat.screens.surface}>
        {(props.open || chat.hasOpened) && !chat.screensLoading && <StudioChatSurface props={props} chat={chat} />}
      </ScreenSurfaceContext.Provider>
    </aside>
  </>;
}

/** A host that supplies a top-bar slot gets the toggle there, fixed in place; without one the toggle floats and drags. */
function AssistantToggle({ slot, fab }: { slot: HTMLElement | null | undefined; fab: OMChatPaneModel['fab'] }) {
  useQuietTitle({ slot });
  if (slot === undefined) return <ChatFab {...fab} />;
  return slot ? createPortal(<ChatFab {...fab} useFab={fixedFabPosition} />, slot) : null;
}
