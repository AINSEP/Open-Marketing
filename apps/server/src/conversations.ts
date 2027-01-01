import { observeFailureCause } from './failure-detail.js';
import { z } from 'zod';
import type { KyselyKernel } from '@jini-ai/db/kernel';
/** Owner-scoped Jini history; OM settings contain identifiers, never provider credentials. */
import { buildForkSeed, deriveConversationTitle } from '@jini-ai/chat';
import type { ChatHistoryStore, ChatStore, ChatOwnerScope, ChatConversation } from '@jini-ai/chat/store';
import { a2uiSurfacePayloadSchema, assistantCliSelectionSchema, assistantContextSchema, assistantSettingsSchema, chatFailureSchema, conversationListSchema, conversationSchema, idSchema, modelProviderSchema, parseBoundary } from '@open-marketing/contracts';
import type { A2uiSurfacePayload, ClockPort, ChatToolStep, AssistantUsage, AssistantContext, AssistantSettings, AssistantSettingsStatus, CallContext, Conversation, ConversationList, ConversationSummary, ConversationDisposition, ConversationMove, IdPort, IntegrationSummary, ModelProtocol, ModelProvider, ObserverPort, Outcome, PageQuery } from '@open-marketing/contracts';
import type { CampaignSqlPort } from '@open-marketing/campaigns';
import type { Integrations } from './integrations.js';
import type { ModelDirectory } from './model-catalog.js';
import { populateProviders, retainSelection, readModelProviders, readProvider, selectedModel } from './model-providers.js';
import { helperFailureForChat, type AssistantHelperState } from './assistant-helper-status.js';
import { readCliRuntimes, selectedCli, type CliInventoryReader, type CliCatalog } from './cli-runtimes.js';
import { discoverAgentPlugins, type AgentPluginDiscovery } from './agent-plugin-discovery.js';
import type { AssistantEventReads } from './assistant-event-reads.js';
import { restoredDisplays } from './chart-surfaces.js';
import { prepareUiSurface } from './ui-tools.js';
import { conversationUsage, readUsage } from './model-usage.js';
import { readOwnerLanguage } from './owner-language.js';
import { localFailure } from './composition/local-auth.js';
import { conversationScope, conversationTransitions, moveStoredConversation } from './conversation-disposition.js';
import { fitContext } from './context-history.js';

type ConversationStore = ChatHistoryStore & Pick<ChatStore, 'pageConversations' | 'pageMessages'>;
type RunConfiguration = Pick<AssistantContext, 'settings' | 'protocol' | 'cliLaunch'>;

/** Marks the saved reply event that records why its run failed. */
export const savedFailureLabel = 'om_run_failed';
function savedFailure({ message }: { message: { events?: readonly unknown[] } }) {
 const saved = z.object({ kind: z.literal('status'), label: z.literal(savedFailureLabel), detail: z.string() });
 const event = message.events?.map(value => saved.safeParse(value).data).find(Boolean);
 if (!event) return {};
 let value: unknown;
 try { value = JSON.parse(event.detail); } catch { /* Malformed event detail contributes no conversation metadata. */ return {}; }
 const failure = helperFailureForChat({ failure: chatFailureSchema.safeParse(value).data });
 return failure ? { failure } : {};
}

/** Scoped history and assistant preferences shared by the owner routes and tool catalog. */
export interface Conversations {
 usage(required: { context: CallContext; runId: string }): Promise<Outcome<AssistantUsage>>;
 store(required: { context: CallContext }): ConversationStore;
 rename(required: { context: CallContext; conversationId: string; title: string }): Promise<Outcome<ConversationSummary>>;
 delete(required: { context: CallContext; conversationId: string }): Promise<Outcome<{ deleted: true }>>;
 move?(required: ConversationMove & { context: CallContext }): Promise<Outcome<{ moved: true }>>;
 create(required: { context: CallContext; seed?: { title: string; summary: string } }): Promise<Outcome<ConversationSummary>>;
 list(required: { context: CallContext; query: PageQuery & { query?: string; disposition?: ConversationDisposition } }): Promise<Outcome<ConversationList>>;
 read(required: { context: CallContext; conversationId: string; query: PageQuery }): Promise<Outcome<Conversation>>;
 cliLaunches?(required: { context: CallContext }): Promise<Outcome<import('@open-marketing/contracts').CliLaunchAudit[]>>;
 /** `prefer` names a CLI the picker is waiting on, so discovery takes it next. */
 settings(required: { context: CallContext; refresh?: boolean; prefer?: string }): Promise<Outcome<AssistantSettingsStatus>>;
 setSettings(required: { context: CallContext; settings: AssistantSettings; behaviorOnly?: boolean; ifUnset?: boolean }): Promise<Outcome<AssistantSettingsStatus>>;
 runConfiguration(required: { context: CallContext }): Promise<Outcome<RunConfiguration>>;
 modelContext(required: { context: CallContext; conversationId: string; settings: AssistantSettings }, options?: { configuration?: RunConfiguration; attachmentCount?: number }): Promise<Outcome<AssistantContext>>;
}
interface Dependencies {
 directory?: ModelDirectory;
 /** Host budget for saved history sent with a turn; the contract default when unset. */
 historyBytes?: number;
 helperState?(): AssistantHelperState | undefined;
 closeLiveChat?(required: { context: CallContext; conversationId: string }): Promise<Outcome<void>>;
 storedCharts?: Pick<AssistantEventReads, 'chartOperations'> & { clock: ClockPort; ids: IdPort };
 eventReads: Pick<AssistantEventReads, 'usageEvidence' | 'approvalCardRefs' | 'toolSteps'>; cliInventory?: CliInventoryReader; stores(required: { scope: ChatOwnerScope }): ConversationStore; db: CampaignSqlPort; kernel: Pick<KyselyKernel<unknown>, 'query' | 'transaction'>; ids: IdPort; observer: ObserverPort; integrations: Pick<Integrations, 'list'>; addons?: Parameters<typeof readModelProviders>[0]['addons'] }
/** Restore the newest displays (charts, cards, tables) that fit the browser's response limit, and name the
 * runs whose displays did not.
 * @complexity O(saved render operations), at most 100 restored displays. */
async function conversationSurfaces({ storedCharts, context, conversationId, maxBytes }: {
 storedCharts: Dependencies['storedCharts']; context: CallContext; conversationId: string; maxBytes: number;
}): Promise<Pick<Conversation, 'surfaces' | 'omittedChartRunIds'>> {
 if (!storedCharts || maxBytes <= 0) return {};
 const operations = await storedCharts.chartOperations({ ...context.scope, conversationId });
 const saved = restoredDisplays({ conversationId, operations }).reverse();
 const runIds = [...new Set(saved.map(({ origin }) => origin.runId))].slice(0, 100);
 let remaining = maxBytes - Buffer.byteLength(JSON.stringify(runIds));
 if (remaining <= 0) return {};
 const surfaces: A2uiSurfacePayload[] = [];
 const omitted = new Set<string>();
 for (const { origin, components } of saved) {
  const surface = restoredSurface({ storedCharts, origin, components });
  const size = surface ? Buffer.byteLength(JSON.stringify(surface)) + 1 : 0;
  if (!surface || size > remaining || surfaces.length === 100) { omitted.add(origin.runId); continue; }
  surfaces.push(surface);
  remaining -= size;
 }
 const omittedChartRunIds = runIds.filter(runId => omitted.has(runId));
 return { ...(surfaces.length ? { surfaces: surfaces.reverse() } : {}), ...(omittedChartRunIds.length ? { omittedChartRunIds } : {}) };
}
/** Give recent tool steps first claim on the room left in the saved transcript. */
function withToolSteps<Message extends { role: string; runId?: string }>({ messages, steps, maxBytes }: {
 messages: Message[]; steps: Map<string, ChatToolStep[]>; maxBytes: number;
}) {
 let remaining = maxBytes;
 const result = messages.slice().reverse().map(message => {
  const toolSteps = message.role === 'assistant' && message.runId ? steps.get(message.runId) : undefined;
  if (!toolSteps) return message;
  const bytes = Buffer.byteLength(JSON.stringify({ toolSteps }));
  if (bytes > remaining) return message;
  remaining -= bytes;
  return { ...message, toolSteps };
 });
 return { messages: result.reverse(), remaining };
}
function restoredSurface({ storedCharts, origin, components }: { storedCharts: NonNullable<Dependencies['storedCharts']> }
 & ReturnType<typeof restoredDisplays>[number]): A2uiSurfacePayload | undefined {
 const { surfaceId, invocationId, runId, frontendSessionId } = origin;
 const messages = prepareUiSurface({ clock: storedCharts.clock, ids: storedCharts.ids, surfaceId, input: { components } });
 if (!messages.ok) return;
 return a2uiSurfacePayloadSchema.safeParse({ type: 'a2ui', version: 'v1.0', surfaceId, invocationId, runId, frontendSessionId, messages: messages.value }).data;
}
const defaults: AssistantSettings = { mode: 'sandbox', model: 'sandbox', connectionId: null };
// Retain the 32 most recently selected CLIs for this owner and workspace.
const cliSelectionLimit = 32;
const storedSelectionSchema = assistantCliSelectionSchema.extend({ provider: idSchema });
const storedSettingsSchema = assistantSettingsSchema.safeExtend({
 apiSelection: storedSelectionSchema.optional(),
 cliSelections: z.record(idSchema, storedSelectionSchema).refine(value => Object.keys(value).length <= cliSelectionLimit).optional(),
});
type CliSelections = NonNullable<z.infer<typeof storedSettingsSchema>['cliSelections']>;

function apiSelectionEntry({ settings }: { settings: AssistantSettings }) {
 const { mode, provider, model } = settings;
 return mode === 'model' && provider ? { provider, model } : undefined;
}

function cliSelectionEntry({ settings }: { settings: AssistantSettings }): CliSelections {
 const { mode, runtimeId, provider, model, effort } = settings;
 if (mode !== 'cli' || !runtimeId || !provider || model === 'unavailable') return {};
 return { [runtimeId]: { provider, model, ...(effort ? { effort } : {}) } };
}

// Merge at write time so two tabs choosing different CLIs preserve both picks.
// Placing the new entry first keeps it when an older entry must be evicted.
const mergeCliSelections = `json((
 SELECT json_group_object(key, json(value)) FROM (
  SELECT key, value, 0 AS priority, id AS ordinal FROM json_each(excluded.settings_json, '$.cliSelections')
  UNION ALL
  SELECT key, value, 1, id FROM json_each(coalesce(om_assistant_settings.settings_json -> '$.cliSelections', $5))
   WHERE key NOT IN (SELECT key FROM json_each(excluded.settings_json, '$.cliSelections'))
  ORDER BY priority, ordinal
  LIMIT ${cliSelectionLimit}
 )
))`;
function modelChoices(required: { declaration?: ModelProvider }) {
 return (required.declaration?.models ?? []).map(model => ({ id: model.id,
  ...(model.pricing && { pricing: { inputUsdPerMTok: model.pricing.inputUsdPerMTok, outputUsdPerMTok: model.pricing.outputUsdPerMTok } }),
  label: model.label.slice(0, 80), reasoning: model.efforts.map(({ id, label }) => ({ id, label: label.slice(0, 80) })) }));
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
async function namedFromHistory(required: { store: ConversationStore; conversation: ChatConversation }): Promise<ChatConversation> {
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
 catch (error) {
  observeFailureCause({ ...required, error }, { classOnly: true });
  return localFailure({ message: 'Assistant storage unavailable' });
 }
 try { required.observer.observe({ operation: required.operation, outcome: result.ok ? 'ok' : result.error.code,
  correlationId: required.context.correlationId, traceId: required.context.traceId, runId: required.context.runId }); }
 catch { /* Diagnostics cannot alter persisted state. */ }
 return result;
}
/** Inert binding. Every store fixes workspace/owner once; Jini owns pagination and message identity.
 * @example const conversations = createConversations({ stores, db, kernel, eventReads, ids, observer, integrations });
 * @complexity Bounded pages (<=100), model context <=500 messages in the host's byte budget; no key reads.
 */
export function createConversations(required: Dependencies): Conversations {
 const store = (input: { context: CallContext; disposition?: ConversationDisposition }): ConversationStore => required.stores({ scope: conversationScope(input) });
 const boundary = <T>(input: { context: CallContext; operation: string; work(): Promise<Outcome<T>> }) => conversationBoundary({ ...input, observer: required.observer });
 function settings(input: { context: CallContext; refresh?: boolean; prefer?: string }, options: { choices?: ReturnType<typeof readChoices>; discovery?: AgentPluginDiscovery } = {}): Promise<Outcome<AssistantSettingsStatus>> {
  return boundary({ ...input, operation: 'assistant.settings.read', work: async () => {
   const stored = await readStoredSettings({ ...input, db: required.db });
   if (!stored.ok) return stored;
   const choices = await (options.choices ?? readChoices({ ...input, settings: stored.value.settings, saved: stored.value.settings }, options));
   return readiness({ ...stored.value, ...choices });
  } });
 }
 function settingsDiscovery(input: { context: CallContext }): AgentPluginDiscovery {
  return discoverAgentPlugins({ context: input.context, readers: required.addons }, { metadataOnly: true });
 }
 function readChoices(input: { saved?: AssistantSettings; context: CallContext; refresh?: boolean; settings?: AssistantSettings; prefer?: string }, options: { discovery?: AgentPluginDiscovery } = {}) {
  const discovery = options.discovery ?? settingsDiscovery(input);
  return assistantChoices({ ...input, discovery, directory: required.directory, integrations: required.integrations, cliInventory: required.cliInventory, helperState: required.helperState });
 }
  /** Best effort: a failed restore never masks the save outcome or the original write error. */
  async function restoreAgentSelection(input: { context: CallContext; discovery: AgentPluginDiscovery; fallback: AssistantSettings }): Promise<void> {
   const fresh = await readStoredSettings({ context: input.context, db: required.db }).catch(() => /* Keep the existing settings snapshot when refresh is unavailable. */ null);
   const settings = fresh?.ok ? fresh.value.settings : input.fallback;
   await readCliRuntimes({ ...input, settings, inventory: required.cliInventory }).catch(() => /* Runtime discovery is optional for an existing conversation. */ undefined);
  }
  /** Persist the merged settings row; a failed write puts the agent back on the stored selection. */
  async function writeSettings(input: { context: CallContext; discovery: AgentPluginDiscovery; settings: AssistantSettings; stored?: Record<string, string[] | null>; patch?: Record<string, string[] | null>; ifUnset?: boolean; fallback: AssistantSettings }): Promise<void> {
   // Runtime switches and older clients omit permission preferences. Merge explicit changes atomically.
   const onConflict = input.ifUnset ? 'DO NOTHING' : `DO UPDATE SET settings_json=json_patch(excluded.settings_json,json_object(
    'chatBehavior',json(nullif(json_patch(coalesce(om_assistant_settings.settings_json -> '$.chatBehavior','{}'),coalesce(excluded.settings_json -> '$.chatBehavior','{}')),'{}')),
    'fullCliAccess',json(coalesce(excluded.settings_json -> '$.fullCliAccess',om_assistant_settings.settings_json -> '$.fullCliAccess','null')),
    'cliCapabilities',json(nullif(json_patch(coalesce(om_assistant_settings.settings_json -> '$.cliCapabilities','{}'),coalesce(excluded.settings_json -> '$.cliCapabilities','{}')),'{}')),
    'nativeBrowserExtensions',json(nullif(json_patch(coalesce(om_assistant_settings.settings_json -> '$.nativeBrowserExtensions','{}'),coalesce(excluded.settings_json -> '$.nativeBrowserExtensions','{}')),'{}')),
    'cliProviderKeys',json(nullif(json_patch(coalesce(om_assistant_settings.settings_json -> '$.cliProviderKeys','{}'),coalesce($4,'{}')),'{}')),
    'apiSelection',json(coalesce(excluded.settings_json -> '$.apiSelection',om_assistant_settings.settings_json -> '$.apiSelection',$6)),
    'cliSelections',${mergeCliSelections}))`;
   const cliSelections = cliSelectionEntry({ settings: input.settings });
   const legacySelection = cliSelectionEntry({ settings: input.fallback });
   try {
    await required.db.query({ text: 'INSERT INTO om_assistant_settings(owner_id,workspace_id,settings_json) VALUES ($1,$2,$3) ON CONFLICT(owner_id,workspace_id) ' + onConflict,
     values: [input.context.scope.ownerId, input.context.scope.workspaceId, JSON.stringify({ ...input.settings, cliProviderKeys: input.stored, apiSelection: apiSelectionEntry(input), cliSelections }),
      ...(input.ifUnset ? [] : [JSON.stringify(input.patch ?? {}), JSON.stringify(legacySelection), JSON.stringify(apiSelectionEntry({ settings: input.fallback }) ?? null)])] });
   } catch (error) {
    await restoreAgentSelection(input);
    throw error;
   }
  }
  /** Validate against the selection this save leaves stored; a failed save puts the agent back on the stored one. */
  async function selectionForSave(input: { context: CallContext; discovery: AgentPluginDiscovery; settings: AssistantSettings; stored: { exists: boolean; settings: AssistantSettings }; ifUnset?: boolean }): Promise<{ choices: ReturnType<typeof readChoices>; selection: Outcome<unknown> }> {
   const keepsStored = input.ifUnset === true && input.stored.exists;
   const cliProviderKeys = keepsStored ? input.stored.settings.cliProviderKeys : mergedProviderKeys({ stored: input.stored.settings.cliProviderKeys, next: input.settings.cliProviderKeys });
   const validating = { ...input.settings, cliProviderKeys };
   const choices = readChoices({ context: input.context, settings: validating, saved: input.stored.settings }, { discovery: input.discovery });
   const selection = validateSelection({ settings: validating, ...await choices });
   if (selection.ok) return { choices, selection };
   await restoreAgentSelection({ context: input.context, discovery: input.discovery, fallback: input.stored.settings });
   return { choices, selection };
  }
 return { store, settings,
  async cliLaunches() {
   const found = await required.cliInventory?.({});
   return found?.ok ? { ok: true, value: found.value.launches } : localFailure({ message: 'CLI launch evidence unavailable.' });
  },
  usage: input => boundary({ ...input, operation: 'assistant.usage.read', work: async () => ({ ok: true, value: await readUsage({ eventReads: required.eventReads, runId: input.runId, ...input.context.scope }) }) }),
  create: input => boundary({ ...input, operation: 'assistant.conversations.create', work: async () => {
   const id = required.ids.next({});
   const conversation = await store(input).create({ id, title: input.seed?.title ?? 'New chat' });
   if (input.seed) await store(input).appendMessage({ conversationId: id, message: buildForkSeed({ summary: input.seed.summary, conversationId: id }) });
   return { ok: true, value: summary({ conversation }) };
  } }),
  rename: input => boundary({ ...input, operation: 'assistant.conversations.rename', work: async () => {
   const title = z.string().trim().min(1).max(200).safeParse(input.title);
   if (!title.success) return localFailure({ code: 'invalid_input', message: 'A chat name of 1–200 characters is required' });
   const renamed = await store(input).rename({ id: input.conversationId, title: title.data });
   return renamed ? { ok: true, value: summary({ conversation: renamed }) } : localFailure({ code: 'forbidden', message: 'Conversation unavailable in owner scope' });
  } }),
  async delete(input) {
   const result = await boundary({ ...input, operation: 'assistant.conversations.delete', work: async () => {
    const moved = await moveStoredConversation({ ...input, kernel: required.kernel, transition: { to: 'trashed' } });
    return moved.ok ? { ok: true, value: { deleted: true as const } } : moved;
   } });
   const closeLiveChat = required.closeLiveChat;
   if (result.ok && closeLiveChat) {
    await boundary({ ...input, operation: 'assistant.conversations.close_live_chat', work: async () => {
     const trashed = await store({ context: input.context, disposition: 'trashed' }).get({ id: input.conversationId });
     return trashed ? closeLiveChat(input) : { ok: true, value: undefined };
    } });
   }
   return result;
  },
  move: input => boundary({ ...input, operation: 'assistant.conversations.move', work: () =>
   moveStoredConversation({ ...input, kernel: required.kernel, transition: conversationTransitions[input.move] }) }),
  list: input => boundary({ ...input, operation: 'assistant.conversations.list', work: async () => {
   const owned = store({ context: input.context, disposition: input.query.disposition });
   if (input.query.query?.trim()) {
    const text = z.string().trim().min(1).max(200).safeParse(input.query.query);
    if (!text.success) return localFailure({ code: 'invalid_input', message: 'Search must be 1–200 characters' });
    if (!owned.history) return localFailure({ message: 'History search unavailable' });
    const { items } = await owned.history.list({}, { query: text.data, limit: input.query.limit });
    return parseBoundary({ schema: conversationListSchema, input: { items: items.map(conversation => summary({ conversation })), cursor: null } });
   }
   const page = await owned.pageConversations({}, input.query);
   const named = input.query.disposition ? page.items : await Promise.all(page.items.map(conversation => namedFromHistory({ store: owned, conversation })));
   return parseBoundary({ schema: conversationListSchema, input: { items: named.map(conversation => summary({ conversation })), cursor: page.nextCursor ?? null } });
  } }),
  read: input => boundary({ ...input, operation: 'assistant.conversations.read', work: async () => {
   const owned = store(input); const conversation = await owned.get({ id: input.conversationId });
   if (!conversation) return localFailure({ code: 'forbidden', message: 'Conversation unavailable in owner scope' });
   const page = await owned.pageMessages({ conversationId: input.conversationId }, input.query);
   const runIds = page.items.flatMap(message => message.role === 'assistant' && message.runId ? [message.runId] : []);
   const refs = await required.eventReads.approvalCardRefs({ ...input.context.scope, runIds });
   const cardsByRun = new Map<string, string[]>();
   for (const { runId, cardId } of [...refs].reverse()) {
    const ids = cardsByRun.get(runId) ?? [];
    ids.push(cardId);
    cardsByRun.set(runId, ids);
   }
   const usageTotals = await conversationUsage({ kernel: required.kernel, scope: input.context.scope, conversationId: input.conversationId });
   const history = { conversation: summary({ conversation }), usageTotals,
    messages: await Promise.all(page.items.map(async message => ({ id: message.id, role: message.role, text: message.content, attachments: message.attachments, createdAt: message.createdAt, startedAt: message.startedAt, endedAt: message.endedAt,
     runId: message.runId, runStatus: message.runStatus, ...savedFailure({ message }),
     ...(message.runId && cardsByRun.has(message.runId) ? { approvalCardIds: cardsByRun.get(message.runId) } : {}),
     ...(message.role === 'assistant' && message.runId && message.events?.some(event => event.kind === 'usage') ? { usage: await readUsage({ eventReads: required.eventReads, runId: message.runId, ...input.context.scope }) } : {}) }))), cursor: page.nextCursor ?? null };
   const steps = await required.eventReads.toolSteps({ ...input.context.scope, conversationId: input.conversationId, runIds });
   const { messages, remaining } = withToolSteps({ messages: history.messages, steps,
    maxBytes: 256 * 1024 - Buffer.byteLength(JSON.stringify(history)) - 256 });
   const charts = input.query.cursor ? {} : await conversationSurfaces({ ...input, storedCharts: required.storedCharts,
    maxBytes: remaining });
   return parseBoundary({ schema: conversationSchema, input: { ...history, messages, ...charts } });
  } }),
  setSettings: input => boundary({ ...input, operation: 'assistant.settings.write', work: async () => {
   const parsed = parseBoundary({ schema: assistantSettingsSchema, input: input.settings });
   if (!parsed.ok) return parsed;
   if (input.context.principal.kind !== 'owner' && changesCliPermissions(parsed.value))
    return localFailure({ code: 'forbidden', message: 'Only the owner can change CLI permissions.' });
   if (input.behaviorOnly) {
    const { chatBehavior } = parsed.value;
    if (!chatBehavior || input.ifUnset) return localFailure({ code: 'invalid_input', message: 'Expected a chat behavior change.' });
    // Merge against the row at write time, even if the picker in this tab is stale.
    await required.db.query({ text: `INSERT INTO om_assistant_settings(owner_id,workspace_id,settings_json)
     VALUES ($1,$2,$3) ON CONFLICT(owner_id,workspace_id) DO UPDATE SET
     settings_json=json_patch(om_assistant_settings.settings_json,$4)`,
     values: [input.context.scope.ownerId, input.context.scope.workspaceId,
      JSON.stringify({ ...defaults, chatBehavior }), JSON.stringify({ chatBehavior })] });
    return settings(input);
   }
   const current = await readStoredSettings({ context: input.context, db: required.db });
   if (!current.ok) return current;
   const discovery = settingsDiscovery(input);
   const { choices, selection } = await selectionForSave({ context: input.context, discovery, settings: parsed.value, stored: current.value, ifUnset: input.ifUnset });
   if (!selection.ok) return selection;
   // Nulls (explicit clears) live only in the patch ($4); the stored row never contains them.
   const patch = prunedProviderKeys({ settings: parsed.value, cli: (await choices).cli });
   const stored = patch && Object.fromEntries(Object.entries(patch).filter(([, providers]) => providers !== null));
   await writeSettings({ context: input.context, discovery, settings: parsed.value, stored, patch, ifUnset: input.ifUnset, fallback: current.value.settings });
   // A changed provider-key selection must reach the agent now, so re-read with the merged stored settings.
   return settings(input, parsed.value.cliProviderKeys ? { discovery } : { choices });
  } }),
  runConfiguration: input => boundary({ ...input, operation: 'assistant.run.configuration', work: () => runConfiguration({ ...input, deps: required }) }),
  modelContext: (input, options) => boundary({ ...input, operation: 'assistant.context', work: async () => {
   const configuration = options?.configuration ? { ok: true as const, value: options.configuration } : await contextConfiguration({ ...input, deps: required });
   if (!configuration.ok) return configuration;
   const owned = store(input);
   if (!await owned.get({ id: input.conversationId })) return localFailure({ code: 'forbidden', message: 'Conversation unavailable' });
   // Jini's history reader returns the tail when fromPosition is omitted; omit the current queued turn.
   const page = await owned.history?.read({ chatId: input.conversationId }, { limit: 42 });
   if (!page) return localFailure({ message: 'Bounded conversation history unavailable' });
   const history = page.messages.filter(message => !['queued', 'running'].includes(message.runStatus ?? ''))
    .map(message => ({ id: message.id, role: message.role, text: message.content }));
   const locale = await readOwnerLanguage({ db: required.db, scope: input.context.scope });
   if (!locale.ok) return locale;
   const fitted = fitContext({ context: { ...configuration.value, locale: locale.value }, history }, { attachmentCount: options?.attachmentCount, historyBytes: required.historyBytes });
   return parseBoundary({ schema: assistantContextSchema, input: fitted });
  } }),
 };
}
type StoredSettings = { exists: boolean; settings: AssistantSettings; apiSelection?: z.infer<typeof storedSelectionSchema>; cliSelections: CliSelections };
async function readStoredSettings(required: { context: CallContext; db: CampaignSqlPort }): Promise<Outcome<StoredSettings>> {
 const { ownerId, workspaceId } = required.context.scope;
 const rows = await required.db.query({ text: 'SELECT settings_json FROM om_assistant_settings WHERE owner_id=$1 AND workspace_id=$2', values: [ownerId, workspaceId] });
 const value = rows.rows[0]?.settings_json;
 const parsed = parseBoundary({ schema: storedSettingsSchema, input: value === undefined ? defaults : JSON.parse(String(value)) });
 if (!parsed.ok) return parsed;
 const { cliSelections, apiSelection, ...settings } = parsed.value;
 return { ok: true, value: { exists: value !== undefined, settings, apiSelection, cliSelections: cliSelections ?? cliSelectionEntry({ settings }) } };
}
/** Start CLI probing at boot, so the first picker is not the first to ask. The agent begins with no provider
 * keys, and saved ones would force a second scan behind this one, so those wait for the settings read.
 */
export async function warmCliDiscovery({ cliInventory, ...required }: Parameters<typeof readStoredSettings>[0] & { cliInventory: CliInventoryReader }): Promise<void> {
 const stored = await readStoredSettings(required);
 if (!stored.ok) return;
 const { mode, runtimeId, cliProviderKeys } = stored.value.settings;
 if (Object.values(cliProviderKeys ?? {}).some(providers => providers?.length)) return;
 await cliInventory(mode === 'cli' && runtimeId ? { preferredRuntimeId: runtimeId } : {});
}
/** Load the saved setting at startup without discovering CLI runtimes or checking integrations. */
export async function compactChatHistoryOnStartup(required: Parameters<typeof readStoredSettings>[0] & { observer?: ObserverPort }): Promise<Outcome<boolean>> {
 const settings = await readStoredSettings(required);
 if (!settings.ok) return settings;
 const enabled = settings.value.settings.chatBehavior?.compactHistory !== false;
 if (!enabled) {
  const { traceId, correlationId } = required.context;
  try { required.observer?.observe({ operation: 'server.boot.chat_history_compaction', outcome: 'disabled_by_setting', traceId, correlationId }); }
  catch { /* Keep the saved preference. */ }
 }
 return { ok: true, value: enabled };
}

/** The owner table needs the saved preference without checking model or runtime availability. */
export async function readAudienceEmailVisibility(required: Parameters<typeof readStoredSettings>[0]): Promise<Outcome<boolean>> {
 const stored = await readStoredSettings(required);
 return stored.ok ? { ok: true, value: stored.value.settings.chatBehavior?.showContactEmails === true } : stored;
}

export function changesCliPermissions({ fullCliAccess, cliCapabilities, cliProviderKeys }: AssistantSettings): boolean {
 return fullCliAccess !== undefined || cliCapabilities !== undefined || cliProviderKeys !== undefined;
}
async function assistantChoices(required: { directory?: ModelDirectory; saved?: AssistantSettings; context: CallContext; discovery: AgentPluginDiscovery; integrations: Pick<Integrations, 'list'>; cliInventory?: CliInventoryReader; refresh?: boolean; settings?: AssistantSettings; prefer?: string; helperState?: Dependencies['helperState'] }) {
 const [providers, listed, cli] = await Promise.all([
  readModelProviders(required),
  required.integrations.list({ context: required.context, query: { limit: 100 } }),
  readCliRuntimes({ ...required, inventory: required.cliInventory }),
 ]);
 if (providers.ok && listed.ok && listed.value.cursor === null) {
  const value = await populateProviders({ ...required, providers: providers.value, items: listed.value.items });
  return { providers: { ok: true as const, value }, listed, cli };
 }
 return { providers, listed, cli };
}
type AssistantChoices = Awaited<ReturnType<typeof assistantChoices>>;

function validateSelection(required: Pick<AssistantChoices, 'providers' | 'cli'> & { settings: AssistantSettings }): Outcome<unknown> {
 const { settings, providers, cli } = required;
 const browserRuntimes = cli.declarations.filter(({ declaration }) => declaration.nativeBrowserLabel).map(({ declaration }) => declaration.runtimeId);
 if (Object.keys(settings.nativeBrowserExtensions ?? {}).some(runtimeId => !browserRuntimes.includes(runtimeId))) {
  return localFailure({ code: 'invalid_input', message: 'Unknown runtime for the native browser preference.' });
 }
 if (settings.mode === 'cli') return selectedCli({ settings, catalog: cli });
 if (settings.mode === 'model') return providers.ok ? selectedModel({ settings, providers: providers.value }) : providers;
 return { ok: true, value: undefined };
}
/** The provider-key selection after a save: each named runtime is replaced, and an explicit empty list clears it. */
function mergedProviderKeys(required: { stored?: Record<string, string[]>; next?: Record<string, string[]> }): Record<string, string[]> | undefined {
 const merged = Object.entries({ ...required.stored, ...required.next }).filter(([, providers]) => providers.length);
 return merged.length ? Object.fromEntries(merged) : undefined;
}
/** Prune the saved provider-key preference to what admitted declarations list. Unknown runtimes and providers drop silently;
 * an explicit empty list becomes null so json_patch deletes (clears) that runtime's stored entry.
 */
function prunedProviderKeys(required: { settings: AssistantSettings; cli: CliCatalog }): Record<string, string[] | null> | undefined {
 if (!required.settings.cliProviderKeys) return undefined;
 const pairs = Object.entries(required.settings.cliProviderKeys).flatMap(([runtimeId, providers]): [string, string[] | null][] => {
  const declaration = required.cli.declarations.find(item => item.declaration.runtimeId === runtimeId)?.declaration;
  if (!declaration) return [];
  const kept = providers.filter(provider => (declaration.providerKeys ?? []).some(item => item.provider === provider));
  return providers.length === 0 ? [[runtimeId, null]] : kept.length ? [[runtimeId, kept]] : [];
 });
 return Object.fromEntries(pairs);
}
function modelRuntimes({ providers, listed, apiSelection }: Pick<AssistantChoices, 'providers' | 'listed'> & Pick<StoredSettings, 'apiSelection'>) {
 const credentials = listed.ok && listed.value.cursor === null ? listed.value.items : null;
 return providers.ok ? providers.value.map(provider => {
  const connected = credentials?.some(item => item.pluginId === provider.id && item.status === 'saved');
  const models = modelChoices({ declaration: provider.declaration });
  const authStatus = connected === undefined ? 'unknown' as const : connected ? 'ok' as const : 'missing' as const;
  const saved = apiSelection?.provider === provider.id ? { savedSelection: { model: apiSelection.model } } : {};
  return { ...saved, id: provider.id, name: provider.declaration.label.slice(0, 80), available: connected === true && models.length > 0, authStatus, models,
   reasoningOptions: models[0]?.reasoning ?? [], ...(connected === false ? { diagnostic: 'Connect in Integrations' } : connected && !models.length ? { diagnostic: 'Model list unavailable. Try again later.' } : {}) };
 }) : [];
}
/** Choices come from current declarations; readiness freezes identity once without decrypting keys. */
function readiness(required: AssistantChoices & Pick<StoredSettings, 'settings' | 'cliSelections' | 'apiSelection'>): Outcome<AssistantSettingsStatus> {
 const { providers, listed, cli } = required;
 const available = providers.ok ? providers.value : [];
 const selection = selectedModel({ settings: required.settings, providers: available });
 const items = listed.ok ? listed.value.items : [];
 const runtimes = [...modelRuntimes(required), ...cli.runtimes.map(runtime => withSavedCliSelection({ runtime, cliSelections: required.cliSelections }))];
 const configured = { settings: required.settings, models: modelChoices({ declaration: selection.ok ? selection.value.declaration : available.find(provider => provider.id === required.settings.provider)?.declaration }), runtimes };
 if (required.settings.mode === 'cli') return cliReadiness({ configured, catalog: cli });
 if (required.settings.mode === 'sandbox') return { ok: true, value: { ...configured, ready: true, status: 'sandbox' } };
 // A saved model or effort the provider has since dropped must still load, so the user can pick another.
 if (!selection.ok) return { ok: true, value: { ...configured, ready: false, status: 'unavailable' } };
 if (!listed.ok || listed.value.cursor !== null) return { ok: true, value: { ...configured, ready: false, status: 'unavailable' } };
 return { ok: true, value: { ...configured, ...connectionReadiness({ settings: configured.settings, provider: selection.value.provider, items }) } };
}
function withSavedCliSelection({ runtime, cliSelections }: { runtime: CliCatalog['runtimes'][number]; cliSelections: CliSelections }) {
 const saved = runtime.runtimeId ? cliSelections[runtime.runtimeId] : undefined;
 if (!saved || saved.provider !== runtime.provider) return runtime;
 const { provider: _provider, ...savedSelection } = saved;
 return { ...runtime, savedSelection };
}
/** CLI readiness uses declared membership and the exact saved choice, independently of API keys. */
function cliReadiness(required: { configured: Pick<AssistantSettingsStatus, 'settings' | 'models' | 'runtimes'>; catalog: CliCatalog }): Outcome<AssistantSettingsStatus> {
 const selection = selectedCli({ settings: required.configured.settings, catalog: required.catalog });
 if (!selection.ok) {
  const { settings } = required.configured;
  const runtime = required.catalog.runtimes.find(item => item.runtimeId === settings.runtimeId && item.provider === settings.provider);
  return { ok: true, value: { ...required.configured, models: runtime?.models ?? [], ready: false, status: 'unavailable' } };
 }
 const runtime = selection.value.runtime;
 return { ok: true, value: { ...required.configured, models: runtime.models, ready: runtime.available, status: runtime.available ? 'ready' : 'unavailable' } };
}
/** Resolve connection metadata once; freezing never decrypts or chooses a different provider. */
function connectionReadiness(required: { settings: AssistantSettings; provider: string; items: IntegrationSummary[] }): Pick<AssistantSettingsStatus, 'settings' | 'ready' | 'status'> {
 const { provider, items, settings } = required;
 const candidates = items.filter(item => item.pluginId === provider && item.status !== 'disconnected' &&
  (settings.connectionId === null || item.connectionId === settings.connectionId));
 const saved = candidates.filter(item => item.status === 'saved');
 const eligible = saved.length ? saved : candidates;
 const connection = eligible.length === 1 ? eligible[0] : undefined;
 const status = connection?.status === 'saved' ? 'ready' : connection?.status === 'reconnect_required' ? 'reconnect_required' : 'disconnected';
 const frozen = status === 'ready' ? { ...settings, provider, connectionId: connection!.connectionId } : settings;
 return { settings: frozen, ready: status === 'ready', status };
}

/** Resolve only the saved mode before durable acceptance. Choice lists belong to Settings. */
async function runConfiguration(required: { context: CallContext; deps: Dependencies }): Promise<Outcome<RunConfiguration>> {
 const { context, deps } = required;
 const stored = await readStoredSettings({ context, db: deps.db });
 if (!stored.ok) return stored;
 const settings = stored.value.settings;
 if (settings.mode === 'sandbox') return { ok: true, value: { settings } };
 if (settings.mode === 'model') return modelRunConfiguration({ ...required, settings });
 const catalog = await readCliRuntimes({ context, addons: deps.addons, inventory: deps.cliInventory, settings, helperState: deps.helperState });
 if (catalog.helperIssue) return { ok: false, error: catalog.helperIssue };
 const selected = selectedCli({ settings, catalog, requireReady: true });
 return selected.ok ? { ok: true, value: { settings, cliLaunch: selected.value.launch } }
  : runtimeNotReady({ pending: selected.error.retryable });
}

function runtimeNotReady(required: { pending?: boolean } = {}): Outcome<never> {
 return { ok: false, error: { code: 'conflict', retryable: required.pending === true, message: required.pending
  ? 'Checking local CLI availability and sign-in status. Try again in a moment.' : 'Selected runtime is not ready. Review its availability and sign-in status in the picker.' } };
}

async function modelRunConfiguration(required: { context: CallContext; deps: Dependencies; settings: AssistantSettings }): Promise<Outcome<RunConfiguration>> {
 const { context, deps, settings } = required;
 const [providers, listed] = await Promise.all([
  runProviders({ context, addons: deps.addons, provider: settings.provider }),
  deps.integrations.list({ context, query: { limit: 100 } }),
 ]);
 if (!listed.ok || listed.value.cursor !== null) return runtimeNotReady();
 const available = await populateProviders({ context, providers, settings, saved: settings, directory: deps.directory, items: listed.value.items });
 const selection = selectedModel({ settings, providers: available });
 if (!selection.ok) return selection.error.code === 'invalid_input' ? selection : runtimeNotReady();
 const connection = connectionReadiness({ settings, provider: selection.value.provider, items: listed.value.items });
 return connection.ready ? { ok: true, value: { settings: connection.settings, protocol: selection.value.declaration.protocol } } : runtimeNotReady();
}

async function runProviders(required: { context: CallContext; addons?: Dependencies['addons']; provider?: string }) {
 const { context, addons, provider } = required;
 if (provider) {
  const match = await readProvider({ pluginId: provider, discovery: { state: async input => addons?.agentPluginState({ ...input, context }) ?? null } });
  return match ? [match] : [];
 }
 const providers = await readModelProviders(required);
 return providers.ok ? providers.value : [];
}

async function contextConfiguration(required: { context: CallContext; settings: AssistantSettings; deps: Dependencies }): Promise<Outcome<RunConfiguration>> {
 const { settings, deps } = required;
 const [cli, protocol] = await Promise.all([
  contextCli({ ...required, addons: deps.addons, inventory: deps.cliInventory, helperState: deps.helperState }),
  contextProtocol({ ...required, addons: deps.addons }),
 ]);
 if (!cli.ok) return cli;
 if (!protocol.ok) return protocol;
 return { ok: true, value: { settings, cliLaunch: cli.value, protocol: protocol.value } };
}
/** One current selected-plugin read supplies protocol; disappearing plugins make context unavailable. */
async function contextProtocol(required: { context: CallContext; settings: AssistantSettings; addons?: Dependencies['addons'] }): Promise<Outcome<ModelProtocol | undefined>> {
 const { settings, addons } = required;
 if (settings.mode !== 'model') return { ok: true, value: undefined };
 if (!settings.provider || !addons) return localFailure({ message: 'Model provider unavailable' });
 const state = await addons.agentPluginState({ context: required.context, pluginId: settings.provider });
 if (!state?.enabled) return localFailure({ message: 'Model provider unavailable' });
 const declaration = modelProviderSchema.safeParse(state.metadata.modelProvider);
 if (!declaration.success) return localFailure({ message: 'Model declaration unavailable' });
 const current = declaration.data.models.length ? declaration.data : retainSelection({ declaration: declaration.data, saved: settings });
 const selection = selectedModel({ settings, providers: [{ id: settings.provider, declaration: current }] });
 return selection.ok ? { ok: true, value: declaration.data.protocol } : selection;
}

/** Re-read activation/inventory before durable acceptance, then freeze policy with the conversation. */
async function contextCli(required: { context: CallContext; settings: AssistantSettings; addons?: Dependencies['addons']; inventory?: CliInventoryReader; helperState?: Dependencies['helperState'] }): Promise<Outcome<import('@open-marketing/contracts').CliLaunch | undefined>> {
 if (required.settings.mode !== 'cli') return { ok: true, value: undefined };
 const catalog = await readCliRuntimes(required);
 const selected = selectedCli({ settings: required.settings, catalog, requireReady: true });
 return selected.ok ? { ok: true, value: selected.value.launch } : selected;
}
