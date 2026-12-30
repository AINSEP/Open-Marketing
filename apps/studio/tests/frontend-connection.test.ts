/** @vitest-environment jsdom */
import { expect, it, vi } from 'vitest';
import { createFrontendConnection } from '../src/composition/frontend-connection.js';
import { bindPageActions } from '../src/features/chat-run/model/frontend-binding.js';
import { testRuntime } from './support/runtime.js';

function connectionFixture() {
  const host = testRuntime();
  const changed = vi.fn();
  return { host, changed, connection: createFrontendConnection({ timers: host.runtime.timers, changed }) };
}

it('stays quiet when a routine reconnect missed nothing', () => {
  const { host, changed, connection } = connectionFixture();
  connection.report({ online: true, missed: true });
  changed.mockClear();
  connection.report({ online: false });
  connection.report({ online: true, missed: false });
  host.advance({ ms: 60000 });
  expect(changed).not.toHaveBeenCalled();
  expect(connection.isOnline()).toBe(true);
});

it('reloads after a quick reconnect that missed a change', () => {
  const { changed, connection } = connectionFixture();
  connection.report({ online: true, missed: true });
  connection.report({ online: false });
  connection.report({ online: true, missed: true });
  expect(changed).toHaveBeenLastCalledWith({ online: true, reload: true, reconnected: true });
});

it('shows a lasting outage once and does not reload when nothing was missed', () => {
  const { host, changed, connection } = connectionFixture();
  connection.report({ online: true, missed: true });
  changed.mockClear();
  connection.report({ online: false });
  connection.report({ online: false });
  host.advance({ ms: 2000 });
  expect(changed.mock.calls).toEqual([[{ online: false, reload: false, reconnected: false }]]);
  connection.report({ online: true, missed: false });
  expect(changed).toHaveBeenLastCalledWith({ online: true, reload: false, reconnected: true });
});

it('forgets a pending outage when the app stops', () => {
  const { host, changed, connection } = connectionFixture();
  connection.report({ online: true });
  changed.mockClear();
  connection.report({ online: false });
  connection.dispose();
  host.advance({ ms: 60000 });
  expect(changed).not.toHaveBeenCalled();
});

it('compares the last change it received with the one the server names on reconnect', async () => {
  const sources: EventTarget[] = [];
  const reports: { online: boolean; missed?: boolean }[] = [];
  const bridge = bindPageActions({ runtime: testRuntime().runtime,
    driver: {} as Parameters<typeof bindPageActions>[0]['driver'],
    currentRun: () => null, onBound() {}, onVoided() {}, onSurface() {}, onError() {}, onConnection: input => reports.push(input),
    transport: { baseUrl: '', openStream() {
      const source = new EventTarget();
      sources.push(source);
      return { addEventListener: source.addEventListener.bind(source) as EventSource['addEventListener'], close() {} };
    } } });
  const send = (input: { type: string; [field: string]: unknown }) => sources.at(-1)!.dispatchEvent(new MessageEvent('message', { data: JSON.stringify(input) }));
  const attach = ({ id, changes }: { id: string; changes: string }) => send({ type: 'attached', sessionId: id, bindToken: 'fixture', changes });
  const reconnect = async (input: { id: string; changes: string }) => {
    const opened = sources.length;
    // The binding runs one recovery at a time; let the last one finish first.
    await new Promise(resolve => { setTimeout(resolve); });
    sources.at(-1)!.dispatchEvent(new Event('error'));
    await vi.waitFor(() => expect(sources).toHaveLength(opened + 1));
    attach(input);
  };
  try {
    attach({ id: 'one', changes: 'run.0' });
    send({ type: 'projection-changed', frontendSessionId: 'one', projection: 'media', changes: 'run.1' });
    await reconnect({ id: 'two', changes: 'run.1' });
    await reconnect({ id: 'three', changes: 'run.2' });
    await reconnect({ id: 'four', changes: 'restarted.2' });
    expect(reports.filter(report => report.online).map(report => report.missed)).toEqual([true, false, true, true]);
  } finally { bridge.close(); }
});


it('reattaches again when the replacement drops as it is attaching', async () => {
  const { host, changed, connection } = connectionFixture();
  const sources: EventTarget[] = [];
  const bridge = bindPageActions({ runtime: host.runtime,
    driver: {} as Parameters<typeof bindPageActions>[0]['driver'],
    currentRun: () => null, onBound() {}, onVoided() {}, onSurface() {}, onError() {}, onConnection: connection.report,
    transport: { baseUrl: '', openStream() {
      const source = new EventTarget();
      sources.push(source);
      return { addEventListener: source.addEventListener.bind(source) as EventSource['addEventListener'], close() {} };
    } } });
  const attach = ({ id }: { id: string }) => sources.at(-1)!.dispatchEvent(new MessageEvent('message', {
    data: JSON.stringify({ type: 'attached', sessionId: id, bindToken: 'fixture', changes: 'run.0' }),
  }));
  const lose = () => sources.at(-1)!.dispatchEvent(new Event('error'));
  try {
    attach({ id: 'one' });
    await bridge.ready;
    lose();
    expect(sources).toHaveLength(2);
    attach({ id: 'two' });
    lose();
    host.advance({ ms: 2000 });
    expect(connection.isOnline()).toBe(false);
    await vi.waitFor(() => expect(sources).toHaveLength(3));
    attach({ id: 'three' });
    expect(connection.isOnline()).toBe(true);
    expect(changed).toHaveBeenLastCalledWith({ online: true, reload: false, reconnected: true });
  } finally { bridge.close(); connection.dispose(); }
});
