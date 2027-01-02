/** Wraps the chat transport: adds the engine's instructions to a new run and has screens in the reply
 * split out of it. Without the screen code a run goes out, and its reply is shown, as written. */
import type { ChatTransport, RunHandlers } from '@jini-ai/chat';
import type { ScreenEngine } from './contract.js';
import { loadScreenRuntime, screenRuntime } from './loader.js';

export interface ScreenTransportDependencies {
  readonly transport: ChatTransport;
  /** null when drawn screens are off, so the run is an ordinary one. Asked only once the screen code is here. */
  engine(): Promise<ScreenEngine | null>;
}

export function screenTransport({ transport, engine }: ScreenTransportDependencies): ChatTransport {
  const splitting = async (handlers: RunHandlers) => (await loadScreenRuntime())?.screenHandlers({ handlers }) ?? handlers;
  return {
    ...transport,
    startRun: async (input, handlers) => {
      const split = await splitting(handlers);
      return transport.startRun(await screenRuntime()?.screenInput({ input, engine }) ?? input, split);
    },
    reattachRun: async (runId, handlers, options) => transport.reattachRun(runId, await splitting(handlers), options),
  };
}
