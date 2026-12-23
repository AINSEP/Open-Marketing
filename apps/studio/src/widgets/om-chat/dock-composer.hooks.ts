import { useCallback, useRef } from 'react';
import { useT } from '@jini-ai/ui';
import { useComposerDiscoverySelect } from '@jini-ai/admin/shell/components/AssistantDock/hooks/composer-discovery.hooks';
import { useRunContext } from '@jini-ai/admin/shell/components/AssistantDock/hooks/run-context.hooks';
import { useSelectedAgentAuthWarning } from '@jini-ai/admin/shell/components/AssistantDock/hooks/use-selected-agent-auth-warning.hooks';
import { useMessagesChangeHandler } from '@jini-ai/admin/shell/components/AssistantDock/hooks/messages-change.hooks';
import type { AssistantDockBinding } from '@jini-ai/admin/shell/components/AssistantDock/AssistantDock.binding';
import { connectAccountItem } from './dock-addons.hooks.js';
import { useDockHost } from './dock-host.hooks.js';
import { useDockChatI18n } from './dock-chrome.hooks.js';
import { goToRoute } from '../../shared/ui/route-location.js';

type Hooks = AssistantDockBinding['state']['hooks'];
const addOnsRoute = '#/addons/agent-plugins';

/** A picked skill shows as a chip; this sentence is sent ahead of the message and saved with it, so it is
 * worded as the person's own, in their language, with no internal id. */
export const useDockDiscovery: Hooks['useDiscoverySelect'] = input => {
  const t = useT();
  return useComposerDiscoverySelect({
    ...input,
    navigate: route => { goToRoute({ route }); },
    resolveRoute: ({ itemId }) => itemId === connectAccountItem.id ? addOnsRoute : null,
    // The assistant loads the enabled skill through the server's scoped add-on catalog.
    loadSkillDraft: async ({ toolId }) => t('Use the skill “{name}”.', { name: input.composerCapabilities.byItemId.get(toolId)?.item.label ?? toolId }) + '\n\n',
  });
};

export const useDockVoiceInput: Hooks['useComposerVoiceInput'] = () => useDockHost().voice;

export const useDockMessages: NonNullable<Hooks['useMessages']> = input => {
  const { renderedMessages } = useDockHost().binding;
  const publishMessages = useCallback<Parameters<typeof useMessagesChangeHandler>[0]['publishMessages']>(messages => { renderedMessages.current = messages; }, [renderedMessages]);
  return useMessagesChangeHandler({ ...input, publishMessages });
};

export const useDockAuthWarning: NonNullable<Hooks['useSelectedAgentAuthWarning']> = input => {
  const { runtime } = useDockHost();
  const { t } = useDockChatI18n();
  const { agents } = runtime;
  const latest = useRef(agents);
  latest.current = agents;
  const createPort = () => ({ detectLocalAgents: async () => latest.current });
  return useSelectedAgentAuthWarning({
    ...input, createPort,
    selectWarning: ({ agentId, mode }) => mode === 'local-cli' && agents.some(agent => agent.id === agentId && agent.authStatus === 'missing')
      ? t('Sign in using this CLI in your terminal.') : null,
  });
};

/** Keep Jini's standard run context and add only OM's existing add-on hints. */
export const useDockRunContext: NonNullable<Hooks['useContext']> = input => {
  const { composerCapabilities } = useDockHost();
  const context = useRunContext(input);
  const pluginInstructions = input.pluginRefIds?.flatMap(id => {
    const plugin = composerCapabilities.byPluginRefId.get(id);
    return plugin ? [plugin.item.label + ' (' + id + ')'] : [];
  });
  return () => ({ ...context(), pluginInstructions });
};
