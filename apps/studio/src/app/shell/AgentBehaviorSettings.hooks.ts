import { useEffect, useState } from 'react';
import type { ChatSession } from '../../features/chat-run/index.js';
import type { ProjectionRevisions } from '../../shared/api/projections.js';
import { usePortSnapshot } from '../../shared/ui/index.js';

export function useAgentBehavior({ session, projections }: { session: ChatSession; projections?: ProjectionRevisions }) {
  const state = usePortSnapshot(session);
  const changes = projections?.['assistant-settings'];
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    const refresh = () => { void session.refreshRuntime(); };
    refresh();
    return changes?.subscribe({ listener: refresh });
  }, [session, changes]);
  async function toggle({ checked }: { checked: boolean }) {
    setFailed(false);
    setFailed(!await session.selectRuntime({ chatBehavior: { showContactEmails: checked } }));
  }
  return { toggle, failed, pending: state.settingsPending, settings: state.settings?.settings };
}
