import { EventEmitter } from 'node:events';
import { expect, it, vi } from 'vitest';
import { hasTerminal, signInOnRequest, forwardStopSignals } from '../scripts/signin-on-enter.mjs';

function setup({ noOpen = false } = {}) {
    let now = 0;
    const input = new EventEmitter();
    const server = Object.assign(new EventEmitter(), { connected: true, send: vi.fn() });
    const open = vi.fn();
    const print = vi.fn();
    const signals = new EventEmitter();
    signInOnRequest({ input, signals, server, open, print, noOpen }, { now: () => now });
    return { input, signals, server, open, print, advance: ({ ms }) => { now += ms; } };
}
const link = { om: 'signin', t: 'link', url: 'http://127.0.0.1:43120/bootstrap?token=secret' };

it('asks once however often Enter repeats, and opens without printing the link', () => {
    const { input, server, open, print, advance } = setup();
    input.emit('data', '\n');
    input.emit('data', '\n');
    server.emit('message', link);
    input.emit('data', '\n');
    expect(server.send).toHaveBeenCalledOnce();
    expect(open).toHaveBeenCalledWith({ url: link.url });
    expect(print.mock.calls.flat().join(' ')).not.toContain('secret');
    advance({ ms: 2000 });
    input.emit('data', '\n');
    expect(server.send).toHaveBeenCalledTimes(2);
});

it('with --no-open prints the link and opens nothing', () => {
    const { server, open, print } = setup({ noOpen: true });
    server.emit('message', link);
    expect(print.mock.calls.flat().join(' ')).toContain(link.url);
    expect(open).not.toHaveBeenCalled();
});

it('reads Enter only from a terminal in the foreground', () => {
    expect(hasTerminal({ input: { isTTY: true }, pid: 1 }, { processState: () => 'S+' })).toBe(true);
    expect(hasTerminal({ input: { isTTY: true }, pid: 1 }, { processState: () => 'S' })).toBe(false);
    expect(hasTerminal({ input: {}, pid: 1 }, { processState: () => 'S+' })).toBe(false);
});

it('opens a new link on SIGUSR2 without printing it, even with --no-open, and ignores repeats', () => {
    const { signals, input, server, open, print } = setup({ noOpen: true });
    signals.emit('SIGUSR2');
    signals.emit('SIGUSR2');
    input.emit('data', '\n');
    server.emit('message', link);
    expect(server.send).toHaveBeenCalledOnce();
    expect(open).toHaveBeenCalledWith({ url: link.url });
    expect(print.mock.calls.flat().join(' ')).not.toContain('secret');
});

it('hands SIGINT and SIGTERM on to the server', () => {
    const signals = new EventEmitter();
    const server = { kill: vi.fn() };
    forwardStopSignals({ signals, server });
    signals.emit('SIGTERM');
    signals.emit('SIGINT');
    expect(server.kill.mock.calls).toEqual([['SIGTERM'], ['SIGINT']]);
});

