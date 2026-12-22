/** Pure Automations page rules: tool bridging and the live-refresh trigger. */
import { z } from 'zod';
import type { StudioApiPort, StudioRuntime } from '../../../shared/api/index.js';

/** Jini's mountScheduler calls invoke(name, input) positionally. Validate that boundary before dispatch. */
const pluginInvoke = z.function({ input: [z.string(), z.unknown()], output: z.unknown() });
const pluginTool = /^scheduler_[a-z_]{1,40}$/;
/** A chat call to one of these changes what the page lists. */
export const schedulerWrites = /^(?:.*__)?om_scheduler_(?:create|update|pause|resume|cancel)$/;

/** Bridge the plugin's invoke() onto OM's tool runner. The page shows `message` as it is.
 * Each call gets its own runner key, because the runner refuses a second call on a busy key. */
export function schedulerInvoke(required: { api: Pick<StudioApiPort, 'tool' | 'operation' | 'approvalCard' | 'toolOperations'>; runtime: StudioRuntime; signal: AbortSignal }) {
    const context = { api: required.api, runtime: required.runtime, signal: required.signal };
    const unavailable = { error: 'SCHEDULER_UNAVAILABLE', message: 'The scheduler is not available.' };
    return pluginInvoke.implementAsync(async (name, input) => {
        const operations = required.api.toolOperations;
        if (!operations || !pluginTool.test(name)) return unavailable;
        const result = await operations.run({ ...context, name: 'om_' + name, input, schema: z.unknown(), target: required.runtime.ids.next({}) });
        return result.ok ? result.value : { error: result.error.code, message: result.error.message };
    });
}
