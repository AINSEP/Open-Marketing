/** OM supplies server state and effects; Jini owns composer, transcript, pickers and display. */
import { createElement, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { KeyboardEvent, RefObject } from 'react';
import { formatUsageCost } from '@jini-ai/chat';
import type { AgentEvent, ChatMessage as JiniMessage } from '@jini-ai/chat';
import { createExtEventRendererRegistry, useChatSettingsDialog } from '@jini-ai/chat/react';
import type { ConversationListProps, ChatPermissionsPort, ExtEventRendererRegistry, ExtEventRenderProps, ChatSettingsSection } from '@jini-ai/chat/react';
import type { ChatPaneProps } from '@jini-ai/chat/react/chat-pane';
import { assistantUsageSchema, chatAttachmentSchema, addonListSchema, parseBoundary } from '@open-marketing/contracts';
import type { AddonSummary } from '@open-marketing/contracts';
import { usePortSnapshot } from '../../shared/ui/index.js';
import type { ChatSession, ChatState } from '../../features/chat-run/index.js';
import { redactChatText, usageEvents, sampleReplyUsage } from '../../features/chat-run/index.js';
import type { StudioApiPort, StudioRuntime } from '../../shared/api/index.js';
import { isSafeUiValue } from '../../shared/api/index.js';
import { ChatApproval } from './ChatApproval.js';
import { A2uiSurface } from './A2uiSurface.js';
import { useStudioChartProviders } from '../../features/chart-providers/index.js';
import type { StudioChartHost, ChartProviderRegistry } from '../../features/chart-providers/index.js';
import { useOMChatRuntime } from './OMChatRuntime.hooks.js';
import { registerMcpUiSurfaceRenderer, createMcpUiToolCaller } from '@jini-ai/chat/react';
import { sandboxProxyUrl } from './sandbox-proxy-url.js';
import { useTokenPaste } from './token-paste.hooks.js';
import { useChatDisplay } from './chat-display.hooks.js';
import { useDockDraft } from './dock-draft.hooks.js';

export interface OMChatPaneProps { readonly storage?: Pick<Storage, 'getItem' | 'setItem'> | null; readonly charts?: { host: StudioChartHost; revision: number | string }; readonly session: ChatSession; readonly api: StudioApiPort; readonly runtime: StudioRuntime; readonly sample: boolean; readonly available: boolean; readonly open: boolean; readonly toggle: () => void }
export interface OMChatPaneModel {
  readonly toggle: () => void;
  readonly tokenPaste: ReturnType<typeof useTokenPaste>;
  readonly state: ChatState; readonly busy: boolean; readonly pane: ChatPaneProps;
  readonly panelRef: RefObject<HTMLElement | null>; readonly buttonRef: RefObject<HTMLButtonElement | null>;
  readonly keyDown: (event: KeyboardEvent<HTMLElement>) => void;
  readonly history: ReturnType<typeof useOMChatHistory>; readonly subagents: boolean; readonly title: string;
  readonly registry: ExtEventRendererRegistry;
  readonly settings: Omit<ReturnType<typeof useChatSettingsDialog>, 'show'> & { show: () => void };
  readonly displaySections: readonly ChatSettingsSection[];
  readonly selectedPlugins: readonly { id: string; label: string; remove: () => void }[];
  readonly serverEffort: { options: readonly { id: string; label: string }[]; value: string; change: import('react').ChangeEventHandler<HTMLSelectElement> } | null;
  readonly navigationText: string; readonly modeText: string; readonly statusNotice: string;
}
/** Jini's real + menu is its discovery menu; its plusMenuItems slot only draws buttons in the composer row. */
const connectAccountItem = { id: 'om-connect-account', label: 'Connect an account' };
/** Permission presentation never creates another approval policy. */
export const chatPermissions: ChatPermissionsPort = { enabled: true, canEdit: false, capabilities: [],
  unavailableReason: 'Tool permissions are managed by the server. Spend requires an exact approval every time.', onChange() {} };

/** The dock stays mounted when hidden; device-local display choices survive reloads.
 * Effects use the existing owner API and cancel stale reads on unmount.
 * @complexity O(messages + add-ons), bounded by the session and one <=100 add-on page.
 */
export function useOMChatPane(required: OMChatPaneProps & { providers?: ChartProviderRegistry }): OMChatPaneModel {
  const state = usePortSnapshot(required.session);
  const panelRef = useRef<HTMLElement>(null), buttonRef = useRef<HTMLButtonElement>(null), wasOpen = useRef(false);
  const draft = useDockDraft({ ...required, state, panelRef });
  const tokenPaste = useTokenPaste({ session: required.session, panelRef });
  const [addons, setAddons] = useState<readonly AddonSummary[]>([]);
  const [selected, setSelected] = useState<readonly AddonSummary[]>([]);
  const display = useChatDisplay({ storage: required.storage });
  const dialog = useChatSettingsDialog({});
  const settings = { ...dialog, show: () => dialog.show({}) };
  useEffect(() => {
    panelRef.current?.querySelectorAll<HTMLElement>('dialog button, dialog input').forEach((control, index) => { control.dataset.agentElement ??= 'chat-settings-control-' + index; });
  }, [dialog.open]);
  const registry = useMemo(() => {
    const owned = createExtEventRendererRegistry({});
    registerRenderers({ registry: owned, host: required, providers: required.providers });
    return owned;
  }, [required.api, required.runtime, required.sample, required.session, required.providers]);
  useLayoutEffect(() => registerRenderers({ registry, host: required, providers: required.providers }), [registry, required.api, required.runtime, required.sample, required.session, required.providers]);
  useEffect(() => {
    if (required.open) panelRef.current?.focus();
    if (wasOpen.current && !required.open) buttonRef.current?.focus();
    wasOpen.current = required.open;
  }, [required.open]);
  useEffect(() => { if (required.available && !required.sample) void required.session.refresh(); }, [required.available, required.sample, required.session]);
  useEffect(() => {
    if (!required.api.addons || !required.available) return;
    const controller = required.runtime.abort();
    void required.api.addons.list({ query: { limit: 100 }, signal: controller.signal }).then(result => {
      if (!result.ok || controller.signal.aborted) return;
      const parsed = parseBoundary({ schema: addonListSchema, input: result.value });
      if (parsed.ok && isSafeUiValue({ value: parsed.value, maxCharacters: 262144 })) setAddons(parsed.value.items.filter(addon => addon.enabled));
    });
    return () => controller.abort();
  }, [required.api, required.available, required.runtime]);
  const busy = state.settingsPending || ['starting', 'running', 'cancelling'].includes(state.status);
  const runtime = useOMChatRuntime({ sample: required.sample, state, session: required.session, busy, available: required.available });
  const history = useOMChatHistory({ state, session: required.session, busy });
  const keyDown = (event: KeyboardEvent<HTMLElement>): void => {
    if (event.key !== 'Escape' || event.defaultPrevented) return;
    if (!event.currentTarget.contains(event.target as Node)) return;
    // A modal dialog closes itself on Escape; the key must not close the dock behind it.
    if ((event.target as Element).closest('dialog')) return;
    const historyTrigger = event.currentTarget.querySelector<HTMLButtonElement>('.om-chat-history .jini-conv-trigger[aria-expanded="true"]');
    // Jini closes the history menu with its document key handler.
    if (historyTrigger) { historyTrigger.focus(); return; }
    if (event.currentTarget.querySelector('.jini-runtime-dropup, .jini-composer-discovery-menu, .jini-composer-slash-menu')) return;
    event.stopPropagation(); draft.toggle();
  };
  const selectedPlugins = selected.map(addon => ({ id: addon.id, label: addon.name, remove: () => setSelected(current => current.filter(item => item.id !== addon.id)) }));
  const discoveryGroups = [{ id: 'addons', label: 'Enabled add-ons', items: addons.map(addon => ({ id: addon.id, label: addon.name, kind: addon.kind, description: addon.description })) },
    { id: 'connections', label: 'Connections', items: [connectAccountItem] }];
  const onDiscoverySelect: NonNullable<NonNullable<ChatPaneProps['composerSlots']>['onDiscoverySelect']> = ({ item, source }) => {
    // A slash pick has already replaced the whole draft with the label; a + pick keeps what was typed.
    if (item.id === connectAccountItem.id) { window.location.hash = '#/addons/agent-plugins'; return source === 'slash' ? { draft: '' } : {}; }
    const addon = addons.find(candidate => candidate.id === item.id);
    if (addon) setSelected(current => current.some(candidate => candidate.id === addon.id) ? current : [...current, addon]);
  };
  const pane: ChatPaneProps = {
    redactUserText: redactChatText,
    transport: required.session.transport, initialMessages: savedMessages({ state, sample: required.sample }),
    // Jini caches drafts verbatim when given an id; OM owns conversation identity and hydration.
    conversationId: null, initialDraft: draft.text, composerHandle: draft.handle,
    executionMode: runtime.executionMode, apiModeAvailable: runtime.apiModeAvailable, onExecutionModeChange: runtime.changeMode,
    byokRuntime: runtime.byokRuntime, onByokModelChange: runtime.byokChange, onRescanAgents: runtime.rescan, scanningAgents: runtime.scanning, daemonOnline: runtime.daemonOnline,
    agents: runtime.agents, selection: runtime.selection, onSelectionChange: runtime.change,
    workingDirectoryControlPlacement: 'none', agentPluginsMode: 'off',
    // Typing never waits for CLI discovery or a selection save; the server still checks each send.
    disabled: !required.available || !(runtime.ready || runtime.checking),
    placeholder: 'Ask the assistant to do something…', toolCallDisplay: display.display.tools, showUsageLine: display.display.done, showThinking: display.display.thinking,
    runContext: () => ({ pluginInstructions: selected.map(addon => addon.name + ' (' + addon.id + ')') }),
    composerSlots: { discoveryGroups, onDiscoverySelect },
    ...(required.api.attachments && !required.sample ? {
      uploadAttachments: (files, options) => uploadImages({ api: required.api.attachments!, files, signal: options?.signal ?? required.runtime.abort().signal }),
      attachmentAccept: 'image/png,image/jpeg,image/webp',
    } : {}),
  };
  return { toggle: draft.toggle, tokenPaste, state, busy, pane, serverEffort: runtime.executionMode === 'api' ? { options: runtime.effortOptions, value: runtime.effort, change: runtime.changeEffort } : null, panelRef, buttonRef, keyDown, history, subagents: runtime.subagents, registry, settings, displaySections: display.sections, selectedPlugins,
    title: state.conversations.find(item => item.conversationId === state.conversationId && item.title !== 'New chat')?.title || state.messages.find(item => item.role === 'user')?.text.slice(0, 80) || 'Open Marketing assistant',
    navigationText: navigationText({ state }), statusNotice: statusNotice({ state }), modeText: state.notice === 'Assistant selection could not be saved.' ? state.notice : runtime.notice };
}

/** Sequential durable image uploads use the existing Studio transport and Jini draft lifecycle.
 * Fixed failures preserve the composer's unsent draft; cancellation stops before the next upload.
 * @complexity <=4 uploads, <=25 MB each. Earlier successful uploads remain media-library assets.
 */
async function uploadImages(required: { api: NonNullable<StudioApiPort['attachments']>; files: File[]; signal: AbortSignal }) {
  validateImageFiles(required);
  const attachments = [];
  for (const file of required.files) {
    if (required.signal.aborted) throw new Error('Image upload cancelled.');
    const result = await required.api.upload({ file, signal: required.signal });
    if (required.signal.aborted) throw new Error('Image upload cancelled.');
    if (!result.ok) throw new Error(result.error.message);
    const ref = chatAttachmentSchema.safeParse(result.value);
    if (!ref.success) throw new Error('Invalid attachment.');
    attachments.push(ref.data);
  }
  return attachments;
}
/** Validate the entire batch before the first upload, including a later unsupported file. O(files). */
function validateImageFiles(required: { files: File[] }): void {
  if (required.files.length > 4) throw new Error('Attach at most four images.');
  for (const file of required.files) {
    if (!['image/png', 'image/jpeg', 'image/webp'].includes(file.type)) throw new Error('Attach PNG, JPEG or WebP images. Other files are not supported yet.');
    if (!file.size || file.size > 25_000_000) throw new Error('Each image must be between 1 byte and 25 MB.');
  }
}

/** Jini's positional callback ABI wraps the session's object-shaped history commands. */
function useOMChatHistory(required: { state: ChatState; session: ChatSession; busy: boolean }) {
  const items = required.state.conversations.map(conversationItem);
  const select: ConversationListProps['onSelect'] = id => { if (!required.busy) void required.session.selectConversation({ conversationId: id }); };
  const create: ConversationListProps['onCreate'] = async () => { if (!required.busy) await required.session.newConversation(); };
  const rename: ConversationListProps['onRename'] = async (id, title) => { if (!required.busy) await required.session.renameConversation({ conversationId: id, title }); };
  const remove: ConversationListProps['onDelete'] = async id => { if (!required.busy) await required.session.deleteConversation({ conversationId: id }); };
  const search: NonNullable<ConversationListProps['onSearch']> = async query => (await required.session.searchConversations({ query })).map(conversationItem);
  return { items, select, create, rename, remove, search };
}
function conversationItem(item: ChatState['conversations'][number]) { return { id: item.conversationId, title: item.title, updatedAt: item.updatedAt, messageCount: item.messageCount }; }
/** Share the existing chart host, including its table fallback, across every surface. */
export function usePluginOMChatPane(required: OMChatPaneProps & { charts: NonNullable<OMChatPaneProps['charts']> }): OMChatPaneModel {
  const snapshot = useStudioChartProviders(required.charts);
  return useOMChatPane({ ...required, providers: snapshot.providers });
}
/** Convert validated history to Jini, including pending slots even before any assistant text.
 * Returns a fresh presentation transcript; session history and authority are unchanged.
 * @example savedMessages({ state, sample: false })
 * @complexity O(messages + cards + surfaces) time/space, bounded to 200/50/20 retained items.
 */
export function savedMessages(required: { state: ChatState; sample?: boolean }): JiniMessage[] {
  const messages = required.state.messages.map<JiniMessage>(message => ({ id: message.id, role: message.role, content: message.text, attachments: message.attachments,
    createdAt: message.createdAt, startedAt: message.startedAt, endedAt: message.endedAt,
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
function ApprovalSlot(required: { render: ExtEventRenderProps; host: OMChatPaneProps }) {
  const state = usePortSnapshot(required.host.session);
  const card = state.cards.find(item => item.cardId === slotIdentity({ data: required.render.events.at(-1) }));
  return card ? createElement(ChatApproval, { card, api: required.host.api, runtime: required.host.runtime, sample: required.host.sample }) : null;
}
function SurfaceSlot(required: { render: ExtEventRenderProps; host: OMChatPaneProps; providers?: ChartProviderRegistry }) {
  const state = usePortSnapshot(required.host.session);
  const surface = state.surfaces.find(item => item.runId + ':' + item.surfaceId === slotIdentity({ data: required.render.events.at(-1) }));
  return surface ? createElement(A2uiSurface, { surface, api: required.host.api, runtime: required.host.runtime, providers: required.providers,
    streaming: required.render.runStreaming, succeeded: required.render.runSucceeded, onPendingApproval: required.host.session.addSurfaceApproval }) : null;
}
/** A run failure already sits on its reply in the transcript; the footer only carries the rest. */
function statusNotice(required: { state: ChatState }): string {
  const { status, notice, transcriptNotice } = required.state;
  return status === 'unavailable' && notice !== transcriptNotice ? notice : '';
}
function navigationText(required: { state: ChatState }): string {
  const result = required.state.navigation;
  if (!result) return '';
  if (result.status === 'completed') return 'Opened ' + result.target + ' in this browser.';
  if (result.status === 'failed') return 'Navigation failed: ' + result.error.message;
  return 'Navigation pending browser acknowledgement.';
}

/** Creation-time registration makes the first memoized MessageRow see its slots. Layout-effect
 * setup replaces these entries and owns cleanup, including React StrictMode effect replay.
 */
function registerRenderers(required: { registry: ExtEventRendererRegistry; host: OMChatPaneProps; providers?: ChartProviderRegistry }): () => void {
  const dispose = [registerMcpUiSurfaceRenderer({ registry: required.registry,
    sandboxProxyUrl: sandboxProxyUrl({ location: window.location }),
    onToolCall: createMcpUiToolCaller({ baseUrl: '', fetch: (input, init) => window.fetch(input, init) }, { path: '/api/frontend-sessions/mcp-ui/tool-calls' }),
  }), required.registry.register({ name: 'om.approval', renderer: render => createElement(ApprovalSlot, { render, host: required.host }) }, { slotKey: slotIdentity }),
    required.registry.register({ name: 'om.usage-evidence', renderer: render => createElement('small', { className: 'om-usage-evidence' }, usageEvidence({ data: render.events.at(-1) })) }),
    required.registry.register({ name: 'om.sample-usage', renderer: () => createElement('small', { className: 'om-usage-evidence' }, 'Sample timing and cost · no vendor call') }),
    required.registry.register({ name: 'om.surface', renderer: render => createElement(SurfaceSlot, { render, host: required.host, providers: required.providers }) }, { slotKey: slotIdentity })];
  return () => { dispose.forEach(unregister => unregister()); };
}

function usageEvidence(required: { data: unknown }): string {
 const parsed = assistantUsageSchema.pick({ costBasis: true, complete: true, totalCostUsdMicros: true }).safeParse(required.data);
 const data = parsed.success ? parsed.data : undefined;
 const text = data?.costBasis === 'reported' ? 'Cost reported by the CLI' : data?.costBasis === 'unavailable' ? 'Cost unknown' : 'Estimated cost / incomplete usage; totals include reported amounts only.';
 const total = data?.totalCostUsdMicros === undefined ? '' : ' · total ' + formatUsageCost({ costUsd: Number(data.totalCostUsdMicros) / 1e6 });
 return text + total + (data?.costBasis !== 'estimated' && data?.complete === false ? ' · Partial total' : '');
}
