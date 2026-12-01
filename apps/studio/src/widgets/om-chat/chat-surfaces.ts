import { getAgentModelContext } from '@jini-ai/agentic/dom';
import type { ChatSurfaces } from '@jini-ai/chat/react';
import { buildA2uiCatalogFromRegistry } from '@jini-ai/ui/a2ui';
import { DEFAULT_INTERACTIVE_UI_REGISTRY } from '@jini-ai/ui/interactive-ui';
import { McpUiHost } from '@jini-ai/ui/mcp-ui';

/** Bind Jini's UI implementations to its chat surface port. */
export const chatSurfaces = {
  mcpUi: { Host: McpUiHost },
  interactiveUi: { defaultRegistry: DEFAULT_INTERACTIVE_UI_REGISTRY },
  a2ui: { catalogFromRegistry: buildA2uiCatalogFromRegistry },
  page: { getModelContext: getAgentModelContext },
} satisfies ChatSurfaces;
