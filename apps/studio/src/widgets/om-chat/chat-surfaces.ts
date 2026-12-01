import { createElement } from 'react';
import type { ReactNode } from 'react';
import { ChatSurfacesProvider } from '@jini-ai/chat/react';
import type { ChatSurfaces } from '@jini-ai/chat/react';
import { McpUiHost } from '@jini-ai/ui/mcp-ui';
import { DEFAULT_INTERACTIVE_UI_REGISTRY } from '@jini-ai/ui/interactive-ui';
import { buildA2uiCatalogFromRegistry } from '@jini-ai/ui/a2ui';

const surfaces = {
  mcpUi: { Host: McpUiHost },
  interactiveUi: { defaultRegistry: DEFAULT_INTERACTIVE_UI_REGISTRY },
  a2ui: { catalogFromRegistry: buildA2uiCatalogFromRegistry },
  // OM page actions use the server-owned frontend session.
  page: { getModelContext: () => undefined },
} satisfies ChatSurfaces;

/** Bind Jini's renderer ports above the Studio chat pane and its cards. */
export function StudioChatSurfaces(required: { children: ReactNode }) {
  return createElement(ChatSurfacesProvider, { surfaces, children: required.children });
}
