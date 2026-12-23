import { EventEmitter } from 'node:events';
import { expect, it, vi } from 'vitest';
import { createLocalAuth } from '../src/composition/local-auth.js';
import { serveSignInLinks, stopWithLauncher } from '../src/composition/sign-in-channel.js';

const origin = 'http://127.0.0.1:4000';
const token = ({ letter }: { letter: string }) => letter.repeat(64);
function setup() {
    let now = 1000;
    const auth = createLocalAuth({ mode: () => 'locked', clock: { now: () => now }, bootstrapToken: token({ letter: 'a' }), studioToken: token({ letter: 'b' }), mcpToken: token({ letter: 'c' }) });
    const open = ({ link }: { link: string }) => auth.sessionResponse({ origin, request: { method: 'GET', path: '/bootstrap', headers: {},
        query: { token: new URL(link).searchParams.get('token')! } } });
    return { auth, open, first: auth.studioUrl({ origin }), advance: ({ ms }: { ms: number }) => { now += ms; } };
}

it('issues a new single-use link and refuses the older and used ones without signing anyone out', () => {
    const { auth, open, first } = setup();
    const signedIn = open({ link: first })!;
    const cookie = signedIn.headers!['set-cookie'].split(';')[0];
    const unused = auth.renewLink({ origin, token: token({ letter: 'd' }) });
    const newest = auth.renewLink({ origin, token: token({ letter: 'e' }) });
    expect(open({ link: first })?.status).toBe(401);
    expect(open({ link: unused })?.status).toBe(401);
    expect(open({ link: newest })?.status).toBe(303);
    expect(open({ link: newest })?.status).toBe(401);
    expect(auth.verify({ origin, request: { method: 'GET', path: '/api/x', headers: { cookie } }, requireCredentials: true }).ok).toBe(true);
});

it('expires a new link after three minutes', () => {
    const { auth, open, advance } = setup();
    advance({ ms: 600_000 });
    const link = auth.renewLink({ origin, token: token({ letter: 'd' }) });
    advance({ ms: 180_000 });
    expect(open({ link })?.status).toBe(401);
});

it('answers only a sign-in request from the parent channel', () => {
    let listener: (input: { message: unknown }) => void = () => {};
    const send = vi.fn();
    serveSignInLinks({ channel: { send, onMessage: input => { listener = input.listener; return () => {}; } }, renew: () => 'link' });
    listener({ message: { om: 'browser', t: 'connect', id: 1 } });
    listener({ message: { om: 'signin', t: 'new' } });
    expect(send.mock.calls).toEqual([[{ message: { om: 'signin', t: 'link', url: 'link' } }]]);
});

it('stops itself when a browser launcher goes away, and never in the desktop app', () => {
    const events = new EventEmitter();
    const stop = vi.fn();
    stopWithLauncher({ events, launcher: false, stop });
    events.emit('disconnect');
    expect(stop).not.toHaveBeenCalled();
    const off = stopWithLauncher({ events, launcher: true, stop });
    events.emit('disconnect');
    expect(stop).toHaveBeenCalledOnce();
    off();
    expect(events.listenerCount('disconnect')).toBe(0);
});

