import type { StudioApiPort } from "../../../shared/api/index.js";
import { type ChatSession } from './session-types.js';

export function createFork(ports: {
  create: StudioApiPort['forkConversation'];
  available(): boolean;
  begin(): AbortSignal;
  disposed(): boolean;
  failed(): void;
  refresh(): Promise<void>;
  select: ChatSession['selectConversation'];
}): ChatSession['forkConversation'] {
  let forking = false;
  return async input => {
    if (forking || !ports.available()) return;
    const signal = ports.begin();
    forking = true;
    try {
      const result = await ports.create?.(input);
      if (ports.disposed()) return;
      if (!result?.ok) {
        if (!signal.aborted) ports.failed();
        return;
      }
      await ports.refresh();
      if (!signal.aborted) await ports.select({ conversationId: result.value.conversationId });
    } finally { forking = false; }
  };
}
