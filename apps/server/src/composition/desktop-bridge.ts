/** The desktop app's raw CDP relay over this process's Node IPC channel (the desktop spawns the server with an "ipc" slot).
 * Wire: to desktop {om:"browser",t:"connect"|"cmd"|"open"|"close"|"focus",id,...}; from desktop {om:"browser",seq,t:"res"|"tab"|"cdp"|"gone"|"download",...}.
 * Replies and events are dispatched synchronously and in order: the backend's CDP shim depends on it.
 * Construction is inert: nothing is sent or subscribed until a relay is opened. */
import { isAbsolute } from 'node:path';
import type { Outcome } from '@open-marketing/contracts';
import { localFailure } from './local-auth.js';

/** This process's IPC channel (process.send / process.on('message')), absent without the desktop. */
export interface DesktopChannel {
    send(required: { message: object }): void;
    /** Listening keeps the process alive; the returned unsubscribe lets it exit again. */
    onMessage(required: { listener: (input: { message: unknown }) => void }): () => void;
}
export type CdpRelayCommand = { t: 'cmd'; tabId: number; method: string; params?: object; sessionId?: string }
    | { t: 'open'; url?: string } | { t: 'close'; tabId: number } | { t: 'focus'; tabId: number };
export type CdpRelayEvent = { t: 'tab'; tabId: number; opener?: number } | { t: 'cdp'; tabId: number; method: string; params?: object; sessionId?: string }
    | { t: 'gone'; tabId: number; reason?: string } | { t: 'download'; tabId?: number; name: string; path: string; bytes: number; state: string }
    | { t: 'closed'; reason: string };
export type CdpRelayReply = { error?: Error; result?: unknown };
/** One live relay. `call` answers through a synchronous callback (no promise hop). */
export interface CdpRelay {
    readonly hello: { chrome: string; userAgent: string; storagePath?: string };
    readonly artifactsDir: string;
    call(required: { command: CdpRelayCommand; callback: (reply: CdpRelayReply) => void }): void;
    on(required: { listener: (event: CdpRelayEvent) => void }): () => void;
    close(required: Record<string, never>): void;
}
export type CdpRelayOpener = (required: Record<string, never>) => Promise<Outcome<CdpRelay>>;

type Wire = { om?: unknown; seq?: unknown; t?: unknown; id?: unknown; error?: unknown; result?: unknown };
const tag = 'browser';
const desktopOnly = 'browser.no_backend: the in-app browser needs the Open Marketing desktop app; pick another browser in Settings → Browser';

/** Per-relay state: pending callbacks, listeners and the event buffer kept until the first listener attaches. */
function relayState() {
    return { nextId: 1, seq: 0, closed: false, connectId: 0, pending: new Map<number, (reply: CdpRelayReply) => void>(),
        listeners: new Set<(event: CdpRelayEvent) => void>(), buffered: [] as CdpRelayEvent[] };
}
type RelayState = ReturnType<typeof relayState>;

function deliver(required: { state: RelayState; message: Wire }): void {
    const { state, message } = required;
    if (message.t === 'res') {
        const callback = state.pending.get(Number(message.id));
        state.pending.delete(Number(message.id));
        callback?.(typeof message.error === 'string' ? { error: new Error(message.error) } : { result: message.result });
        return;
    }
    const event = message as unknown as CdpRelayEvent;
    if (state.listeners.size === 0) state.buffered.push(event);
    for (const listener of state.listeners) listener(event);
}

function relayStorage({ path }: { path: unknown }): { storagePath?: string } {
    return typeof path === 'string' && path.length <= 4096 && isAbsolute(path) ? { storagePath: path } : {};
}

/** Opens one relay at a time; opening another closes the previous one. A sequence gap closes the relay (fail closed).
 * @example const open = createDesktopBridge({ channel, artifactsDir }); const relay = await open({});
 * @complexity O(1) per message. */
export function createDesktopBridge(required: { channel?: DesktopChannel; artifactsDir: string }, optional: { connectTimeoutMs?: number } = {}): { open: CdpRelayOpener; dispose(): void } {
    let current: { state: RelayState; unsubscribe: () => void } | undefined;
    const channel = required.channel;

    function shut(input: { state: RelayState; reason: string }): void {
        if (input.state.closed) return;
        input.state.closed = true;
        for (const callback of input.state.pending.values()) callback({ error: new Error(input.reason) });
        input.state.pending.clear();
        for (const listener of input.state.listeners) listener({ t: 'closed', reason: input.reason });
        if (current?.state !== input.state) return;
        current.unsubscribe();
        current = undefined;
    }

    function onMessage(input: { state: RelayState; message: unknown }): void {
        const message = (typeof input.message === 'object' && input.message !== null ? input.message : {}) as Wire;
        if (message.om !== tag || input.state.closed) return;
        // Until the connect reply (seq 1) arrives, anything left over from an earlier relay is ignored.
        if (input.state.seq === 0 && !(message.t === 'res' && message.id === input.state.connectId && message.seq === 1)) return;
        if (message.seq !== input.state.seq + 1) return shut({ state: input.state, reason: 'browser relay out of order' });
        input.state.seq += 1;
        deliver({ state: input.state, message });
    }

    function relay(input: { state: RelayState; hello: CdpRelay['hello'] }): CdpRelay {
        const { state } = input;
        return {
            hello: input.hello,
            artifactsDir: required.artifactsDir,
            call(command) {
                if (state.closed) return command.callback({ error: new Error('browser relay closed') });
                const id = state.nextId++;
                state.pending.set(id, command.callback);
                channel!.send({ message: { om: tag, ...command.command, id } });
            },
            on(subscription) {
                state.listeners.add(subscription.listener);
                for (const event of state.buffered.splice(0)) subscription.listener(event);
                return () => { state.listeners.delete(subscription.listener); };
            },
            close: () => shut({ state, reason: 'browser relay closed' }),
        };
    }

    async function open(): Promise<Outcome<CdpRelay>> {
        if (!channel) return localFailure({ code: 'unavailable', message: desktopOnly });
        if (current) shut({ state: current.state, reason: 'browser relay replaced' });
        const state = relayState();
        current = { state, unsubscribe: channel.onMessage({ listener: input => onMessage({ state, message: input.message }) }) };
        const hello = await new Promise<Outcome<CdpRelay['hello']>>(resolve => {
            const timer = setTimeout(() => resolve(localFailure({ code: 'unavailable', message: desktopOnly })), optional.connectTimeoutMs ?? 10_000);
            state.pending.set(state.nextId, reply => {
                clearTimeout(timer);
                const value = reply.result as Partial<CdpRelay['hello']> | undefined;
                resolve(reply.error || typeof value?.chrome !== 'string' || typeof value.userAgent !== 'string'
                    ? localFailure({ code: 'unavailable', message: desktopOnly }) : { ok: true, value: {
                        chrome: value.chrome, userAgent: value.userAgent, ...relayStorage({ path: value.storagePath }),
                    } });
            });
            state.connectId = state.nextId++;
            channel.send({ message: { om: tag, t: 'connect', id: state.connectId } });
        });
        if (!hello.ok) { shut({ state, reason: 'browser relay unavailable' }); return hello; }
        return { ok: true, value: relay({ state, hello: hello.value }) };
    }

    return { open: () => open(), dispose: () => { if (current) shut({ state: current.state, reason: 'browser relay closed' }); } };
}

/** This process's IPC channel when the desktop spawned it with one.
 * @example createDesktopBridge({ channel: processChannel({ process }), artifactsDir }) */
export function processChannel(required: { process: NodeJS.Process }): DesktopChannel | undefined {
    const proc = required.process;
    if (typeof proc.send !== 'function') return undefined;
    return {
        send: input => { if (proc.connected) proc.send!(input.message, undefined, undefined, () => undefined); },
        onMessage: input => {
            const listener: NodeJS.MessageListener = message => input.listener({ message });
            proc.on('message', listener);
            return () => { proc.off('message', listener); };
        },
    };
}
