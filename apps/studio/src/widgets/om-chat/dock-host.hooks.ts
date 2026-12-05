import { createContext, useContext } from 'react';
import type { OMChatPaneModel, OMChatPaneProps } from './OMChatPane.hooks.js';

/** The package's component slots share this dock's Studio-owned ports. */
export const DockHost = createContext<{ props: OMChatPaneProps; chat: OMChatPaneModel } | null>(null);
export function useDockHost() {
  return useContext(DockHost)!.chat;
}

export function useDockHostProps() {
  return useContext(DockHost)!.props;
}
