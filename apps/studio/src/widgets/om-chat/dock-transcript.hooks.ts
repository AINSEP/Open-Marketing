import type { Dispatch, SetStateAction } from 'react';
import { createContext, createElement, useContext, useEffect, useLayoutEffect, useMemo } from 'react';
import { type AgentEvent, type ChatAttachment, type ChatMessage as JiniMessage } from '@jini-ai/chat';
import { createExtEventRendererRegistry, registerMcpUiSurfaceRenderer, createMcpUiToolCaller, useChatPane, useT as useChatT, type ExtEventRendererRegistry, type ExtEventRenderProps } from '@jini-ai/chat/react';
import { useI18n, useT } from '@jini-ai/ui';
import { AgentFailureCard } from '@jini-ai/admin/shell/components/AssistantDock/AgentFailureCard';
import { hasAgentFailureNotice, useAgentFailureCard } from '@jini-ai/admin/shell/components/AssistantDock/AgentFailureCard.hooks';
import { AGENT_FAILURE_EVENT, projectAgentFailureMessage } from '@jini-ai/admin/shell/components/AssistantDock/agent-failure';
import { formatUserFacingError } from '@jini-ai/core';
import { assistantUsageSchema, browserHandoffStateSchema } from '@open-marketing/contracts';
import { usePortSnapshot } from '../../shared/ui/index.js';
import { a2uiSlotId, a2uiSlotName, addonInstallSlot, redactChatText, usageEvents, sampleReplyUsage, useWatchState, type ChatSession, type ChatState, type WatchMode } from '../../features/chat-run/index.js';
import type { StudioApiPort, StudioRuntime } from '../../shared/api/index.js';
import type { ChartProviderRegistry } from '../../features/chart-providers/index.js';
import { DockAddonInstall } from './DockAddonInstall.js';
import { ChatApproval } from './ChatApproval.js';
import { A2uiSurface } from './A2uiSurface.js';
import { usageEvidenceKeys } from './usage-evidence.rules.js';
import { sandboxProxyUrl } from './sandbox-proxy-url.js';
import { readableAssistantMessage } from './dock-markdown.rules.js';
import { useBoundedFolderComposer } from './dock-folders.hooks.js';
import { useConversationDraft } from './dock-draft.hooks.js';

export interface StudioChatBinding {
  session: ChatSession;
  draftStorage?: StudioRuntime['draftStorage'];
  sample: boolean;
  setFolderLimit: Dispatch<SetStateAction<boolean>>;
  renderedMessages: { current: readonly JiniMessage[] };
  releaseQueuedAttachments(input: { attachments: readonly ChatAttachment[] | undefined }): void;
}

export const StudioChatContext = createContext<StudioChatBinding | null>(null);

/** Bind Jini's cancellation actions and pending transcript to the Studio session. */
export function useStudioChatPane(input: Parameters<typeof useChatPane>[0]): ReturnType<typeof useChatPane> {
  const pane = useChatPane(input);
  const binding = useContext(StudioChatContext);
  if (!binding) throw new Error('Studio chat requires its session binding.');
  const { session, releaseQueuedAttachments, draftStorage, sample } = binding;
  const state = usePortSnapshot(session);
  const composer = useBoundedFolderComposer({ composer: pane.composer, onLimit: binding.setFolderLimit });
  const { draft, setDraft } = composer;
  useConversationDraft({ storage: sample ? undefined : draftStorage, conversationId: state.conversationId, draft, setDraft });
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
  const displayed = useMemo(() => visible.map(message => readableAssistantMessage({ message: displayFailure(message) })), [visible]);
  return { ...pane, composer, cancelQueuedMessage, conversation: { ...pane.conversation, messages: displayed, cancel,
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
  chartsLoading?: boolean;
  siteProvider?: string;
}

/** Renderers are scoped to one dock and unregister on teardown and provider changes. */
export function useDockRegistry(required: TranscriptHost & { providers?: ChartProviderRegistry }) {
  const registry = useMemo(() => {
    const owned = createExtEventRendererRegistry({});
    registerRenderers({ registry: owned, host: required, providers: required.providers });
    return owned;
  }, [required.api, required.runtime, required.sample, required.session, required.providers, required.chartsLoading, required.siteProvider]);
  useLayoutEffect(() => registerRenderers({ registry, host: required, providers: required.providers }), [registry, required.api, required.runtime, required.sample, required.session, required.providers, required.chartsLoading, required.siteProvider]);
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
    ...required.state.surfaces.map(surface => ({ kind: 'ext' as const, name: a2uiSlotName, data: { id: a2uiSlotId(surface) } }))];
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
  const watched = useWatchState({ watch: required.host.watch });
  const ids = new Set(required.render.events.map(data => slotIdentity({ data })));
  const cards = state.cards.filter(card => ids.has(card.cardId) && watched.card?.cardId !== card.cardId);
  return cards.length ? createElement('div', { className: 'om-approval-batch' }, cards.map(card => createElement(ChatApproval, {
    key: card.cardId, card, api: required.host.api, runtime: required.host.runtime, sample: required.host.sample,
    humanOnly: ['om_brand_save_draft', 'om_media_trash'].includes(String(card.arguments.tool)),
  }))) : null;
}
function SurfaceSlot(required: { render: ExtEventRenderProps; host: TranscriptHost; providers?: ChartProviderRegistry }) {
  const state = usePortSnapshot(required.host.session);
  const id = slotIdentity({ data: required.render.events.at(-1) });
  const surface = state.surfaces.find(item => a2uiSlotId(item) === id);
  return surface ? createElement(A2uiSurface, { surface, api: required.host.api, runtime: required.host.runtime, providers: required.providers, chartsLoading: required.host.chartsLoading,
    siteProvider: required.host.siteProvider,
    acknowledgementEnabled: required.host.session.currentRun()?.runId === surface.runId,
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
  }), required.registry.register({ name: addonInstallSlot, renderer: render => createElement(DockAddonInstall, render) }, { slotKey: slotIdentity }),
    required.registry.register({ name: 'om.approval', renderer: render => createElement(ApprovalSlot, { render, host: required.host }) }),
    required.registry.register({ name: 'om.browser-handoff', renderer: render => createElement(BrowserHandoffLink, { data: render.events.at(-1) }) }),
    required.registry.register({ name: 'om.usage-evidence', renderer: render => createElement(UsageEvidence, { data: render.events.at(-1) }) }),
    required.registry.register({ name: 'om.usage-tokens', renderer: render => createElement(TokenEvidence, { data: render.events.at(-1) }) }),
    required.registry.register({ name: 'om.sample-usage', renderer: () => createElement(SampleUsageEvidence) }),
    required.registry.register({ name: a2uiSlotName, renderer: render => createElement(SurfaceSlot, { render, host: required.host, providers: required.providers }) }, { slotKey: slotIdentity })];
  return () => { dispose.forEach(unregister => unregister()); };
}

function BrowserHandoffLink({ data }: { data: unknown }) {
  const t = useT();
  const handoff = browserHandoffStateSchema.safeParse(data).data;
  if (!handoff) return null;
  return createElement('p', null, t('Waiting for you in Browser'), ' · ',
    createElement('a', { href: '#browser?handoff=' + encodeURIComponent(handoff.tabId) }, handoff.title ?? t('Open Browser')));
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
  const t = useT();
  const parsed = assistantUsageSchema.pick({ costBasis: true, complete: true, totalCostUsdMicros: true }).safeParse(required.data);
  const keys = usageEvidenceKeys({ data: parsed.success ? parsed.data : undefined });
  return keys ? createElement('small', { className: 'om-usage-evidence' }, [keys.text && t(keys.text), keys.partial && t('Partial total')].filter(Boolean).join(' · ')) : null;
}

function TokenEvidence({ data }: { data: unknown }) {
  const { locale, t } = useI18n();
  const count = (data as { count?: unknown } | null)?.count;
  if (typeof count !== 'number' || !Number.isSafeInteger(count) || count < 0) return null;
  return createElement('small', { className: 'om-usage-evidence' }, t('{n} tokens', { n: count.toLocaleString(locale) }));
}
