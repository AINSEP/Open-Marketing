/** @vitest-environment jsdom */
import { expect, it } from 'vitest';
import type { ChatMessage } from '@jini-ai/chat';
import type { RunEvent } from '@open-marketing/contracts';
import { savedMessages } from '../src/widgets/om-chat/dock-transcript.hooks.js';
import { testStudio } from './support/studio.js';

it('reopens a streamed reply with the same content, events and run identity as its live checkpoint', async () => {
  const host = testStudio();
  const { api, session } = host.props;
  const runId = 'run-original', conversationId = 'original';
  const done = Promise.withResolvers<void>();
  const checkpoints: ChatMessage[] = [];
  api.start = async () => ({ ok: true, value: { runId, conversationId, status: 'pending', expiresAt: 61000 } });
  api.events = async function* (): ReturnType<typeof api.events> {
    for (const [index, text] of ['Two ', 'parts', ''].entries()) {
      const event: RunEvent = { protocolVersion: 1, eventId: 'event-' + index, runId, sequence: index + 1,
        correlationId: 'correlation', traceId: 'trace', kind: text ? 'delta' : 'ended', payload: text ? { text } : {} };
      yield { ok: true, value: event };
    }
  };
  api.conversation = async () => ({ ok: true, value: {
    conversation: { conversationId, title: 'Original', createdAt: 1, updatedAt: 1 }, cursor: null,
    messages: [{ id: runId + '-reply', role: 'assistant', text: 'Two parts', runId, runStatus: 'succeeded' }],
  } });
  try {
    await session.transport.startRun({ history: [{ id: 'draft', role: 'user', content: 'Hello' }], signal: new AbortController().signal },
      { onEvent() {}, onCheckpoint: message => checkpoints.push(message), onDone: () => done.resolve(), onError: done.reject });
    await done.promise;
    await session.newConversation();
    await session.selectConversation({ conversationId });
    const reopened = savedMessages({ state: session.getSnapshot() });
    expect(reopened[0]?.content).toBe('Two parts');
    expect(checkpoints.at(-1)).toEqual(reopened[0]);
  } finally { host.dispose(); }
});

it.each(['failure', 'usage'])('keeps the live %s events when reopening a reply', async kind => {
  const host = testStudio();
  const { api, session } = host.props;
  const runId = 'run-original';
  const failure = { category: 'RATE_LIMITED' as const, detail: 'Please retry later.' };
  const usage = { kind: 'usage' as const, durationMs: 3000, inputTokens: 14, outputTokens: 2 };
  const checkpoints: ChatMessage[] = [];
  const done = Promise.withResolvers<void>();
  const base = { protocolVersion: 1 as const, runId, correlationId: 'correlation', traceId: 'trace' };
  api.events = async function* (): ReturnType<typeof api.events> {
    if (kind === 'failure') {
      yield { ok: true, value: { ...base, sequence: 1, eventId: 'failed', kind: 'error', payload: { code: 'unavailable', ...failure } } };
      return;
    }
    yield { ok: true, value: { ...base, sequence: 1, eventId: 'answer', kind: 'delta', payload: { text: 'Answer' } } };
    yield { ok: true, value: { ...base, sequence: 2, eventId: 'end', kind: 'ended', payload: {} } };
  };
  api.runStatus = async () => ({ ok: true, value: { runId, status: 'completed', usage } });
  try {
    await session.transport.reattachRun(runId, { onEvent() {}, onCheckpoint: message => checkpoints.push(message),
      onDone: () => done.resolve(), onError: done.reject }, { signal: new AbortController().signal });
    await done.promise;
    const saved = savedMessages({ state: { ...session.getSnapshot(), messages: [{
      id: runId + '-reply', role: 'assistant', runId, ...(kind === 'failure'
        ? { text: '', failure, runStatus: 'failed' as const } : { text: 'Answer', usage, runStatus: 'succeeded' as const }),
    }] } });
    expect(saved[0]).toEqual(checkpoints.at(-1));
  } finally { host.dispose(); }
});
