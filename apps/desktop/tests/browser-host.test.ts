import { EventEmitter } from 'node:events';
import type { BrowserWindow, Session } from 'electron';
import { expect, it, vi } from 'vitest';
import { browserPartition, createBrowserHost } from '../src/browser-host.js';
import type { ServerChannel } from '../src/ports.js';

function fixture() {
 const send = vi.fn();
 const unsubscribe = vi.fn();
 const onMessage = vi.fn<ServerChannel['onMessage']>(() => unsubscribe);
 const session = Object.assign(new EventEmitter(), {
  getUserAgent: () => '(KHTML, like Gecko) App/1 Chrome/2 Electron/3', setUserAgent: vi.fn(),
  setPermissionRequestHandler: vi.fn(), setPermissionCheckHandler: vi.fn(), webRequest: { onBeforeRequest: vi.fn() },
 });
 const debug = Object.assign(new EventEmitter(), { attach: vi.fn(), isAttached: () => false, sendCommand: vi.fn().mockResolvedValue({ ok: true }) });
 const contents = Object.assign(new EventEmitter(), { id: 7, debugger: debug, session, setWindowOpenHandler: vi.fn(), isDestroyed: () => false });
 const window = { webContents: contents, showInactive: vi.fn(), show: vi.fn(), focus: vi.fn(), destroy: vi.fn(), close: vi.fn(), loadURL: vi.fn().mockResolvedValue(undefined) };
 // Electron's native objects only exist in the desktop process.
 const createWindow = vi.fn(() => window as unknown as BrowserWindow);
 const createSession = vi.fn(() => session as unknown as Session);
 const host = createBrowserHost({ channel: { send, onMessage }, chromeVersion: '2', downloadsDir: 'downloads',
  createSession, createWindow, fromWebContents: createWindow, makeDirectory: vi.fn() });
 const receive = (message: Record<string, unknown>) => onMessage.mock.calls[0][0].listener({ message: { om: 'browser', id: 1, ...message } });
 return { host, send, unsubscribe, session, debug, contents, window, createSession, createWindow, receive };
}

it('isolates guest pages, relays commands and replays attached tabs after reconnect', async () => {
 const f = fixture();
 expect(f.createSession).not.toHaveBeenCalled();
 f.receive({ t: 'connect' });
 expect(f.createSession).toHaveBeenCalledWith({ partition: browserPartition });
 expect(f.session.setUserAgent).toHaveBeenCalledWith('(KHTML, like Gecko) Chrome/2');
 f.receive({ t: 'open', url: 'file:///private' });
 await vi.waitFor(() => expect(f.send).toHaveBeenCalledWith({ message: expect.objectContaining({ t: 'res', error: expect.stringMatching(/http/) }) }));
 expect(f.createWindow).not.toHaveBeenCalled();
 f.receive({ t: 'open' });
 expect(f.createWindow).toHaveBeenCalledWith(expect.objectContaining({ webPreferences: expect.objectContaining({
  sandbox: true, contextIsolation: true, nodeIntegration: false, preload: undefined,
 }) }));
 expect(f.window.loadURL).toHaveBeenCalledWith('about:blank');
 const preventDefault = vi.fn();
 f.contents.emit('will-navigate', { url: 'file:///private', preventDefault });
 expect(preventDefault).toHaveBeenCalledOnce();
 const popup = f.contents.setWindowOpenHandler.mock.calls[0][0];
 expect(popup({ url: 'https://example.test' }).action).toBe('allow');
 expect(popup({ url: 'data:,text' }).action).toBe('deny');
 f.receive({ t: 'cmd', id: 3, tabId: 7, method: 'Page.enable' });
 expect(f.debug.sendCommand).toHaveBeenCalledWith('Page.enable', {}, undefined);
 await vi.waitFor(() => expect(f.send).toHaveBeenCalledWith({ message: expect.objectContaining({ id: 3, result: { ok: true } }) }));
 f.receive({ t: 'connect' });
 expect(f.send.mock.calls.slice(-2).map(([{ message }]) => [message.seq, message.t])).toEqual([[1, 'res'], [2, 'tab']]);
 expect(f.createSession).toHaveBeenCalledOnce();
 f.receive({ t: 'focus', tabId: 7 });
 expect(f.window.focus).toHaveBeenCalledOnce();
 f.host.close();
 f.host.close();
 expect(f.unsubscribe).toHaveBeenCalledOnce();
 expect(f.window.destroy).toHaveBeenCalledOnce();
});

it('reports the saved download path and completion byte count', () => {
 const f = fixture();
 f.receive({ t: 'connect' });
 const item = Object.assign(new EventEmitter(), { getFilename: () => 'photo?.png', setSavePath: vi.fn(), getReceivedBytes: () => 37 });
 f.session.emit('will-download', {}, item, f.contents);
 const path = item.setSavePath.mock.calls[0][0];
 expect(path).toMatch(/^downloads\/[^/]+-photo_\.png$/);
 item.emit('done', {}, 'completed');
 expect(f.send).toHaveBeenLastCalledWith({ message: expect.objectContaining({ t: 'download', tabId: 7, bytes: 37, state: 'completed', path }) });
 f.host.close();
});

it('keeps replies from the previous connection out of tab replay', async () => {
 const f = fixture();
 f.receive({ t: 'connect' });
 f.receive({ t: 'open', id: 2 });
 f.receive({ t: 'connect' });
 await new Promise<void>(resolve => setImmediate(resolve));
 expect(f.send.mock.calls.slice(-2).map(([{ message }]) => [message.seq, message.t])).toEqual([[1, 'res'], [2, 'tab']]);
 f.host.close();
});
