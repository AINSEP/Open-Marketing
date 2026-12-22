import { spawnSync } from 'node:child_process';

/** A background job still has a TTY on stdin, but reading it would suspend the job. `ps` marks the foreground group with "+". */
export function hasTerminal({ input, pid }, { processState = id => spawnSync('ps', ['-o', 'stat=', '-p', String(id)], { encoding: 'utf8' }).stdout } = {}) {
    return Boolean(input.isTTY) && String(processState(pid)).includes('+');
}

/** Press Enter in the start terminal for a new sign-in link. The link comes over the server's private
 * channel and is only opened, or with noOpen printed; it is never written to a log or an error.
 */
export function signInOnEnter({ input, server, open, print, noOpen }, { now = () => Date.now() } = {}) {
    let pending = false;
    let readyAt = 0;
    input.on('data', chunk => {
        // Held or repeated keys must not open many tabs.
        if (!String(chunk).includes('\n') || pending || now() < readyAt) return;
        pending = server.connected;
        if (pending) server.send({ om: 'signin', t: 'new' }, () => undefined);
    });
    server.on('message', message => {
        if (message?.om !== 'signin' || message.t !== 'link') return;
        pending = false;
        readyAt = now() + 2000;
        if (noOpen) return print('New sign-in link (works once, for 3 minutes): ' + message.url);
        open(message.url);
        print('Opened a new sign-in link in your browser.');
    });
}
