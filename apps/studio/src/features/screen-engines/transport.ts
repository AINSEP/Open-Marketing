/** Wraps the chat transport: adds the engine's instructions to a new run and has screens in the reply
 * split out of it. */
import type { ChatTransport, RunHandlers } from '@jini-ai/chat';
import type { ScreenEngine } from './contract.js';
import { loadScreenRuntime } from './loader.js';

export interface ScreenTransportDependencies {
  readonly transport: ChatTransport;
  /** The engine to instruct the model with for this send, or null when drawn screens are off here. */
  engine(): Promise<ScreenEngine | null>;
}

export function screenTransport({ transport, engine }: ScreenTransportDependencies): ChatTransport {
  return {
    ...transport,
    async startRun(input, handlers) {
      const chosen = await engine();
      const context = chosen ? { ...input.context, screenEngine: { id: chosen.id, version: chosen.version, instructions: chosen.instructions } } : input.context;
      return transport.startRun({ ...input, context }, await splitting({ handlers }));
    },
    reattachRun: async (runId, handlers, options) => transport.reattachRun(runId, await splitting({ handlers }), options),
  };
}

/** Without the splitting code a reply is still shown, as it was written. */
async function splitting({ handlers }: { handlers: RunHandlers }): Promise<RunHandlers> {
  const runtime = await loadScreenRuntime();
  return runtime ? runtime.screenHandlers({ handlers }) : handlers;
}
