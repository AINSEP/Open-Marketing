import { spawnSync } from 'node:child_process';

/** A background job still has a TTY on stdin, but reading it would suspend the job. `ps` marks the foreground group with "+". */
export function hasTerminal({ input, pid }, { processState = ({ pid: id }) => spawnSync('ps', ['-o', 'stat=', '-p', String(id)], { encoding: 'utf8' }).stdout } = {}) {
    return Boolean(input.isTTY) && String(processState({ pid })).includes('+');
}

/** A new sign-in link on Enter in the start terminal, or on SIGUSR2 for a launcher that runs in the
 * background (the signal always opens the browser and never prints). The link comes over the server's
 * private channel; it is never written to a log or an error, except that Enter with noOpen prints it.
 * The stream types keep the `data` and `message` listeners on Node's own callback signatures.
 * @param {{ input?: NodeJS.ReadStream, signals: NodeJS.EventEmitter,
 *   server: NodeJS.EventEmitter & Pick<import('node:child_process').ChildProcess, 'connected' | 'send'>,
 *   open: (required: { url: string }) => unknown, print: typeof console.log, noOpen: boolean }} required
 * @param {{ now?: () => number }} [optional]
 */
export function signInOnRequest({ input, signals, server, open, print, noOpen }, { now = () => Date.now() } = {}) {
    let blockedUntil = 0;
    let openRequested = false;
    const ask = () => {
        // Held or repeated requests must not open many tabs. An unanswered one (server still starting) expires.
        if (now() < blockedUntil || !server.connected) return false;
        blockedUntil = now() + 10_000;
        openRequested = false;
        server.send({ om: 'signin', t: 'new' }, () => undefined);
        return true;
    };
    input?.on('data', chunk => { if (String(chunk).includes('\n')) ask(); });
    signals.on('SIGUSR2', () => { if (ask()) openRequested = true; });
    server.on('message', message => {
        if (message?.om !== 'signin' || message.t !== 'link') return;
        blockedUntil = now() + 2000;
        if (noOpen && !openRequested) return print('New sign-in link (works once, for 3 minutes): ' + message.url);
        open({ url: message.url });
        print('Opened a new sign-in link in your browser.');
    });
}

/** Hand Ctrl+C and kill on to the server, so stopping the launcher never leaves it running. */
export function forwardStopSignals({ signals, server }) {
    for (const signal of ['SIGINT', 'SIGTERM']) signals.on(signal, () => server.kill(signal));
}
