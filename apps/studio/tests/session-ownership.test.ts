import { expect, it, vi } from 'vitest';
import type { RunHandlers } from '@jini-ai/chat';
import type { RunEvent } from '@open-marketing/contracts';
import { createChatSession } from '../src/features/chat-run/index.js';
import { createSampleStudioApi, type StudioApiPort } from '../src/shared/api/index.js';
import { testRuntime } from './support/runtime.js';

function reply({ runId, sequence, text }: { runId: string; sequence: number; text?: string }): RunEvent {
  return { protocolVersion: 1, eventId: 'event-' + sequence, runId, sequence, correlationId: 'correlation', traceId: 'trace',
    kind: text ? 'delta' : 'ended', payload: text ? { text } : {} };
}

function fixture({ chat = 'original' }: { chat?: string } = {}) {
  const { runtime } = testRuntime();
  const entered = Promise.withResolvers<void>(), release = Promise.withResolvers<void>();
  const closed = Promise.withResolvers<void>();
  const fork = vi.fn<NonNullable<StudioApiPort['forkConversation']>>();
  let starts = 0;
  const api: StudioApiPort = {
    ...createSampleStudioApi({ runtime }), forkConversation: fork,
    async conversation({ conversationId }) {
      return { ok: true, value: { conversation: { conversationId, title: conversationId, createdAt: 1, updatedAt: 1 }, messages: [], cursor: null } };
    },
    async start() {
      return { ok: true, value: { conversationId: chat, runId: chat + '-' + ++starts, status: 'pending', expiresAt: 11000 } };
    },
    async cancel({ runId }) { return { ok: true, value: { runId, status: 'cancelled' } }; },
    async *events({ runId, after }) {
      entered.resolve();
      try {
        await release.promise;
        yield { ok: true, value: reply({ runId, sequence: after + 1, text: runId }) };
        yield { ok: true, value: reply({ runId, sequence: after + 2 }) };
      } finally { closed.resolve(); }
    },
  };
  const session = createChatSession({ api, runtime, async navigate() { throw new Error('Unexpected navigation'); } });
  const handlers: RunHandlers = { onDone: vi.fn(), onEvent: vi.fn(), onError: vi.fn(), onCheckpoint: vi.fn() };
  const send = () => session.send({ text: 'Hello' });
  return { session, send, closed: closed.promise, entered: entered.promise, release: release.resolve, handlers, fork };
}

it('ignores the cancelled stream after resending', async () => {
  const f = fixture();
  const first = f.send();
  await f.entered;
  await f.session.cancel();
  const second = f.send();
  f.release();
  await Promise.all([first, second]);
  expect(f.session.getSnapshot().messages.filter(m => m.role === 'assistant').map(m => m.text)).toEqual(['original-2']);
  f.session.dispose();
});

it('keeps a late reply from a previous chat out of the selected transcript', async () => {
  const f = fixture();
  const first = f.send();
  await f.entered;
  await f.session.cancel();
  await f.session.selectConversation({ conversationId: 'other' });
  const reconnect = f.session.transport.reattachRun('original-1', f.handlers, { signal: new AbortController().signal });
  f.release();
  await expect(reconnect).rejects.toThrow('Invalid run.');
  await Promise.all([first, f.closed]);
  expect(f.session.getSnapshot()).toMatchObject({ conversationId: 'other', messages: [], status: 'idle' });
  expect(f.handlers.onCheckpoint).not.toHaveBeenCalled();
  f.session.dispose();
});

it('keeps the source selected when a split is requested mid-run', async () => {
  const f = fixture();
  const sending = f.send();
  await f.entered;
  await f.session.forkConversation({ title: 'Split', summary: 'So far' });
  expect(f.fork).not.toHaveBeenCalled();
  f.release();
  await sending;
  expect(f.session.getSnapshot().conversationId).toBe('original');
  f.session.dispose();
});

it('reconnects to the running reply without starting a second turn', async () => {
  const f = fixture();
  const sending = f.send();
  await f.entered;
  await f.session.transport.reattachRun('original-1', f.handlers, { signal: new AbortController().signal });
  f.release();
  await sending;
  expect(f.handlers.onDone).toHaveBeenCalledTimes(1);
  expect(f.handlers.onEvent).toHaveBeenCalledWith({ kind: 'text', text: 'original-1' });
  f.session.dispose();
});

it('isolates simultaneous replies in two chat sessions', async () => {
  const a = fixture({ chat: 'left' }), b = fixture({ chat: 'right' });
  const sends = [a.send(), b.send()];
  await Promise.all([a.entered, b.entered]);
  b.release();
  a.release();
  await Promise.all(sends);
  expect(a.session.getSnapshot().messages.at(-1)?.text).toBe('left-1');
  expect(b.session.getSnapshot().messages.at(-1)?.text).toBe('right-1');
  a.session.dispose();
  b.session.dispose();
});

it('keeps the new chat empty when selection changes while a send waits for preferences', async () => {
  const f = fixture();
  await f.session.selectConversation({ conversationId: 'original' });
  const sending = f.send();
  await f.session.newConversation();
  f.release();
  await sending;
  expect(f.session.getSnapshot()).toMatchObject({ conversationId: null, messages: [], status: 'idle' });
  f.session.dispose();
});

it('does not transfer the transcript to a different chat named by a late start receipt', async () => {
  const f = fixture({ chat: 'other' });
  await f.session.selectConversation({ conversationId: 'original' });
  f.release();
  await f.send();
  expect(f.session.getSnapshot().conversationId).toBe('original');
  expect(f.session.getSnapshot().messages.filter(message => message.role === 'assistant')).toEqual([]);
  f.session.dispose();
});

it('keeps a fork created during a reply from taking over the source run', async () => {
  const f = fixture();
  const created = Promise.withResolvers<void>();
  f.fork.mockImplementation(async () => {
    await created.promise;
    return { ok: true, value: { conversationId: 'fork', title: 'Split', createdAt: 1, updatedAt: 1 } };
  });
  await f.session.selectConversation({ conversationId: 'original' });
  const splitting = f.session.forkConversation({ title: 'Split', summary: 'Earlier answer' });
  const sending = f.send();
  await f.entered;
  created.resolve();
  await splitting;
  expect(f.fork).toHaveBeenCalledOnce();
  expect(f.session.getSnapshot()).toMatchObject({ conversationId: 'original', status: 'running' });
  f.release();
  await sending;
  expect(f.session.getSnapshot().messages.at(-1)?.text).toBe('original-1');
  f.session.dispose();
});
