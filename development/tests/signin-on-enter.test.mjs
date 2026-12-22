import { EventEmitter } from 'node:events';
import { expect, it, vi } from 'vitest';
import { hasTerminal, signInOnEnter } from '../scripts/signin-on-enter.mjs';

function setup({ noOpen = false } = {}) {
    let now = 0;
    const input = new EventEmitter();
    const server = Object.assign(new EventEmitter(), { connected: true, send: vi.fn() });
    const open = vi.fn();
    const print = vi.fn();
    signInOnEnter({ input, server, open, print, noOpen }, { now: () => now });
    return { input, server, open, print, advance: ms => { now += ms; } };
}
const link = { om: 'signin', t: 'link', url: 'http://127.0.0.1:43120/bootstrap?token=secret' };

it('asks once however often Enter repeats, and opens without printing the link', () => {
    const { input, server, open, print, advance } = setup();
    input.emit('data', '\n');
    input.emit('data', '\n');
    server.emit('message', link);
    input.emit('data', '\n');
    expect(server.send).toHaveBeenCalledOnce();
    expect(open).toHaveBeenCalledWith(link.url);
    expect(print.mock.calls.flat().join(' ')).not.toContain('secret');
    advance(2000);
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
