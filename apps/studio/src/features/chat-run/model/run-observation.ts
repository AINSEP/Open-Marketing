import { transcriptMessage } from './transcript.js';
import { projectAddonInstall } from './addon-install-events.js';
import type { AgentEvent, RunHandlers } from "@jini-ai/chat";
import { a2uiSlotName, surfaceSlotData, updateChatSurface } from './a2ui-slot.js';
import { assistantUsageSchema } from "@open-marketing/contracts";
import type { StudioPayload } from "../../../shared/api/index.js";
import { parseStudioEvent } from "../../../shared/api/index.js";
import { usageEvents, sampleReplyUsage } from './usage.js';
import { failureDetailSeparator } from './localized-transport.js';
import { retainConversationNavigation } from './conversation-navigation.js';
import { type ChatState, type ActiveRun, type Dependencies, type SessionStore } from './session-types.js';
import { runInterruptedNotice, mergeMessage, retainEvent, finishEvent, turnShown, settledTurnOutcome, displayPayload, displayBrowserHandoff, displayStatus, safeFailureCode, readableFailure, failureReplyEvent } from './run-rules.js';

export function createObservation(required: Dependencies, store: SessionStore & {
  readonly active: ActiveRun | null;
  readonly lastRun: ActiveRun | null;
  readonly sample: boolean;
  owners: ReadonlyMap<string, string | null>;
  clearRun(): void;
  noteProgress(input: { run: ActiveRun }): void;
  notify(): void;
  limit(patch: Partial<ChatState>): void;
  switchAfterRun(input: { run: ActiveRun }): Promise<void>;
  refresh(): Promise<void>;
}) {
  const { update, clearRun, noteProgress, notify, switchAfterRun, refresh, owners } = store;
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
      store.limit({ status: 'unavailable', notice: 'Display event limit reached. Reconnect to reconcile.', turnOutcome: { kind: 'failed' } }); clearRun(); finishDisplay(); return;
    }
    displayEvents.push(event);
    if (holdRender) heldEvents.push(event); else display?.handlers.onEvent(event);
  };
  // Frontend-session deliveries use the same slots as run events, once per identity.
  const extensionIds = new Set<string>();
  const mcpDocuments = new Map<string, unknown>();
  const extensions = (): void => {
    for (const surface of store.state.mcpSurfaces ?? []) {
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
  const extensionSlots = () => [...store.state.cards.map(card => ({ name: 'om.approval', data: { id: card.cardId } })),
    ...store.state.surfaces.map(surface => ({ name: a2uiSlotName, data: surfaceSlotData(surface) }))];
  // Cards and surfaces outlive a run, and an earlier reply already shows them. A new run marks
  // them delivered, so it shows only what it adds; re-sending them drew every chart twice.
  const keepDeliveredSlots = (): void => {
    extensionIds.clear();
    for (const slot of extensionSlots()) extensionIds.add(slot.name + ':' + slot.data.id);
  };
  // Without this the reply's failure card says no cause was reported, however much the run said.
  const sayFailureOnReply = ({ handlers }: { handlers: RunHandlers }): void => {
    if (!store.state.notice.includes(failureDetailSeparator) || !readableFailure({ notice: store.state.notice })) return;
    const said = failureReplyEvent({ notice: store.state.notice });
    update({ transcriptNotice: store.state.notice });
    if (displayEvents.some(event => event.kind === 'status' && event.label === said.label)) return;
    displayEvents.push(said);
    handlers.onEvent(said);
  };
  function checkpoint({ runId, runStatus }: { runId: string; runStatus: NonNullable<ChatState['messages'][number]['runStatus']> }) {
    return transcriptMessage({ message: { id: runId + '-reply', role: 'assistant', text: '', runId, runStatus }, events: displayEvents });
  }
  const finishDisplay = ({ footerOnly }: { footerOnly?: boolean } = {}): void => {
    releaseRender();
    const status = displayStatus({ status: store.state.status });
    if (!display || !store.lastRun || !status || status === 'running') return;
    const handlers = display.handlers; display.release();
    const explain = status === 'failed' && !footerOnly;
    if (explain) sayFailureOnReply({ handlers });
    handlers.onCheckpoint?.(checkpoint({ runId: store.lastRun.receipt.runId, runStatus: status }));
    if (explain) explainFailure(handlers);
    handlers.onDone([...displayEvents]);
  };
  function explainFailure(handlers: RunHandlers) {
    // A detailed failure is already on the reply, tool-only turns included. Jini's send error would repeat it without the detail.
    if (!store.state.notice.includes(failureDetailSeparator)) {
      update({ transcriptNotice: store.state.notice === runInterruptedNotice ? undefined : store.state.notice });
      handlers.onError(new Error(store.state.notice));
    }
  }
  const applySurface = (input: { payload: Extract<StudioPayload, { type: 'a2ui' }>; run: ActiveRun }): void => {
    const payload = input.payload;
    if (payload.runId !== input.run.receipt.runId || payload.frontendSessionId !== input.run.frontendSessionId)
      throw new Error('Surface run/frontend mismatch');
    update({ surfaces: updateChatSurface({ surfaces: store.state.surfaces, payload }) });
  };
  function appendText({ run, delta }: { run: ActiveRun; delta: string }) {
    const id = run.receipt.runId + '-reply';
    const prior = store.state.messages.find(message => message.id === id)?.text ?? '';
    const combined = prior + delta;
    const text = combined.length > 65_536 ? combined.slice(0, 65_536).replace(/[\uD800-\uDBFF]$/u, '') : combined;
    update({ messages: mergeMessage({ messages: store.state.messages, message: { id, role: 'assistant', text } }) });
  }
  async function navigate(run: ActiveRun, payload: Extract<StudioPayload, { type: 'navigation' }>) {
    releaseRender(); // Navigation waits on the browser; the transcript must not wait with it.
    run.navigated = true;
    update({ navigation: { status: "pending", actionId: payload.action.actionId } });
    const result = await required.navigate({ action: payload.action });
    if (store.active !== run) return;
    const acknowledged = await required.api.acknowledgeNavigation({ result });
    if (store.active !== run) return;
    update({ navigation: result, notice: acknowledged.ok ? store.state.notice : "Browser result could not be acknowledged to the server." });
  }
  const applyPayload = async (input: { payload: StudioPayload; run: ActiveRun }): Promise<void> => {
    const payload = input.payload;
    if (payload.type === 'status' || payload.type === 'agent_plugins') return; // Status copy is derived from lifecycle, not untrusted agent claims.
    return applyContent(input, payload);
  };
  function applyContent(input: { run: ActiveRun }, payload: Exclude<StudioPayload, { type: 'status' | 'agent_plugins' }>) {
    switch (payload.type) {
      case 'a2ui': applySurface({ payload, run: input.run }); return;
      case "message": update({ messages: mergeMessage({ messages: store.state.messages, message: payload.message }) }); return;
      case "confirmation": input.run.cardIds.add(payload.card.cardId); update({ cards: [...store.state.cards.filter(card => card.cardId !== payload.card.cardId), payload.card].slice(-50) }); return;
      case "text_delta": return appendText({ run: input.run, delta: payload.text });
      case "tool_requested": update({ tools: [...store.state.tools.filter(tool => tool.operationId !== payload.call.operationId), { operationId: payload.call.operationId, name: payload.call.name, status: 'running' as const }].slice(-100) }); return;
      case "tool_result": {
        retainConversationNavigation({ payload, tools: store.state.tools, navigation: input.run.navigation });
        update({ tools: store.state.tools.map(tool => tool.operationId === payload.operationId ? { ...tool, status: payload.result.status } : tool) }); return;
      }
      case "confirmation_resolved": update({ cards: store.state.cards.filter(card => card.cardId !== payload.cardId),
        tools: store.state.tools.map(tool => tool.operationId === payload.operationId
          ? { ...tool, status: payload.status === 'interrupted' ? 'cancelled' : payload.status } : tool) }); return;
      case "navigation": return navigate(input.run, payload);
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
    const rendered = displayPayload({ payload, state: store.state });
    if (rendered) emit(rendered);
    const handoff = displayBrowserHandoff({ payload, tools: store.state.tools });
    if (handoff) emit(handoff);
    const install = projectAddonInstall({ payload, tools: store.state.tools });
    if (install) emit(install);
    if (store.active !== input.run) return false;
    await applyPayload({ payload, run: input.run });
    if (store.active !== input.run) return false;
    noteProgress({ run: input.run });
    return finishEvent({ kind: event.kind, payload: event.payload, update });
  };
  const consume = async (input: { run: ActiveRun }): Promise<void> => {
    const run = input.run;
    for await (const event of required.api.events({ runId: run.receipt.runId, after: run.sequence, signal: run.controller.signal })) {
      if (store.active !== run || owners.get(run.receipt.runId) !== store.state.conversationId) break;
      if (!event.ok) { update({ status: "unavailable", notice: "Run stream unavailable. External outcomes are unconfirmed." }); break; }
      holdRender ||= event.more === true;
      if (!await accept({ value: event.value, run })) break;
      if (!event.more) releaseRender();
    }
    if (store.active !== run) return;
    releaseRender();
    await settleObservation({ run });
  };
  /** Optional server usage (or explicit sample fixtures); never establishes spend authority. */
  function usageFor(run: ActiveRun) {
    return store.sample ? { ok: true as const, value: { runId: run.receipt.runId, usage: sampleReplyUsage } }
      : required.api.runStatus?.({ runId: run.receipt.runId, after: Math.max(0, run.sequence - 1), signal: run.controller.signal });
  }
  async function readUsage(input: { run: ActiveRun }): Promise<void> {
    if (!['complete', 'cancelled'].includes(store.state.status)) return;
    const run = input.run;
    const result = await usageFor(run);
    if (store.active !== run || (result?.ok && result.value.runId !== run.receipt.runId)) return;
    const usage = assistantUsageSchema.safeParse(result?.ok ? result.value.usage : undefined);
    if (!usage.success) return;
    for (const event of usageEvents({ usage: usage.data, sample: store.sample })) emit(event);
    update({ messages: store.state.messages.map(message => message.id === run.receipt.runId + '-reply' ? { ...message, usage: usage.data } : message) });
  }
  async function settleObservation(input: { run: ActiveRun }): Promise<void> {
    const run = input.run;
    if (store.active !== run) return;
    if (store.state.status === 'running') update({ status: 'unavailable', notice: 'Stream ended without a completion event. Outcomes are unconfirmed.' });
    const outcome = settledTurnOutcome({ status: store.state.status, events: displayEvents, shown: turnShown({ run, state: store.state }), current: store.state.turnOutcome });
    if (outcome) update({ turnOutcome: outcome });
    if (store.state.status !== 'complete') update({ cards: store.state.cards.filter(card => !run.cardIds.has(card.cardId)) });
    if (!store.state.secureRefused) update({ secureNotice: undefined });
    await readUsage({ run });
    if (store.active !== run) return;
    finishDisplay(); clearRun(); await switchAfterRun({ run }); await refresh();
  }
  async function consumeSafely(input: { run: ActiveRun }): Promise<void> {
    try { await consume(input); }
    catch (error) {
      reportStreamFailure({ error, run: input.run });
      if (store.active !== input.run) return;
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
    input.handlers.onCheckpoint?.(checkpoint({ runId: store.lastRun!.receipt.runId, runStatus: 'running' }));
    if (input.signal?.aborted) detach();
    else finishDisplay();
  }
  return { consumeSafely, emit, finishDisplay, observe,
    changed() {
      extensions();
      if (holdRender) heldNotify = true; else notify();
    },
    release() { display?.release(); },
    reset({ keepSlots = false }: { keepSlots?: boolean } = {}) {
      display?.release();
      displayEvents = []; heldEvents = []; holdRender = false; heldNotify = false;
      extensionIds.clear(); mcpDocuments.clear();
      if (keepSlots) keepDeliveredSlots();
    },
  };
}
