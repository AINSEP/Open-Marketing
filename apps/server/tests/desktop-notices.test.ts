import { expect, it } from 'vitest';
import { desktopReminderNotices } from '../src/composition/desktop-notices.js';

it('sends a bounded reminder message to the desktop app', () => {
    const sent: object[] = [];
    const notify = desktopReminderNotices({ channel: { send: ({ message }) => { sent.push(message); }, onMessage: () => () => {} } });
    notify({ id: 'notice-1', title: 't'.repeat(300), body: 'b'.repeat(900) });
    expect(sent).toEqual([{ om: 'notify', t: 'reminder', id: 'notice-1', title: 't'.repeat(200), body: 'b'.repeat(300) }]);
});
