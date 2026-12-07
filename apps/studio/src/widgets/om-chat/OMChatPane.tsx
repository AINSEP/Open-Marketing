import { createPortal } from 'react-dom';
import { ChatSurfacesProvider, type ChatSurfaces } from '@jini-ai/chat/react';
import { ChatFab } from '@jini-ai/admin/shell/components/ChatFab/ChatFab';
import { getAgentModelContext } from '@jini-ai/agentic/dom';
import { useT } from '@jini-ai/ui';
import { buildA2uiCatalogFromRegistry } from '@jini-ai/ui/a2ui';
import { DEFAULT_INTERACTIVE_UI_REGISTRY } from '@jini-ai/ui/interactive-ui';
import { McpUiHost } from '@jini-ai/ui/mcp-ui';
import '@jini-ai/ui/settings-dialog.css';
import '@jini-ai/chat/react/styles/chat-settings.css';
import '@jini-ai/admin/themes/default/chat.css';
import '@jini-ai/admin/shell/components/AssistantDock/dock.css';
import './chat.css';
import { useOMChatPane, usePluginOMChatPane } from './OMChatPane.hooks.js';
import type { OMChatPaneProps, OMChatPaneModel } from './OMChatPane.hooks.js';
import { StudioChatSurface } from './assistant-dock.js';

export const chatSurfaces = {
  mcpUi: { Host: McpUiHost },
  interactiveUi: { defaultRegistry: DEFAULT_INTERACTIVE_UI_REGISTRY },
  a2ui: { catalogFromRegistry: buildA2uiCatalogFromRegistry },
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
    <AssistantToggle slot={props.toggleSlot} fab={chat.fab} />
    <aside id="om-chat" className="chat-panel om-jini-chat admin-chat-dock" hidden={!props.open} aria-label={t('Assistant')}
      tabIndex={-1} ref={chat.panelRef} onKeyDown={chat.keyDown} onKeyDownCapture={chat.keysCapture} onClickCapture={chat.click}>
      {chat.mountPane && <StudioChatSurface props={props} chat={chat} />}
    </aside>
  </>;
}

/** A host that supplies a top-bar slot gets the toggle there, fixed in place; without one the toggle floats and drags. */
function AssistantToggle({ slot, fab }: { slot: HTMLElement | null | undefined; fab: OMChatPaneModel['fab'] }) {
  if (slot === undefined) return <ChatFab {...fab} />;
  return slot ? createPortal(<ChatFab {...fab} useFab={barPosition} />, slot) : null;
}
const barPosition = () => ({ style: { right: 0, bottom: 0 }, onPointerDown() {}, consumeDragFlag: () => false, isDragging: false });
