/** Window and helper process crashes seen by the desktop app, sent over the private IPC channel. */
import type { ObservabilityPort } from '@jini-ai/core/contracts/observability';
import { z } from 'zod';
import { keepError } from '../observability/errors.js';
import type { DesktopChannel } from './desktop-bridge.js';

const crashSchema = z.strictObject({ om: z.literal('crash'), t: z.enum(['renderer', 'child']),
    reason: z.string().regex(/^[a-z-]{1,40}$/), exitCode: z.number().int(),
    process: z.string().regex(/^[A-Za-z ]{1,40}$/).optional() });

/** Returns the unsubscribe, which lets the process exit again.
 * @example const stop = keepDesktopCrashes({ channel, port: server.observability }); */
export function keepDesktopCrashes({ channel, port }: { channel: DesktopChannel; port: ObservabilityPort }): () => void {
    return channel.onMessage({ listener: ({ message }) => {
        const crash = crashSchema.safeParse(message);
        if (!crash.success) return;
        const { t, reason, exitCode, process: helper } = crash.data;
        const error = Object.assign(new Error('ProcessGoneError'), { name: 'ProcessGoneError', stack: undefined });
        keepError({ port, operation: 'desktop.crash', error }, { label: t,
            attributes: { 'om.code': reason, 'om.exit_code': exitCode, ...(helper ? { 'om.process': helper } : {}) } });
    } });
}
