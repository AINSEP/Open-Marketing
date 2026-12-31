import { displayName as resolveDisplayName } from '../../../shared/api/addon-display-name.js';
import { timeoutReason } from '../../../shared/api/index.js';
import { projectAddonInstall } from './addon-install-events.js';
import { readAgentPluginChatState } from "@jini-ai/chat/react";
import { redactUserText } from "@jini-ai/chat";
import { holdsOpaqueToken, mayHoldToken, redactKeepingSafeIds, tokenPasteSchema, mcpUiSurfaceFrameSchema, postGuardName, browserHandoffStateSchema } from "@open-marketing/contracts";
import type { ChatTextRedactor, McpUiSurfaceFrame } from "@open-marketing/contracts";
import type { AgentEvent, ChatTransport, RunHandlers, ChatRunStatus } from "@jini-ai/chat";
import { a2uiSlotName, surfaceSlotData, updateChatSurface, type ChatSurface } from './a2ui-slot.js';
import { excludedAgentPluginLimit, cliFailureSchema, modelFailureSchema, serviceFailureSchema, a2uiSurfacePayloadSchema, confirmationCardSchema, assistantSettingsStatusSchema, assistantUsageSchema, chatAttachmentsSchema, chatMaxImages, conversationListSchema, conversationSchema, conversationSummarySchema, chatMessageSchema, idSchema, epochSchema, parseBoundary } from "@open-marketing/contracts";
import type { ChatFailure, ChatAttachmentRef, AssistantSettings, AssistantSettingsStatus, ConversationSummary, Conversation, ChatMessage, ConfirmationCard, NavigationAction, NavigationResult, ObserverPort, Outcome } from "@open-marketing/contracts";
import type { StudioApiPort, StudioPayload, StudioRun } from "../../../shared/api/index.js";
import { parseStudioEvent, parseStudioSnapshot, isSafeUiValue } from "../../../shared/api/index.js";
import { replyLengthSchema } from "@open-marketing/contracts";
import type { AssistantRunRequest, StudioScreen } from "@open-marketing/contracts";
import type { StudioRuntime } from "../../../shared/api/index.js";
import { usageEvents, sampleReplyUsage } from './usage.js';
import { postWithFrontendRecovery, type ReattachFrontend } from './frontend-start.js';
import { composerPrompt } from './composer-context.js';
import { failureDetailSeparator, unconfirmedStartNotice } from './localized-transport.js';
import { runtimeModelSelection, runtimeSettings } from './runtime-selection.js';
import { retainConversationNavigation, type ConversationNavigation } from './conversation-navigation.js';
import type { AssistantProvider } from '@open-marketing/contracts';

export interface ChatState {
  /** Changes only on history/reset/hydration, never on run acceptance or stream updates. */
  readonly transcriptVersion: number;
  readonly surfaces: readonly ChatSurface[];
  /** Runs whose saved charts did not fit when this chat was reopened. */
  readonly omittedChartRunIds?: readonly string[];
  readonly mcpSurfaces?: readonly McpUiSurfaceFrame[];
  readonly messages: readonly ChatMessage[];
  readonly cards: readonly ConfirmationCard[];
  readonly status: "idle" | "starting" | "running" | "cancelling" | "cancelled" | "expired" | "complete" | "unavailable";
  readonly notice: string;
  readonly waitingForProgress?: boolean;
  readonly cancellationNotice?: string;
  /** The last turn ended with no assistant output or a runtime error, so the dock can explain and offer another AI. */
  readonly turnOutcome?: { readonly kind: 'empty' | 'failed'; readonly service?: import('@open-marketing/contracts').ServiceFailure };
  /** The notice Jini already shows in the transcript, so other surfaces do not repeat it. */
  readonly transcriptNotice?: string;
  readonly unconfirmedMessage?: ChatMessage;
  readonly secureNotice?: string;
  readonly secureNoticeVars?: Record<string, string>;
  /** The notice is a refusal: the message was not sent and the draft stays. */
  readonly secureRefused?: boolean;
  readonly navigation: NavigationResult | null;
  readonly conversationId: string | null;
  readonly activeConversation: ConversationSummary | null;
  readonly conversations: readonly ConversationSummary[];
  readonly historyStatus: 'loading' | 'ready' | 'failed';
  readonly settings: AssistantSettingsStatus | null;
  readonly settingsPending: boolean;
  readonly mode: 'sandbox' | 'model' | 'cli' | null;
  readonly tools: readonly { operationId: string; name: string; status: 'running' | 'completed' | 'pending' | 'cancelled' | 'failed' | 'unknown' }[];
}
export interface ChatSession {
  /** Published Jini transport over this session; detach never requests remote cancellation. */
  readonly transport: ChatTransport;
  currentRun(): { runId: string; expiresAt: number; frontendSessionId?: string } | null;
  receiveSurface(required: { input: unknown }): void;
  receiveFrontendBinding(required: { runId: string; expiresAt: number; frontendSessionId: string }): void;
  voidFrontendRun(required: { runId: string; status: 'cancelled' | 'interrupted'; failure?: ChatFailure }): void;
  addSurfaceApproval(required: { runId: string; card: ConfirmationCard }): void;
  getSnapshot(): ChatState;
  subscribe(required: { listener: () => void }): () => void;
  hydrate(required: { input: unknown }): void;
  refresh(required?: { rescan?: boolean }): Promise<void>;
  refreshHistory(): Promise<void>;
  refreshRuntime(required?: { rescan?: boolean }): Promise<AssistantSettingsStatus | null>;
  selectConversation(required: { conversationId: string }): Promise<void>;
  bindConversationPane(required: { canSwitch(): boolean }): () => void;
  newConversation(): Promise<void>;
  searchConversations(required: { query: string }): Promise<ChatState['conversations']>;
  renameConversation(required: { conversationId: string; title: string }): Promise<void>;
  forkConversation(required: { title: string; summary: string }): Promise<void>;
  deleteConversation(required: { conversationId: string }): Promise<boolean>;
  archiveConversation(required: { conversationId: string }): Promise<boolean>;
  selectRuntime(required: RuntimeSelection, optional?: { ifUnset?: boolean }): Promise<boolean>;
  secureMessage(required: { text: string }): Promise<Outcome<{ text: string; saved: boolean }>>;
  /** Tell the owner a send did not happen. The message must be non-secret text. */
  refuseSend(required: { message: string }): void;
  send(required: { text: string }): Promise<void>;
  cancel(): Promise<void>;
  dispose(): void;
}
type ProviderSelection = { provider: AssistantProvider; model: string; effort?: string };
type RuntimeSelection = ProviderSelection
  | { provider?: never; model?: never; effort: string }
  | { provider?: never; model?: never; cliPermissions: Pick<AssistantSettings, 'fullCliAccess' | 'cliCapabilities'> }
  | { provider?: never; model?: never; chatBehavior: NonNullable<AssistantSettings['chatBehavior']> }
  | { provider?: never; model?: never; nativeBrowserExtension: { runtimeId: string; enabled: boolean } }
  | { provider?: never; model?: never; cliProviderKey: { runtimeId: string; provider: string; shared: boolean } };
export function runtimeSelectionSettings({ status, selection }: { status: AssistantSettingsStatus; selection: RuntimeSelection }): AssistantSettings | null {
  const current = status.settings;
  if ('chatBehavior' in selection) return { ...current, chatBehavior: selection.chatBehavior };
  if ('cliPermissions' in selection) return { ...current, ...selection.cliPermissions };
  if ('nativeBrowserExtension' in selection) {
    const { runtimeId, enabled } = selection.nativeBrowserExtension;
    return { ...current, nativeBrowserExtensions: { [runtimeId]: enabled } };
  }
  if ('cliProviderKey' in selection) return { ...current, cliProviderKeys: toggledProviderKeys({ current, ...selection.cliProviderKey }) };
  const provider = selection.provider ?? (current.mode === 'cli' ? 'cli:' + current.runtimeId : current.provider);
  return provider ? runtimeSettings({ status, provider, model: selection.model ?? current.model, effort: selection.effort }) : null;
}

/** Only the edited runtime is sent; the server merges per runtime, and an empty list clears it. */
function toggledProviderKeys({ current, runtimeId, provider, shared }: { current: AssistantSettings; runtimeId: string; provider: string; shared: boolean }) {
  const others = (current.cliProviderKeys?.[runtimeId] ?? []).filter(item => item !== provider);
  return { [runtimeId]: shared ? [...others, provider] : others };
}

function discoveredSelection({ selection, runtime }: { selection: ProviderSelection; runtime: NonNullable<AssistantSettingsStatus['runtimes']>[number] }): ProviderSelection {
  const { model, effort } = runtimeModelSelection({ runtime });
  return model ? { provider: selection.provider, model, effort } : selection;
}
interface ActiveRun { readonly frontendSessionId?: string; readonly receipt: StudioRun; readonly controller: AbortController; readonly timer: unknown; sequence: number; count: number; bytes: number; correlationId?: string; traceId?: string; readonly cardIds: Set<string>; readonly seen: Map<string, string>; navigation?: ConversationNavigation; navigated?: boolean }
interface Dependencies { watchTurn?(required: { text: string }): { watch: boolean; screen?: StudioScreen } | undefined; frontendSessionId?: () => string | undefined; frontendBindToken?: () => string | undefined; reattachFrontend?: ReattachFrontend; observer?: ObserverPort; api: StudioApiPort; runtime: StudioRuntime; navigate: (required: { action: NavigationAction }) => Promise<NavigationResult> }
/** Observation backstop for a run reattached without a receipt; the server's own deadline decides the run. */
const reattachObservationMs = 3600000;
/** A Studio hint, never an inference deadline or permission to repeat a tool call. */
const noProgressMs = 60_000;
export function isActive(required: { status: ChatState["status"] }): boolean { return ["starting", "running", "cancelling"].includes(required.status); }
/** The agent run has ended, but a tool call or queued job from it may already have reached a vendor. */
const runStoppedNotice = 'This run stopped before it finished. Anything it already started may still have gone through, so check Activity before you send a message to try again.';
const runInterruptedNotice = 'This response was interrupted. Check Activity before trying again.';
type StartResult = Awaited<ReturnType<StudioApiPort['start']>>;

function unconfirmedStart({ result }: { result?: StartResult }): StartResult {
  const diagnostic = result?.ok === false ? result.error : undefined;
  const error = diagnostic ? { ...diagnostic, message: unconfirmedStartNotice + ' ' + diagnostic.message }
    : { code: 'unavailable' as const, message: unconfirmedStartNotice, retryable: false };
  return { ok: false, acceptanceUnknown: true, error };
}

type ReplyLength = NonNullable<AssistantRunRequest['replyLength']>;

function composerTurn(input: Parameters<ChatTransport['startRun']>[0]) {
  const attachments = chatAttachmentsSchema.safeParse(input.attachments ?? []);
  if (!attachments.success) throw new Error('Invalid attachment.');
  if (attachments.data.filter(ref => ref.kind === 'image').length > chatMaxImages) {
    throw new Error('Send at most 100 images per turn. Remove an image and try again.');
  }
  const message = input.history.findLast(item => item.role === 'user');
  const text = composerPrompt({ text: message?.content ?? '', context: input.context, folders: message?.folders });
  const replyLength = replyLengthSchema.safeParse(input.context?.replyLength).data;
  return { text, watchText: message?.content, displayId: message?.id, attachments: attachments.data, signal: input.signal, replyLength };
}
const transcriptLimit = 200;
const startingNotice = 'Still starting… Checking saved chat for your message.';
const SECRET_REFUSAL = 'This looks like a key or token, so it was not sent. Your draft is still here. Ask me for the connection card to save it.';
export function validReceipt(receipt: StudioRun): boolean { return isSafeUiValue({ value: receipt, maxCharacters: 4096 }) && idSchema.safeParse(receipt.runId).success && epochSchema.safeParse(receipt.expiresAt).success && ["requested", "pending"].includes(receipt.status); }
/** Append/replace a full shared ChatMessage, bounded to the latest 200 messages. */
export function mergeMessage(required: { messages: readonly ChatMessage[]; message: ChatMessage }): readonly ChatMessage[] {
  const previous = required.messages.findIndex(message => message.id === required.message.id);
  if (previous === -1) return [...required.messages, required.message].slice(-transcriptLimit);
  return required.messages.map((message, index) => index === previous ? required.message : message);
}
/** Headless chat lifecycle; stopping observation never asserts remote no-charge/no-effect.
 * Ports return typed failures; the HTTP adapter must translate opaque exceptions.
 * @example createChatSession({ api, runtime, navigate })
 * @complexity O(messages + cards) per update, bounded to 200/50; 8,192 unique events/2 MiB per run.
 */
const historyLoadFailedNotice = 'Conversation could not be safely loaded.';
export function createChatSession(required: Dependencies): ChatSession {
  let state: ChatState = { transcriptVersion: 0, mcpSurfaces: [], surfaces: [], messages: [], cards: [], status: "idle", notice: "Agent runtime is not connected.", navigation: null, conversationId: null, activeConversation: null, conversations: [], historyStatus: 'loading', settings: null, settingsPending: false, mode: null, tools: [] };
  let active: ActiveRun | null = null;
  let settingsSave: Promise<boolean> | null = null;
  let runtimeSelectionAttempted = false;
  let settingsRevision = 0;
  let providerSelectionRevision = 0;
  const lifetime = required.runtime.abort();
  const cancelling = new Map<string, AbortController>();
  const owners = new Map<string, string | null>();
  let lastRun: ActiveRun | null = null;
  let displayEvents: AgentEvent[] = [];
  let display: { handlers: RunHandlers; release: () => void } | null = null;
  // One commit per delivered page. Committing per event left React work pending between commits, so
  // its update-depth guard (error 185) threw from a setState here and ended observation on long replies.
  let holdRender = false;
  let heldEvents: AgentEvent[] = [];
  let heldNotify = false;
  const releaseRender = (): void => {
    holdRender = false;
    const events = heldEvents; heldEvents = [];
    for (const event of events) display?.handlers.onEvent(event);
    if (heldNotify) { heldNotify = false; notify(); }
  };
  const emit = (event: AgentEvent): void => {
    if (displayEvents.length >= 8192) {
      state = { ...state, status: 'unavailable', notice: 'Display event limit reached. Reconnect to reconcile.', turnOutcome: { kind: 'failed' } }; clearRun(); finishDisplay(); return;
    }
    displayEvents.push(event);
    if (holdRender) heldEvents.push(event); else display?.handlers.onEvent(event);
  };
  // Frontend-session deliveries use the same slots as run events, once per identity.
  const extensionIds = new Set<string>();
  const mcpDocuments = new Map<string, unknown>();
  const extensions = (): void => {
    for (const surface of state.mcpSurfaces ?? []) {
      const uri = surface.resource.resource.uri;
      if (mcpDocuments.get(uri) === surface.resource) continue;
      mcpDocuments.set(uri, surface.resource);
      emit({ kind: 'ext', name: 'mcp-ui', data: surface.resource });
    }
    for (const slot of extensionSlots()) {
      const key = slot.name + ':' + slot.data.id;
      if (extensionIds.has(key)) continue;
      extensionIds.add(key); emit({ kind: 'ext', name: slot.name, data: slot.data });
    }
  };
  const extensionSlots = () => [...state.cards.map(card => ({ name: 'om.approval', data: { id: card.cardId } })),
    ...state.surfaces.map(surface => ({ name: a2uiSlotName, data: surfaceSlotData(surface) }))];
  // Cards and surfaces outlive a run, and an earlier reply already shows them. A new run marks
  // them delivered, so it shows only what it adds; re-sending them drew every chart twice.
  const keepDeliveredSlots = (): void => {
    extensionIds.clear();
    for (const slot of extensionSlots()) extensionIds.add(slot.name + ':' + slot.data.id);
  };
  // Without this the reply's failure card says no cause was reported, however much the run said.
  const sayFailureOnReply = ({ handlers }: { handlers: RunHandlers }): void => {
    if (!state.notice.includes(failureDetailSeparator) || !readableFailure({ notice: state.notice })) return;
    const said = failureReplyEvent({ notice: state.notice });
    update({ transcriptNotice: state.notice });
    if (displayEvents.some(event => event.kind === 'status' && event.label === said.label)) return;
    displayEvents.push(said);
    handlers.onEvent(said);
  };
  const finishDisplay = ({ footerOnly }: { footerOnly?: boolean } = {}): void => {
    releaseRender();
    const status = displayStatus({ status: state.status });
    if (!display || !lastRun || !status || status === 'running') return;
    const handlers = display.handlers; display.release();
    if (status === 'failed' && !footerOnly) sayFailureOnReply({ handlers });
    handlers.onCheckpoint?.({ id: lastRun.receipt.runId + '-reply', role: 'assistant', content: '', runId: lastRun.receipt.runId, runStatus: status, events: displayEvents });
    // A detailed failure is already on the reply, tool-only turns included. Jini's send error would repeat it without the detail.
    if (status === 'failed' && !footerOnly && !state.notice.includes(failureDetailSeparator)) {
      update({ transcriptNotice: state.notice === runInterruptedNotice ? undefined : state.notice });
      handlers.onError(new Error(state.notice));
    }
    handlers.onDone([...displayEvents]);
  };
  let frontendRun: { runId: string; expiresAt: number; frontendSessionId: string } | null = null;
  const frontendCardIds = new Set<string>();
  let pendingController: AbortController | null = null;
  let pendingTimer: unknown = null;
  let progressTimer: unknown = null;
  let disposed = false;
  let sample = false;
  let historyController: AbortController | null = null;
  let forking = false;
  let paneCanSwitch: (() => boolean) | undefined;
  let historyListController: AbortController | null = null;
  let settingsController: AbortController | null = null;
  const listeners = new Set<() => void>();
  const update = (patch: Partial<ChatState>): void => {
    if (disposed) return;
    if (patch.transcriptVersion !== undefined && patch.conversationId !== undefined) {
      display?.release();
      clearLocalRun();
      lastRun = null;
      displayEvents = []; heldEvents = []; holdRender = false; heldNotify = false;
      extensionIds.clear(); mcpDocuments.clear();
    }
    state = { ...state, ...(Object.hasOwn(patch, 'secureNotice') ? { secureNoticeVars: undefined } : {}),
      ...(patch.status && patch.status !== 'running' ? { waitingForProgress: false } : {}),
      ...(patch.status && patch.status !== state.status ? { cancellationNotice: undefined } : {}), ...patch };
    extensions();
    if (holdRender) heldNotify = true; else notify();
  };
  const notify = (): void => { for (const listener of listeners) listener(); };
  function clearCancellation({ runId }: { runId: string }): void {
    cancelling.get(runId)?.abort();
    cancelling.delete(runId);
  }
  const clearRun = (): void => {
    if (!active) return;
    clearProgressTimer();
    clearCancellation({ runId: active.receipt.runId });
    active.controller.abort();
    required.runtime.timers.cancel({ handle: active.timer });
    active = null;
  };
  function clearProgressTimer(): void {
    if (progressTimer !== null) required.runtime.timers.cancel({ handle: progressTimer });
    progressTimer = null;
  }
  function noteProgress({ run }: { run: ActiveRun }): void {
    clearProgressTimer();
    if (state.waitingForProgress) update({ waitingForProgress: false });
    if (state.cards.some(card => run.cardIds.has(card.cardId))) return;
    progressTimer = required.runtime.timers.schedule({ delayMs: noProgressMs, callback: () => {
      progressTimer = null;
      if (active === run && state.status === 'running' && !state.cards.some(card => run.cardIds.has(card.cardId))) {
        update({ waitingForProgress: true });
      }
    } });
  }
  const clearPending = (): void => {
    pendingController?.abort(); pendingController = null;
    if (pendingTimer !== null) required.runtime.timers.cancel({ handle: pendingTimer });
    pendingTimer = null;
  };
  function supersedeNavigation(): void {
    if (!lastRun?.navigation) return;
    lastRun.navigation = undefined;
    historyController?.abort();
  }
  /** Remove owned cards before clearing their tracking; cancel local observation without a server call.
   * @complexity O(cards + tools) time/output space, bounded to 50 cards and 100 tools.
   */
  const clearLocalRun = (): Pick<ChatState, 'cards' | 'tools' | 'mcpSurfaces'> => {
    clearPending();
    const cards = state.cards.filter(card => !lastRun?.cardIds.has(card.cardId) && !frontendCardIds.has(card.cardId));
    if (frontendRun) clearCancellation(frontendRun);
    frontendRun = null;
    frontendCardIds.clear();
    clearRun();
    return { cards, mcpSurfaces: [], tools: state.tools.map(tool => tool.status === 'running' || tool.status === 'pending' ? { ...tool, status: 'cancelled' } : tool) };
  };
  /** A rejection the session recovers from is still logged, so the reason is not lost. */
  function dropped({ operation, error }: { operation: string; error: unknown }): undefined {
    try { required.observer?.observe({ operation, outcome: safeFailureCode({ error }), correlationId: operation, traceId: operation }); }
    catch { /* Diagnostics cannot change recovery. */ }
  }
  function expire({ runId }: { runId: string }): void {
    if (active?.receipt.runId !== runId) return;
    const after = active.sequence;
    update({ ...clearLocalRun(), status: 'expired', notice: 'Run expired. External outcomes remain unconfirmed.', turnOutcome: { kind: 'failed' } });
    finishDisplay();
    void required.api.runStatus?.({ runId, after, signal: lifetime.signal }).catch(error => dropped({ operation: 'studio.chat.expired_status', error }));
  }
  function observedRunId(): string | undefined {
    if (state.status === 'running' || state.status === 'starting') return active?.receipt.runId ?? frontendRun?.runId;
  }
  function selectedRunId(): string | undefined {
    return observedRunId() ?? (state.status === 'running' ? lastRun?.receipt.runId : undefined);
  }
  async function requestStop({ runId }: { runId: string }) {
    if (disposed || cancelling.has(runId)) return;
    const controller = required.runtime.abort();
    cancelling.set(runId, controller);
    const signal = AbortSignal.any([lifetime.signal, controller.signal]);
    const result = await required.api.cancel({ runId, reason: 'owner', signal }).catch(error => dropped({ operation: 'studio.chat.cancel', error }));
    if (cancelling.get(runId) !== controller) return result;
    const current = !signal.aborted && selectedRunId() === runId;
    if (!current || !result?.ok || result.value.runId !== runId || result.value.status !== 'requested') cancelling.delete(runId);
    if (current) applyStopReceipt({ runId, result });
    return result;
  }
  function applyStopReceipt({ runId, result }: { runId: string; result?: Awaited<ReturnType<StudioApiPort['cancel']>> }): void {
    if (!result?.ok || result.value.runId !== runId) {
      update({ cancellationNotice: 'Cancellation could not be confirmed.' });
      return;
    }
    if (result.value.status === 'requested') { update({ cancellationNotice: 'Cancellation requested; remote completion is unconfirmed.' }); return; }
    emit({ kind: 'status', code: 'run_terminal', label: runStoppedNotice });
    update({ ...clearLocalRun(), status: 'cancelled', notice: runStoppedNotice });
    finishDisplay();
  }
  const applySurface = (input: { payload: Extract<StudioPayload, { type: 'a2ui' }>; run: ActiveRun }): void => {
    const payload = input.payload;
    if (payload.runId !== input.run.receipt.runId || payload.frontendSessionId !== input.run.frontendSessionId)
      throw new Error('Surface run/frontend mismatch');
    update({ surfaces: updateChatSurface({ surfaces: state.surfaces, payload }) });
  };
  const applyPayload = async (input: { payload: StudioPayload; run: ActiveRun }): Promise<void> => {
    const payload = input.payload;
    switch (payload.type) {
      case 'a2ui': applySurface({ payload, run: input.run }); return;
      case "message": update({ messages: mergeMessage({ messages: state.messages, message: payload.message }) }); return;
      case "confirmation": input.run.cardIds.add(payload.card.cardId); update({ cards: [...state.cards.filter(card => card.cardId !== payload.card.cardId), payload.card].slice(-50) }); return;
      case "text_delta": {
        const id = input.run.receipt.runId + '-reply';
        const prior = state.messages.find(message => message.id === id)?.text ?? '';
        const combined = prior + payload.text;
        const text = combined.length > 65_536 ? combined.slice(0, 65_536).replace(/[\uD800-\uDBFF]$/u, '') : combined;
        update({ messages: mergeMessage({ messages: state.messages, message: { id, role: 'assistant', text } }) });
        return;
      }
      case "tool_requested": update({ tools: [...state.tools.filter(tool => tool.operationId !== payload.call.operationId), { operationId: payload.call.operationId, name: payload.call.name, status: 'running' as const }].slice(-100) }); return;
      case "tool_result": {
        retainConversationNavigation({ payload, tools: state.tools, navigation: input.run.navigation });
        update({ tools: state.tools.map(tool => tool.operationId === payload.operationId ? { ...tool, status: payload.result.status } : tool) }); return;
      }
      case "confirmation_resolved": update({ cards: state.cards.filter(card => card.cardId !== payload.cardId),
        tools: state.tools.map(tool => tool.operationId === payload.operationId
          ? { ...tool, status: payload.status === 'interrupted' ? 'cancelled' : payload.status } : tool) }); return;
      case "agent_plugins": return;
      case "status": return; // Status copy is derived from lifecycle, not untrusted agent claims.
      case "navigation": {
        releaseRender(); // Navigation waits on the browser; the transcript must not wait with it.
        input.run.navigated = true;
        update({ navigation: { status: "pending", actionId: payload.action.actionId } });
        const result = await required.navigate({ action: payload.action });
        if (active !== input.run) return;
        const acknowledged = await required.api.acknowledgeNavigation({ result });
        if (active !== input.run) return;
        update({ navigation: result, notice: acknowledged.ok ? state.notice : "Browser result could not be acknowledged to the server." });
        return;
      }
      default: { const exhaustive: never = payload; return exhaustive; }
    }
  };
  const accept = async (input: { value: unknown; run: ActiveRun }): Promise<boolean> => {
    const parsed = parseStudioEvent({ input: input.value });
    if (!parsed.ok) { update({ status: "unavailable", notice: "Unsafe or invalid event rejected." }); return false; }
    const { event, payload } = parsed.value;
    const cursor = retainEvent({ event, run: input.run });
    if (!cursor.ok) { update({ status: 'unavailable', notice: cursor.error.message }); return false; }
    if (cursor.value === 'duplicate') return true;
    const rendered = displayPayload({ payload, state });
    if (rendered) emit(rendered);
    const handoff = displayBrowserHandoff({ payload, tools: state.tools });
    if (handoff) emit(handoff);
    const install = projectAddonInstall({ payload, tools: state.tools });
    if (install) emit(install);
    if (active !== input.run) return false;
    await applyPayload({ payload, run: input.run });
    if (active !== input.run) return false;
    noteProgress({ run: input.run });
    return finishEvent({ kind: event.kind, payload: event.payload, update });
  };
  const consume = async (input: { run: ActiveRun }): Promise<void> => {
    const run = input.run;
    for await (const event of required.api.events({ runId: run.receipt.runId, after: run.sequence, signal: run.controller.signal })) {
      if (active !== run || owners.get(run.receipt.runId) !== state.conversationId) break;
      if (!event.ok) { update({ status: "unavailable", notice: "Run stream unavailable. External outcomes are unconfirmed." }); break; }
      holdRender ||= event.more === true;
      if (!await accept({ value: event.value, run })) break;
      if (!event.more) releaseRender();
    }
    if (active !== run) return;
    releaseRender();
    await settleObservation({ run });
  };
  /** Optional server usage (or explicit sample fixtures); never establishes spend authority. */
  async function readUsage(input: { run: ActiveRun }): Promise<void> {
    if (!['complete', 'cancelled'].includes(state.status)) return;
    const run = input.run;
    const result = sample ? { ok: true as const, value: { runId: run.receipt.runId, usage: sampleReplyUsage } }
      : await required.api.runStatus?.({ runId: run.receipt.runId, after: Math.max(0, run.sequence - 1), signal: run.controller.signal });
    if (active !== run || (result?.ok && result.value.runId !== run.receipt.runId)) return;
    const usage = assistantUsageSchema.safeParse(result?.ok ? result.value.usage : undefined);
    if (!usage.success) return;
    for (const event of usageEvents({ usage: usage.data, sample })) emit(event);
    update({ messages: state.messages.map(message => message.id === run.receipt.runId + '-reply' ? { ...message, usage: usage.data } : message) });
  }
  async function settleObservation(input: { run: ActiveRun }): Promise<void> {
    const run = input.run;
    if (active !== run) return;
    if (state.status === 'running') update({ status: 'unavailable', notice: 'Stream ended without a completion event. Outcomes are unconfirmed.' });
    const outcome = settledTurnOutcome({ status: state.status, events: displayEvents, shown: turnShown({ run, state }), current: state.turnOutcome });
    if (outcome) update({ turnOutcome: outcome });
    if (state.status !== 'complete') update({ cards: state.cards.filter(card => !run.cardIds.has(card.cardId)) });
    if (!state.secureRefused) update({ secureNotice: undefined });
    await readUsage({ run });
    if (active !== run) return;
    finishDisplay(); clearRun(); await switchAfterRun({ run }); await refresh();
  }
  async function switchAfterRun({ run }: { run: ActiveRun }): Promise<void> {
    const conversationId = run.navigation?.target;
    if (state.status !== 'complete' || !conversationId || conversationId === state.conversationId) return;
    await selectConversation({ conversationId }, { canCommit: () => lastRun === run && state.status === 'complete'
      && run.frontendSessionId === required.frontendSessionId?.() && run.receipt.expiresAt > required.runtime.clock.now({})
      && paneCanSwitch?.() === true });
  }
  /** History and inventory settle independently. Each refresh supersedes its own earlier read. */
  async function refresh(input: { rescan?: boolean } = {}): Promise<void> {
    if (disposed) return;
    await Promise.all([refreshHistory(), refreshRuntime(input)]);
  }
  async function refreshRuntime(input: { rescan?: boolean } = {}): Promise<AssistantSettingsStatus | null> {
    if (!input.rescan && settingsSave) await settingsSettled();
    if (disposed || !required.api.settings) return null;
    settingsController?.abort(); const controller = required.runtime.abort(); settingsController = controller;
    if (input.rescan) return readScannedRuntime({ signal: controller.signal });
    const read = await readRuntimeSettings({ signal: controller.signal });
    return read ? state.settings : null;
  }
  /** Discovery can proceed during a save. Only an uncontested read may replace the saved selection. */
  async function readScannedRuntime({ signal }: { signal: AbortSignal }): Promise<AssistantSettingsStatus | null> {
    const revision = settingsRevision;
    const saving = state.settingsPending;
    const status = await fetchRuntimeSettings({ signal, refresh: true });
    if (disposed || signal.aborted || !status) return null;
    if (!saving && revision === settingsRevision) update({ settings: status });
    return status;
  }
  async function refreshHistory(): Promise<void> {
    if (disposed) return;
    if (!required.api.conversations) { update({ historyStatus: 'ready' }); return; }
    historyListController?.abort(); const controller = required.runtime.abort(); historyListController = controller;
    const result = await required.api.conversations({ signal: controller.signal });
    if (disposed || controller.signal.aborted) return;
    const list = result.ok && conversationListSchema.safeParse(result.value);
    if (!list || !list.success) { update({ historyStatus: 'failed' }); return; }
    const cached = new Map(state.conversations.map(row => [row.conversationId, row]));
    if (state.activeConversation) cached.set(state.activeConversation.conversationId, state.activeConversation);
    const conversations = list.data.items.map(row => newestConversation({ cached: cached.get(row.conversationId), incoming: row }));
    const active = conversations.find(row => row.conversationId === state.conversationId);
    // A working list proves history is readable again, so a stale load failure must not linger.
    update({ historyStatus: 'ready', conversations, activeConversation: active ?? state.activeConversation, ...(state.notice === historyLoadFailedNotice ? { notice: '' } : {}) });
  }
  /** Intercept before redaction, transcript insertion or queueing. O(n) bounded owner request;
   * opaque failures retain the draft and never fall through to run dispatch.
   */
  async function secureMessage(input: { text: string }): Promise<Outcome<{ text: string; saved: boolean }>> {
    clearRefusal();
    if (!mayHoldToken({ text: input.text })) return { ok: true, value: { text: input.text, saved: false } };
    try {
      const result = await required.api.tokenPaste?.({ request: { text: input.text } });
      if (!result?.ok) throw new Error('Secure ingress unavailable');
      const parsed = tokenPasteSchema.response.safeParse(result.value);
      if (!parsed.success) throw new Error('Invalid secure reply');
      if (parsed.data.status === 'no-match') {
        if (!isSafeUiValue({ value: input.text, maxCharacters: 65536 }) || holdsOpaqueToken({ text: input.text })) return secureFailure({ message: SECRET_REFUSAL });
        return { ok: true, value: { text: input.text, saved: false } };
      }
      if (parsed.data.status === 'ambiguous') return secureFailure({ message: "I couldn't tell which platform. Ask me for the connection card." });
      const platform = parsed.data.title.replace(/^Connect\s+/, '');
      const saved = 'My ' + platform + ' token was just saved through the secure path, so do not ask for it again. Verify it with a read and tell me what you find.';
      const text = parsed.data.text.trim() ? saved + ' I also wrote: ' + parsed.data.text.trim() : saved;
      update({ secureNotice: 'Saved your {platform} token securely. Checking it now.', secureNoticeVars: { platform } });
      return { ok: true, value: { text, saved: true } };
    } catch { return secureFailure({ message: 'Token save failed. Your draft is still here. Ask me for the connection card.' }); }
  }
  function secureFailure(input: { message: string }): Outcome<never> {
    update({ notice: input.message, secureNotice: input.message, secureRefused: true });
    return { ok: false, error: { code: 'unavailable', message: input.message, retryable: false } };
  }
  function clearRefusal(): void {
    if (state.secureRefused) update({ secureNotice: undefined, secureRefused: false });
  }
  /** True unless the save in progress failed; the failure sets the notice the sender sees. */
  async function settingsSettled(): Promise<boolean> {
    let saved = true;
    while (settingsSave) saved = await settingsSave;
    return saved;
  }
  /** Discovery is a read-only wait before accepting a message; never retry run POSTs. */
  function runtimePending(): boolean {
    const settings = state.settings?.settings;
    if (settings?.mode !== 'cli') return false;
    const runtime = state.settings?.runtimes?.find(item => item.runtimeId === settings.runtimeId && item.provider === settings.provider);
    return runtime?.discoveryPending === true;
  }
  async function readRuntimeSettings(input: { signal: AbortSignal }): Promise<boolean> {
    if (state.settingsPending) return settingsSettled();
    const revision = settingsRevision;
    const status = await fetchRuntimeSettings(input);
    if (disposed || input.signal.aborted) return false;
    if (revision !== settingsRevision || state.settingsPending) return true;
    if (!status) return false;
    update({ settings: status }); return true;
  }
  async function fetchRuntimeSettings(input: { signal: AbortSignal; refresh?: boolean; prefer?: string }): Promise<AssistantSettingsStatus | null> {
    const result = await required.api.settings?.(input);
    const parsed = result?.ok && assistantSettingsStatusSchema.safeParse(result.value);
    return parsed && parsed.success ? parsed.data : null;
  }
  /** Name the picked CLI on the settings read, so the server probes it next. */
  function preferredRead({ selection }: { selection: ProviderSelection }): { prefer?: string } {
    const prefer = state.settings?.runtimes?.find(item => item.id === selection.provider)?.runtimeId;
    return prefer ? { prefer } : {};
  }
  /** Resolve a picker placeholder against current discovery before submitting a concrete model. */
  async function resolveDiscoveredRuntime({ selection, selectionRevision }: { selection: ProviderSelection; selectionRevision: number }): Promise<AssistantSettings | null> {
    const deadline = required.runtime.abort();
    const signal = AbortSignal.any([lifetime.signal, deadline.signal]);
    const timer = required.runtime.timers.schedule({ delayMs: 20000, callback: () => deadline.abort(timeoutReason()) });
    try {
      while (!signal.aborted && selectionRevision === providerSelectionRevision) {
        const status = await fetchRuntimeSettings({ signal, ...preferredRead({ selection }) });
        const runtime = status?.runtimes?.find(item => item.id === selection.provider);
        if (!status || !runtime || signal.aborted) return null;
        if (!runtime.discoveryPending) return runtimeSettings({ status, ...discoveredSelection({ selection, runtime }) });
        await required.runtime.timers.wait({ delayMs: 1000, signal });
      }
      return null;
    } catch (error) {
      if (!signal.aborted) throw error;
      return null;
    } finally { required.runtime.timers.cancel({ handle: timer }); }
  }
  async function runtimeSettled(input: { signal?: AbortSignal }): Promise<boolean> {
    const deadline = required.runtime.abort();
    const signal = AbortSignal.any([input.signal ?? lifetime.signal, lifetime.signal, deadline.signal]);
    const timer = required.runtime.timers.schedule({ delayMs: 20000, callback: () => deadline.abort(timeoutReason()) });
    try { return await awaitRuntime({ signal }); }
    finally { required.runtime.timers.cancel({ handle: timer }); }
  }
  async function awaitRuntime(input: { signal: AbortSignal }): Promise<boolean> {
    update({ notice: 'Checking your AI tools. Your message will send when ready.', secureNotice: 'Checking your AI tools. Your message will send when ready.' });
    while (!input.signal.aborted && runtimePending()) {
      await required.runtime.timers.wait({ delayMs: 1000, signal: input.signal });
      if (input.signal.aborted) break;
      if (!(await readRuntimeSettings(input))) return refuseRuntime();
    }
    if (disposed) return false;
    if (input.signal.aborted || !state.settings?.ready) return refuseRuntime();
    update({ secureNotice: undefined }); return true;
  }
  function refuseRuntime(): false {
    secureFailure({ message: 'AI tools are not ready yet. Your draft is still here. Check the runtime picker and try again.' });
    return false;
  }
  function runtimeSaveFailure({ previous }: { previous: AssistantSettingsStatus }): false {
    if (!disposed) update({ settings: previous, notice: 'Assistant selection could not be saved.' });
    return false;
  }
  function finishRuntimeSave(input: { selection: RuntimeSelection; previous: AssistantSettingsStatus; result: Outcome<AssistantSettingsStatus> }): boolean {
    if (disposed) return false;
    const parsed = input.result.ok && assistantSettingsStatusSchema.safeParse(input.result.value);
    if (!parsed || !parsed.success) return runtimeSaveFailure(input);
    if ('chatBehavior' in input.selection) {
      // The run may have settled while the preference write was in flight.
      update({ settings: parsed.data });
      return true;
    }
    update({ settings: parsed.data, turnOutcome: undefined, notice: parsed.data.ready ? 'Assistant selection saved.' : 'Selected runtime is unavailable. Review its reason in the picker.' });
    return true;
  }
  async function saveRuntimeSettings(input: { save: NonNullable<StudioApiPort['setSettings']>; selection: RuntimeSelection; after: Promise<boolean> | null; selectionRevision: number; ifUnset?: boolean }): Promise<boolean> {
    if (input.after && !await input.after && !input.selection.provider) return false;
    const previous = state.settings;
    if (disposed || !previous) return false;
    const { selection } = input;
    const needsDiscovery = selection.model === 'unavailable' && selection.provider !== undefined;
    const settings = needsDiscovery
      ? await resolveDiscoveredRuntime({ selection, selectionRevision: input.selectionRevision }) : runtimeSelectionSettings({ status: previous, selection });
    if (needsDiscovery && input.selectionRevision !== providerSelectionRevision) return false;
    if (!settings) return runtimeSaveFailure({ previous });
    return persistRuntimeSelection({ ...input, previous, settings });
  }
  async function persistRuntimeSelection(input: { selection: RuntimeSelection; save: NonNullable<StudioApiPort['setSettings']>; previous: AssistantSettingsStatus; settings: AssistantSettings; ifUnset?: boolean }): Promise<boolean> {
    if (disposed) return false;
    const { previous, settings } = input;
    settingsRevision++;
    const chatBehavior = settings.chatBehavior
      ? { ...previous.settings.chatBehavior, ...settings.chatBehavior } : previous.settings.chatBehavior;
    update({ settingsPending: true, settings: input.ifUnset ? previous : { ...previous, settings: { ...settings, chatBehavior } } });
    try {
      // Only send the preferences being edited. Other tabs may have changed the saved values.
      const patch = { ...settings };
      if ('chatBehavior' in input.selection) {
        delete patch.fullCliAccess;
        delete patch.cliCapabilities;
        delete patch.nativeBrowserExtensions;
        delete patch.cliProviderKeys;
      } else delete patch.chatBehavior;
      const result = await input.save({ settings: patch, ifUnset: input.ifUnset,
        ...('chatBehavior' in input.selection ? { behaviorOnly: true } : {}) });
      return finishRuntimeSave({ selection: input.selection, previous, result });
    } catch { return runtimeSaveFailure({ previous }); }
  }
  function sendBlocked(input: { signal?: AbortSignal }): boolean {
    return disposed || input.signal?.aborted === true || isActive({ status: state.status });
  }
  /** Acceptance ends at the receipt or the saved turn; the existing consumer owns the subscription. */
  async function start(input: { text: string; watchText?: string; displayId?: string; attachments?: ChatAttachmentRef[]; signal?: AbortSignal; replyLength?: ReplyLength }): Promise<ActiveRun | null> {
    if (disposed) return null;
    if (!isActive({ status: state.status })) supersedeNavigation();
    clearRefusal();
    if (mayHoldToken({ text: input.text })) {
      const secured = await secureMessage({ text: input.text });
      if (!secured.ok) return null;
      input = afterSecuring({ input, text: secured.value.text });
    }
    // A send right after a model change waits for the save, so it runs on the chosen model.
    if (!(await settingsSettled()) || sendBlocked(input)) return null;
    if (runtimePending() && !(await runtimeSettled(input))) return null;
    if (settingsSave && !await settingsSettled()) return null;
    return startMessage(input);
  }
  function startMessage(input: { text: string; watchText?: string; displayId?: string; attachments?: ChatAttachmentRef[]; signal?: AbortSignal; replyLength?: ReplyLength }): Promise<ActiveRun | null> | null {
    if (sendBlocked(input)) return null;
    const { text } = input;
    const message = prepareMessage({ text: redactChatText({ text }).text, id: required.runtime.ids.next({}) });
    if (!message.ok) { secureFailure({ message: message.error.message }); return null; }
    display?.release(); keepDeliveredSlots(); mcpDocuments.clear(); displayEvents = []; lastRun = null;
    historyController?.abort(); frontendRun = null;
    frontendCardIds.clear();
    const typed = typedText(input);
    const sent = { ...message.value, text: typed ?? message.value.text, attachments: input.attachments };
    const unconfirmedMessage = input.displayId ? { ...sent, id: input.displayId, text: redactChatText({ text: input.watchText ?? text }).text } : undefined;
    update({ messages: mergeMessage({ messages: state.messages, message: sent }), unconfirmedMessage,
      transcriptNotice: undefined, mcpSurfaces: [], tools: [], status: "starting", notice: "Requesting a run…", turnOutcome: undefined });
    return requestStart({ message: message.value, typed, attachments: input.attachments, replyLength: input.replyLength }, { watchText: input.watchText ?? text });
  }
  async function requestStart(input: { message: ChatMessage; typed?: string; attachments?: ChatAttachmentRef[]; replyLength?: ReplyLength }, options: { watchText: string }): Promise<ActiveRun | null> {
    const controller = required.runtime.abort(); pendingController = controller;
    const deadline = required.runtime.abort();
    const signal = controller.signal;
    const postSignal = AbortSignal.any([signal, deadline.signal]);
    const interrupted = Promise.withResolvers<undefined>();
    const interrupt = (): void => interrupted.resolve(undefined);
    postSignal.addEventListener('abort', interrupt, { once: true });
    pendingTimer = required.runtime.timers.schedule({ delayMs: 15000, callback: () => deadline.abort(timeoutReason()) });
    const conversationId = state.conversationId ?? undefined;
    const turn = { ...input, conversationId, excludedAgentPluginIds: excludedPlugins({ conversationId }), signal: postSignal };
    const { attachment, result } = await postWithFrontendRecovery({
      attachment: { sessionId: required.frontendSessionId?.(), bindToken: required.frontendBindToken?.() },
      reattach: required.reattachFrontend, signal: postSignal, interrupted: interrupted.promise,
      log({ outcome }) {
        try { required.observer?.observe({ operation: 'studio.frontend.send', outcome,
          correlationId: 'om-chat-send-' + input.message.id, traceId: input.message.id }); }
        catch { /* Diagnostics cannot affect delivery. */ }
      },
      post: current => Promise.race([interrupted.promise, required.api.start({ ...turn, ...required.watchTurn?.({ text: options.watchText }),
        frontendSessionId: current.sessionId, frontendBindToken: current.bindToken }).catch(error => dropped({ operation: 'studio.chat.send', error }))]),
    });
    postSignal.removeEventListener('abort', interrupt);
    if (signal.aborted) return null;
    required.runtime.timers.cancel({ handle: pendingTimer }); pendingTimer = null;
    const receipt = await reconcileStart({ messageId: input.message.id, conversationId, signal, result });
    const run = acceptStartReceipt({ result: receipt, controller, frontendSessionId: attachment.sessionId });
    if (run || (!signal.aborted && !receipt.ok && !receipt.acceptanceUnknown)) update({ unconfirmedMessage: undefined });
    return run;
  }
  /** Re-read history for the original send when the POST did not establish acceptance. */
  async function reconcileStart(input: { messageId: string; conversationId?: string; signal: AbortSignal; result?: StartResult }): Promise<StartResult> {
    const { result } = input;
    if (result && !result.acceptanceUnknown && (!result.ok || validReceipt(result.value))) return result;
    const deadline = required.runtime.abort();
    const signal = AbortSignal.any([input.signal, deadline.signal]);
    const timer = required.runtime.timers.schedule({ delayMs: 45000, callback: () => deadline.abort(timeoutReason()) });
    update({ notice: startingNotice, secureNotice: startingNotice });
    try {
      while (!signal.aborted) {
        const recovered = await findAcceptedStart({ ...input, signal }).catch(error => dropped({ operation: 'studio.chat.find_accepted', error }));
        if (recovered && !signal.aborted) return { ok: true, value: recovered };
        await required.runtime.timers.wait({ delayMs: 3000, signal });
      }
    } finally {
      required.runtime.timers.cancel({ handle: timer });
      if (!input.signal.aborted) update({ secureNotice: undefined });
    }
    return unconfirmedStart({ result });
  }
  async function findAcceptedStart(input: { messageId: string; conversationId?: string; signal: AbortSignal }): Promise<StudioRun | undefined> {
    const match = { prefix: 'om-chat-send-' + input.messageId + ':', signal: input.signal };
    if (input.conversationId) return acceptedInHistory({ ...match, conversationId: input.conversationId });
    let cursor: string | undefined;
    for (let page = 0; page < 5 && !input.signal.aborted; page++) {
      const list = await required.api.conversations?.({ signal: input.signal, cursor });
      const rows = list?.ok && conversationListSchema.safeParse(list.value);
      if (!rows || !rows.success) return;
      const receipt = await findAcceptedInChats({ ...match, chats: rows.data.items });
      if (receipt || !rows.data.cursor) return receipt;
      cursor = rows.data.cursor;
    }
  }
  async function findAcceptedInChats(input: { prefix: string; signal: AbortSignal; chats: ConversationSummary[] }): Promise<StudioRun | undefined> {
    for (let offset = 0; offset < input.chats.length && !input.signal.aborted; offset += 5) {
      const batch = input.chats.slice(offset, offset + 5);
      const receipts = await Promise.all(batch.map(({ conversationId }) =>
        acceptedInHistory({ ...input, conversationId }).catch(error => dropped({ operation: 'studio.chat.find_accepted', error }))));
      const receipt = receipts.find(value => value !== undefined);
      if (receipt) return receipt;
    }
  }
  async function acceptedInHistory(input: { conversationId: string; prefix: string; signal: AbortSignal }): Promise<StudioRun | undefined> {
    let cursor: string | undefined;
    for (let page = 0; page < 10 && !input.signal.aborted; page++) {
      const saved = await readConversation({ conversationId: input.conversationId, signal: input.signal, cursor });
      if (!saved) return;
      const user = saved.messages.find(message => message.role === 'user' && message.id.startsWith(input.prefix));
      const runId = idSchema.safeParse(user?.id.slice(input.prefix.length));
      if (runId.success) return { runId: runId.data, status: 'pending', conversationId: input.conversationId,
        expiresAt: frontendRun?.expiresAt ?? required.runtime.clock.now({}) + reattachObservationMs };
      if (!saved.cursor) return;
      cursor = saved.cursor;
    }
  }
  async function readConversation(input: { conversationId: string; signal: AbortSignal; cursor?: string }): Promise<Conversation | undefined> {
    const result = await required.api.conversation?.(input);
    const parsed = result?.ok && conversationSchema.safeParse(result.value);
    if (!parsed || !parsed.success || parsed.data.conversation.conversationId !== input.conversationId) return;
    if (isSafeUiValue({ value: parsed.data, maxCharacters: 262144 })) return parsed.data;
  }
  // The store pages oldest first. Keep the same rolling window as live turns and
  // publish it only once the last page arrives. Charts travel on the first page.
  async function readTranscript(input: { conversationId: string; signal: AbortSignal }) {
    const first = await readConversation(input);
    if (!first?.cursor) return first;
    const seen = new Set<string>();
    let cursor: string | null = first.cursor;
    let messages = first.messages;
    while (cursor) {
      if (input.signal.aborted || seen.has(cursor)) return;
      seen.add(cursor);
      const page = await readConversation({ ...input, cursor });
      if (!page) return;
      messages = [...messages, ...page.messages].slice(-transcriptLimit);
      cursor = page.cursor;
    }
    return { ...first, messages, cursor };
  }
  async function selectConversation(input: { conversationId: string }, options?: { canCommit(): boolean }): Promise<void> {
    if (disposed || isActive({ status: state.status })) return;
    const blocked = 'The assistant could not switch chats. Your current chat is still open.';
    if (options?.canCommit() === false) { update({ notice: blocked }); return; }
    historyController?.abort(); const controller = required.runtime.abort(); historyController = controller;
    const saved = await readTranscript({ ...input, signal: controller.signal }).catch(error => dropped({ operation: 'studio.chat.switch', error }));
    if (controller.signal.aborted || disposed) return;
    if (options?.canCommit() === false) { update({ notice: blocked }); return; }
    if (!saved) { update({ notice: historyLoadFailedNotice }); return; }
    const cached = state.activeConversation?.conversationId === input.conversationId ? state.activeConversation : state.conversations.find(row => row.conversationId === input.conversationId);
    update({ transcriptVersion: state.transcriptVersion + 1, unconfirmedMessage: undefined, conversationId: input.conversationId, activeConversation: newestConversation({ cached, incoming: saved.conversation }), mcpSurfaces: [], surfaces: saved.surfaces ?? [], omittedChartRunIds: saved.omittedChartRunIds, messages: saved.messages, cards: [], tools: [], status: 'idle', mode: null, turnOutcome: undefined,
      notice: 'Saved conversation.' });
  }
  /** Validate the acknowledged receipt before admitting observation or scheduling expiry. */
  function acceptStartReceipt(input: { result: Outcome<StudioRun>; controller: AbortController; frontendSessionId?: string }): ActiveRun | null {
      const { result, controller, frontendSessionId } = input;
      if (disposed || controller.signal.aborted) return null;
      pendingController = null; pendingTimer = null;
      if (!result.ok || !validReceipt(result.value)) { update({ status: "unavailable", notice: result.ok ? 'Run could not be started.' : result.error.message, turnOutcome: { kind: 'failed' } }); return null; }
      if (!matchingFrontendReceipt({ binding: frontendRun, receipt: result.value })) { update({ status: 'unavailable', notice: 'Frontend run binding disagrees with the server receipt.', turnOutcome: { kind: 'failed' } }); return null; }
      if (result.value.expiresAt <= required.runtime.clock.now({})) { update({ status: "expired", notice: "Server run receipt already expired.", turnOutcome: { kind: 'failed' } }); return null; }
      const timer = required.runtime.timers.schedule({ delayMs: result.value.expiresAt - required.runtime.clock.now({}), callback: () => expire({ runId: result.value.runId }) });
      active = { frontendSessionId, receipt: result.value, controller, timer, sequence: 0, count: 0, bytes: 0, cardIds: new Set(frontendCardIds), seen: new Map(),
        navigation: frontendSessionId ? { handled: new Set() } : undefined };
      lastRun = active;
      const conversationId = result.value.conversationId ?? state.conversationId;
      owners.set(result.value.runId, conversationId);
      update({ status: "running", conversationId, activeConversation: conversationId === state.conversationId ? state.activeConversation : null,
        mode: result.value.mode ?? null, notice: result.value.mode === 'sandbox' ? "Sandbox response · no model or vendor calls." : "Receiving a response…" });
      noteProgress({ run: active });
      return active;
  }
  async function consumeSafely(input: { run: ActiveRun }): Promise<void> {
    try { await consume(input); }
    catch (error) {
      reportStreamFailure({ error, run: input.run });
      if (active !== input.run) return;
      holdRender = false; heldEvents = []; // displayEvents keeps them for the terminal checkpoint below.
      clearRun(); update({ status: 'unavailable', notice: 'Run stream interrupted. Saved work remains on the server.', cards: [], turnOutcome: { kind: 'failed' } }); finishDisplay();
    }
  }
  function reportStreamFailure(input: { error: unknown; run: ActiveRun }): void {
    const runId = input.run.receipt.runId;
    try { required.observer?.observe({ operation: 'studio.chat.stream_interrupted', outcome: safeFailureCode({ error: input.error }) + ' after event ' + input.run.sequence,
      correlationId: input.run.correlationId ?? runId, traceId: input.run.traceId ?? runId, runId }); }
    catch { /* Diagnostics cannot replace the interruption notice. */ }
  }
  /** Jini's foreign callbacks retain their ABI. Releasing handlers is separate from Stop. */
  function observe(input: { handlers: RunHandlers; signal?: AbortSignal }): void {
    display?.release();
    const release = (): void => { input.signal?.removeEventListener('abort', detach); if (display?.release === release) display = null; };
    const detach = (): void => { release(); clearRun(); };
    display = { handlers: input.handlers, release };
    input.signal?.addEventListener('abort', detach, { once: true });
    input.handlers.onCheckpoint?.({ id: lastRun!.receipt.runId + '-reply', role: 'assistant', content: '', runId: lastRun!.receipt.runId, runStatus: 'running', events: [...displayEvents] });
    if (input.signal?.aborted) detach();
    else finishDisplay();
  }
  async function removeConversation({ conversationId }: { conversationId: string }, options: {
    remove?: (input: { conversationId: string }) => Promise<Outcome<unknown>> | undefined; notice?: string;
  }): Promise<boolean> {
    if (disposed || isActive({ status: state.status })) return false;
    const result = await options.remove?.({ conversationId });
    if (disposed) return false;
    if (!result?.ok) {
      if (options.notice) update({ notice: 'Chat deletion failed. Try again.', secureNotice: 'Chat deletion failed. Try again.' });
      return false;
    }
    if (state.conversationId === conversationId) {
      historyController?.abort();
      update({ transcriptVersion: state.transcriptVersion + 1, unconfirmedMessage: undefined, conversationId: null, activeConversation: null,
        messages: [], cards: [], tools: [], mcpSurfaces: [], surfaces: [], omittedChartRunIds: undefined, status: 'idle', turnOutcome: undefined, notice: options.notice ?? '' });
    }
    await refresh();
    return true;
  }
  const transport: ChatTransport = {
    async startRun(input, handlers) {
      const run = await start(composerTurn(input));
      if (!run) {
        if (state.notice.startsWith(unconfirmedStartNotice)) update({ transcriptNotice: state.notice });
        throw new Error(isActive({ status: state.status }) ? 'A reply is still running.' : state.notice);
      }
      observe({ handlers, signal: input.signal });
      if (active === run) void consumeSafely({ run });
      return { runId: run.receipt.runId };
    },
    async reattachRun(runId, handlers, options) {
      const known = lastRun?.receipt.runId === runId;
      if (disposed || !idSchema.safeParse(runId).success) throw new Error('Invalid run.');
      if (owners.has(runId) && owners.get(runId) !== state.conversationId) throw new Error('Invalid run.');
      if (!known && isActive({ status: state.status })) throw new Error('A reply is still running.');
      owners.set(runId, state.conversationId);
      if (lastRun?.receipt.runId !== runId) {
        clearRun(); displayEvents = []; extensionIds.clear(); update({ turnOutcome: undefined });
        lastRun = { receipt: { runId, status: 'pending', expiresAt: required.runtime.clock.now({}) + reattachObservationMs }, controller: required.runtime.abort(), timer: null,
          sequence: 0, count: 0, bytes: 0, cardIds: new Set(), seen: new Map(), frontendSessionId: required.frontendSessionId?.() };
      }
      if (known && ['complete', 'cancelled'].includes(state.status)) { observe({ handlers, signal: options?.signal }); return; }
      if (lastRun.receipt.expiresAt <= required.runtime.clock.now({})) throw new Error('Run observation expired.');
      const alreadyObserving = active?.receipt.runId === runId;
      if (!alreadyObserving) {
        active = { ...lastRun, navigation: undefined, controller: required.runtime.abort(), timer: required.runtime.timers.schedule({ delayMs: lastRun.receipt.expiresAt - required.runtime.clock.now({}), callback: () => expire({ runId }) }) };
        lastRun = active; update({ status: 'running' });
        noteProgress({ run: active });
      }
      observe({ handlers, signal: options?.signal });
      if (!alreadyObserving && active) void consumeSafely({ run: active });
    },
    async fetchRunStatus(runId) {
      if ((active?.receipt.runId === runId || ['complete', 'cancelled'].includes(state.status)) && lastRun?.receipt.runId === runId) return displayStatus({ status: state.status });
      const result = await required.api.runStatus?.({ runId });
      if (!result?.ok) return null;
      return { running: 'running', completed: 'succeeded', cancelled: 'canceled', interrupted: 'failed' }[result.value.status] as ChatRunStatus;
    },
    async stopRun(runId) {
      const result = await requestStop({ runId });
      if (result && !result.ok && selectedRunId() !== runId) throw new Error(result.error.message);
    },
  };
  return {
    transport, secureMessage, refuseSend: input => { secureFailure({ message: input.message }); },
    currentRun() { if (disposed) return null; return active ? { runId: active.receipt.runId, expiresAt: active.receipt.expiresAt, frontendSessionId: active.frontendSessionId } : state.status === 'starting' ? frontendRun : null; },
    receiveFrontendBinding(input) {
      if (disposed || state.status !== 'starting' || input.frontendSessionId !== required.frontendSessionId?.() || !idSchema.safeParse(input.runId).success || !epochSchema.safeParse(input.expiresAt).success || input.expiresAt <= required.runtime.clock.now({})) return;
      frontendRun = input;
    },
    voidFrontendRun(input) {
      if (input.runId !== (active?.receipt.runId ?? frontendRun?.runId)) return;
      // Cancellation displays in Jini's transcript. Interruption displays in Studio's footer.
      if (input.status === 'cancelled') emit({ kind: 'status', code: 'run_terminal', label: runStoppedNotice });
      const ended = voidedRun(input);
      update({ ...clearLocalRun(), ...ended.patch, secureNotice: undefined });
      finishDisplay({ footerOnly: ended.footerOnly });
    },
    receiveSurface(input) {
      const mcp = mcpUiSurfaceFrameSchema.safeParse(input.input);
      if (mcp.success) {
        const run = active ? { runId: active.receipt.runId, frontendSessionId: active.frontendSessionId } : frontendRun;
        if (!run || !['starting', 'running'].includes(state.status) || run.runId !== mcp.data.runId || run.frontendSessionId !== mcp.data.frontendSessionId) return;
        update({ mcpSurfaces: [...(state.mcpSurfaces ?? []).filter(surface => surface.resource.resource.uri !== mcp.data.resource.resource.uri), mcp.data].slice(-20) });
        return;
      }
      const parsed = a2uiSurfacePayloadSchema.safeParse(input.input);
      const runId = active?.receipt.runId ?? (state.status === 'starting' ? frontendRun?.runId : undefined);
      const frontendSessionId = active?.frontendSessionId ?? frontendRun?.frontendSessionId;
      if (!parsed.success || !runId || parsed.data.runId !== runId || parsed.data.frontendSessionId !== frontendSessionId) return;
      update({ surfaces: updateChatSurface({ surfaces: state.surfaces, payload: parsed.data }) });
    },
    addSurfaceApproval(input) {
      const parsed = confirmationCardSchema.safeParse(input.card);
      if (!parsed.success || ['cancelled', 'cancelling', 'expired', 'unavailable'].includes(state.status) || !state.surfaces.some(surface => surface.runId === input.runId)) return;
      if (active?.receipt.runId === input.runId) active.cardIds.add(parsed.data.cardId);
      if (state.status === 'starting' && frontendRun?.runId === input.runId) frontendCardIds.add(parsed.data.cardId);
      update({ cards: [...state.cards.filter(card => card.cardId !== parsed.data.cardId), parsed.data].slice(-50) });
    },
    getSnapshot() { return state; },
    refresh, refreshHistory, refreshRuntime,
    bindConversationPane({ canSwitch }) {
      paneCanSwitch = canSwitch;
      return () => { if (paneCanSwitch === canSwitch) paneCanSwitch = undefined; };
    },
    async selectConversation(input) {
      if (!isActive({ status: state.status })) supersedeNavigation();
      await selectConversation(input);
    },
    async searchConversations(input) {
      const result = await required.api.conversations?.(input);
      const parsed = result?.ok && conversationListSchema.safeParse(result.value);
      if (!parsed || !parsed.success) throw new Error('Chat search unavailable. Try again.');
      return parsed.data.items;
    },
    async forkConversation(input) {
      if (disposed || forking || isActive({ status: state.status })) return;
      historyController?.abort(); const controller = required.runtime.abort(); historyController = controller;
      forking = true;
      try {
        const result = await required.api.forkConversation?.(input);
        if (disposed) return;
        if (!result?.ok) {
          if (!controller.signal.aborted) update({ notice: 'The assistant could not switch chats. Your current chat is still open.' });
          return;
        }
        await refresh();
        if (!controller.signal.aborted) await selectConversation({ conversationId: result.value.conversationId });
      } finally { forking = false; }
    },
    async renameConversation(input) {
      if (disposed || isActive({ status: state.status })) return;
      const result = await required.api.renameConversation?.(input);
      if (disposed) return;
      const renamed = result?.ok && conversationSummarySchema.safeParse(result.value);
      if (!renamed || !renamed.success || renamed.data.conversationId !== input.conversationId || !isSafeUiValue({ value: renamed.data, maxCharacters: 4096 })) {
        update({ notice: 'Chat rename failed. Try again.', secureNotice: 'Chat rename failed. Try again.' }); throw new Error('Chat rename failed. Try again.');
      }
      const summary = renamed.data;
      update({ activeConversation: state.conversationId === input.conversationId ? summary : state.activeConversation,
        conversations: state.conversations.map(row => row.conversationId === input.conversationId ? summary : row) });
      await refreshHistory();
    },
    deleteConversation: input => removeConversation(input, { remove: required.api.deleteConversation, notice: 'Chat deleted.' }),
    archiveConversation: input => removeConversation(input, {
      remove: request => required.api.moveConversation?.({ ...request, move: 'archive' }),
    }),
    async newConversation() {
      if (disposed || isActive({ status: state.status })) return;
      supersedeNavigation();
      historyController?.abort();
      update({ transcriptVersion: state.transcriptVersion + 1, unconfirmedMessage: undefined, conversationId: null, activeConversation: null, mcpSurfaces: [], surfaces: [], omittedChartRunIds: undefined, messages: [], cards: [], tools: [], status: 'idle', mode: null, turnOutcome: undefined, notice: 'New conversation.' });
    },
    /** Save the picker choices in order so a slow runtime write cannot swallow the next model. */
    async selectRuntime(input, { ifUnset } = {}) {
      if (disposed || !required.api.setSettings || !state.settings) return false;
      if (isActive({ status: state.status }) && !('chatBehavior' in input)) return false;
      if (ifUnset && (runtimeSelectionAttempted || state.settings.settings.mode !== 'sandbox')) return false;
      runtimeSelectionAttempted = true;
      if (input.provider !== undefined) providerSelectionRevision++;
      const pending = saveRuntimeSettings({ save: required.api.setSettings, selection: input, after: settingsSave, selectionRevision: providerSelectionRevision, ifUnset });
      settingsSave = pending;
      try { return await pending; }
      finally {
        if (settingsSave === pending) {
          settingsSave = null;
          if (state.settingsPending) update({ settingsPending: false });
        }
      }
    },
    subscribe(input) { listeners.add(input.listener); return () => { listeners.delete(input.listener); }; },
    hydrate(input) {
      const parsed = parseStudioSnapshot(input);
      if (!parsed.ok) { update({ notice: "Studio snapshot rejected.", status: "unavailable" }); return; }
      sample = parsed.value.mode === 'sample';
      update({ transcriptVersion: state.transcriptVersion + 1, unconfirmedMessage: undefined, messages: parsed.value.messages, cards: parsed.value.cards, turnOutcome: undefined, notice: parsed.value.mode === "sample" ? "Sample conversation · agent runtime is not connected." : "Ready" });
    },
    async send(input) { const run = await start(input); if (run) await consumeSafely({ run }); },
    async cancel() {
      const runId = selectedRunId();
      if (runId) { await requestStop({ runId }); return; }
      if (state.status === 'starting') update({ ...clearLocalRun(), status: 'cancelled', notice: 'Local request cancelled.', secureNotice: undefined });
    },
    dispose() { lifetime.abort(); display?.release(); historyController?.abort(); historyListController?.abort(); settingsController?.abort(); clearPending(); clearRun(); frontendRun = null; frontendCardIds.clear(); disposed = true; listeners.clear(); },
  };
}
/** A list read can lag a scoped rename receipt. Retain the receipt on equal timestamps. */
export function newestConversation(required: { cached?: ConversationSummary | null; incoming: ConversationSummary }): ConversationSummary {
  const { cached, incoming } = required;
  return cached && cached.title !== 'New chat' && cached.updatedAt >= incoming.updatedAt ? cached : incoming;
}
/** A bind frame can arrive while start awaits I/O; headless starts have no binding to compare. */
export function matchingFrontendReceipt(required: { binding: { runId: string } | null; receipt: StudioRun }): boolean {
  return required.binding === null || required.binding.runId === required.receipt.runId;
}
/** Only a byte-identical known event is a replay; new identities must be contiguous and scoped. */
export function eventCursor(required: { event: import('@open-marketing/contracts').RunEvent; run: ActiveRun; signature: string }): Outcome<'new' | 'duplicate'> {
 const { event, run, signature } = required;
 if (event.runId !== run.receipt.runId) return eventFailure({ message: 'Event scope or replay mismatch.' });
 const previous = run.seen.get(event.eventId);
 if (previous !== undefined) {
  if (previous !== signature) return eventFailure({ message: 'Event scope or replay mismatch.' });
  return { ok: true, value: 'duplicate' };
 }
 if (event.sequence !== run.sequence + 1) return eventFailure({ message: 'Event cursor gap rejected.' });
 if (tracingChanged({ event, run })) return eventFailure({ message: 'Event tracing identity changed.' });
 return { ok: true, value: 'new' };
}
export function tracingChanged(required: { event: import('@open-marketing/contracts').RunEvent; run: ActiveRun }): boolean {
 return (required.run.correlationId !== undefined && required.run.correlationId !== required.event.correlationId)
  || (required.run.traceId !== undefined && required.run.traceId !== required.event.traceId);
}
export function eventFailure(required: { message: string }): Outcome<never> { return { ok: false, error: { code: 'protocol_mismatch', message: required.message, retryable: false } }; }
/** Count retained unique events only. Duplicate deliveries consume neither count nor byte allowance. */
export function retainEvent(required: { event: import('@open-marketing/contracts').RunEvent; run: ActiveRun }): Outcome<'new' | 'duplicate'> {
 const signature = JSON.stringify(required.event);
 const cursor = eventCursor({ ...required, signature });
 if (!cursor.ok || cursor.value === 'duplicate') return cursor;
 const bytes = new TextEncoder().encode(signature).length;
 if (required.run.count + 1 > 8192 || required.run.bytes + bytes > 2097152) return eventFailure({ message: 'Event limit reached. Reconnect with the server to reconcile.' });
 required.run.count++; required.run.bytes += bytes;
 required.run.correlationId = required.event.correlationId; required.run.traceId = required.event.traceId;
 required.run.seen.set(required.event.eventId, signature); required.run.sequence = required.event.sequence;
 return cursor;
}
/** How a run the server ended over the frontend connection reads. A failure with a readable reason goes on
 * the reply; without one the footer alone says the run stopped. */
function voidedRun({ status, failure }: { status: 'cancelled' | 'interrupted'; failure?: ChatFailure }): { patch: Partial<ChatState>; footerOnly: boolean } {
  if (status === 'cancelled') return { patch: { status: 'cancelled', notice: runStoppedNotice, turnOutcome: undefined }, footerOnly: false };
  if (!failure) return { patch: { status: 'unavailable', notice: runStoppedNotice, turnOutcome: { kind: 'failed' } }, footerOnly: true };
  const payload = { code: 'unavailable' as const, ...failure };
  const notice = failureNotice({ payload });
  return { patch: { status: 'unavailable', notice, turnOutcome: failedOutcome({ payload }) },
    footerOnly: !notice.includes(failureDetailSeparator) || !readableFailure({ notice }) };
}
function failedOutcome({ payload }: { payload: unknown }): NonNullable<ChatState['turnOutcome']> {
  const service = serviceFailureSchema.safeParse(cliFailureSchema.safeParse(payload).data?.category).data;
  return { kind: 'failed', ...(service ? { service } : {}) };
}
export function finishEvent(required: { kind: string; payload: import('@open-marketing/contracts').RunEvent['payload']; update: (patch: Partial<ChatState>) => void }): boolean {
  if (required.kind === "ended") { required.update({ status: "complete", notice: "Response complete. No action result is implied by an approval." }); return false; }
  if (required.kind === "cancelled") { required.update({ status: "cancelled", notice: "Server reported cancellation.", mcpSurfaces: [] }); return false; }
  if (required.kind === "error") {
    const service = serviceFailureSchema.safeParse(cliFailureSchema.safeParse(required.payload).data?.category).data;
    required.update({ status: "unavailable", notice: failureNotice({ payload: required.payload }), ...(service ? { turnOutcome: { kind: 'failed' as const, service } } : {}) });
    return false;
  }
  return true;
}

/** Anything the owner could act on besides assistant prose: navigation, cards, surfaces or a saved reply. */
function turnShown(required: { run: ActiveRun; state: ChatState }): boolean {
  const { run, state } = required;
  return run.navigated === true || run.cardIds.size > 0
    || state.surfaces.some(surface => surface.runId === run.receipt.runId) || (state.mcpSurfaces?.length ?? 0) > 0
    || state.messages.some(message => message.role === 'assistant' && (message.text.trim().length > 0 || (message.attachments?.length ?? 0) > 0)
      && (message.id === run.receipt.runId + '-reply' || message.runId === run.receipt.runId));
}

/** Tool activity alone is not a reply: a completed turn needs rendered text, a surface or a card.
 * Plugin-usage bookkeeping rides every turn, so it never counts as assistant output. */
export function settledTurnOutcome(required: { status: ChatState['status']; events: readonly AgentEvent[]; shown?: boolean; current?: ChatState['turnOutcome'] }): ChatState['turnOutcome'] {
  if (required.status === 'unavailable') return required.current ?? { kind: 'failed' };
  if (required.status !== 'complete') return undefined;
  const answered = required.shown || required.events.some(event =>
    (event.kind === 'ext' && event.name !== 'agent_plugins') || (event.kind === 'text' && event.text.trim().length > 0));
  return answered ? undefined : { kind: 'empty' };
}

/** Jini's text boundary, keeping readable prefixed IDs that its entropy rule would strip. */
export const redactChatText: ChatTextRedactor = (required, optional) => redactKeepingSafeIds({ text: required.text, redact: redactUserText }, optional);

/** Outgoing message boundary excludes recognizable credentials before optimistic transcript insertion. */
export function prepareMessage(required: { text: string; id: string }): Outcome<ChatMessage> {
  const parsed = parseBoundary({ schema: chatMessageSchema, input: { id: required.id, role: "user", text: required.text.trim() } });
  if (!parsed.ok || !parsed.value.text) return { ok: false, error: { code: "invalid_input", message: "Enter a message of at most 65,536 characters.", retryable: false } };
  if (!isSafeUiValue({ value: parsed.value, maxCharacters: 65536 })) return { ok: false, error: { code: "invalid_input", message: "Message rejected: keep credentials out of chat.", retryable: false } };
  return parsed;
}

/** An unchanged message keeps what the person typed apart from the composer's hints. */
function afterSecuring<Input extends { text: string; watchText?: string }>(required: { input: Input; text: string }): Input {
  return required.text === required.input.text ? required.input : { ...required.input, text: required.text, watchText: required.text };
}

/** The person's own words, only when the sent text also carries composer hints. */
function typedText(required: { text: string; watchText?: string }): string | undefined {
  if (required.watchText === undefined || required.watchText === required.text) return undefined;
  return redactChatText({ text: required.watchText }).text.trim() || undefined;
}

/** Jini owns the browser preference. Forward only valid IDs for the selected conversation. */
function excludedPlugins({ conversationId }: { conversationId?: string }): string[] | undefined {
  if (!conversationId) return;
  const { excluded } = readAgentPluginChatState({ conversationId });
  const recent = [...new Set(excluded)].filter(id => idSchema.safeParse(id).success).slice(-excludedAgentPluginLimit);
  return recent.length ? recent : undefined;
}

/** Pure display translation; authority remains in the validated OM payload/session. */
export function displayPayload(required: { payload: StudioPayload; state: ChatState }): AgentEvent | null {
  const p = required.payload;
  switch (p.type) {
    case 'text_delta': return { kind: 'text', text: p.text };
    case 'message': return displayAssistantMessage({ message: p.message, messages: required.state.messages });
    case 'tool_requested': return displayToolRequest(p);
    case 'tool_result': return displayToolResult(p);
    case 'confirmation_resolved': return p.status === 'cancelled' ? { kind: 'tool_result', toolUseId: p.operationId, content: 'Cancelled', isError: true } : null;
    case 'agent_plugins': return pluginUsageEvent({ payload: p, expectedConversation: required.state.conversationId });
    default:
      void (p satisfies Extract<StudioPayload, { type: 'confirmation' | 'a2ui' | 'navigation' | 'status' }>);
      return null;
  }
}
function displayAssistantMessage({ message, messages }: { message: ChatMessage; messages: ChatState['messages'] }): AgentEvent | null {
  if (message.role !== 'assistant') return null;
  const previous = messages.find(entry => entry.id === message.id);
  return { kind: 'text', text: message.text.slice(previous?.text.length ?? 0) };
}

function displayToolRequest({ call, displayName }: Extract<StudioPayload, { type: 'tool_requested' }>): AgentEvent | null {
  if (call.name === postGuardName) return null;
  const id = call.name.replace(/^(?:om_|mcp_[a-f0-9]{8,}_)/u, '');
  const title = displayName || (id !== call.name ? resolveDisplayName({ id }) : undefined);
  return { kind: 'tool_use', id: call.operationId, name: title ?? call.name, input: call.input, ...(title ? { title } : {}) };
}

function displayToolResult({ result, operationId }: Extract<StudioPayload, { type: 'tool_result' }>): AgentEvent | null {
  if (result.status === 'completed') return { kind: 'tool_result', toolUseId: operationId, content: JSON.stringify(result.output), isError: false };
  if (result.status === 'failed' || result.status === 'unknown') return { kind: 'tool_result', toolUseId: operationId, content: result.error.message, isError: true };
  return null;
}

function displayBrowserHandoff({ payload, tools }: { payload: StudioPayload; tools: ChatState['tools'] }): AgentEvent | null {
  if (payload.type !== 'tool_result' || payload.result.status !== 'completed') return null;
  const tool = tools.find(entry => entry.operationId === payload.operationId);
  if (tool?.name !== 'om_browser_handoff') return null;
  const handoff = browserHandoffStateSchema.safeParse(payload.result.output).data;
  return handoff?.state === 'waiting_for_user' ? { kind: 'ext', name: 'om.browser-handoff', data: handoff } : null;
}

export function pluginUsageEvent(required: { payload: Extract<StudioPayload, { type: 'agent_plugins' }>; expectedConversation: string | null }): AgentEvent | null {
  if (!required.expectedConversation) return null;
  const { conversationId, state, plugins } = required.payload;
  if (conversationId !== required.expectedConversation) throw new Error('Plugin usage conversation mismatch');
  return { kind: 'ext', name: 'agent_plugins', data: { conversationId, state, plugins } };
}
export function displayStatus(required: { status: ChatState['status'] }): ChatRunStatus | null {
  switch (required.status) {
    case 'starting': return 'queued';
    case 'running': case 'cancelling': return 'running';
    case 'complete': return 'succeeded';
    case 'cancelled': return 'canceled';
    case 'expired': case 'unavailable': return 'failed';
    case 'idle': return null;
    default: { const exhaustive: never = required.status; return exhaustive; }
  }
}

/** Fixed categories only: error messages can quote reply text, so they never reach diagnostics. */
export function safeFailureCode(required: { error: unknown }): string {
 if (!(required.error instanceof Error)) return 'non_error';
 const reactError = /React error #(\d+)/.exec(required.error.message)?.[1];
 if (reactError) return 'react_error_' + reactError;
 return /^[A-Za-z]{1,40}$/.test(required.error.name) ? required.error.name : 'error';
}

const redactionMarker = /\[REDACTED(?::[a-z_]+)?\]/giu;
/** A detail that redaction removed entirely says less than the card's own plain sentence. */
export function readableFailure({ notice }: { notice: string }): boolean {
  const at = notice.indexOf(failureDetailSeparator);
  return at < 0 || /[\p{L}\p{N}]/u.test(notice.slice(at + failureDetailSeparator.length).replace(redactionMarker, ''));
}

/** Jini reads an `agent_error` status on a failed reply as its cause. */
export function failureReplyEvent({ notice }: { notice: string }): Extract<AgentEvent, { kind: 'status' }> {
  return { kind: 'status', code: 'agent_error', label: notice };
}

/** Keep the existing guidance and append the bounded diagnostic from the terminal event. */
export function failureNotice(required: { payload: unknown }): string {
 const failure = cliFailureSchema.safeParse(required.payload);
 const notices = {
  missing_executable: 'The selected CLI executable is unavailable. Rescan runtimes after installing it.',
  login_required: 'The selected CLI needs sign-in. Sign in with that CLI in your terminal.',
  unsupported_policy: 'The selected CLI cannot enforce this run’s required tool limits.',
  unsupported_model: 'The selected CLI model or reasoning effort is no longer supported. Select it again.',
  bridge_failed: 'The OM tool bridge could not be prepared. Inference was not started.',
  timeout: 'The CLI run reached its deadline and was stopped. Outcomes are unconfirmed.',
  cancelled: 'The CLI run was cancelled.',
  cli_failed: 'The selected CLI stopped before finishing. Check Activity before trying again. No other runtime was used.',
  AGENT_AUTH_REQUIRED: 'The selected AI needs sign-in or a valid API key.',
  RATE_LIMITED: 'The selected AI has reached its usage limit. Try again later or choose another AI.',
  UPSTREAM_UNAVAILABLE: 'The selected AI service is overloaded or unavailable. Try again in a moment.',
 };
 const sentence = failure.success ? notices[failure.data.category] : runInterruptedNotice;
 const detail = failure.success ? failure.data.detail : modelFailureSchema.safeParse(required.payload).data?.detail;
 return detail ? sentence + failureDetailSeparator + detail : sentence;
}
