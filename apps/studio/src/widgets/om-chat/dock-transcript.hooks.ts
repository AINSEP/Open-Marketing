import type { Dispatch, SetStateAction } from 'react';
import { createContext, createElement, useContext, useEffect, useLayoutEffect, useMemo, useState } from 'react';
import { type AgentEvent, type ChatAttachment, type ChatMessage as JiniMessage } from '@jini-ai/chat';
import { createExtEventRendererRegistry, registerMcpUiSurfaceRenderer, createMcpUiToolCaller, useChatPane, useT as useChatT, type ExtEventRendererRegistry, type ExtEventRenderProps } from '@jini-ai/chat/react';
import { useT } from '@jini-ai/ui';
import { AgentFailureCard } from '@jini-ai/admin/shell/components/AssistantDock/AgentFailureCard';
import { hasAgentFailureNotice, useAgentFailureCard } from '@jini-ai/admin/shell/components/AssistantDock/AgentFailureCard.hooks';
import { AGENT_FAILURE_EVENT, projectAgentFailureMessage } from '@jini-ai/admin/shell/components/AssistantDock/agent-failure';
import { formatUserFacingError } from '@jini-ai/core';
import { agentPluginsPayloadSchema, browserHandoffStateSchema, type ConfirmationCard } from '@open-marketing/contracts';
import { usePortSnapshot } from '../../shared/ui/index.js';
import { failureNotice, failureReplyEvent, readableFailure, localizeChatRunNotice, a2uiSlotId, a2uiSlotName, omittedChartsSlotName, surfaceSlotData, addonInstallSlot, redactChatText, usageEvents, sampleReplyUsage, useWatchState, type ChatSession, type ChatState, type WatchMode } from '../../features/chat-run/index.js';
import type { ResolveAddonName } from '../../shared/api/addon-display-name.js';
import type { StudioApiPort, StudioRuntime } from '../../shared/api/index.js';
import type { ChartProviderRegistry } from '../../features/chart-providers/index.js';
import { DockAddonInstall } from './DockAddonInstall.js';
import { readApprovalCard } from '../../features/approve/index.js';
import { ChatApproval } from './ChatApproval.js';
import { A2uiSurface } from './A2uiSurface.js';
import { sandboxProxyUrl } from './sandbox-proxy-url.js';
import { createTranscriptProjection, readableAssistantMessage } from './dock-markdown.rules.js';
import { useBoundedFolderComposer } from './dock-folders.hooks.js';
import { useConversationDraft } from './dock-draft.hooks.js';
import { ScreenSlot, screenSlotKey, screenSlotName } from '../../features/screen-engines/index.js';
import type { ScreenSend } from './screens.hooks.js';

export interface StudioChatBinding {
  session: ChatSession;
  draftStorage?: StudioRuntime['draftStorage'];
  workspace?: string;
  resolveName: ResolveAddonName;
  sample: boolean;
  setFolderLimit: Dispatch<SetStateAction<boolean>>;
  renderedMessages: { current: readonly JiniMessage[] };
  releaseQueuedAttachments(input: { attachments: readonly ChatAttachment[] | undefined }): void;
  /** Where a drawn screen's button sends from: the pane's own send path. */
  screenSend?: ScreenSend;
}

export const StudioChatContext = createContext<StudioChatBinding | null>(null);

/** Bind Jini's cancellation actions and pending transcript to the Studio session. */
export function useStudioChatPane(input: Parameters<typeof useChatPane>[0]): ReturnType<typeof useChatPane> {
  const pane = useChatPane(input);
  const binding = useContext(StudioChatContext);
  if (!binding) throw new Error('Studio chat requires its session binding.');
  const { session, releaseQueuedAttachments, draftStorage, sample } = binding;
  const state = usePortSnapshot(session);
  const { sendAsNewMessage } = pane;
  useEffect(() => { if (binding.screenSend) binding.screenSend.current = ({ text }) => sendAsNewMessage(text); }, [binding.screenSend, sendAsNewMessage]);
  const composer = useBoundedFolderComposer({ composer: pane.composer, onLimit: binding.setFolderLimit });
  const { draft, setDraft } = composer;
  useConversationDraft({ storage: sample ? undefined : draftStorage, workspace: binding.workspace, conversationId: state.conversationId, draft, setDraft });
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
  const projectTranscript = useMemo(() => createTranscriptProjection({
    project: ({ message }) => readableAssistantMessage({ message: displayPluginNames({ message: displayFailure(message), resolveName: binding.resolveName }) }),
  }), [binding.resolveName]);
  const displayed = useMemo(() => projectTranscript({ messages: visible }), [visible, projectTranscript]);
  // The pane itself is not bound to a stored chat, so name it here; without a name there is no split button.
  return { ...pane, sendBlocker: pane.sendBlocker === 'model-resolving' ? null : pane.sendBlocker, composer, cancelQueuedMessage, conversation: { ...pane.conversation, conversationId: state.conversationId, messages: displayed, cancel,
    sendError: retained ? null : pane.conversation.sendError } };
}

function retainUnconfirmedMessage(required: { messages: JiniMessage[]; retained?: ChatState['unconfirmedMessage'] }): JiniMessage[] {
  const { messages, retained } = required;
  if (!retained || messages.some(message => message.id === retained.id)) return messages;
  return [...messages, { id: retained.id, role: 'user', content: retained.text, attachments: retained.attachments, createdAt: retained.createdAt }];
}

const pluginUsage = agentPluginsPayloadSchema.omit({ type: true });

function displayPluginNames({ message, resolveName }: { message: JiniMessage; resolveName: ResolveAddonName }): JiniMessage {
  if (!message.events?.some(event => event.kind === 'ext' && event.name === 'agent_plugins')) return message;
  return { ...message, events: message.events.map(event => displayUsageNames({ event, resolveName })) };
}

function displayUsageNames({ event, resolveName }: { event: AgentEvent; resolveName: ResolveAddonName }): AgentEvent {
  if (event.kind !== 'ext' || event.name !== 'agent_plugins') return event;
  const usage = pluginUsage.safeParse(event.data).data;
  if (!usage) return event;
  return { ...event, data: { ...usage, plugins: usage.plugins.map(item => ({ ...item, name: resolveName({ ...item, kind: 'agent-plugin' }) })) } };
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
  resolveName?: ResolveAddonName;
  chartsLoading?: boolean;
  siteProvider?: string;
}

/** Renderers are scoped to one dock and unregister on teardown and provider changes. */
export function useDockRegistry(required: TranscriptHost & { providers?: ChartProviderRegistry }) {
  const registry = useMemo(() => {
    const owned = createExtEventRendererRegistry({});
    registerRenderers({ registry: owned, host: required, providers: required.providers });
    return owned;
  }, [required.api, required.runtime, required.sample, required.session, required.providers, required.chartsLoading, required.siteProvider, required.resolveName]);
  useLayoutEffect(() => registerRenderers({ registry, host: required, providers: required.providers }), [registry, required.api, required.runtime, required.sample, required.session, required.providers, required.chartsLoading, required.siteProvider, required.resolveName]);
  return registry;
}

/** Convert validated history to Jini, including pending slots even before any assistant text.
 * Returns a fresh presentation transcript; session history and authority are unchanged.
 * @example savedMessages({ state, sample: false })
 * @complexity O(messages + cards + surfaces) time/space; messages and cards are bounded to 200/50 retained items.
 */
export function savedMessages(required: { state: ChatState; sample?: boolean }, optional: { t?: Parameters<typeof localizeChatRunNotice>[0]['t'] } = {}): JiniMessage[] {
  const messages = required.state.messages.map<JiniMessage>(message => ({ id: message.id, role: message.role, content: message.text, attachments: message.attachments,
    createdAt: message.createdAt, startedAt: message.startedAt, endedAt: message.endedAt, runId: message.runId, runStatus: message.runStatus,
    events: withSavedFailure({ message, events: savedMessageEvents({ message, sample: required.sample }) }, optional) }));
  const slots: AgentEvent[] = [...(required.state.mcpSurfaces ?? []).map(surface => ({ kind: 'ext' as const, name: 'mcp-ui', data: surface.resource })),...required.state.cards.map(card => ({ kind: 'ext' as const, name: 'om.approval', data: { id: card.cardId } })),
    ];
  const byRun = new Map(messages.filter(message => message.role === 'assistant' && message.runId).map(message => [message.runId, message]));
  for (const surface of required.state.surfaces) {
    const slot = { kind: 'ext' as const, name: a2uiSlotName, data: surfaceSlotData(surface) };
    const message = byRun.get(surface.anchorRunId ?? surface.runId);
    if (message) message.events = [...(message.events ?? [{ kind: 'text', text: message.content }]), slot];
    else slots.push(slot);
  }
  for (const runId of required.state.omittedChartRunIds ?? []) {
    const message = byRun.get(runId);
    if (message) message.events = [...(message.events ?? [{ kind: 'text', text: message.content }]), { kind: 'ext', name: omittedChartsSlotName, data: { id: runId } }];
  }
  if (!slots.length) return messages;
  const last = messages.findLast(message => message.role === 'assistant');
  if (!last) return [...messages, { id: 'om-extensions', role: 'assistant', content: '', events: slots }];
  last.events = [...(last.events ?? [{ kind: 'text', text: last.content }]), ...slots];
  return messages;
}
function savedMessageEvents({ message, sample }: { message: ChatState['messages'][number]; sample?: boolean }): AgentEvent[] | undefined {
  if (sample) return sampleUsage({ sample, message });
  const approvals = message.approvalCardIds?.map(id => ({ kind: 'ext' as const, name: 'om.approval', data: { id } })) ?? [];
  const tools = message.toolSteps?.map((step): AgentEvent => step.kind === 'request'
    ? { kind: 'tool_use', id: step.operationId, name: step.name, input: {} }
    : { kind: 'tool_result', toolUseId: step.operationId, content: '', isError: step.status !== 'completed' }) ?? [];
  if (!message.usage && !approvals.length && !tools.length) return;
  return [...tools, { kind: 'text', text: message.text }, ...(message.usage ? usageEvents({ usage: message.usage }) : []), ...approvals];
}
/** A reopened failed reply names the cause the live run named. */
function withSavedFailure({ message, events }: { message: ChatState['messages'][number]; events?: AgentEvent[] }, { t }: { t?: Parameters<typeof localizeChatRunNotice>[0]['t'] }): AgentEvent[] | undefined {
  if (!message.failure) return events;
  const notice = failureNotice({ payload: { code: 'unavailable', ...message.failure } });
  if (!readableFailure({ notice })) return events;
  return [...(events ?? [{ kind: 'text', text: message.text }]), failureReplyEvent({ notice: t ? localizeChatRunNotice({ message: notice, t }) : notice })];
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
  const ids = new Set(required.render.events.flatMap(data => {
    const id = slotIdentity({ data });
    return id && watched.card?.cardId !== id ? [id] : [];
  }));
  return ids.size ? createElement('div', { className: 'om-approval-batch' }, [...ids].map(cardId => createElement(ApprovalRecord, {
    key: cardId, cardId, active: state.cards.find(card => card.cardId === cardId), host: required.host,
  }))) : null;
}

function ApprovalRecord({ active, cardId, host }: { active?: ConfirmationCard; cardId: string; host: TranscriptHost }) {
  const t = useT();
  const [saved, setSaved] = useState<ConfirmationCard>();
  const [missing, setMissing] = useState(false);
  const [revision, setRevision] = useState(0);
  useEffect(() => {
    if (host.sample || !host.api.approvalCard || (active && revision === 0)) return;
    const controller = host.runtime.abort();
    void host.api.approvalCard({ cardId, signal: controller.signal }).then(result => {
      if (controller.signal.aborted) return;
      const checked = readApprovalCard({ input: result.ok ? result.value : null });
      if (checked.ok && checked.value.cardId === cardId) setSaved(checked.value);
      else setMissing(true);
    }, () => { if (!controller.signal.aborted) setMissing(true); });
    return () => controller.abort();
  }, [active, cardId, host.sample, host.api, host.runtime, revision]);
  const card = saved?.decision ? saved : active ?? saved;
  if (!card) return missing ? createElement('p', { role: 'status' }, t('Approval unavailable')) : null;
  return createElement(ChatApproval, {
    card, api: host.api, runtime: host.runtime, sample: host.sample, resolveName: host.resolveName,
    humanOnly: ['om_brand_save_draft', 'om_media_trash'].includes(String(card.arguments.tool)),
    onDecision: ({ recorded }) => { if (recorded) setRevision(value => value + 1); },
  });
}
function SurfaceSlot(required: { render: ExtEventRenderProps; host: TranscriptHost; providers?: ChartProviderRegistry }) {
  const state = usePortSnapshot(required.host.session);
  const id = slotIdentity({ data: required.render.events.at(-1) });
  const slot = state.surfaces.find(item => a2uiSlotId(item) === id);
  const surface = useMemo(() => {
    if (!slot) return;
    const { anchorRunId: _anchorRunId, ...payload } = slot;
    return payload;
  }, [slot]);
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
    required.registry.register({ name: omittedChartsSlotName, renderer: () => createElement(OmittedCharts) }),
    required.registry.register({ name: 'om.sample-usage', renderer: () => createElement(SampleUsageEvidence) }),
    required.registry.register({ name: screenSlotName, renderer: render => createElement(ScreenSlot, { events: render.events, streaming: render.runStreaming }) }, { slotKey: screenSlotKey }),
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

function OmittedCharts() {
  const t = useT();
  return createElement('p', { role: 'note' }, t('Some charts from this reply are no longer shown. Ask the assistant to draw them again.'));
}

function SampleUsageEvidence() {
 const t = useT();
 return createElement('small', { className: 'om-usage-evidence' }, t('Sample timing · no vendor call'));
}
