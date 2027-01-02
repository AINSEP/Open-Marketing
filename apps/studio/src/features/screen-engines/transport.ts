/** Wraps the chat transport: adds the engine's instructions to a new run and has screens in the reply
 * split out of it. Without the screen code a run goes out, and its reply is shown, as written. */
import type { ChatTransport } from '@jini-ai/chat';
import type { ScreenEngine } from './contract.js';
import { loadScreenRuntime, screenRuntime } from './loader.js';

export interface ScreenTransportDependencies {
  readonly transport: ChatTransport;
  /** null when drawn screens are off, so the run is an ordinary one. */
  engine(): Promise<ScreenEngine | null>;
}

export function screenTransport({ transport, engine }: ScreenTransportDependencies): ChatTransport {
  return {
    ...transport,
    startRun: async (input, handlers) => {
      const chosen = await engine();
      // An ordinary run never waits for the screen code.
      const runtime = chosen ? await loadScreenRuntime() : screenRuntime();
      return transport.startRun(chosen && runtime ? runtime.screenInput({ input, engine: chosen }) : input, runtime?.screenHandlers({ handlers }) ?? handlers);
    },
    reattachRun: async (runId, handlers, options) =>
      transport.reattachRun(runId, (await loadScreenRuntime())?.screenHandlers({ handlers }) ?? handlers, options),
  };
}
