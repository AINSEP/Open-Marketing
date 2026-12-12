import { useMemo } from 'react';
import { useT } from '@jini-ai/ui';
import { useChatPaneRuntimeInventory } from '@jini-ai/chat/react/chat-pane';
import type { ChatSession } from '../../features/chat-run/index.js';
import { pickerAgents, pickerSelection, runtimeInventory } from './runtime.rules.js';

/** One inventory scan and retry loop for the shell's Chat and AI Agents surfaces. */
export function useStudioRuntimeInventory({ session, enabled, revision }: { session: ChatSession; enabled: boolean; revision?: number }) {
  const t = useT();
  const access = useMemo(() => {
    async function list({ rescan }: { rescan: boolean }) {
      const fresh = await session.refreshRuntime({ rescan });
      const settings = fresh ?? session.getSnapshot().settings;
      const runtimes = runtimeInventory({ sample: false, settings }).filter(runtime => runtime.mode === 'cli');
      // A pending background probe can still complete after a lost response.
      if (!fresh && (rescan || !runtimes.some(runtime => runtime.discoveryPending))) throw new Error('Assistant settings unavailable.');
      return pickerAgents({ runtimes, selection: pickerSelection({ settings, runtimes }), t });
    }
    return { listAgents: () => list({ rescan: false }), rescanAgents: () => list({ rescan: true }), daemonOnline: async () => enabled };
  }, [session, enabled, revision, t]);
  return useChatPaneRuntimeInventory({ access: enabled ? access : undefined });
}
