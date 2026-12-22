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
