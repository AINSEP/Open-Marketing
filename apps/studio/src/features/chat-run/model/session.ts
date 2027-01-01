import { timeoutReason } from '../../../shared/api/index.js';
import { holdsOpaqueToken, mayHoldToken, tokenPasteSchema, mcpUiSurfaceFrameSchema } from "@open-marketing/contracts";
import type { ChatTransport, ChatRunStatus } from "@jini-ai/chat";
import { updateChatSurface } from './a2ui-slot.js';
import { a2uiSurfacePayloadSchema, confirmationCardSchema, conversationListSchema, idSchema, epochSchema } from "@open-marketing/contracts";
import type { ChatAttachmentRef, ConversationSummary, ChatMessage, Outcome } from "@open-marketing/contracts";
import type { StudioApiPort, StudioRun } from "../../../shared/api/index.js";
import { parseStudioSnapshot, isSafeUiValue } from "../../../shared/api/index.js";
import { postWithFrontendRecovery } from './frontend-start.js';
import { unconfirmedStartNotice } from './localized-transport.js';
import { type ChatState, type ChatSession, type ActiveRun, type Dependencies, isActive, waitingForCard, type SessionStore } from './session-types.js';
import { reattachObservationMs, noProgressMs, runStoppedNotice, type StartResult, unconfirmedStart, type ReplyLength, composerTurn, startingNotice, SECRET_REFUSAL, validReceipt, mergeMessage, matchingFrontendReceipt, voidedRun, redactChatText, prepareMessage, afterSecuring, typedText, excludedPlugins, displayStatus, safeFailureCode } from './run-rules.js';
import { createPreferences } from './runtime-preferences.js';
import { createSelection } from './conversation-selection.js';
import { createObservation } from './run-observation.js';
import type { AssistantRunRequest } from '@open-marketing/contracts';

type SendInput = { text: string; watchText?: string; displayId?: string; attachments?: ChatAttachmentRef[]; signal?: AbortSignal; replyLength?: ReplyLength; screenEngine?: ScreenEngineRun };
type ScreenEngineRun = AssistantRunRequest['screenEngine'];

/** Headless chat lifecycle; stopping observation never asserts remote no-charge/no-effect.
 * Ports return typed failures; the HTTP adapter must translate opaque exceptions.
 * @example createChatSession({ api, runtime, navigate })
 * @complexity O(messages + cards) per update, bounded to 200/50; 8,192 unique events/2 MiB per run.
 */
export function createChatSession(required: Dependencies): ChatSession {
  let state: ChatState = { transcriptVersion: 0, mcpSurfaces: [], surfaces: [], messages: [], cards: [], status: "idle", notice: "Agent runtime is not connected.", navigation: null, conversationId: null, activeConversation: null, conversations: [], historyStatus: 'loading', settings: null, settingsPending: false, mode: null, tools: [] };
  let active: ActiveRun | null = null;
  const lifetime = required.runtime.abort();
  const cancelling = new Map<string, AbortController>();
  const owners = new Map<string, string | null>();
  // Keep only live waits, until return, frontend invalidation, receipt expiry or disposal.
  const waiting = new Map<string, { run: ActiveRun; transcript: Partial<ChatState> }>();
  let lastRun: ActiveRun | null = null;
  let frontendRun: { runId: string; expiresAt: number; frontendSessionId: string } | null = null;
  const frontendCardIds = new Set<string>();
  let pendingController: AbortController | null = null;
  let pendingTimer: unknown = null;
  let progressTimer: unknown = null;
  let disposed = false;
  let sample = false;
  let paneCanSwitch: (() => boolean) | undefined;
  const listeners = new Set<() => void>();
  const update = (patch: Partial<ChatState>): void => {
    if (disposed) return;
    if (patch.transcriptVersion !== undefined && patch.conversationId !== undefined) {
      leaveTranscript();
    }
    state = { ...state, ...(Object.hasOwn(patch, 'secureNotice') ? { secureNoticeVars: undefined } : {}),
      ...(patch.status && patch.status !== 'running' ? { waitingForProgress: false } : {}),
      ...(patch.status && patch.status !== state.status ? { cancellationNotice: undefined } : {}), ...patch };
    observation.changed();
  };
  const notify = (): void => { for (const listener of listeners) listener(); };
  function clearCancellation({ runId }: { runId: string }): void {
    cancelling.get(runId)?.abort();
    cancelling.delete(runId);
  }
  function leaveTranscript() {
    parkCard();
    observation.reset();
    clearLocalRun();
    lastRun = null;
  }
  function parkCard() {
    const { conversationId, messages, cards, tools, surfaces, mcpSurfaces, omittedChartRunIds, mode, notice, activeConversation } = state;
    if (!conversationId || !lastRun || !waitingForCard({ state })) return;
    const run = lastRun;
    const timer = required.runtime.timers.schedule({ delayMs: run.receipt.expiresAt - required.runtime.clock.now({}),
      callback: () => waiting.delete(conversationId) });
    waiting.set(conversationId, { run: { ...run, timer }, transcript: {
      conversationId, messages, cards, tools, surfaces, mcpSurfaces, omittedChartRunIds, mode, notice, activeConversation,
    } });
  }
  function forgetWait({ conversationId }: { conversationId: string }) {
    const entry = waiting.get(conversationId);
    if (entry) required.runtime.timers.cancel({ handle: entry.run.timer });
    waiting.delete(conversationId);
    return entry;
  }
  function restore(input: { conversationId: string }): boolean {
    const entry = forgetWait(input);
    if (!entry || entry.run.receipt.expiresAt <= required.runtime.clock.now({}) || entry.run.frontendSessionId !== required.frontendSessionId?.()) return false;
    const run = reconnect({ run: entry.run });
    leaveTranscript();
    active = lastRun = run;
    state = { ...state, ...entry.transcript, transcriptVersion: state.transcriptVersion + 1, status: 'running',
      unconfirmedMessage: undefined, turnOutcome: undefined, cancellationNotice: undefined, waitingForProgress: false };
    noteProgress({ run });
    observation.changed();
    void consumeSafely({ run });
    return true;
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
  function waitingForInput({ run }: { run: ActiveRun }) {
    return !!run.pendingCards
      || state.cards.some(card => run.cardIds.has(card.cardId));
  }
  function cardDelivered({ runId }: { runId: string }) {
    const conversationId = owners.get(runId);
    const run = active?.receipt.runId === runId ? active : conversationId && waiting.get(conversationId)?.run;
    if (!run || run.receipt.runId !== runId) return;
    run.pendingCards = Math.max(0, (run.pendingCards ?? 0) - 1);
    if (active === run) noteProgress({ run });
  }
  function noteProgress({ run }: { run: ActiveRun }): void {
    clearProgressTimer();
    if (state.waitingForProgress) update({ waitingForProgress: false });
    if (waitingForInput({ run })) return;
    progressTimer = required.runtime.timers.schedule({ delayMs: noProgressMs, callback: () => {
      progressTimer = null;
      if (active === run && state.status === 'running' && !waitingForInput({ run })) {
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
    selection.interrupt();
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
    if (!current || !stopPending({ runId, result })) cancelling.delete(runId);
    if (current) applyStopReceipt({ runId, result });
    return result;
  }
  function stopPending({ runId, result }: { runId: string; result?: Awaited<ReturnType<StudioApiPort['cancel']>> }) {
    return result?.ok && result.value.runId === runId && result.value.status === 'requested';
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
        return unmatched(input);
      }
      if (parsed.data.status === 'ambiguous') return secureFailure({ message: "I couldn't tell which platform. Ask me for the connection card." });
      const platform = parsed.data.title.replace(/^Connect\s+/, '');
      const saved = 'My ' + platform + ' token was just saved through the secure path, so do not ask for it again. Verify it with a read and tell me what you find.';
      const text = parsed.data.text.trim() ? saved + ' I also wrote: ' + parsed.data.text.trim() : saved;
      update({ secureNotice: 'Saved your {platform} token securely. Checking it now.', secureNoticeVars: { platform } });
      return { ok: true, value: { text, saved: true } };
    } catch { return secureFailure({ message: 'Token save failed. Your draft is still here. Ask me for the connection card.' }); }
  }
  function unmatched(input: { text: string }): Outcome<{ text: string; saved: boolean }> {
    if (!isSafeUiValue({ value: input.text, maxCharacters: 65536 }) || holdsOpaqueToken({ text: input.text })) return secureFailure({ message: SECRET_REFUSAL });
    return { ok: true, value: { text: input.text, saved: false } };
  }
  function secureFailure(input: { message: string }): Outcome<never> {
    update({ notice: input.message, secureNotice: input.message, secureRefused: true });
    return { ok: false, error: { code: 'unavailable', message: input.message, retryable: false } };
  }
  function clearRefusal(): void {
    if (state.secureRefused) update({ secureNotice: undefined, secureRefused: false });
  }
  function sendBlocked(input: { signal?: AbortSignal }): boolean {
    return disposed || input.signal?.aborted === true || isActive({ status: state.status });
  }
  /** Acceptance ends at the receipt or the saved turn; the existing consumer owns the subscription. */
  async function start(input: SendInput): Promise<ActiveRun | null> {
    const version = state.transcriptVersion;
    if (disposed) return null;
    if (!isActive({ status: state.status })) supersedeNavigation();
    clearRefusal();
    if (mayHoldToken({ text: input.text })) {
      const secured = await secureMessage({ text: input.text });
      if (!secured.ok) return null;
      input = afterSecuring({ input, text: secured.value.text });
    }
    return startWhenReady({ input, version });
  }
  async function startWhenReady({ input, version }: { input: SendInput; version: number }): Promise<ActiveRun | null> {
    // A send right after a model change waits for the save, so it runs on the chosen model.
    if (!(await settingsSettled()) || sendBlocked(input)) return null;
    if (runtimePending() && !(await runtimeSettled(input))) return null;
    if (preferences.saving() && !await settingsSettled()) return null;
    if (version !== state.transcriptVersion) return null;
    return startMessage(input);
  }
  function startMessage(input: SendInput): Promise<ActiveRun | null> | null {
    if (sendBlocked(input)) return null;
    const { text } = input;
    const message = prepareMessage({ text: redactChatText({ text }).text, id: required.runtime.ids.next({}) });
    if (!message.ok) { secureFailure({ message: message.error.message }); return null; }
    observation.reset({ keepSlots: true }); lastRun = null;
    selection.interrupt(); frontendRun = null;
    frontendCardIds.clear();
    const typed = typedText(input);
    const sent = { ...message.value, text: typed ?? message.value.text, attachments: input.attachments };
    const unconfirmedMessage = input.displayId ? { ...sent, id: input.displayId, text: redactChatText({ text: input.watchText ?? text }).text } : undefined;
    update({ messages: mergeMessage({ messages: state.messages, message: sent }), unconfirmedMessage,
      transcriptNotice: undefined, mcpSurfaces: [], tools: [], status: "starting", notice: "Requesting a run…", turnOutcome: undefined });
    return requestStart({ message: message.value, typed, attachments: input.attachments, replyLength: input.replyLength, screenEngine: input.screenEngine }, { watchText: input.watchText ?? text });
  }
  async function requestStart(input: { message: ChatMessage; typed?: string; attachments?: ChatAttachmentRef[]; replyLength?: ReplyLength; screenEngine?: ScreenEngineRun }, options: { watchText: string }): Promise<ActiveRun | null> {
    const controller = required.runtime.abort(); pendingController = controller;
    const deadline = required.runtime.abort();
    const signal = controller.signal;
    const postSignal = AbortSignal.any([signal, deadline.signal]);
    const interrupted = Promise.withResolvers<undefined>();
    const interrupt = (): void => interrupted.resolve(undefined);
    postSignal.addEventListener('abort', interrupt, { once: true });
    pendingTimer = required.runtime.timers.schedule({ delayMs: 15000, callback: () => deadline.abort(timeoutReason()) });
    const conversationId = state.conversationId ?? undefined;
    const turn = { ...input, conversationId, excludedAgentPluginIds: excludedPlugins({ conversationId, storage: required.runtime.draftStorage }), signal: postSignal };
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
    const run = acceptStartReceipt({ result: scopedReceipt({ result: receipt, conversationId }), controller, frontendSessionId: attachment.sessionId });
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
      const rows = await listChats({ signal: input.signal, cursor });
      if (!rows || !rows.success) return;
      const receipt = await findAcceptedInChats({ ...match, chats: rows.data.items });
      if (receipt || !rows.data.cursor) return receipt;
      cursor = rows.data.cursor;
    }
  }
  async function listChats({ signal, cursor }: { signal: AbortSignal; cursor?: string }) {
    const list = await required.api.conversations?.({ signal, cursor });
    return list?.ok && conversationListSchema.safeParse(list.value);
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
  function scopedReceipt({ result, conversationId }: { result: StartResult; conversationId?: string }): StartResult {
    if (!result.ok || !conversationId || !result.value.conversationId || result.value.conversationId === conversationId) return result;
    return { ok: false, error: { code: 'protocol_mismatch', message: 'Run could not be started.', retryable: false } };
  }
  /** Validate the acknowledged receipt before admitting observation or scheduling expiry. */
  function acceptStartReceipt(input: { result: Outcome<StudioRun>; controller: AbortController; frontendSessionId?: string }): ActiveRun | null {
      const { result, controller, frontendSessionId } = input;
      if (disposed || controller.signal.aborted) return null;
      pendingController = null; pendingTimer = null;
      if (!result.ok || !validReceipt(result.value)) { update({ status: "unavailable", notice: result.ok ? 'Run could not be started.' : result.error.message, turnOutcome: { kind: 'failed' } }); return null; }
      if (!matchingFrontendReceipt({ binding: frontendRun, receipt: result.value })) { update({ status: 'unavailable', notice: 'Frontend run binding disagrees with the server receipt.', turnOutcome: { kind: 'failed' } }); return null; }
      if (result.value.expiresAt <= required.runtime.clock.now({})) { update({ status: "expired", notice: "Server run receipt already expired.", turnOutcome: { kind: 'failed' } }); return null; }
      return beginRun({ receipt: result.value, controller, frontendSessionId });
  }
  function beginRun({ receipt, controller, frontendSessionId }: { receipt: StudioRun; controller: AbortController; frontendSessionId?: string }) {
      const timer = required.runtime.timers.schedule({ delayMs: receipt.expiresAt - required.runtime.clock.now({}), callback: () => expire({ runId: receipt.runId }) });
      active = { pendingCards: state.mcpSurfaces?.length, frontendSessionId, receipt: receipt, controller, timer, sequence: 0, count: 0, bytes: 0, cardIds: new Set(frontendCardIds), seen: new Map(),
        navigation: frontendSessionId ? { handled: new Set() } : undefined };
      lastRun = active;
      const conversationId = receipt.conversationId ?? state.conversationId;
      owners.set(receipt.runId, conversationId);
      update({ status: "running", conversationId, activeConversation: conversationId === state.conversationId ? state.activeConversation : null,
        mode: receipt.mode ?? null, notice: receipt.mode === 'sandbox' ? "Sandbox response · no model or vendor calls." : "Receiving a response…" });
      noteProgress({ run: active });
      return active;
  }
  const store: SessionStore = { get state() { return state; }, get disposed() { return disposed; }, update };
  const preferences = createPreferences(required, { store, lifetime, secureFailure });
  const { settingsSettled, runtimePending, runtimeSettled, refreshRuntime, selectRuntime } = preferences;
  const selection = createSelection(required, { store, restore, refresh, supersedeNavigation, dropped });
  const { selectConversation, refreshHistory, readConversation } = selection;
  const observation = createObservation(required, {
    get state() { return state; }, get disposed() { return disposed; }, update,
    get active() { return active; }, get lastRun() { return lastRun; }, get sample() { return sample; },
    owners, clearRun, noteProgress, notify, switchAfterRun, refresh,
    limit(patch) { state = { ...state, ...patch }; },
  });
  const { consumeSafely, emit, finishDisplay, observe } = observation;
  function validateReconnect({ runId, known }: { runId: string; known: boolean }) {
      if (disposed || !idSchema.safeParse(runId).success) throw new Error('Invalid run.');
      if (owners.has(runId) && owners.get(runId) !== state.conversationId) throw new Error('Invalid run.');
      if (!known && isActive({ status: state.status })) throw new Error('A reply is still running.');
      owners.set(runId, state.conversationId);
  }
  function reconnect({ run }: { run: ActiveRun }): ActiveRun {
    const { runId, expiresAt } = run.receipt;
    return { ...run, navigation: undefined, controller: required.runtime.abort(),
      timer: required.runtime.timers.schedule({ delayMs: expiresAt - required.runtime.clock.now({}), callback: () => expire({ runId }) }) };
  }
  function resume({ run, handlers, signal }: { run: ActiveRun; handlers: import('@jini-ai/chat').RunHandlers; signal?: AbortSignal }) {
      const { runId } = run.receipt;
      const alreadyObserving = active?.receipt.runId === runId;
      if (!alreadyObserving) {
        active = reconnect({ run });
        lastRun = active; update({ status: 'running' });
        noteProgress({ run: active });
      }
      observe({ handlers, signal });
      if (!alreadyObserving && active) void consumeSafely({ run: active });
  }
  function receiveMcp({ input }: { input: unknown }) {
    const mcp = mcpUiSurfaceFrameSchema.safeParse(input);
    if (!mcp.success) return false;
    const { runId, frontendSessionId, resource } = mcp.data;
    if (runId !== observedRunId() || frontendSessionId !== surfaceFrontend()) return true;
    // A result replaces the form at the same URI. Only a new exchange adds a wait.
    const previous = state.mcpSurfaces ?? [];
    const others = previous.filter(surface => surface.resource.resource.uri !== resource.resource.uri);
    if (active && others.length === previous.length) active.pendingCards = (active.pendingCards ?? 0) + 1;
    if (!previous.length) void refreshHistory().catch(error => dropped({ operation: 'studio.chat.history', error }));
    update({ mcpSurfaces: [...others, mcp.data].slice(-20), waitingForProgress: false });
    if (active) noteProgress({ run: active });
    return true;
  }
  function surfaceFrontend() { return active?.frontendSessionId ?? frontendRun?.frontendSessionId; }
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
      validateReconnect({ runId, known });
      if (lastRun?.receipt.runId !== runId) {
        clearRun(); observation.reset(); update({ turnOutcome: undefined });
        lastRun = { receipt: { runId, status: 'pending', expiresAt: required.runtime.clock.now({}) + reattachObservationMs }, controller: required.runtime.abort(), timer: null,
          sequence: 0, count: 0, bytes: 0, cardIds: new Set(), seen: new Map(), frontendSessionId: required.frontendSessionId?.() };
      }
      if (known && ['complete', 'cancelled'].includes(state.status)) { observe({ handlers, signal: options?.signal }); return; }
      if (lastRun.receipt.expiresAt <= required.runtime.clock.now({})) throw new Error('Run observation expired.');
      resume({ run: lastRun, handlers, signal: options?.signal });
    },
    async fetchRunStatus(runId) {
      if ((active?.receipt.runId === runId || ['complete', 'cancelled'].includes(state.status)) && lastRun?.receipt.runId === runId) return displayStatus({ status: state.status });
      const result = await required.api.runStatus?.({ runId });
      if (!result?.ok) return null;
      return { running: 'running', completed: 'succeeded', cancelled: 'canceled', interrupted: 'failed' }[result.value.status] as ChatRunStatus;
    },
    async stopRun(runId) {
      if (selectedRunId() !== runId) return;
      const result = await requestStop({ runId });
      if (result && !result.ok && selectedRunId() !== runId) throw new Error(result.error.message);
    },
  };
  return {
    transport, cardDelivered, secureMessage, refuseSend: input => { secureFailure({ message: input.message }); },
    currentRun() { if (disposed) return null; return active ? { runId: active.receipt.runId, expiresAt: active.receipt.expiresAt, frontendSessionId: active.frontendSessionId } : state.status === 'starting' ? frontendRun : null; },
    receiveFrontendBinding(input) {
      if (disposed || state.status !== 'starting' || input.frontendSessionId !== required.frontendSessionId?.() || !idSchema.safeParse(input.runId).success || !epochSchema.safeParse(input.expiresAt).success || input.expiresAt <= required.runtime.clock.now({})) return;
      frontendRun = input;
    },
    voidFrontendRun(input) {
      const conversationId = owners.get(input.runId);
      if (conversationId && waiting.get(conversationId)?.run.receipt.runId === input.runId) forgetWait({ conversationId });
      if (input.runId !== (active?.receipt.runId ?? frontendRun?.runId)) return;
      // Cancellation displays in Jini's transcript. Interruption displays in Studio's footer.
      if (input.status === 'cancelled') emit({ kind: 'status', code: 'run_terminal', label: runStoppedNotice });
      const ended = voidedRun(input);
      update({ ...clearLocalRun(), ...ended.patch, secureNotice: undefined });
      finishDisplay({ footerOnly: ended.footerOnly });
    },
    receiveSurface(input) {
      if (receiveMcp(input)) return;
      const parsed = a2uiSurfacePayloadSchema.safeParse(input.input);
      const runId = active?.receipt.runId ?? (state.status === 'starting' ? frontendRun?.runId : undefined);
      const frontendSessionId = surfaceFrontend();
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
    ...selection.controls, selectRuntime,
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
    dispose() { for (const conversationId of waiting.keys()) forgetWait({ conversationId }); lifetime.abort(); observation.release(); selection.dispose(); preferences.dispose(); clearPending(); clearRun(); frontendRun = null; frontendCardIds.clear(); disposed = true; listeners.clear(); },
  };
}
export { type ChatState, type ChatSession, isActive } from './session-types.js';
export { validReceipt, mergeMessage, matchingFrontendReceipt, eventCursor, tracingChanged, eventFailure, retainEvent, finishEvent, settledTurnOutcome, redactChatText, prepareMessage, displayPayload, pluginUsageEvent, displayStatus, safeFailureCode, readableFailure, failureReplyEvent, failureNotice } from './run-rules.js';
export { runtimeSelectionSettings } from './runtime-preferences.js';
export { newestConversation } from './conversation-selection.js';
