/** @vitest-environment jsdom */
import { expect, it, vi } from 'vitest';
import type { ChatMessage as JiniMessage, RunHandlers } from '@jini-ai/chat';
import { AGENT_FAILURE_EVENT, projectAgentFailureMessage } from '@jini-ai/admin/shell/components/AssistantDock/agent-failure';
import type { RunEvent } from '@open-marketing/contracts';
import { statusNotice } from '../src/widgets/om-chat/dock-chrome.hooks.js';
import { savedMessages } from '../src/widgets/om-chat/dock-transcript.hooks.js';
import { testStudio } from './support/studio.js';

const runId = 'run-original';
const said = 'error (AGENT_AUTH_REQUIRED): Incorrect API key provided: you can find your API key at the dashboard.';

function failedEvent(): RunEvent {
  return { protocolVersion: 1, eventId: 'event-1', runId, sequence: 1, correlationId: 'correlation', traceId: 'trace',
    kind: 'error', payload: { code: 'unavailable', category: 'AGENT_AUTH_REQUIRED', detail: said } };
}

/** The reply as Jini's chat draws it: the checkpoint it saved, with its own failure projection. */
function shownFailure({ message }: { message: JiniMessage }): string {
  const projected = projectAgentFailureMessage({ message });
  const card = projected.events?.find(event => event.kind === 'ext' && event.name === AGENT_FAILURE_EVENT);
  return JSON.stringify(card);
}

it('puts the provider reason on the failed reply instead of saying no cause was reported', async () => {
  const host = testStudio();
  const { api, session } = host.props;
  api.start = async () => ({ ok: true, value: { runId, status: 'pending', expiresAt: 61000, mode: 'cli' } });
  api.events = async function* () { yield { ok: true, value: failedEvent() }; };
  const checkpoints: JiniMessage[] = [];
  const onDone = vi.fn();
  const handlers: RunHandlers = { onEvent() {}, onDone, onError() {}, onCheckpoint: message => { checkpoints.push(message); } };
  try {
    await session.transport.startRun({ history: [{ id: 'draft', role: 'user', content: 'Say hello' }], signal: new AbortController().signal }, handlers);
    await vi.waitFor(() => expect(onDone).toHaveBeenCalledTimes(1));
    const card = shownFailure({ message: checkpoints.at(-1)! });
    expect(card).toContain('Incorrect API key provided');
    expect(card).not.toContain('without reporting a cause');
    // Said once: the reply carries it, so the footer does not repeat it.
    expect(statusNotice({ state: session.getSnapshot() })).toBe('');
  } finally { host.dispose(); }
});

it('keeps the provider reason on a failed reply reopened from saved history', () => {
  const host = testStudio();
  try {
    const [message] = savedMessages({ state: { ...host.props.session.getSnapshot(), messages: [{ id: runId + '-reply', role: 'assistant', text: '', runId,
      runStatus: 'failed', failure: { category: 'AGENT_AUTH_REQUIRED', detail: said } }] } });
    const card = shownFailure({ message: message! });
    expect(card).toContain('Incorrect API key provided');
    expect(card).not.toContain('without reporting a cause');
  } finally { host.dispose(); }
});

// A reason that redaction removed entirely would replace the plain sentence with a marker (e2e case 58).
it('leaves the plain failure card alone when redaction removed the whole reason', async () => {
  const host = testStudio();
  const { api, session } = host.props;
  api.start = async () => ({ ok: true, value: { runId, status: 'pending', expiresAt: 61000, mode: 'model' } });
  api.events = async function* () { yield { ok: true, value: { ...failedEvent(), payload: { code: 'unavailable', detail: '[REDACTED:opaque_token]' } } }; };
  const checkpoints: JiniMessage[] = [];
  const onDone = vi.fn();
  try {
    await session.transport.startRun({ history: [{ id: 'draft', role: 'user', content: 'Say hello' }], signal: new AbortController().signal },
      { onEvent() {}, onDone, onError() {}, onCheckpoint: message => { checkpoints.push(message); } } as RunHandlers);
    await vi.waitFor(() => expect(onDone).toHaveBeenCalledTimes(1));
    expect(shownFailure({ message: checkpoints.at(-1)! })).toContain('The assistant could not continue this answer.');
    expect(statusNotice({ state: session.getSnapshot() })).toContain('[REDACTED:opaque_token]');
    const [reopened] = savedMessages({ state: { ...session.getSnapshot(), messages: [{ id: runId + '-reply', role: 'assistant', text: '', runId,
      runStatus: 'failed', failure: { detail: '[REDACTED:opaque_token]' } }] } });
    expect(shownFailure({ message: reopened! })).toContain('The assistant could not continue this answer.');
  } finally { host.dispose(); }
});

// The server ends a failed run over the frontend connection before the event poll reads the error.
it('keeps the provider reason when the server ends the run before the error event is read', async () => {
  const host = testStudio({ frontendSessionId: () => 'frontend' });
  const { api, session } = host.props;
  api.start = async () => ({ ok: true, value: { runId, status: 'pending', expiresAt: 61000, mode: 'cli' } });
  api.events = async function* ({ signal }) { await new Promise<void>(resolve => { signal.addEventListener('abort', () => resolve(), { once: true }); }); };
  const checkpoints: JiniMessage[] = [];
  try {
    await session.transport.startRun({ history: [{ id: 'draft', role: 'user', content: 'Say hello' }], signal: new AbortController().signal },
      { onEvent() {}, onDone() {}, onError() {}, onCheckpoint: message => { checkpoints.push(message); } } as RunHandlers);
    session.voidFrontendRun({ runId, status: 'interrupted', failure: { category: 'AGENT_AUTH_REQUIRED', detail: said } });
    expect(session.getSnapshot()).toMatchObject({ status: 'unavailable', turnOutcome: { kind: 'failed', service: 'AGENT_AUTH_REQUIRED' } });
    expect(shownFailure({ message: checkpoints.at(-1)! })).toContain('Incorrect API key provided');
  } finally { host.dispose(); }
});
