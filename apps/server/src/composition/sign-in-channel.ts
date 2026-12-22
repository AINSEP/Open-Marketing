import { z } from 'zod';
import type { DesktopChannel } from './desktop-bridge.js';

const requestSchema = z.strictObject({ om: z.literal('signin'), t: z.literal('new') });

/** Answers the parent process (desktop app or browser launcher) with a new sign-in link over the private
 * IPC channel. Returns the unsubscribe, which lets the process exit again.
 * @example const stop = serveSignInLinks({ channel, renew: () => server.renewSignInLink({}) });
 */
export function serveSignInLinks({ channel, renew }: { channel: DesktopChannel; renew(): string }): () => void {
    return channel.onMessage({ listener: ({ message }) => {
        if (requestSchema.safeParse(message).success) channel.send({ message: { om: 'signin', t: 'link', url: renew() } });
    } });
}

/** A launcher that dies without passing on a signal closes the channel; the server then stops itself
 * instead of staying behind. Returns the unsubscribe, since the listener holds the channel open.
 * @example const off = stopWithLauncher({ events: process, launcher: true, stop: onSignal });
 */
export function stopWithLauncher({ events, launcher, stop }: { events: Pick<NodeJS.EventEmitter, 'on' | 'off'>; launcher: boolean; stop(): void }): () => void {
    if (!launcher) return () => {};
    events.on('disconnect', stop);
    return () => { events.off('disconnect', stop); };
}

