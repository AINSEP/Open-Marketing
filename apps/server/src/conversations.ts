import { z } from 'zod';
/** Owner-scoped Jini history; OM settings contain identifiers, never provider credentials. */
import { deriveConversationTitle } from '@jini-ai/chat';
import type { ChatStore, ChatStoreFactory, ChatConversation } from '@jini-ai/chat/store';
import { assistantContextSchema, assistantSettingsSchema, conversationListSchema, conversationSchema, modelProviderSchema, parseBoundary } from '@open-marketing/contracts';
import type { AssistantUsage, AssistantContext, AssistantSettings, AssistantSettingsStatus, CallContext, Conversation, ConversationList, ConversationSummary, IdPort, IntegrationSummary, ModelProtocol, ModelProvider, ObserverPort, Outcome, PageQuery } from '@open-marketing/contracts';
import type { CampaignSqlPort } from '@open-marketing/campaigns';
import type { Integrations } from './integrations.js';
import { readModelProviders, selectedModel } from './model-providers.js';
import { readCliRuntimes, selectedCli, type CliInventoryReader, type CliCatalog } from './cli-runtimes.js';
import { readUsage } from './model-usage.js';
import { sql } from 'kysely';
import { localFailure } from './composition/local-auth.js';

/** History/settings are owner HTTP capabilities, not recursive agent tools. */
export interface Conversations {
 usage(required: { context: CallContext; runId: string }): Promise<Outcome<AssistantUsage>>;
 store(required: { context: CallContext }): ChatStore;
 rename(required: { context: CallContext; conversationId: string; title: string }): Promise<Outcome<ConversationSummary>>;
 delete(required: { context: CallContext; conversationId: string }): Promise<Outcome<{ deleted: true }>>;
 create(required: { context: CallContext }): Promise<Outcome<ConversationSummary>>;
 list(required: { context: CallContext; query: PageQuery & { query?: string } }): Promise<Outcome<ConversationList>>;
 read(required: { context: CallContext; conversationId: string; query: PageQuery }): Promise<Outcome<Conversation>>;
 cliLaunches?(required: { context: CallContext }): Promise<Outcome<import('@open-marketing/contracts').CliLaunchAudit[]>>;
 settings(required: { context: CallContext; refresh?: boolean }): Promise<Outcome<AssistantSettingsStatus>>;
 setSettings(required: { context: CallContext; settings: AssistantSettings }): Promise<Outcome<AssistantSettingsStatus>>;
 modelContext(required: { context: CallContext; conversationId: string; settings: AssistantSettings }): Promise<Outcome<AssistantContext>>;
}
interface Dependencies { cliInventory?: CliInventoryReader; stores: ChatStoreFactory; db: CampaignSqlPort; kernel: Parameters<typeof readUsage>[0]['kernel']; ids: IdPort; observer: ObserverPort; integrations: Pick<Integrations, 'list'>; addons?: Parameters<typeof readModelProviders>[0]['addons'] }
const defaults: AssistantSettings = { mode: 'sandbox', model: 'sandbox', connectionId: null };
function modelChoices(required: { declaration?: ModelProvider }) {
 return (required.declaration?.models ?? []).map(model => ({ id: model.id, label: model.label.slice(0, 80), reasoning: model.efforts.map(({ id, label }) => ({ id, label: label.slice(0, 80) })) }));
}
function summary(required: { conversation: ChatConversation }): ConversationSummary {
 const c = required.conversation;
 return { conversationId: c.id, title: c.title ?? 'New chat', createdAt: c.createdAt, updatedAt: c.updatedAt, ...(typeof c.messageCount === 'number' ? { messageCount: c.messageCount } : {}) };
}
/** A chat takes its name from its first message unless it already has one, and a manual name always wins.
 * @returns The conversation as stored after any rename. @complexity O(prompt length), one write. */
export async function nameConversation(required: { store: Pick<ChatStore, 'rename'>; conversation: ChatConversation; prompt: string }): Promise<ChatConversation> {
 const { store, conversation, prompt } = required;
 if (conversation.titleSource !== 'fallback' && conversation.title) return conversation;
 const title = deriveConversationTitle({ prompt });
 if (!title) return conversation;
 return await store.rename({ id: conversation.id, title }, { source: 'generated' }) ?? conversation;
}
/** Chats saved before naming existed take their name from their first stored user message. */
async function namedFromHistory(required: { store: ChatStore; conversation: ChatConversation }): Promise<ChatConversation> {
 const { store, conversation } = required;
 if (conversation.titleSource !== 'fallback' && conversation.title) return conversation;
 const page = await store.pageMessages({ conversationId: conversation.id }, { limit: 8 });
 const first = page.items.find(message => message.role === 'user');
 return first ? nameConversation({ store, conversation, prompt: first.content }) : conversation;
}
/** Translate opaque storage errors and report only scoped tracing and fixed operation names. */
export async function conversationBoundary<T>(required: { context: CallContext; observer: ObserverPort; operation: string; work(): Promise<Outcome<T>> }): Promise<Outcome<T>> {
 let result: Outcome<T>;
 try { result = await required.work(); }
 catch { result = localFailure({ message: 'Assistant storage unavailable' }); }
 try { required.observer.observe({ operation: required.operation, outcome: result.ok ? 'ok' : result.error.code,
  correlationId: required.context.correlationId, traceId: required.context.traceId, runId: required.context.runId }); }
 catch { /* Diagnostics cannot alter persisted state. */ }
 return result;
}
/** Inert binding. Every store fixes workspace/owner once; Jini owns pagination and message identity.
 * @example const conversations = createConversations({ stores, db, kernel, ids, observer, integrations });
 * @complexity Bounded pages (<=100), model context <=40 messages/128 KiB; no key reads.
 */
export function createConversations(required: Dependencies): Conversations {
 const store = (input: { context: CallContext }): ChatStore => required.stores({ scope: { scopeId: input.context.scope.workspaceId, ownerKind: 'user', ownerId: input.context.scope.ownerId } });
 const boundary = <T>(input: { context: CallContext; operation: string; work(): Promise<Outcome<T>> }) => conversationBoundary({ ...input, observer: required.observer });
 async function settings(input: { context: CallContext; refresh?: boolean }): Promise<Outcome<AssistantSettingsStatus>> {
  return boundary({ ...input, operation: 'assistant.settings.read', work: async () => {
   const rows = await required.db.query({ text: 'SELECT settings_json FROM om_assistant_settings WHERE owner_id=$1 AND workspace_id=$2', values: [input.context.scope.ownerId, input.context.scope.workspaceId] });
   const value = rows.rows[0]?.settings_json;
   const parsed = parseBoundary({ schema: assistantSettingsSchema, input: value === undefined ? defaults : JSON.parse(String(value)) });
   if (!parsed.ok) return parsed;
   return readiness({ context: input.context, settings: parsed.value, integrations: required.integrations, addons: required.addons, cliInventory: required.cliInventory, refresh: input.refresh });
  } });
 }
 return { store, settings,
  async cliLaunches() {
   const found = await required.cliInventory?.({});
   return found?.ok ? { ok: true, value: found.value.launches } : localFailure({ message: 'CLI launch evidence unavailable.' });
  },
  usage: input => boundary({ ...input, operation: 'assistant.usage.read', work: async () => ({ ok: true, value: await readUsage({ kernel: required.kernel, runId: input.runId, ...input.context.scope }) }) }),
  create: input => boundary({ ...input, operation: 'assistant.conversations.create', work: async () => {
   const conversation = await store(input).create({ id: required.ids.next({}), title: 'New chat' });
   return { ok: true, value: summary({ conversation }) };
  } }),
  rename: input => boundary({ ...input, operation: 'assistant.conversations.rename', work: async () => {
   const title = z.string().trim().min(1).max(200).safeParse(input.title);
   if (!title.success) return localFailure({ code: 'invalid_input', message: 'A chat name of 1–200 characters is required' });
   const renamed = await store(input).rename({ id: input.conversationId, title: title.data });
   return renamed ? { ok: true, value: summary({ conversation: renamed }) } : localFailure({ code: 'forbidden', message: 'Conversation unavailable in owner scope' });
  } }),
  delete: input => boundary({ ...input, operation: 'assistant.conversations.delete', work: async () => {
   const removed = await removeRunRecords({ kernel: required.kernel, context: input.context, conversationId: input.conversationId });
   if (!removed.ok) return removed;
   await store(input).delete({ id: input.conversationId });
   return { ok: true, value: { deleted: true as const } };
  } }),
  list: input => boundary({ ...input, operation: 'assistant.conversations.list', work: async () => {
   const owned = store(input);
   if (input.query.query?.trim()) {
    const text = z.string().trim().min(1).max(200).safeParse(input.query.query);
    if (!text.success) return localFailure({ code: 'invalid_input', message: 'Search must be 1–200 characters' });
    if (!owned.history) return localFailure({ message: 'History search unavailable' });
    const items = await owned.history.list({}, { query: text.data, limit: input.query.limit });
    return parseBoundary({ schema: conversationListSchema, input: { items: items.map(conversation => summary({ conversation })), cursor: null } });
   }
   const page = await owned.pageConversations({}, input.query);
   const named = await Promise.all(page.items.map(conversation => namedFromHistory({ store: owned, conversation })));
   return parseBoundary({ schema: conversationListSchema, input: { items: named.map(conversation => summary({ conversation })), cursor: page.nextCursor ?? null } });
  } }),
  read: input => boundary({ ...input, operation: 'assistant.conversations.read', work: async () => {
   const owned = store(input); const conversation = await owned.get({ id: input.conversationId });
   if (!conversation) return localFailure({ code: 'forbidden', message: 'Conversation unavailable in owner scope' });
   const page = await owned.pageMessages({ conversationId: input.conversationId }, input.query);
   return parseBoundary({ schema: conversationSchema, input: { conversation: summary({ conversation }),
    messages: await Promise.all(page.items.map(async message => ({ id: message.id, role: message.role, text: message.content, attachments: message.attachments, createdAt: message.createdAt, startedAt: message.startedAt, endedAt: message.endedAt,
     ...(message.role === 'assistant' && message.runId && message.events?.some(event => event.kind === 'usage') ? { usage: await readUsage({ kernel: required.kernel, runId: message.runId, ...input.context.scope }) } : {}) }))), cursor: page.nextCursor ?? null } });
  } }),
  setSettings: input => boundary({ ...input, operation: 'assistant.settings.write', work: async () => {
   const parsed = parseBoundary({ schema: assistantSettingsSchema, input: input.settings });
   if (!parsed.ok) return parsed;
   if (parsed.value.mode === 'cli') {
    const catalog = await readCliRuntimes({ context: input.context, addons: required.addons, inventory: required.cliInventory });
    const selection = selectedCli({ settings: parsed.value, catalog });
    if (!selection.ok) return selection;
   }
   if (parsed.value.mode === 'model') {
    const providers = await readModelProviders({ context: input.context, addons: required.addons });
    if (!providers.ok) return providers;
    const selection = selectedModel({ settings: parsed.value, providers: providers.value });
    if (!selection.ok) return selection;
   }
   await required.db.query({ text: 'INSERT INTO om_assistant_settings(owner_id,workspace_id,settings_json) VALUES ($1,$2,$3) ON CONFLICT(owner_id,workspace_id) DO UPDATE SET settings_json=excluded.settings_json',
    values: [input.context.scope.ownerId, input.context.scope.workspaceId, JSON.stringify(parsed.value)] });
   return settings(input);
  } }),
  modelContext: input => boundary({ ...input, operation: 'assistant.context', work: async () => {
   const settings = input.settings;
   const cli = await contextCli({ ...input, addons: required.addons, inventory: required.cliInventory });
   if (!cli.ok) return cli;
   const protocol = await contextProtocol({ ...input, addons: required.addons });
   if (!protocol.ok) return protocol;
   const owned = store(input);
   if (!await owned.get({ id: input.conversationId })) return localFailure({ code: 'forbidden', message: 'Conversation unavailable' });
   // Jini's history reader returns the tail when fromPosition is omitted; omit the current queued turn.
   const page = await owned.history?.read({ chatId: input.conversationId }, { limit: 42 });
   if (!page) return localFailure({ message: 'Bounded conversation history unavailable' });
   const messages = page.messages.filter(message => !['queued', 'running'].includes(message.runStatus ?? ''))
    .slice(-40).map(message => ({ id: message.id, role: message.role, text: message.content }));
   return parseBoundary({ schema: assistantContextSchema, input: { settings, ...(cli.value ? { cliLaunch: cli.value } : {}), protocol: protocol.value, messages } });
  } }),
 };
}
/** Choices come from current declarations; readiness freezes identity once without decrypting keys. */
async function readiness(required: { context: CallContext; settings: AssistantSettings; integrations: Pick<Integrations, 'list'>; addons?: Dependencies['addons']; cliInventory?: CliInventoryReader; refresh?: boolean }): Promise<Outcome<AssistantSettingsStatus>> {
 const providers = await readModelProviders({ context: required.context, addons: required.addons });
 const available = providers.ok ? providers.value : [];
 const selection = selectedModel({ settings: required.settings, providers: available });
 const listed = await required.integrations.list({ context: required.context, query: { limit: 100 } });
 const items = listed.ok ? listed.value.items : [];
 const runtimes = available.map(provider => {
  const connected = items.some(item => item.pluginId === provider.id && item.status === 'saved');
  const models = modelChoices({ declaration: provider.declaration });
  return { id: provider.id, name: provider.declaration.label.slice(0, 80), available: connected, authStatus: connected ? 'ok' as const : 'missing' as const, models,
   reasoningOptions: models[0].reasoning, ...(connected ? {} : { diagnostic: 'Connect in Integrations' }) };
 });
 const cli = await readCliRuntimes({ context: required.context, addons: required.addons, inventory: required.cliInventory, refresh: required.refresh });
 const configured = { settings: required.settings, models: modelChoices({ declaration: selection.ok ? selection.value.declaration : undefined }), runtimes: [...runtimes, ...cli.runtimes] };
 if (required.settings.mode === 'cli') return cliReadiness({ configured, catalog: cli });
 if (required.settings.mode === 'sandbox') return { ok: true, value: { ...configured, ready: true, status: 'sandbox' } };
 if (!selection.ok) return selection.error.code === 'invalid_input' ? selection : { ok: true, value: { ...configured, ready: false, status: 'unavailable' } };
 if (!listed.ok || listed.value.cursor !== null) return { ok: true, value: { ...configured, ready: false, status: 'unavailable' } };
 return { ok: true, value: connectionReadiness({ configured, provider: selection.value.provider, items }) };
}
/** CLI readiness uses declared membership and the exact saved choice, independently of API keys. */
function cliReadiness(required: { configured: Pick<AssistantSettingsStatus, 'settings' | 'models' | 'runtimes'>; catalog: CliCatalog }): Outcome<AssistantSettingsStatus> {
 const selection = selectedCli({ settings: required.configured.settings, catalog: required.catalog });
 if (!selection.ok) return selection;
 const runtime = selection.value.runtime;
 return { ok: true, value: { ...required.configured, models: runtime.models, ready: runtime.available, status: runtime.available ? 'ready' : 'unavailable' } };
}
/** Resolve connection metadata once; freezing never decrypts or chooses a different provider. */
function connectionReadiness(required: { configured: Pick<AssistantSettingsStatus, 'settings' | 'models' | 'runtimes'>; provider: string; items: IntegrationSummary[] }): AssistantSettingsStatus {
 const { configured, provider, items } = required;
 const settings = configured.settings;
 const candidates = items.filter(item => item.pluginId === provider && (settings.connectionId === null ? item.status === 'saved' : item.connectionId === settings.connectionId));
 const connection = candidates.length === 1 ? candidates[0] : undefined;
 const status = connection?.status === 'saved' ? 'ready' : connection?.status === 'reconnect_required' ? 'reconnect_required' : 'disconnected';
 const frozen = status === 'ready' ? { ...settings, provider, connectionId: connection!.connectionId } : settings;
 return { ...configured, settings: frozen, ready: status === 'ready', status };
}
/** One current selected-plugin read supplies protocol; disappearing plugins make context unavailable. */
async function contextProtocol(required: { context: CallContext; settings: AssistantSettings; addons?: Dependencies['addons'] }): Promise<Outcome<ModelProtocol | undefined>> {
 const { settings, addons } = required;
 if (settings.mode !== 'model') return { ok: true, value: undefined };
 if (!settings.provider || !addons) return localFailure({ message: 'Model provider unavailable' });
 const state = await addons.agentPluginState({ context: required.context, pluginId: settings.provider });
 if (!state?.enabled || !state.admitted) return localFailure({ message: 'Model provider unavailable' });
 const declaration = modelProviderSchema.safeParse(state.metadata.modelProvider);
 if (!declaration.success) return localFailure({ message: 'Model declaration unavailable' });
 const selection = selectedModel({ settings, providers: [{ id: settings.provider, declaration: declaration.data }] });
 return selection.ok ? { ok: true, value: declaration.data.protocol } : selection;
}

/** Re-read activation/inventory before durable acceptance, then freeze policy with the conversation. */
async function contextCli(required: { context: CallContext; settings: AssistantSettings; addons?: Dependencies['addons']; inventory?: CliInventoryReader }): Promise<Outcome<import('@open-marketing/contracts').CliLaunch | undefined>> {
 if (required.settings.mode !== 'cli') return { ok: true, value: undefined };
 const catalog = await readCliRuntimes(required);
 const selected = selectedCli({ settings: required.settings, catalog, requireReady: true });
 return selected.ok ? { ok: true, value: selected.value.launch } : selected;
}

/** OM's run rows reference the chat without ON DELETE CASCADE, so SQLite refused every delete of a chat
 * that had runs. Remove them first, children before parents, in owner scope; a chat with a running
 * run is left alone. No schema change (no live migrations).
 * @complexity O(runs in one chat). */
async function removeRunRecords(required: { kernel: Parameters<typeof readUsage>[0]['kernel']; context: CallContext; conversationId: string }): Promise<{ ok: true } | ReturnType<typeof localFailure>> {
 const { ownerId, workspaceId } = required.context.scope;
 const running = await required.kernel.query(sql<{ n: number }>`SELECT COUNT(*) AS n FROM om_assistant_runs WHERE conversation_id = ${required.conversationId} AND owner_id = ${ownerId} AND workspace_id = ${workspaceId} AND status = 'running'`);
 if (Number(running[0]?.n ?? 0) > 0) return localFailure({ code: 'conflict', message: 'Stop the running reply before deleting this chat' });
 const runs = sql`SELECT run_id FROM om_assistant_runs WHERE conversation_id = ${required.conversationId} AND owner_id = ${ownerId} AND workspace_id = ${workspaceId}`;
 await required.kernel.query(sql`DELETE FROM om_assistant_events WHERE run_id IN (${runs})`);
 await required.kernel.query(sql`DELETE FROM om_model_usage WHERE run_id IN (${runs})`);
 await required.kernel.query(sql`DELETE FROM om_assistant_runs WHERE conversation_id = ${required.conversationId} AND owner_id = ${ownerId} AND workspace_id = ${workspaceId}`);
 return { ok: true };
}
