import { createContext, createElement, useContext, useEffect, useLayoutEffect, useMemo, useRef } from 'react';
import { formatUsageCost, type AgentEvent, type ChatAttachment, type ChatMessage as JiniMessage } from '@jini-ai/chat';
import { createExtEventRendererRegistry, registerMcpUiSurfaceRenderer, createMcpUiToolCaller, useChatPane, useT as useChatT, type ExtEventRendererRegistry, type ExtEventRenderProps } from '@jini-ai/chat/react';
import { useI18n, useT } from '@jini-ai/ui';
import { AgentFailureCard } from '@jini-ai/admin/shell/components/AssistantDock/AgentFailureCard';
import { hasAgentFailureNotice, useAgentFailureCard } from '@jini-ai/admin/shell/components/AssistantDock/AgentFailureCard.hooks';
import { AGENT_FAILURE_EVENT, projectAgentFailureMessage } from '@jini-ai/admin/shell/components/AssistantDock/agent-failure';
import { formatUserFacingError } from '@jini-ai/core';
import { assistantUsageSchema } from '@open-marketing/contracts';
import { usePortSnapshot } from '../../shared/ui/index.js';
import { redactChatText, usageEvents, sampleReplyUsage, useWatchState, type ChatSession, type ChatState, type WatchMode } from '../../features/chat-run/index.js';
import type { StudioApiPort, StudioRuntime } from '../../shared/api/index.js';
import type { ChartProviderRegistry } from '../../features/chart-providers/index.js';
import { ChatApproval } from './ChatApproval.js';
import { A2uiSurface } from './A2uiSurface.js';
import { sandboxProxyUrl } from './sandbox-proxy-url.js';

export interface StudioChatBinding {
  session: ChatSession;
  renderedMessages: { current: readonly JiniMessage[] };
  releaseQueuedAttachments(input: { attachments: readonly ChatAttachment[] | undefined }): void;
  updateDraftEditor?(input: DockDraftEditor): void;
}
export type DockDraftEditor = { value: string; onValueChange(input: { value: string }): void };

export const StudioChatContext = createContext<StudioChatBinding | null>(null);

/** Bind Jini's cancellation actions and pending transcript to the Studio session. */
export function useStudioChatPane(input: Parameters<typeof useChatPane>[0]): ReturnType<typeof useChatPane> {
  const pane = useChatPane(input);
  const { session, releaseQueuedAttachments, updateDraftEditor } = useContext(StudioChatContext)!;
  const { draft, setDraft } = pane.composer;
  const currentSetDraft = useRef(setDraft);
  currentSetDraft.current = setDraft;
  useLayoutEffect(() => {
    updateDraftEditor?.({ value: draft, onValueChange: ({ value }) => currentSetDraft.current(value) });
  }, [updateDraftEditor, draft]);
  const state = usePortSnapshot(session);
  const { messages, setMessages, isStreaming } = pane.conversation;
  const retained = isStreaming ? undefined : state.unconfirmedMessage;
  const visible = retainUnconfirmedMessage({ messages, retained });
  useEffect(() => {
    if (retained && visible !== messages) setMessages(current => retainUnconfirmedMessage({ messages: current, retained }));
  }, [messages, retained, setMessages, visible]);
  function cancel(): void {
    if (session.currentRun()) void session.cancel();
    else pane.conversation.cancel();
  }
  const cancelQueuedMessage: typeof pane.cancelQueuedMessage = (request, options) => {
    const queued = pane.queuedMessages.find(message => message.id === request.id);
    pane.cancelQueuedMessage(request, options);
    if (queued) releaseQueuedAttachments({ attachments: queued.attachments });
  };
  const displayed = useMemo(() => visible.map(displayFailure), [visible]);
  return { ...pane, cancelQueuedMessage, conversation: { ...pane.conversation, messages: displayed, cancel,
    sendError: retained ? null : pane.conversation.sendError } };
}

function retainUnconfirmedMessage(required: { messages: JiniMessage[]; retained?: ChatState['unconfirmedMessage'] }): JiniMessage[] {
  const { messages, retained } = required;
  if (!retained || messages.some(message => message.id === retained.id)) return messages;
  return [...messages, { id: retained.id, role: 'user', content: retained.text, attachments: retained.attachments, createdAt: retained.createdAt }];
}

function displayFailure(message: JiniMessage): JiniMessage {
  if (message.runStatus !== 'failed') return message;
  const events = message.events?.map(event => event.kind === 'status' && event.code === 'run_terminal'
    ? { ...event, label: redactChatText({ text: event.label }).text, code: 'agent_error' } : event);
  return projectAgentFailureMessage({ message: { ...message, events } });
}

interface TranscriptHost {
  api: StudioApiPort;
  runtime: StudioRuntime;
  sample: boolean;
  session: ChatSession;
  watch?: WatchMode;
}

/** Renderers are scoped to one dock and unregister on teardown and provider changes. */
export function useDockRegistry(required: TranscriptHost & { providers?: ChartProviderRegistry }) {
  const registry = useMemo(() => {
    const owned = createExtEventRendererRegistry({});
    registerRenderers({ registry: owned, host: required, providers: required.providers });
    return owned;
  }, [required.api, required.runtime, required.sample, required.session, required.providers]);
  useLayoutEffect(() => registerRenderers({ registry, host: required, providers: required.providers }), [registry, required.api, required.runtime, required.sample, required.session, required.providers]);
  return registry;
}

/** Convert validated history to Jini, including pending slots even before any assistant text.
 * Returns a fresh presentation transcript; session history and authority are unchanged.
 * @example savedMessages({ state, sample: false })
 * @complexity O(messages + cards + surfaces) time/space, bounded to 200/50/20 retained items.
 */
export function savedMessages(required: { state: ChatState; sample?: boolean }): JiniMessage[] {
  const messages = required.state.messages.map<JiniMessage>(message => ({ id: message.id, role: message.role, content: message.text, attachments: message.attachments,
    createdAt: message.createdAt, startedAt: message.startedAt, endedAt: message.endedAt, runId: message.runId, runStatus: message.runStatus,
    events: required.sample ? sampleUsage({ sample: true, message }) : message.usage ? [{ kind: 'text', text: message.text }, ...usageEvents({ usage: message.usage })] : undefined }));
  const slots: AgentEvent[] = [...(required.state.mcpSurfaces ?? []).map(surface => ({ kind: 'ext' as const, name: 'mcp-ui', data: surface.resource })),...required.state.cards.map(card => ({ kind: 'ext' as const, name: 'om.approval', data: { id: card.cardId } })),
    ...required.state.surfaces.map(surface => ({ kind: 'ext' as const, name: 'om.surface', data: { id: surface.runId + ':' + surface.surfaceId } }))];
  if (!slots.length) return messages;
  const last = messages.findLast(message => message.role === 'assistant');
  if (!last) return [...messages, { id: 'om-extensions', role: 'assistant', content: '', events: slots }];
  last.events = [...(last.events ?? [{ kind: 'text', text: last.content }]), ...slots];
  return messages;
}
/** Sample presentation evidence is confined to sample mode; it never enters a server request. */
function sampleUsage(required: { sample?: boolean; message: { role: string; text: string } }): AgentEvent[] | undefined {
  if (!required.sample || required.message.role !== 'assistant') return undefined;
  return [{ kind: 'text', text: required.message.text }, ...usageEvents({ usage: sampleReplyUsage, sample: true })];
}
/** Slot identities are generated from already-validated session state, never used as authority. */
export function slotIdentity(required: { data: unknown }): string | undefined {
  if (typeof required.data !== 'object' || required.data === null || !('id' in required.data)) return undefined;
  return typeof required.data.id === 'string' ? required.data.id : undefined;
}
function ApprovalSlot(required: { render: ExtEventRenderProps; host: TranscriptHost }) {
  const state = usePortSnapshot(required.host.session);
  const card = state.cards.find(item => item.cardId === slotIdentity({ data: required.render.events.at(-1) }));
  const watched = useWatchState({ watch: required.host.watch });
  return card && watched.card?.cardId !== card.cardId ? createElement(ChatApproval, { card, api: required.host.api, runtime: required.host.runtime, sample: required.host.sample, humanOnly: ['om_brand_save_draft', 'om_media_trash'].includes(String(card.arguments.tool)) }) : null;
}
function SurfaceSlot(required: { render: ExtEventRenderProps; host: TranscriptHost; providers?: ChartProviderRegistry }) {
  const state = usePortSnapshot(required.host.session);
  const surface = state.surfaces.find(item => item.runId + ':' + item.surfaceId === slotIdentity({ data: required.render.events.at(-1) }));
  return surface ? createElement(A2uiSurface, { surface, api: required.host.api, runtime: required.host.runtime, providers: required.providers,
    streaming: required.render.runStreaming, succeeded: required.render.runSucceeded, onPendingApproval: required.host.session.addSurfaceApproval }) : null;
}

/** Creation-time registration makes the first memoized MessageRow see its slots. Layout-effect
 * setup replaces these entries and owns cleanup, including React StrictMode effect replay.
 */
function registerRenderers(required: { registry: ExtEventRendererRegistry; host: TranscriptHost; providers?: ChartProviderRegistry }): () => void {
  const dispose = [required.registry.register({ name: AGENT_FAILURE_EVENT, renderer: render => createElement(AgentFailureCard, {
    ...render, useTHook: useChatT, useAgentFailureCardHook: useAgentFailureCard, formatUserFacingError, redactionOptions: {},
  }) }, { terminalNotice: hasAgentFailureNotice }), registerMcpUiSurfaceRenderer({ registry: required.registry,
    sandboxProxyUrl: sandboxProxyUrl({ location: window.location }),
    onToolCall: createMcpUiToolCaller({ baseUrl: '', fetch: postMcpUiAnswer }, { path: mcpUiAnswerPath }),
  }), required.registry.register({ name: 'om.approval', renderer: render => createElement(ApprovalSlot, { render, host: required.host }) }, { slotKey: slotIdentity }),
    required.registry.register({ name: 'om.usage-evidence', renderer: render => createElement(UsageEvidence, { data: render.events.at(-1) }) }),
    required.registry.register({ name: 'om.sample-usage', renderer: () => createElement(SampleUsageEvidence) }),
    required.registry.register({ name: 'om.surface', renderer: render => createElement(SurfaceSlot, { render, host: required.host, providers: required.providers }) }, { slotKey: slotIdentity })];
  return () => { dispose.forEach(unregister => unregister()); };
}

const mcpUiAnswerPath = '/api/frontend-sessions/mcp-ui/tool-calls';
/** Jini request ABI. Only the bound answer exchange may use this transport. */
const postMcpUiAnswer: typeof fetch = async (input, init) => {
  if (input !== mcpUiAnswerPath || init?.method !== 'POST') throw new Error('Invalid MCP-UI answer route');
  return window.fetch(mcpUiAnswerPath, { ...init, method: 'POST', credentials: 'same-origin', redirect: 'error' });
};

function SampleUsageEvidence() {
 const t = useT();
 return createElement('small', { className: 'om-usage-evidence' }, t('Sample timing and cost · no vendor call'));
}

function UsageEvidence(required: { data: unknown }) {
 const { t, locale } = useI18n();
 const parsed = assistantUsageSchema.pick({ costBasis: true, complete: true, totalCostUsdMicros: true }).safeParse(required.data);
 const data = parsed.success ? parsed.data : undefined;
 const text = data?.costBasis === 'reported' ? 'Cost reported by the CLI' : data?.costBasis === 'unavailable' ? 'Cost unknown' : 'Estimated cost / incomplete usage; totals include reported amounts only.';
 const total = data?.totalCostUsdMicros === undefined ? '' : t('total {amount}', { amount: usageCost({ locale, micros: data.totalCostUsdMicros }) });
 const partial = data?.costBasis !== 'estimated' && data?.complete === false ? t('Partial total') : '';
 return createElement('small', { className: 'om-usage-evidence' }, [t(text), total, partial].filter(Boolean).join(' · '));
}

function usageCost(required: { locale: string; micros: string }): string {
 const amount = Number(required.micros) / 1e6;
 if (required.locale === 'en') return formatUsageCost({ costUsd: amount });
 return new Intl.NumberFormat(required.locale, { style: 'currency', currency: 'USD', roundingMode: 'ceil' }).format(amount);
}
