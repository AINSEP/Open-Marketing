import { conversationListSchema, conversationSchema, conversationSummarySchema } from "@open-marketing/contracts";
import type { ConversationSummary, Conversation, Outcome } from "@open-marketing/contracts";
import { isSafeUiValue } from "../../../shared/api/index.js";
import { type ChatSession, type Dependencies, isActive, waitingForCard, type SessionStore } from './session-types.js';
import { transcriptLimit } from './run-rules.js';
import { createFork } from './conversation-fork.js';

const historyLoadFailedNotice = 'Conversation could not be safely loaded.';
/** A list read can lag a scoped rename receipt. Retain the receipt on equal timestamps. */
export function newestConversation(required: { cached?: ConversationSummary | null; incoming: ConversationSummary }): ConversationSummary {
  const { cached, incoming } = required;
  return cached && cached.title !== 'New chat' && cached.updatedAt >= incoming.updatedAt ? cached : incoming;
}

export function createSelection(required: Pick<Dependencies, 'api' | 'runtime'>, { store, ...actions }: {
  store: SessionStore;
  restore(input: { conversationId: string }): boolean;
  refresh: ChatSession['refresh'];
  supersedeNavigation(): void;
  dropped(input: { operation: string; error: unknown }): undefined;
}) {
  const { update } = store;
  const { refresh, supersedeNavigation, dropped } = actions;
  let historyController: AbortController | null = null;
  let historyListController: AbortController | null = null;
  async function refreshHistory(): Promise<void> {
    if (store.disposed) return;
    if (!required.api.conversations) { update({ historyStatus: 'ready' }); return; }
    historyListController?.abort(); const controller = required.runtime.abort(); historyListController = controller;
    const result = await required.api.conversations({ signal: controller.signal });
    if (store.disposed || controller.signal.aborted) return;
    const list = result.ok && conversationListSchema.safeParse(result.value);
    if (!list || !list.success) { update({ historyStatus: 'failed' }); return; }
    publishHistory({ items: list.data.items });
  }
  function publishHistory({ items }: { items: ConversationSummary[] }) {
    const cached = new Map(store.state.conversations.map(row => [row.conversationId, row]));
    if (store.state.activeConversation) cached.set(store.state.activeConversation.conversationId, store.state.activeConversation);
    const conversations = items.map(row => newestConversation({ cached: cached.get(row.conversationId), incoming: row }));
    const active = conversations.find(row => row.conversationId === store.state.conversationId);
    // A working list proves history is readable again, so a stale load failure must not linger.
    update({ historyStatus: 'ready', conversations, activeConversation: active ?? store.state.activeConversation, ...(store.state.notice === historyLoadFailedNotice ? { notice: '' } : {}) });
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
  function navigationBlocked() {
    return store.disposed || (isActive(store.state) && !waitingForCard(store));
  }
  function alreadyWaitingHere({ conversationId }: { conversationId: string }) {
    return waitingForCard(store) && conversationId === store.state.conversationId;
  }
  function canCommit(options?: { canCommit(): boolean }) { return options?.canCommit() !== false; }
  async function selectConversation(input: { conversationId: string }, options?: { canCommit(): boolean }): Promise<void> {
    if (navigationBlocked() || alreadyWaitingHere(input)) return;
    const blocked = 'The assistant could not switch chats. Your current chat is still open.';
    if (!canCommit(options)) { update({ notice: blocked }); return; }
    historyController?.abort(); const controller = required.runtime.abort(); historyController = controller;
    if (actions.restore(input)) return;
    const saved = await readTranscript({ ...input, signal: controller.signal }).catch(error => dropped({ operation: 'studio.chat.switch', error }));
    if (controller.signal.aborted || navigationBlocked()) return;
    if (!canCommit(options)) { update({ notice: blocked }); return; }
    if (!saved) { update({ notice: historyLoadFailedNotice }); return; }
    openTranscript(input, saved);
  }
  function openTranscript(input: { conversationId: string }, saved: Conversation) {
    const cached = store.state.activeConversation?.conversationId === input.conversationId ? store.state.activeConversation : store.state.conversations.find(row => row.conversationId === input.conversationId);
    update({ transcriptVersion: store.state.transcriptVersion + 1, unconfirmedMessage: undefined, conversationId: input.conversationId, activeConversation: newestConversation({ cached, incoming: saved.conversation }), mcpSurfaces: [], surfaces: saved.surfaces ?? [], omittedChartRunIds: saved.omittedChartRunIds, messages: saved.messages, cards: [], tools: [], status: 'idle', mode: null, turnOutcome: undefined,
      notice: 'Saved conversation.' });
  }
  async function removeConversation({ conversationId }: { conversationId: string }, options: {
    remove?: (input: { conversationId: string }) => Promise<Outcome<unknown>> | undefined; notice?: string;
  }): Promise<boolean> {
    if (store.disposed || isActive({ status: store.state.status })) return false;
    const result = await options.remove?.({ conversationId });
    if (store.disposed) return false;
    if (!result?.ok) {
      if (options.notice) update({ notice: 'Chat deletion failed. Try again.', secureNotice: 'Chat deletion failed. Try again.' });
      return false;
    }
    clearRemoved({ conversationId, notice: options.notice });
    await refresh();
    return true;
  }
  function clearRemoved({ conversationId, notice }: { conversationId: string; notice?: string }) {
      if (store.state.conversationId !== conversationId) return;
      historyController?.abort();
      update({ transcriptVersion: store.state.transcriptVersion + 1, unconfirmedMessage: undefined, conversationId: null, activeConversation: null,
        messages: [], cards: [], tools: [], mcpSurfaces: [], surfaces: [], omittedChartRunIds: undefined, status: 'idle', turnOutcome: undefined, notice: notice ?? '' });
    }
  function renamedSummary({ value, conversationId }: { value: unknown; conversationId: string }) {
    const renamed = conversationSummarySchema.safeParse(value);
    if (renamed.success && renamed.data.conversationId === conversationId && isSafeUiValue({ value: renamed.data, maxCharacters: 4096 })) return renamed.data;
  }
  const controls: Pick<ChatSession, 'selectConversation' | 'searchConversations' | 'forkConversation' | 'renameConversation'
    | 'deleteConversation' | 'archiveConversation' | 'newConversation'> = {
    async selectConversation(input) {
      if (!isActive({ status: store.state.status })) supersedeNavigation();
      await selectConversation(input);
    },
    async searchConversations(input) {
      const result = await required.api.conversations?.(input);
      const parsed = result?.ok && conversationListSchema.safeParse(result.value);
      if (!parsed || !parsed.success) throw new Error('Chat search unavailable. Try again.');
      return parsed.data.items;
    },
    forkConversation: createFork({
      create: required.api.forkConversation,
      available: () => !store.disposed && !isActive({ status: store.state.status }),
      begin() {
        historyController?.abort();
        historyController = required.runtime.abort();
        return historyController.signal;
      },
      disposed: () => store.disposed,
      failed: () => update({ notice: 'The assistant could not switch chats. Your current chat is still open.' }),
      refresh, select: selectConversation,
    }),
    async renameConversation(input) {
      if (store.disposed || isActive({ status: store.state.status })) return;
      const result = await required.api.renameConversation?.(input);
      if (store.disposed) return;
      const summary = result?.ok && renamedSummary({ value: result.value, conversationId: input.conversationId });
      if (!summary) {
        update({ notice: 'Chat rename failed. Try again.', secureNotice: 'Chat rename failed. Try again.' }); throw new Error('Chat rename failed. Try again.');
      }
      update({ activeConversation: store.state.conversationId === input.conversationId ? summary : store.state.activeConversation,
        conversations: store.state.conversations.map(row => row.conversationId === input.conversationId ? summary : row) });
      await refreshHistory();
    },
    deleteConversation: input => removeConversation(input, { remove: required.api.deleteConversation, notice: 'Chat deleted.' }),
    archiveConversation: input => removeConversation(input, {
      remove: request => required.api.moveConversation?.({ ...request, move: 'archive' }),
    }),
    async newConversation() {
      if (navigationBlocked()) return;
      supersedeNavigation();
      historyController?.abort();
      update({ transcriptVersion: store.state.transcriptVersion + 1, unconfirmedMessage: undefined, conversationId: null, activeConversation: null, mcpSurfaces: [], surfaces: [], omittedChartRunIds: undefined, messages: [], cards: [], tools: [], status: 'idle', mode: null, turnOutcome: undefined, notice: 'New conversation.' });
    },
  };
  return { controls, selectConversation, refreshHistory, readConversation,
    interrupt: () => historyController?.abort(),
    dispose() { historyController?.abort(); historyListController?.abort(); } };
}
