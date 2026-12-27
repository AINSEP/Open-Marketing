/** Operating-system notifications, shown by the desktop app over this process's IPC channel.
 * Wire: to desktop {om:"notify",t:"reminder",id,title,body}. A lost message costs only the popup;
 * the notice itself is already in the alerts feed. */
import type { DesktopChannel } from './desktop-bridge.js';

/** @example openRoutines({ ...input, notify: desktopReminderNotices({ channel }) })
 * @complexity O(1): both texts are cut to what a system notification shows. */
export function desktopReminderNotices({ channel }: { channel: DesktopChannel }) {
    return ({ id, title, body }: { id: string; title: string; body: string }): void => {
        channel.send({ message: { om: 'notify', t: 'reminder', id, title: title.slice(0, 200), body: body.slice(0, 300) } });
    };
}
