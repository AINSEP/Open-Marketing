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
  api.events = async function* () {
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
