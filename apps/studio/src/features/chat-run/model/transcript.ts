import { assistantContentFromEvents, mergeAdjacentTextEvents, type AgentEvent, type ChatMessage as JiniMessage } from '@jini-ai/chat';
import type { ChatState } from './session-types.js';
import { failureNotice, failureReplyEvent, readableFailure } from './run-rules.js';
import { localizeChatRunNotice } from './localized-transport.js';
import { a2uiSlotName, omittedChartsSlotName, surfaceSlotData } from './a2ui-slot.js';
import { usageEvents, sampleReplyUsage } from './usage.js';

type TranscriptInput = {
  message: ChatState['messages'][number];
  sample?: boolean;
  events?: readonly AgentEvent[];
};

/** Keep step boundaries intact when a live checkpoint joins streamed text. */
export function transcriptMessage({ message, sample, events }: TranscriptInput,
  optional: { t?: Parameters<typeof localizeChatRunNotice>[0]['t'] } = {}): JiniMessage {
  const projected = events ? mergeAdjacentTextEvents({ events })
    : withSavedFailure({ message, events: savedMessageEvents({ message, sample }) }, optional);
  const content = message.role === 'assistant' ? assistantContentFromEvents({ events: projected }) || message.text : message.text;
  return { id: message.id, role: message.role, content, attachments: message.attachments,
    createdAt: message.createdAt, startedAt: message.startedAt, endedAt: message.endedAt,
    runId: message.runId, runStatus: message.runStatus, events: projected };
}

/** Convert validated history to Jini, including pending slots even before any assistant text.
 * Returns a fresh presentation transcript; session history and authority are unchanged.
 * @example savedMessages({ state, sample: false })
 * @complexity O(messages + cards + surfaces) time/space; messages and cards are bounded to 200/50 retained items.
 */
export function savedMessages(required: { state: ChatState; sample?: boolean }, optional: { t?: Parameters<typeof localizeChatRunNotice>[0]['t'] } = {}): JiniMessage[] {
  const messages = required.state.messages.map(message => transcriptMessage({ message, sample: required.sample }, optional));
  // Jini reattaches the last running assistant row on mount, even before the first text delta.
  const runId = required.state.status === 'running' && required.state.mcpSurfaces?.at(-1)?.runId;
  if (runId) {
    const id = runId + '-reply';
    const reply = messages.find(message => message.id === id);
    if (reply) Object.assign(reply, { runId, runStatus: 'running' });
    else messages.push({ id, role: 'assistant', content: '', events: [], runId, runStatus: 'running' });
  }
  return attachSlots({ state: required.state, messages });
}

function attachSlots({ messages, ...required }: { state: ChatState; messages: JiniMessage[] }) {
  const slots: AgentEvent[] = [...(required.state.mcpSurfaces ?? []).map(surface => ({ kind: 'ext' as const, name: 'mcp-ui', data: surface.resource })),...required.state.cards.map(card => ({ kind: 'ext' as const, name: 'om.approval', data: { id: card.cardId } })),
    ];
  const byRun = new Map(messages.filter(message => message.role === 'assistant' && message.runId).map(message => [message.runId, message]));
  for (const surface of required.state.surfaces) {
    const slot = { kind: 'ext' as const, name: a2uiSlotName, data: surfaceSlotData(surface) };
    const message = byRun.get(surface.anchorRunId ?? surface.runId);
    if (message) message.events = [...(message.events ?? [{ kind: 'text', text: message.content }]), slot];
    else slots.push(slot);
  }
  attachOmissions(required.state, byRun);
  return appendSlots({ messages, slots });
}
function attachOmissions(state: ChatState, byRun: Map<string | undefined, JiniMessage>) {
  for (const runId of state.omittedChartRunIds ?? []) {
    const message = byRun.get(runId);
    if (message) message.events = [...(message.events ?? [{ kind: 'text', text: message.content }]), { kind: 'ext', name: omittedChartsSlotName, data: { id: runId } }];
  }
}
function appendSlots({ messages, slots }: { messages: JiniMessage[]; slots: AgentEvent[] }): JiniMessage[] {
  if (!slots.length) return messages;
  const last = messages.findLast(message => message.role === 'assistant');
  if (!last) return [...messages, { id: 'om-extensions', role: 'assistant', content: '', events: slots }];
  last.events = [...(last.events ?? [{ kind: 'text', text: last.content }]), ...slots];
  return messages;
}
function savedMessageEvents({ message, sample }: { message: ChatState['messages'][number]; sample?: boolean }): AgentEvent[] | undefined {
  if (sample) return sampleUsage({ sample, message });
  const approvals = message.approvalCardIds?.map(id => ({ kind: 'ext' as const, name: 'om.approval', data: { id } })) ?? [];
  const tools = savedTools(message);
  if (!message.usage && !approvals.length && !tools.length) return savedText(message);
  return [...tools, { kind: 'text', text: message.text }, ...(message.usage ? usageEvents({ usage: message.usage }) : []), ...approvals];
}
function savedTools(message: TranscriptInput['message']) {
  return message.toolSteps?.map((step): AgentEvent => step.kind === 'request'
    ? { kind: 'tool_use', id: step.operationId, name: step.name, input: {} }
    : { kind: 'tool_result', toolUseId: step.operationId, content: step.preview ? JSON.stringify(step.preview) : '', isError: step.status !== 'completed' }) ?? [];
}
function savedText(message: TranscriptInput['message']): AgentEvent[] | undefined {
  if (message.role === 'assistant' && message.runId && message.runStatus && message.text) return [{ kind: 'text', text: message.text }];
}
/** A reopened failed reply names the cause the live run named. */
function withSavedFailure({ message, events }: { message: ChatState['messages'][number]; events?: AgentEvent[] }, { t }: { t?: Parameters<typeof localizeChatRunNotice>[0]['t'] }): AgentEvent[] | undefined {
  if (!message.failure) return events;
  const notice = failureNotice({ payload: { code: 'unavailable', ...message.failure } });
  if (!readableFailure({ notice })) return events;
  const prior: AgentEvent[] = events ?? (message.text ? [{ kind: 'text', text: message.text }] : []);
  return [...prior, failureReplyEvent({ notice: t ? localizeChatRunNotice({ message: notice, t }) : notice })];
}
/** Sample presentation evidence is confined to sample mode; it never enters a server request. */
function sampleUsage(required: { sample?: boolean; message: { role: string; text: string } }): AgentEvent[] | undefined {
  if (!required.sample || required.message.role !== 'assistant') return undefined;
  return [{ kind: 'text', text: required.message.text }, ...usageEvents({ usage: sampleReplyUsage, sample: true })];
}
