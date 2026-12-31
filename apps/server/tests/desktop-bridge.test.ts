import { expect, it, vi } from 'vitest';
import { createDesktopBridge, type DesktopChannel } from '../src/composition/desktop-bridge.js';

function fixture() {
    const send = vi.fn();
    const unsubscribe = vi.fn();
    const onMessage = vi.fn<DesktopChannel['onMessage']>(() => unsubscribe);
    const bridge = createDesktopBridge({ channel: { send, onMessage }, artifactsDir: 'downloads' });
    const receive = (message: Record<string, unknown>) => onMessage.mock.calls[0][0].listener({ message: { om: 'browser', ...message } });
    return { bridge, send, receive, unsubscribe };
}

it('buffers tabs until subscription, resolves commands synchronously and closes on a sequence gap', async () => {
    const f = fixture();
    const opening = f.bridge.open({});
    expect(f.send).toHaveBeenCalledWith({ message: { om: 'browser', t: 'connect', id: 1 } });
    f.receive({ seq: 8, t: 'tab', tabId: 99 });
    f.receive({ seq: 1, t: 'res', id: 1, result: { chrome: '1', userAgent: 'desktop', storagePath: 'relative' } });
    f.receive({ seq: 2, t: 'tab', tabId: 7 });
    const result = await opening;
    if (!result.ok) throw new Error(result.error.message);
    const relay = result.value;
    expect(relay.hello).toEqual({ chrome: '1', userAgent: 'desktop' });
    const listener = vi.fn();
    const off = relay.on({ listener });
    expect(listener).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ tabId: 7 }));
    const callback = vi.fn();
    const command = { t: 'focus' as const, tabId: 7 };
    relay.call({ command, callback });
    expect(f.send).toHaveBeenLastCalledWith({ message: { ...command, om: 'browser', id: 2 } });
    f.receive({ seq: 3, t: 'res', id: 2, result: {} });
    expect(callback).toHaveBeenCalledWith({ result: {} });
    relay.call({ command, callback });
    f.receive({ seq: 5, t: 'res', id: 3, result: {} });
    expect(callback).toHaveBeenLastCalledWith({ error: new Error('browser relay out of order') });
    expect(listener).toHaveBeenLastCalledWith({ t: 'closed', reason: 'browser relay out of order' });
    relay.call({ command, callback });
    expect(callback).toHaveBeenLastCalledWith({ error: new Error('browser relay closed') });
    off();
    relay.close({});
    expect(f.unsubscribe).toHaveBeenCalledOnce();
});

it('refuses absent or incomplete browser handshakes', async () => {
    const failure = { ok: false, error: { code: 'unavailable' } };
    expect(await createDesktopBridge({ artifactsDir: 'downloads' }).open({})).toMatchObject(failure);
    const f = fixture();
    const opening = f.bridge.open({});
    f.receive({ t: 'res', id: 1, seq: 1, result: {} });
    expect(await opening).toMatchObject(failure);
    expect(f.unsubscribe).toHaveBeenCalledOnce();
});

it('forwards command errors and settles pending calls once on close', async () => {
    const f = fixture();
    const opening = f.bridge.open({});
    f.receive({ seq: 1, t: 'res', id: 1, result: { chrome: '2', userAgent: 'desktop' } });
    const result = await opening;
    if (!result.ok) throw new Error(result.error.message);
    const callback = vi.fn();
    const command = { t: 'open' as const };
    result.value.call({ command, callback });
    f.receive({ seq: 2, t: 'res', id: 2, error: 'failed' });
    expect(callback).toHaveBeenCalledWith({ error: new Error('failed') });
    result.value.call({ command, callback });
    result.value.close({});
    f.receive({ seq: 3, t: 'res', id: 3, result: {} });
    expect(callback).toHaveBeenCalledTimes(2);
    expect(callback).toHaveBeenLastCalledWith({ error: new Error('browser relay closed') });
});
