import { installedProvider } from './model-provider.fixture.js';
import { fork } from 'node:child_process';
import { once } from 'node:events';
import { conversationRuntime, restartTurnContext } from './conversation-runtime.fixture.js';
import { META_TOOLS } from '@jini-ai/mcp';
/** Written-only A2 persistence and real composed broker fixtures; no vendor traffic. */
import { describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import Database from 'better-sqlite3';
import { randomUUID } from 'node:crypto';
import { mkdtemp, mkdir, writeFile } from 'node:fs/promises';
import * as fs from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { removeStateRoot } from './state-root.js';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { ChatConversation } from '@jini-ai/chat/store';
import type { ChatMessage as JiniMessage } from '@jini-ai/chat';
import type { CallContext, Conversation, ModelProvider, Outcome, RunEvent, RunGrantMetadata } from '@open-marketing/contracts';
import { assistantSettingsStatusSchema, boundedJsonSchema, modelProviderSchema } from '@open-marketing/contracts';
import { readCliRuntimes, selectedCli, selectedProviderEnv } from '../src/cli-runtimes.js';
import type { CliInventory, AssistantSettings, AssistantSettingsStatus } from '@open-marketing/contracts';
import { emptyUsage } from '../src/model-protocols.js';
import { readSqlContactEmails } from '@open-marketing/contacts';
import { bindAudienceEmails } from '../src/composition/audience-emails.js';
import { compactChatHistoryOnStartup, createConversations, nameConversation, readAudienceEmailVisibility, warmCliDiscovery } from '../src/conversations.js';
import { writeOwnerLanguage } from '../src/owner-language.js';
import type { createAssistantRuns } from '../src/runs.js';
import { assistantRunUsage } from '../src/product-usage/capture.js';
import { runDeadlineMs } from '../src/run-limits.js';
import { bindModelCredentials, bootServer } from '../src/composition/index.js';
import { createNodeBootIo } from '../src/composition/serve.js';
import { readLocalOwner } from '../src/composition/local-auth.js';
import { assistantReadDefinitions, ownerSettingsDefinition } from '../src/om-tools/assistant.js';
import { handleOwnerRequest, type OwnerServices } from '../src/inbound/owner.js';
import type { ModelUpstream } from '../src/inbound/model.js';
import { createMemoryConfirmationExchange } from '@open-marketing/safety';
import { createOmTools } from '../src/om-tools.js';

const projectRoot = fileURLToPath(new URL('../../../', import.meta.url));
const context: CallContext = { scope: { ownerId: 'owner', workspaceId: 'workspace' }, principal: { kind: 'owner', ownerId: 'owner' }, correlationId: 'correlation', traceId: 'trace' };

it.each<{ label: string; change: Partial<AssistantSettings> }>([
 { label: 'full CLI access', change: { fullCliAccess: false } },
 { label: 'CLI capabilities', change: { cliCapabilities: { subagents: true } } },
 { label: 'CLI provider-key selection', change: { cliProviderKeys: { opencode: ['subq'] } } },
])('lets only an authenticated owner chat run change $label', async ({ change }) => {
 const { cliInventory, seen } = providerKeyFixture();
 const f = await fixture({ addons: cliAddons(), cliInventory });
 const clock = { now: () => 1000 };
 const ids = { next: () => 'fixture' };
 const observer = { observe() {} };
 const confirmations = createMemoryConfirmationExchange({ clock, ids, recordAnswer: async () => ({ ok: true, value: undefined }) });
 const agent = ({ runId }: { runId: string }): CallContext => ({ ...context, runId, principal: { kind: 'agent', agentInstanceId: 'fixture', runId } });
 const settings = { ...value({ result: await f.conversations.settings({ context }) }).settings, ...change };
 const name = 'om_assistant_settings_set';
 const isAuthenticatedOwnerRun = ({ context: caller }: { context: CallContext }) => caller.runId === 'owner-chat' || caller.runId === 'scheduled';
 const services = { conversations: f.conversations, isAuthenticatedOwnerRun } as OwnerServices;
 const definition = ownerSettingsDefinition({ services });
 const tools = createOmTools({ clock, observer, confirmations, isScheduledRun: ({ runId }) => runId === 'scheduled', definitions: async () => ({ ok: true, value: [definition] }), authorize: () => ({ ok: true, value: undefined }) });
 const call = { name, input: settings, operationId: 'change' };
 try {
  for (const caller of [agent({ runId: 'delegated' }), agent({ runId: 'scheduled' }), agent({ runId: 'open-mode' }),
   { ...context, principal: { kind: 'service' as const, serviceId: 'inbound' } }]) {
   expect(await tools.dispatch({ context: caller, call: { ...call, operationId: caller.runId ?? 'inbound' } })).toMatchObject({ ok: false, error: { code: 'forbidden' } });
  }
  expect(await tools.dispatch({ context, authenticatedOwner: false, call: { ...call, operationId: 'legacy-owner-settings' } }))
   .toMatchObject({ ok: true, value: { status: 'completed' } });
  expect(await tools.dispatch({ context: agent({ runId: 'owner-chat' }), call: { ...call, operationId: 'authorized' } }))
   .toMatchObject({ ok: true, value: { status: 'completed' } });
  expect(value({ result: await f.conversations.settings({ context }) }).settings).toMatchObject(change);
  if (change.cliProviderKeys) expect(seen.at(-1)).toEqual({ opencode: ['SUBQ_API_KEY'] });
  expect(await tools.card({ context, operationId: 'authorized' })).toEqual({ ok: true, value: null });
 } finally { await tools.dispose({}); f.close(); }
});

it('merges chat behavior across assistant and older settings writes', async () => {
 const f = await fixture({});
 const agent: CallContext = { ...context, runId: 'fixture', principal: { kind: 'agent', agentInstanceId: 'fixture', runId: 'fixture' } };
 const services = { conversations: f.conversations } as OwnerServices;
 const change = ownerSettingsDefinition({ services });
 const get = assistantReadDefinitions({ services }).find(tool => tool.name === 'om_assistant_settings_get')!;
 try {
  const defaults = value({ result: await f.conversations.settings({ context }) }).settings;
  expect(value({ result: await compactChatHistoryOnStartup({ context, db: f.sql }) })).toBe(true);
  value({ result: await change.invoke({ context: agent, input: { ...defaults, chatBehavior: { alwaysOn: false, stopOnClose: true } } }) });
  value({ result: await change.invoke({ context: agent, input: { ...defaults, chatBehavior: { compactHistory: false, multipleAgents: false } } }) });
  value({ result: await f.conversations.setSettings({ context, settings: defaults }) });
  expect(value({ result: await get.invoke({ context: agent, input: {} }) })).toMatchObject({
   settings: { chatBehavior: { alwaysOn: false, stopOnClose: true, compactHistory: false, multipleAgents: false } },
  });
  expect(value({ result: await compactChatHistoryOnStartup({ context, db: f.sql }) })).toBe(false);
  const observe = vi.fn();
  await compactChatHistoryOnStartup({ context, db: f.sql, observer: { observe } });
  expect(observe).toHaveBeenCalledWith(expect.objectContaining({ operation: 'server.boot.chat_history_compaction', outcome: 'disabled_by_setting' }));
  const changed = value({ result: await change.invoke({ context: agent, input: { ...defaults, model: 'stale',
   behaviorOnly: true, chatBehavior: { alwaysOn: true } } }) });
  expect(changed).toMatchObject({ settings: { model: defaults.model,
   chatBehavior: { alwaysOn: true, stopOnClose: true, compactHistory: false, multipleAgents: false } } });
  expect(await change.invoke({ context: agent, input: { ...defaults, cliCapabilities: { subagents: true } } }))
   .toMatchObject({ ok: false, error: { code: 'forbidden' } });
 } finally { f.close(); }
});

it('shows scoped audience emails only while the saved preference is enabled', async () => {
 const f = await fixture({ beforeChatUpgrade({ native }) {
  native.exec(readFileSync(new URL('../../../features/contacts/migrations/0001_contacts.sql', import.meta.url), 'utf8'));
  native.exec(`
   INSERT INTO contact_subject (owner_id,workspace_id,subject_id,created_at,erased) VALUES
      ('owner','workspace','canonical',0,0), ('owner','workspace','erased',0,1), ('owner','other','foreign',0,0);
   INSERT INTO contact_subject (owner_id,workspace_id,subject_id,created_at,merged_into) VALUES
      ('owner','workspace','merged',0,'canonical');
   INSERT INTO contact_identifier (owner_id,workspace_id,identifier_id,subject_id,kind,normalized_value,normalization_version,identifier_digest,key_version) VALUES
      ('owner','workspace','email','canonical','email','contact@example.test','v1','first','v1'),
      ('owner','workspace','other-email','canonical','email','second@example.test','v1','second','v1'),
      ('owner','workspace','retired','canonical','email',NULL,'v1','retired','v1'),
      ('owner','workspace','erased-email','erased','email','erased@example.test','v1','erased','v1'),
      ('owner','other','foreign-email','foreign','email','foreign@example.test','v1','foreign','v1');`);
 } });
 const agent: CallContext = { ...context, principal: { kind: 'agent', agentInstanceId: 'fixture', runId: 'fixture' } };
 const read = vi.fn<Parameters<typeof bindAudienceEmails>[0]['read']>((input, options) => readSqlContactEmails({ ...input, uow: f.unit }, options));
 const audienceEmails = bindAudienceEmails({ visible: input => readAudienceEmailVisibility({ ...input, db: f.sql }), read });
 const services = { conversations: f.conversations, audienceEmails } as OwnerServices;
 const set = ownerSettingsDefinition({ services });
 const get = assistantReadDefinitions({ services }).find(tool => tool.name === 'om_assistant_settings_get')!;
 const request = { method: 'POST', path: '/api/audience/emails', body: { subjectIds: ['merged', 'erased', 'foreign', 'missing'] } } as const;
 const display = () => handleOwnerRequest({ context, services, request });
 try {
  const { settings } = value({ result: await f.conversations.settings({ context }) });
  expect(await display()).toMatchObject({ status: 200, body: { ok: true, value: { enabled: false } } });
  expect(read).not.toHaveBeenCalled();

  const input = { ...settings, behaviorOnly: true, chatBehavior: { showContactEmails: true } };
  value({ result: await set.invoke({ context: agent, input }) });
  expect(await get.invoke({ context: agent, input: {} })).toMatchObject({ ok: true, value: { settings: { chatBehavior: { showContactEmails: true } } } });
  expect(await display()).toMatchObject({ status: 200, headers: { 'cache-control': 'private, no-store' },
   body: { ok: true, value: { enabled: true, items: [{ subjectId: 'merged', email: 'contact@example.test' }] } } });
  expect(await handleOwnerRequest({ context: agent, services, request })).toMatchObject({ status: 403 });
  expect(read).toHaveBeenCalledTimes(1);

  value({ result: await set.invoke({ context: agent, input: { ...input, chatBehavior: { showContactEmails: false } } }) });
  expect(await display()).toMatchObject({ body: { ok: true, value: { enabled: false } } });
  expect(read).toHaveBeenCalledTimes(1);
 } finally { f.close(); }
});

it('reports a lost inventory response as retryable by Rescan without claiming discovery is running', async () => {
 const calls: (boolean | undefined)[] = [];
 const f = await fixture({ addons: cliAddons(), async cliInventory({ refresh }) {
  calls.push(refresh);
  if (!refresh && calls.length === 1) throw new Error('Fixture transport disconnected during discovery');
  return { ok: true, value: cliInventoryFixture() };
 } });
 try {
  const services = { conversations: f.conversations } as OwnerServices;
  const read = (query: Record<string, string>) => handleOwnerRequest({ context, services, request: { method: 'GET', path: '/api/assistant/settings', query } });
  const cold = await read({});
  const rescan = await read({ refresh: 'true' });
  expect(calls).toEqual([false, true]);
  expect(cold.body).toMatchObject({ value: { runtimes: expect.arrayContaining([expect.objectContaining({ id: 'cli:codex', discoveryPending: false, diagnostic: expect.stringContaining('discovery is unavailable') })]) } });
  expect(rescan.body).toMatchObject({ value: { runtimes: expect.arrayContaining([expect.objectContaining({ id: 'cli:codex', available: true })]) } });
 } finally { f.close(); }
});

it('keeps launch evidence scoped, redacted and within the catalog envelope', async () => {
 const launches = ['first', 'second', 'third'].map(runId => ({ runId, runtimeId: 'fixture', executable: 'fixture', argv: Array<string>(15).fill('x'.repeat(2000)) }));
 const f = await fixture({ cliInventory: async () => ({ ok: true, value: { runtimes: [], launches } }) });
 try {
  const services = { conversations: f.conversations } as OwnerServices;
  const tool = assistantReadDefinitions({ services }).find(definition => definition.name === 'om_assistant_cli_launches')!;
  const runId = 'first';
  const agent: CallContext = { ...context, runId, principal: { kind: 'agent', agentInstanceId: 'fixture', runId } };
  expect(await tool.invoke({ context: agent, input: {} })).toEqual({ ok: true, value: [launches[0]] });
  expect(await tool.invoke({ context, input: {} })).toEqual({ ok: true, value: [launches[2], launches[1]] });
  expect(await handleOwnerRequest({ services, context, request: { method: 'GET', path: '/api/assistant/cli-launches' } })).toMatchObject({ body: { ok: true, value: launches } });
 } finally { f.close(); }
});
function value<T>(required: { result: Outcome<T> }): T { if (!required.result.ok) throw new Error(required.result.error.message); return required.result.value; }

/** Reuse provider manifests as declaration fixtures; the catalog/state doubles never access keys. */
const providerDeclarations: Record<string, ModelProvider> = Object.fromEntries(['anthropic', 'openai', 'google'].map(id => {
 return [id, installedProvider({ provider: id })];
}));
function modelAddons(required: { providers: Record<string, ModelProvider> }): NonNullable<Parameters<typeof createConversations>[0]['addons']> {
 return { addons: { async list() { return { ok: true, value: { items: Object.entries(required.providers).map(([id, declaration]) => ({
  id, kind: 'agent-plugin' as const, name: declaration.label, description: '', version: '1', enabled: true, revision: 'fixture-revision' })), cursor: null } }; } },
  async agentPluginState({ pluginId }) {
   const declaration = required.providers[pluginId];
   return declaration ? { enabled: true, admitted: true, bundled: false, revision: 'fixture-revision', metadata: { provides: ['model'], modelProvider: declaration }, capabilities: [] } : null;
  } };
}

type ConversationStoreFactory = Parameters<typeof createConversations>[0]['stores'];

/** Owner-bound in-memory transcript double. The same suite below exercises the real Jini SQLite adapter. */
function memoryStores(required: { now(): number }): ConversationStoreFactory {
 const conversations = new Map<string, { scope: string; conversation: ChatConversation; messages: JiniMessage[] }>();
 return ({ scope }) => {
  const key = JSON.stringify(scope);
  const owned = (input: { id: string }) => { const row = conversations.get(input.id); return row?.scope === key ? row : undefined; };
  const store: ReturnType<ConversationStoreFactory> = {
   async list() { return [...conversations.values()].filter(row => row.scope === key).map(row => row.conversation); },
   async get(input) { return owned(input)?.conversation ?? null; },
   async create(input) {
    if (conversations.has(input.id)) throw new Error('Duplicate conversation');
    const conversation = { id: input.id, title: input.title ?? null, titleSource: input.titleSource ?? 'fallback', messageCount: 0, createdAt: required.now(), updatedAt: required.now() };
    conversations.set(input.id, { scope: key, conversation, messages: [] }); return conversation;
   },
   async rename(input) { const row = owned(input); if (!row) return null; row.conversation = { ...row.conversation, title: input.title }; return row.conversation; },
   async touch() {}, async delete(input) { if (owned(input)) conversations.delete(input.id); },
   async messages(input) { return structuredClone(owned({ id: input.conversationId })?.messages ?? []); },
   async appendMessage(input) {
    const row = owned({ id: input.conversationId }); if (!row) return null;
    const index = row.messages.findIndex(message => message.id === input.message.id);
    if (index < 0) row.messages.push(structuredClone(input.message)); else row.messages[index] = structuredClone(input.message);
    return structuredClone(input.message);
   },
   async pageConversations(_input, options) { return { items: (await store.list()).slice(0, options?.limit ?? 50) }; },
   async pageMessages(input, options) { return { items: (await store.messages(input)).slice(0, options?.limit ?? 50) }; },
   history: { async list() { return { items: [], nextCursor: null }; }, async read(input, options) {
    const messages = await store.messages({ conversationId: input.chatId });
    return { messages: messages.slice(-(options?.limit ?? 50)).map((message, position) => ({ ...message, position })), hasMore: messages.length > (options?.limit ?? 50) };
   } },
  };
  return store;
 };
}
async function fixture(required: { filename?: string; reopen?: boolean; adapter?: 'memory' | 'sqlite'; integrations?: Parameters<typeof createConversations>[0]['integrations']; addons?: Parameters<typeof createConversations>[0]['addons'] | null; cliInventory?: Parameters<typeof createConversations>[0]['cliInventory']; closeLiveChat?: Parameters<typeof createConversations>[0]['closeLiveChat']; beforeChatUpgrade?(required: { native: Database.Database }): void; observeRun?: Parameters<typeof createAssistantRuns>[0]['observeRun']; reportDeadline?: Parameters<typeof createAssistantRuns>[0]['reportDeadline'] } = {}) {
 const addons = required.addons === null ? undefined : required.addons ?? modelAddons({ providers: providerDeclarations });
 return conversationRuntime({ ...required, context, addons, ...(required.adapter === 'memory' ? { stores: memoryStores({ now: () => 1000 }) } : {}) });
}

it('lists conversations saved before the Jini 0.7.4 schema upgrade', async () => {
 const f = await fixture({ beforeChatUpgrade({ native }) {
  native.prepare(`INSERT INTO ai_chats (id, scope_id, owner_kind, owner_id, title, title_source, created_at, updated_at)
    VALUES ('legacy-chat', ?, 'user', ?, 'Existing chat', 'manual', 1000, 1000)`).run(context.scope.workspaceId, context.scope.ownerId);
 } });
 try {
  const list = value({ result: await f.conversations.list({ context, query: { limit: 50 } }) });
  expect(list.items).toMatchObject([{ conversationId: 'legacy-chat', title: 'Existing chat' }]);
 } finally { f.close(); }
});

it.each([{ locale: 'es' }, { locale: undefined }])('builds model context for locale $locale', async ({ locale }) => {
 const f = await fixture({});
 try {
  if (locale) value({ result: await writeOwnerLanguage({ db: f.sql, scope: context.scope, locale }) });
  const { conversationId } = value({ result: await f.conversations.create({ context }) });
  const settings = { mode: 'sandbox' as const, model: 'sandbox', connectionId: null };
  const snapshot = value({ result: await f.conversations.modelContext({ context, conversationId, settings }) });
  expect(snapshot.locale).toBe(locale ?? 'en');
 } finally { f.close(); }
});

it('accepts the next message in a chat of long replies and keeps the whole saved chat', async () => {
 const f = await fixture({});
 try {
  const { conversationId } = value({ result: await f.conversations.create({ context }) });
  const store = f.conversations.store({ context });
  for (const id of ['first', 'second', 'third']) await store.appendMessage({ conversationId, message: { id, role: 'assistant', content: '語'.repeat(44_000) } });
  value({ result: await f.runs.start({ context, prompt: 'next', conversationId, async launch(input) { return { ok: true, value: { ...input, status: 'pending' as const } }; } }) });
  const saved = value({ result: await f.conversations.read({ context, conversationId, query: { limit: 100 } }) }).messages;
  expect(saved.slice(0, 3).map(message => message.text.length)).toEqual([44_000, 44_000, 44_000]);
 } finally { f.close(); }
});

for (const adapter of ['memory', 'sqlite'] as const) describe('owner transcript / ' + adapter, () => {
 it('history is scoped, and repeated stable message IDs replace one turn', async () => {
  const f = await fixture({ adapter });
  try {
   const chat = value({ result: await f.conversations.create({ context }) });
   const store = f.conversations.store({ context });
   await store.appendMessage({ conversationId: chat.conversationId, message: { id: 'question', role: 'user', content: 'original' } });
   await store.appendMessage({ conversationId: chat.conversationId, message: { id: 'question', role: 'user', content: 'updated' } });
   expect(value({ result: await f.conversations.read({ context, conversationId: chat.conversationId, query: { limit: 100 } }) }).messages).toMatchObject([{ id: 'question', role: 'user', text: 'updated' }]);
   const foreign = { ...context, scope: { ...context.scope, workspaceId: 'other' } };
   expect(value({ result: await f.conversations.list({ context: foreign, query: { limit: 100 } }) }).items).toEqual([]);
   expect(await f.conversations.read({ context: foreign, conversationId: chat.conversationId, query: { limit: 100 } })).toMatchObject({ ok: false, error: { code: 'forbidden' } });
   expect(await f.conversations.store({ context: foreign }).appendMessage({ conversationId: chat.conversationId, message: { id: 'foreign', role: 'user', content: 'forged' } })).toBeNull();
  } finally { f.close(); }
 });
 it('defaults to labeled Sandbox and reports unready configured model without falling back', async () => {
  const f = await fixture({ adapter });
  try {
   expect(value({ result: await f.conversations.settings({ context }) })).toMatchObject({ settings: { mode: 'sandbox', model: 'sandbox' }, ready: true, status: 'sandbox' });
   expect(value({ result: await f.conversations.setSettings({ context, settings: { mode: 'model', model: 'claude-opus-5-5', connectionId: null } }) })).toMatchObject({ ready: false, status: 'disconnected' });
   let launched = false;
   const result = await f.runs.start({ context, prompt: 'fixture', async launch() { launched = true; return { ok: true, value: { runId: 'wrong', status: 'pending' } }; } });
   expect(result.ok).toBe(false); expect(launched).toBe(false);
  } finally { f.close(); }
 });
});

it.each(['sandbox', 'ready', 'reconnect_required', 'disconnected', 'unavailable'] as const)('returns configured choices with settings status %s', async status => {
 const f = await fixture({ integrations: { async list() {
  if (status === 'unavailable') return { ok: false, error: { code: 'unavailable', message: 'fixture outage', retryable: false } };
  return { ok: true, value: { items: [{ pluginId: 'anthropic', connectionId: 'fixture', status: status === 'ready' ? 'saved' : 'reconnect_required' }], cursor: null } };
 } } });
 try {
  const mode = status === 'sandbox' ? 'sandbox' : 'model'; const connectionId = status === 'disconnected' ? 'missing' : 'fixture';
  const current = value({ result: await f.conversations.setSettings({ context, settings: { mode, model: 'claude-opus-5-5', connectionId } }) });
  expect(current.status).toBe(status);
  expect(current.models?.map(({ id, label }) => ({ id, label }))).toEqual(providerDeclarations.anthropic.models.map(({ id, label }) => ({ id, label })));
  for (const model of current.models!) expect((await f.conversations.setSettings({ context, settings: { ...current.settings, model: model.id } })).ok).toBe(true);
  if (mode === 'model') expect(await f.conversations.setSettings({ context, settings: { ...current.settings, provider: 'anthropic', model: 'unknown' } })).toMatchObject({ ok: false, error: { code: 'invalid_input' } });
  value({ result: await f.conversations.setSettings({ context, settings: current.settings }) });
  const saved = value({ result: await f.conversations.settings({ context }) });
  expect(saved.settings.model).toBe('claude-opus-5-5'); expect(assistantSettingsStatusSchema.safeParse(saved).success).toBe(true);
 } finally { f.close(); }
});

it('still reads saved settings whose effort the provider no longer offers', async () => {
 const f = await fixture({});
 try {
  const settings = { mode: 'model' as const, provider: 'anthropic', model: 'claude-opus-5-5', effort: 'retired-effort', connectionId: null };
  await f.sql.query({ text: 'INSERT INTO om_assistant_settings(owner_id,workspace_id,settings_json) VALUES ($1,$2,$3) ON CONFLICT(owner_id,workspace_id) DO UPDATE SET settings_json=excluded.settings_json',
   values: [context.scope.ownerId, context.scope.workspaceId, JSON.stringify(settings)] });
  const read = value({ result: await f.conversations.settings({ context }) });
  expect(read).toMatchObject({ settings, ready: false, status: 'unavailable' });
  expect(read.models?.map(model => model.id)).toContain('claude-opus-5-5');
 } finally { f.close(); }
});

it('bounds strict model choices and accepts settings responses without choices', () => {
 const status = { settings: { mode: 'sandbox', model: 'fixture', connectionId: null }, ready: true, status: 'sandbox' };
 const choice = { id: 'fixture', label: 'Fixture' };
 expect(assistantSettingsStatusSchema.safeParse(status).success).toBe(true);
 expect(assistantSettingsStatusSchema.safeParse({ ...status, models: Array(64).fill(choice) }).success).toBe(true);
 for (const models of [Array(65).fill(choice), [{ ...choice, id: '' }], [{ ...choice, label: '' }], [{ ...choice, label: 'x'.repeat(81) }], [{ ...choice, extra: true }]]) {
  expect(assistantSettingsStatusSchema.safeParse({ ...status, models }).success).toBe(false);
 }
});

async function accepted(required: { f: Awaited<ReturnType<typeof fixture>> }) {
 const receipt = value({ result: await required.f.runs.start({ context, prompt: 'question', async launch(input) {
  const messages = await required.f.conversations.store({ context }).messages({ conversationId: input.conversationId });
  expect(messages.map(message => [message.role, message.content])).toEqual([['user', 'question'], ['assistant', '']]);
  return { ok: true, value: { runId: input.runId, status: 'pending', expiresAt: input.expiresAt, conversationId: input.conversationId, mode: input.mode } };
 } }) });
 return receipt;
}

it('returns a pollable run receipt while generated title storage is pending', async () => {
 const f = await fixture({});
 const title = Promise.withResolvers<null>();
 const store = f.conversations.store;
 const rename = vi.fn(() => title.promise);
 vi.spyOn(f.conversations, 'store').mockImplementation(input => ({ ...store(input), rename }));
 const launch = vi.fn(async ({ runId, conversationId }: { runId: string; conversationId: string }) => ({ ok: true as const, value: { runId, conversationId, status: 'pending' as const } }));
 const runs: NonNullable<OwnerServices['runs']> = { start: (input, options) => f.runs.start({ ...input, ...options, launch }),
  events: f.runs.events, cancel: async () => { throw new Error('Fixture does not cancel'); } };
 const services = { runs } as OwnerServices;
 const started = handleOwnerRequest({ context, services, request: { method: 'POST', path: '/api/runs', body: { prompt: 'Fixture title' } } });
 try {
  await vi.waitFor(() => expect(launch).toHaveBeenCalledOnce());
  const [{ runId, conversationId }] = launch.mock.calls[0];
  expect(await started).toMatchObject({ status: 200, body: { value: { runId, conversationId, status: 'pending' } } });
  await vi.waitFor(() => expect(rename).toHaveBeenCalledOnce());
  const events = await handleOwnerRequest({ context, services, request: { method: 'GET', path: '/api/runs/' + runId + '/events' } });
  expect(events).toMatchObject({ status: 200, body: { value: { runId, status: 'running' } } });
 } finally { title.resolve(null); await started; f.close(); }
});

function event(required: { runId: string; sequence: number; kind: RunEvent['kind']; text?: string }): RunEvent {
 return { protocolVersion: 1, eventId: 'event-' + required.sequence, runId: required.runId, sequence: required.sequence, correlationId: context.correlationId, traceId: context.traceId, kind: required.kind,
  payload: required.kind === 'delta' ? { text: required.text ?? 'partial' } : {} };
}
it('returns the saved chart on conversation read and scopes the source events', async () => {
 const f = await fixture();
 try {
  const { runId, conversationId } = await accepted({ f });
  const surfaceId = 'chart-surface';
  const operationId = 'render-operation';
  const chart = { id: 'root', component: 'chart.spec', spec: {
   kind: 'bar', categoryKey: 'channel', data: [{ channel: 'Search', clicks: 23 }], series: [{ key: 'clicks' }],
  } };
  value({ result: await f.runs.record({ context, event: { ...event({ runId, sequence: 1, kind: 'tool_requested' }),
   payload: { type: 'tool_requested', call: { operationId, name: 'assistant_render_ui', input: { components: [chart] } } },
  } }) });
  value({ result: await f.runs.record({ context, event: { ...event({ runId, sequence: 2, kind: 'tool_result' }),
   payload: { type: 'tool_result', operationId, result: { status: 'completed', output: {
    surfaceId, runId, invocationId: 'invocation', frontendSessionId: 'frontend', status: 'rendered',
    placement: 'chat', charts: [{ renderer: 'fixture' }],
   } } },
  } }) });
  value({ result: await f.runs.record({ context, event: event({ runId, sequence: 3, kind: 'ended' }) }) });
  expect(await f.eventReads.chartOperations({ ...context.scope, workspaceId: 'other-workspace', conversationId: conversationId! })).toEqual([]);
  const history = value({ result: await f.conversations.read({ context, conversationId: conversationId!, query: { limit: 100 } }) });
  expect(history.surfaces).toEqual([expect.objectContaining({ surfaceId, runId, messages: [
   expect.objectContaining({ createSurface: expect.objectContaining({ surfaceId }) }),
   { version: 'v1.0', updateComponents: { surfaceId, components: [chart] } },
  ] })]);
 } finally { f.close(); }
});
it('returns headline cards and data tables with the charts, in the order they were drawn', async () => {
 const f = await fixture();
 try {
  const { runId, conversationId } = await accepted({ f });
  const card = [{ id: 'root', component: 'shadcn.card', title: '$1,240', description: 'Spend this week', content: 'Up on last week.' }];
  const chart = [{ id: 'root', component: 'chart.spec', spec: { kind: 'bar', categoryKey: 'channel', data: [{ channel: 'Search', clicks: 23 }], series: [{ key: 'clicks' }] } }];
  const table = [{ id: 'root', component: 'shadcn.data-table', columns: [{ key: 'campaign', label: 'Campaign' }], rows: [{ campaign: 'Launch' }] }];
  const renders = [{ components: card }, { components: chart, charts: [{ renderer: 'fixture' }] }, { components: table, charts: [] }];
  for (const [index, { components, charts }] of renders.entries()) {
   const operationId = 'render-' + index;
   value({ result: await f.runs.record({ context, event: { ...event({ runId, sequence: index * 2 + 1, kind: 'tool_requested' }),
    payload: { type: 'tool_requested', call: { operationId, name: 'assistant_render_ui', input: { components } } } } }) });
   value({ result: await f.runs.record({ context, event: { ...event({ runId, sequence: index * 2 + 2, kind: 'tool_result' }),
    payload: { type: 'tool_result', operationId, result: { status: 'completed', output: { surfaceId: 'surface-' + index, runId, invocationId: 'invocation-' + index,
     frontendSessionId: 'frontend', status: 'rendered', placement: 'playground', ...(charts ? { charts } : {}) } } } } }) });
  }
  value({ result: await f.runs.record({ context, event: event({ runId, sequence: 7, kind: 'ended' }) }) });
  const history = value({ result: await f.conversations.read({ context, conversationId: conversationId!, query: { limit: 100 } }) });
  expect(history.surfaces).toEqual(renders.map(({ components }, index) => expect.objectContaining({ surfaceId: 'surface-' + index, runId, messages: [
   expect.objectContaining({ createSurface: expect.objectContaining({ surfaceId: 'surface-' + index }) }),
   { version: 'v1.0', updateComponents: { surfaceId: 'surface-' + index, components } },
  ] })));
  expect(history.omittedChartRunIds).toBeUndefined();
 } finally { f.close(); }
});
it('still opens a saved chat and replays its chart after engine records are removed', async () => {
 const f = await fixture();
 try {
  const { runId, history } = await drawnCharts({ f, count: 1, rows: 1 });
  expect(history.surfaces).toHaveLength(1);
  f.native.prepare('DELETE FROM jini_event_log_entries WHERE run_id=?').run(runId);
  f.native.prepare('DELETE FROM om_assistant_runs WHERE run_id=?').run(runId);
  const saved = await f.conversations.read({ context, conversationId: history.conversation.conversationId, query: { limit: 100 } });
  expect(saved).toEqual({ ok: true, value: history });
  expect(await f.runs.events({ context, runId, after: 0 })).toMatchObject({
   ok: true, value: { status: 'completed', events: [expect.anything(), expect.anything(), expect.anything()] },
  });
 } finally { f.close(); }
});

/** Draw charts in one accepted run, the way the live run records them. */
async function drawnCharts({ f, count, rows }: { f: Awaited<ReturnType<typeof fixture>>; count: number; rows: number }) {
 const { runId, conversationId } = await accepted({ f });
 const data = Array.from({ length: rows }, (_, index) => ({ channel: index + '-' + 'x'.repeat(60), clicks: index }));
 const chart = { id: 'root', component: 'chart.spec', spec: { kind: 'bar', categoryKey: 'channel', data, series: [{ key: 'clicks' }] } };
 for (let index = 0; index < count; index++) {
  const operationId = 'render-' + index;
  value({ result: await f.runs.record({ context, event: { ...event({ runId, sequence: index * 2 + 1, kind: 'tool_requested' }),
   payload: { type: 'tool_requested', call: { operationId, name: 'assistant_render_ui', input: { components: [chart] } } } } }) });
  value({ result: await f.runs.record({ context, event: { ...event({ runId, sequence: index * 2 + 2, kind: 'tool_result' }),
   payload: { type: 'tool_result', operationId, result: { status: 'completed', output: { surfaceId: 'chart-' + index, runId, invocationId: 'invocation-' + index,
    frontendSessionId: 'frontend', status: 'rendered', placement: 'chat', charts: [{ renderer: 'fixture' }] } } } } }) });
 }
 value({ result: await f.runs.record({ context, event: event({ runId, sequence: count * 2 + 1, kind: 'ended' }) }) });
 return { runId, history: value({ result: await f.conversations.read({ context, conversationId: conversationId!, query: { limit: 100 } }) }) };
}
it('reads saved tool steps after the engine event records are removed', async () => {
 const f = await fixture();
 try {
  const { runId, conversationId } = await accepted({ f });
  const operationId = 'read-records';
  value({ result: await f.runs.record({ context, event: { ...event({ runId, sequence: 1, kind: 'tool_requested' }),
   payload: { type: 'tool_requested', call: { operationId, name: 'read_records', input: {} } } } }) });
  value({ result: await f.runs.record({ context, event: { ...event({ runId, sequence: 2, kind: 'tool_result' }),
   payload: { type: 'tool_result', operationId, result: { status: 'completed', output: {
    rows: [{ spendMicros: '9007199254740993', spend: 4, password: 'private', body: 'private' }], csv: 'private'.repeat(2000),
    files: [{ libraryId: 'asset', name: 'chart.csv', reference: 'LIB:asset', path: '/api/media/asset/content' },
     { name: 'private', url: 'https://example.com' }] } } } } }) });
  value({ result: await f.runs.record({ context, event: event({ runId, sequence: 3, kind: 'ended' }) }) });
  f.native.prepare('DELETE FROM jini_event_log_entries WHERE run_id = ?').run(runId);
  f.native.prepare('DELETE FROM jini_event_log_runs WHERE run_id = ?').run(runId);
  f.native.prepare('DELETE FROM om_assistant_runs WHERE run_id = ?').run(runId);
  const history = value({ result: await f.conversations.read({ context, conversationId: conversationId!, query: { limit: 10 } }) });
  expect(history.messages.at(-1)).toMatchObject({ toolSteps: [
   { kind: 'request', operationId, name: 'read_records' },
   { kind: 'result', operationId, status: 'completed', preview: {
    columns: ['spendMicros', 'spend'], rows: [{ spendMicros: '9007199254740993', spend: 4 }], files: [{ name: 'chart.csv', url: '/api/media/asset/content' }] } },
  ] });
  expect(JSON.stringify(history.messages)).not.toContain('private');
 } finally { f.close(); }
});
it('restores all 30 charts of a long chat', async () => {
 const f = await fixture();
 try {
  const { history } = await drawnCharts({ f, count: 30, rows: 2 });
  expect(history.surfaces?.map(surface => surface.surfaceId)).toEqual(Array.from({ length: 30 }, (_, index) => 'chart-' + index));
  expect(history.omittedChartRunIds).toBeUndefined();
 } finally { f.close(); }
});
it('keeps the newest charts under the browser limit and names the run whose older charts are missing', async () => {
 const f = await fixture();
 try {
  const { runId, history } = await drawnCharts({ f, count: 40, rows: 100 });
  const restored = history.surfaces?.length ?? 0;
  expect(restored).toBeGreaterThan(0); expect(restored).toBeLessThan(40);
  expect(history.surfaces?.at(-1)?.surfaceId).toBe('chart-39');
  expect(history.omittedChartRunIds).toEqual([runId]);
  expect(Buffer.byteLength(JSON.stringify({ ok: true, value: history }))).toBeLessThanOrEqual(256 * 1024);
 } finally { f.close(); }
});
it('saves and names a chat from what the person typed, while this turn keeps the composer hints', async () => {
 const f = await fixture();
 const typed = 'Plan the spring launch';
 const prompt = 'Use the skill “Launch plan”.\n\n' + typed;
 try {
  const receipt = value({ result: await f.runs.start({ context, prompt, typed, async launch(input) {
   const scope = await f.runs.localImportScope({ context: { ...context, principal: { kind: 'agent', agentInstanceId: 'fixture-agent', runId: input.runId } } });
   expect(scope?.prompt).toBe(prompt);
   return { ok: true, value: { runId: input.runId, status: 'pending', expiresAt: input.expiresAt, conversationId: input.conversationId, mode: input.mode } };
  } }) });
  const store = f.conversations.store({ context });
  const messages = await store.messages({ conversationId: receipt.conversationId! });
  expect(messages[0]).toMatchObject({ role: 'user', content: typed });
  await vi.waitFor(async () => expect((await store.get({ id: receipt.conversationId! }))?.title).toBe(typed));
 } finally { f.close(); }
});
it('Jini commits acceptance before launch; exact duplicates persist once, changed duplicates and gaps fail', async () => {
 const f = await fixture();
 try {
  const receipt = await accepted({ f }); const first = event({ runId: receipt.runId, sequence: 1, kind: 'started' });
  value({ result: await f.runs.record({ context, event: first }) }); value({ result: await f.runs.record({ context, event: first }) });
  expect(await f.runs.record({ context, event: { ...first, payload: { forged: true } } })).toMatchObject({ ok: false, error: { code: 'conflict' } });
  expect(await f.runs.record({ context, event: event({ runId: receipt.runId, sequence: 3, kind: 'delta' }) })).toMatchObject({ ok: false, error: { code: 'conflict' } });
  expect(value({ result: await f.runs.events({ context, runId: receipt.runId, after: 0 }) }).events).toEqual([first]);
  expect(f.native.prepare('SELECT cursor, event, data, dedupe_key FROM jini_event_log_entries WHERE run_id=?').all(receipt.runId))
   .toEqual([{ cursor: 1, event: 'started', data: JSON.stringify(first), dedupe_key: first.eventId }]);
 } finally { f.close(); }
});
it('restores the user turn after a process kill at dispatch and deduplicates a resend', async () => {
 const directory = await mkdtemp(join(tmpdir(), 'om-chat-crash-'));
 const filename = join(directory, 'chat.sqlite');
 try {
  const child = fork(fileURLToPath(new URL('./conversation-crash.fixture.ts', import.meta.url)), [filename], {
   execArgv: ['--import', 'tsx'], timeout: 45000,
  });
  const exited = once(child, 'exit');
  try {
   const [ready] = await Promise.race([once(child, 'message'), exited]);
   expect(ready).toBe('ready');
   // Start the dispatch deadline only after the child has loaded code and opened its database.
   const crashed = once(child, 'exit', { signal: AbortSignal.timeout(15000) });
   child.send('send');
   expect(await crashed).toEqual([null, 'SIGKILL']);
  } finally {
   child.kill();
   await exited;
  }
  const f = await fixture({ filename, reopen: true });
  try {
   const context = restartTurnContext;
   value({ result: await f.runs.initialize({ context }) });
   const before = value({ result: await f.conversations.list({ context, query: { limit: 25 } }) });
   expect(before.items).toHaveLength(1);
   const { conversationId } = before.items[0];
   const read = async () => value({ result: await f.conversations.read({ context, conversationId, query: { limit: 25 } }) }).messages;
   const saved = await read();
   expect(saved.filter(message => message.role === 'user').map(message => message.text)).toEqual(['Restart question']);
   const runId = saved.find(message => message.role === 'assistant')?.runId;
   expect(runId).toBeTruthy();
   const launch = vi.fn(async (input: { runId: string }) => ({ ok: true as const, value: { ...input, status: 'pending' as const } }));
   const resent = value({ result: await f.runs.start({ context: { ...context, traceId: 'new-trace' }, prompt: 'Restart question', launch }) });
   expect(resent).toMatchObject({ runId, conversationId });
   expect(launch).not.toHaveBeenCalled();
   expect(value({ result: await f.conversations.list({ context, query: { limit: 25 } }) }).items).toHaveLength(1);
   expect(await read()).toEqual(saved);
  } finally { f.close(); }
 } finally { await removeStateRoot({ path: directory }); }
}, 50000);

it('rejects changed text and attachments sent with an accepted delivery ID', async () => {
 const f = await fixture();
 const launch = vi.fn(async (input: { runId: string }) => ({ ok: true as const, value: { ...input, status: 'pending' as const } }));
 const request = { context: restartTurnContext, prompt: 'Full question', typed: 'Question', launch };
 try {
  value({ result: await f.runs.start(request) });
  for (const change of [{ prompt: 'Changed' }, { typed: 'Changed' },
   { attachments: [{ kind: 'file' as const, path: 'another', name: 'other.txt', size: 1 }] }]) {
   expect(await f.runs.start({ ...request, ...change })).toMatchObject({ ok: false, error: { code: 'conflict' } });
  }
  expect(launch).toHaveBeenCalledOnce();
 } finally { f.close(); }
});

it('finds an accepted Studio delivery written before durable delivery keys', async () => {
 const f = await fixture();
 const context = restartTurnContext;
 const launch = vi.fn(async (input: { runId: string; conversationId: string }) => ({ ok: true as const, value: { ...input, status: 'pending' as const } }));
 try {
  const request = { prompt: 'Existing question', launch };
  const older = value({ result: await f.runs.start({ ...request, context: { ...context, correlationId: 'legacy' } }) });
  // Prior Studio rows used a random run ID and prefixed the user message with the delivery correlation.
  f.native.prepare("UPDATE ai_chat_messages SET id = ? WHERE role = 'user' AND conversation_id = ?")
   .run(context.correlationId + ':' + older.runId, older.conversationId);
  f.native.prepare('UPDATE om_assistant_runs SET context_json = ? WHERE run_id = ?').run(JSON.stringify(context), older.runId);
  const beforeAccept = vi.fn(() => { throw new Error('Unexpected fresh admission'); });
  const repeated = value({ result: await f.runs.start({ ...request, context, beforeAccept }) });
  expect(beforeAccept).not.toHaveBeenCalled();
  expect(repeated).toMatchObject({ runId: older.runId, conversationId: older.conversationId });
  expect(launch).toHaveBeenCalledOnce();
 } finally { f.close(); }
});

it('replays an accepted Studio delivery after the engine rows have been retired', async () => {
 const f = await fixture();
 const context = restartTurnContext;
 const launch = vi.fn(async (input: { runId: string; conversationId: string }) => ({ ok: true as const, value: { ...input, status: 'pending' as const } }));
 const request = { context, prompt: 'Saved question', launch };
 try {
  const receipt = value({ result: await f.runs.start(request) });
  const ended = { ...event({ runId: receipt.runId, sequence: 1, kind: 'ended' }), correlationId: context.correlationId, traceId: context.traceId };
  value({ result: await f.runs.record({ context, event: ended }) });
  f.native.prepare(`INSERT INTO om_retired_run SELECT run_id,owner_id,workspace_id,?,conversation_id,message_id,expires_at,'sandbox','[]'
   FROM om_assistant_runs WHERE run_id=?`).run(context.correlationId, receipt.runId);
  f.native.prepare('DELETE FROM jini_event_log_entries WHERE run_id=?').run(receipt.runId);
  f.native.prepare('DELETE FROM jini_event_log_runs WHERE run_id=?').run(receipt.runId);
  f.native.prepare('DELETE FROM om_assistant_runs WHERE run_id=?').run(receipt.runId);
  expect(value({ result: await f.runs.start(request) })).toMatchObject({ runId: receipt.runId, conversationId: receipt.conversationId });
  expect(await f.runs.start({ ...request, prompt: 'Different question' })).toMatchObject({ ok: false, error: { code: 'conflict' } });
  expect(value({ result: await f.runs.events({ context, runId: receipt.runId, after: 0 }) })).toMatchObject({ status: 'completed', events: [ended] });
  expect(launch).toHaveBeenCalledOnce();
 } finally { f.close(); }
});

it('commits the new chat and typed message to disk before dispatch', async () => {
 const directory = await mkdtemp(join(tmpdir(), 'om-chat-acceptance-'));
 const filename = join(directory, 'chat.sqlite');
 const f = await fixture({ filename });
 try {
  const launch = vi.fn(async (input: { conversationId: string; runId: string }) => {
   const native = new Database(filename, { readonly: true });
   try {
    expect(native.prepare('SELECT id FROM ai_chats WHERE id = ? AND scope_id = ? AND owner_id = ?')
     .get(input.conversationId, context.scope.workspaceId, context.scope.ownerId)).toEqual({ id: input.conversationId });
    expect(native.prepare("SELECT content FROM ai_chat_messages WHERE conversation_id = ? AND role = 'user'")
     .all(input.conversationId)).toEqual([{ content: 'My question' }]);
    return { ok: true as const, value: { ...input, status: 'pending' as const } };
   } finally { native.close(); }
  });
  value({ result: await f.runs.start({ context, prompt: 'Composer hint. My question', typed: 'My question', launch }) });
  expect(launch).toHaveBeenCalledOnce();
 } finally { f.close(); await fs.rm(directory, { recursive: true, force: true }); }
});
it.each([
 { name: 'typed apart from the composed prompt', prompt: 'Composer hint.\n\nMy question', typed: ' My question ' },
 { name: 'with a secret', prompt: 'Composer hint.\n\npassword=fixture-secret-1234', typed: 'password=fixture-secret-1234' },
 { name: 'sent as typed', prompt: ' My question ', typed: undefined },
])('tells the agent the message exactly as the next turn will read it from the chat: $name', async ({ prompt, typed }) => {
 const f = await fixture();
 const launched: { runId: string; conversationId: string; savedText?: string }[] = [];
 try {
  const run = value({ result: await f.runs.start({ context, prompt, typed, async launch(input) { launched.push(input); return { ok: true, value: { ...input, status: 'pending' as const } }; } }) });
  const settings = { mode: 'sandbox' as const, model: 'sandbox', connectionId: null };
  const { messages } = value({ result: await f.conversations.modelContext({ context, conversationId: run.conversationId, settings }) });
  expect(messages[0]).toMatchObject({ role: 'user', text: launched[0].savedText });
  expect(launched[0].savedText).not.toContain('fixture-secret');
 } finally { f.close(); }
});
it('persists the redacted launch refusal on the accepted run', async () => {
 const f = await fixture();
 const refusal = { ok: false, error: { code: 'unavailable', message: 'Agent launch failed. token=fixture-secret', retryable: false } } as const;
 let runId = '';
 try {
  const started = await f.runs.start({ context, prompt: 'question', async launch(input) { runId = input.runId; return refusal; } });
  const detail = 'Agent launch failed. token=[REDACTED:labeled_secret]';
  expect(started).toEqual({ ...refusal, error: { ...refusal.error, message: detail } });
  const page = value({ result: await f.runs.events({ context, runId, after: 0 }) });
  expect(page.status).toBe('interrupted');
  expect(page.events).toMatchObject([{ kind: 'error', sequence: 1,
   payload: { code: 'unavailable', detail } }]);
 } finally { f.close(); }
});
it('interrupts a saved turn when dispatch throws and reuses it on resend', async () => {
 const f = await fixture();
 const context = restartTurnContext;
 const launch = vi.fn(async () => { throw new Error('dispatch failed'); });
 const request = { context, prompt: 'question', launch };
 try {
  expect(await f.runs.start(request)).toMatchObject({ ok: false });
  const { runId } = value({ result: await f.runs.start(request) });
  expect(launch).toHaveBeenCalledOnce();
  expect(value({ result: await f.runs.events({ context, runId, after: 0 }) }).status).toBe('interrupted');
 } finally { f.close(); }
});

it('a run still runs past the old five minute limit and is interrupted at its one real deadline', async () => {
 const reportDeadline = vi.fn(() => 'ERR-ABCD-ABCD-ABCD-ABCD');
 const f = await fixture({ reportDeadline });
 try {
  const receipt = await accepted({ f });
  expect(receipt.expiresAt).toBe(1000 + runDeadlineMs); expect(runDeadlineMs).toBeLessThanOrEqual(3_600_000);
  value({ result: await f.runs.record({ context, event: event({ runId: receipt.runId, sequence: 1, kind: 'started' }) }) });
  f.advance({ ms: 300001 });
  expect(value({ result: await f.runs.events({ context, runId: receipt.runId, after: 0 }) }).status).toBe('running');
  f.advance({ ms: runDeadlineMs });
  const page = value({ result: await f.runs.events({ context, runId: receipt.runId, after: 0 }) });
  expect(page.status).toBe('interrupted'); expect(page.events.map(item => item.kind)).toEqual(['started', 'error']);
  expect(page.events.at(-1)).toMatchObject({ incidentId: 'ERR-ABCD-ABCD-ABCD-ABCD', payload: { code: 'expired' } });
  const replayed = value({ result: await f.runs.events({ context, runId: receipt.runId, after: 1 }) });
  expect(replayed.events).toEqual(page.events.slice(1));
  expect(reportDeadline).toHaveBeenCalledTimes(1);
 } finally { f.close(); }
});
it('restart retains partial text/cursors, adds interruption and never relaunches a billed turn', async () => {
 const f = await fixture();
 try {
  const receipt = await accepted({ f });
  value({ result: await f.runs.record({ context, event: event({ runId: receipt.runId, sequence: 1, kind: 'started' }) }) });
  value({ result: await f.runs.record({ context, event: event({ runId: receipt.runId, sequence: 2, kind: 'delta', text: 'Saved work' }) }) });
  value({ result: await f.runs.initialize({ context }) }); value({ result: await f.runs.initialize({ context }) });
  const page = value({ result: await f.runs.events({ context, runId: receipt.runId, after: 0 }) });
  expect(page.status).toBe('interrupted'); expect(page.events.map(item => item.kind)).toEqual(['started', 'delta', 'error']);
  const chats = value({ result: await f.conversations.list({ context, query: { limit: 100 } }) });
  expect(value({ result: await f.conversations.read({ context, conversationId: chats.items[0].conversationId, query: { limit: 100 } }) }).messages.at(-1)?.text).toBe('Saved work');
  expect((await f.runs.record({ context, event: event({ runId: receipt.runId, sequence: 4, kind: 'ended' }) })).ok).toBe(false);
 } finally { f.close(); }
});

it('settles an expired run when its event poll has new request tracing IDs', async () => {
 const f = await fixture();
 try {
  const { runId } = await accepted({ f });
  f.advance({ ms: runDeadlineMs });
  const pollingContext = { ...context, correlationId: 'poll-correlation', traceId: 'poll-trace' };
  const result = await f.runs.events({ context: pollingContext, runId, after: 0 });
  expect(result).toMatchObject({ ok: true, value: { status: 'interrupted', events: [
   { sequence: 1, kind: 'error', correlationId: context.correlationId, traceId: context.traceId, payload: { code: 'expired' } },
  ] } });
  expect(await f.runs.events({ context: pollingContext, runId, after: 1 }))
   .toMatchObject({ ok: true, value: { status: 'interrupted', events: [] } });
 } finally { f.close(); }
});
it('tells usage once how a failed and a stopped turn ended, with where each started', async () => {
 const track = vi.fn();
 const f = await fixture({ observeRun: assistantRunUsage({ track }) });
 try {
  const failed = value({ result: await f.runs.start({ context, prompt: 'question', surface: 'chat_page', async launch(input) { return { ok: true, value: { ...input, status: 'pending' as const } }; } }) });
  value({ result: await f.runs.record({ context, event: event({ runId: failed.runId, sequence: 1, kind: 'error' }) }) });
  const stopped = value({ result: await f.runs.start({ context, prompt: 'again', surface: 'automation', async launch(input) { return { ok: true, value: { ...input, status: 'pending' as const } }; } }) });
  value({ result: await f.runs.record({ context, event: event({ runId: stopped.runId, sequence: 1, kind: 'cancelled' }) }) });
  expect((await f.runs.record({ context, event: event({ runId: stopped.runId, sequence: 2, kind: 'ended' }) })).ok).toBe(false);
  expect(track.mock.calls).toEqual([
   [{ name: 'assistant_run_started', properties: { surface: 'chat_page' } }],
   [{ name: 'assistant_run_finished', properties: { outcome: 'failed', surface: 'chat_page' } }],
   [{ name: 'assistant_run_started', properties: { surface: 'automation' } }],
   [{ name: 'assistant_run_finished', properties: { outcome: 'stopped', surface: 'automation' } }]]);
 } finally { f.close(); }
});
it('reopens a failed turn with the reason its error event gave', async () => {
 const f = await fixture();
 try {
  const receipt = await accepted({ f });
  const detail = 'error (AGENT_AUTH_REQUIRED): Incorrect API key provided.';
  value({ result: await f.runs.record({ context, event: { ...event({ runId: receipt.runId, sequence: 1, kind: 'error' }), payload: { code: 'unavailable', category: 'AGENT_AUTH_REQUIRED', detail } } }) });
  const page = value({ result: await f.conversations.read({ context, conversationId: receipt.conversationId!, query: { limit: 100 } }) });
  expect(page.messages.at(-1)).toMatchObject({ role: 'assistant', runStatus: 'failed', failure: { category: 'AGENT_AUTH_REQUIRED', detail } });
 } finally { f.close(); }
});
it('cancellation is terminal and cannot be replaced by a late successful event', async () => {
 const f = await fixture();
 try {
  const receipt = await accepted({ f });
  value({ result: await f.runs.record({ context, event: event({ runId: receipt.runId, sequence: 1, kind: 'started' }) }) });
  value({ result: await f.runs.record({ context, event: event({ runId: receipt.runId, sequence: 2, kind: 'cancelled' }) }) });
  expect(await f.runs.record({ context, event: event({ runId: receipt.runId, sequence: 3, kind: 'ended' }) })).toMatchObject({ ok: false, error: { code: 'expired' } });
  expect(value({ result: await f.runs.events({ context, runId: receipt.runId, after: 0 }) }).status).toBe('cancelled');
 } finally { f.close(); }
});

/** Real Jini in the independent built agent -> mounted handleModelRequest -> injected SSE upstream.
 * Coordinator builds first and runs sockets. No test imports the agent implementation into server.
 */
it('composes an agent Jini turn through the REAL server broker and a fixture upstream', async () => {
 const directory = await mkdtemp(join(tmpdir(), 'om-a2-chain-')); const studioRoot = join(directory, 'studio'); const stateRoot = join(directory, 'state');
 await mkdir(studioRoot); await writeFile(join(studioRoot, 'index.html'), '<head><title>fixture</title></head>');
 const upstreamRequests: Parameters<ModelUpstream['send']>[0][] = [];
 const upstream: ModelUpstream = { deadline({ timeoutMs }) { const controller = new AbortController(); const timer = setTimeout(() => controller.abort(), timeoutMs); return { signal: controller.signal, dispose: () => clearTimeout(timer) }; },
  async send(input) {
   upstreamRequests.push(input);
   const frames = [{ type: 'message_start', message: { id: 'm', role: 'assistant', content: [], usage: { input_tokens: 1 } } },
    { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } },
    { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'Composed fixture answer.' } },
    { type: 'content_block_stop', index: 0 }, { type: 'message_delta', delta: { stop_reason: 'end_turn' }, usage: { output_tokens: 1 } }, { type: 'message_stop' }];
   return new Response(frames.map(data => 'event: ' + data.type + '\ndata: ' + JSON.stringify(data) + '\n\n').join(''), { headers: { 'content-type': 'text/event-stream' } });
  } };
 const io = createNodeBootIo({ projectRoot, studioRoot, ready() {} });
 const modelLookup = vi.fn().mockResolvedValueOnce([{ id: 'claude-sonnet-5-5', label: 'Fixture', efforts: [] }])
  .mockResolvedValue([{ id: 'replacement', label: 'Replacement', efforts: [] }]);
 const loadPluginModule = vi.fn(io.agentPlugins!.loadModule);
 const boot = await bootServer({ env: { OM_STATE_ROOT: stateRoot }, clock: { now: () => Date.now() }, ids: { next: () => randomUUID() }, observer: { observe() {} },
  io: { ...io, agentPlugins: { ...io.agentPlugins!, loadModule: loadPluginModule }, modelLookup, modelUpstream: upstream } });
 try {
  const server = value({ result: boot }); const origin = new URL(server.studioUrl).origin;
  const owner = value({ result: await readLocalOwner({ fs, stateRoot }) });
  const headers = { authorization: 'Bearer ' + owner.token, 'content-type': 'application/json' };
  async function post(required: { path: string; body: unknown }) {
   const response = await fetch(origin + required.path, { method: 'POST', headers, body: JSON.stringify(required.body) });
   expect(response.status).toBe(200); return await response.json();
  }
  async function catalog() {
   const reply = await (await fetch(origin + '/api/assistant/settings', { headers })).json();
   expect(JSON.stringify(reply)).not.toContain('sealed-fixture-key');
   return reply.value.runtimes.find((runtime: { id: string }) => runtime.id === 'anthropic');
  }
  expect(await catalog()).toMatchObject({ models: [], diagnostic: 'Connect in Integrations' });
  expect(modelLookup).not.toHaveBeenCalled();
  await post({ path: '/api/addons/v1/integrations/token', body: { pluginId: 'anthropic', connectionId: 'fixture-key', plaintext: 'sealed-fixture-key-1' } });
  await post({ path: '/api/assistant/settings', body: { mode: 'model', model: 'claude-sonnet-5-5', connectionId: 'fixture-key' } });
  expect(await catalog()).toMatchObject({ models: [{ id: 'claude-sonnet-5-5', reasoning: [] }] });
  expect(modelLookup).toHaveBeenCalledTimes(1);
  await post({ path: '/api/addons/v1/integrations/token', body: { pluginId: 'anthropic', connectionId: 'fixture-key', plaintext: 'sealed-fixture-key', replace: true } });
  expect((await catalog()).models.map((model: { id: string }) => model.id)).toEqual(['replacement', 'claude-sonnet-5-5']);
  expect(modelLookup).toHaveBeenCalledTimes(2);
  loadPluginModule.mockClear();
  const receipt = await post({ path: '/api/runs', body: { prompt: 'fixture prompt' } });
  type Page = { ok: boolean; value: { status: string; events: RunEvent[] } };
  // The embedded engine starts its own server process for each turn.
  const finished = ({ runId }: { runId: string }): Promise<Page> => vi.waitFor(async () => {
   const reply = await (await fetch(origin + '/api/runs/' + runId + '/events?after=0', { headers })).json() as Page;
   if (reply.value.status === 'running') throw new Error('The run is still going');
   return reply;
  }, { timeout: 30_000, interval: 50 });
  let page = await finished(receipt.value);
  expect(page.value.status).toBe('completed');
  expect(page.value.events.map(item => item.kind)).toEqual(['started', 'agent_plugins', 'delta', 'ended']);
  // One step of the turn, and the engine's own request to name its session.
  expect(upstreamRequests).toHaveLength(2);
  const steps = () => upstreamRequests.map(request => JSON.parse(request.body)).filter(({ tools }) => tools?.length);
  expect(steps()).toHaveLength(1);
  expect(loadPluginModule).not.toHaveBeenCalled();
  const prefix = 'open-marketing_';
  expect(steps()[0].tools.flatMap(({ name }: { name: string }) => name.startsWith(prefix) ? [name.slice(prefix.length)] : []).sort()).toEqual(Object.values(META_TOOLS).sort());
  expect(upstreamRequests[0].url).toBe('https://api.anthropic.com/v1/messages');
  expect(upstreamRequests[0].headers['x-api-key']).toBe('sealed-fixture-key');
  expect(JSON.parse(upstreamRequests[0].body).model).toBe('claude-sonnet-5-5');
  expect(JSON.stringify(page)).not.toContain('sealed-fixture-key');
  const saved = await (await fetch(origin + '/api/conversations/' + receipt.value.conversationId + '?limit=100', { headers })).json();
  expect(saved.value.messages.at(-1).text).toBe('Composed fixture answer.');
  expect(saved.value.usageTotals).toMatchObject({ runs: 1, inputTokens: 2, outputTokens: 2 });
  const continued = await post({ path: '/api/runs', body: { prompt: 'Continue saved chat', conversationId: receipt.value.conversationId } });
  expect(continued.value.conversationId).toBe(receipt.value.conversationId);
  page = await finished(continued.value);
  expect(page.value.status, JSON.stringify(page.value.events.at(-1))).toBe('completed'); expect(upstreamRequests).toHaveLength(3);
  expect(modelLookup).toHaveBeenCalledTimes(2);
  const spoken = steps()[1].messages.map(({ role, content }: { role: string; content: { text: string }[] }) => ({ role, text: content.map(({ text }) => text).join('') }));
  expect(spoken).toEqual([{ role: 'user', text: expect.stringMatching(/^fixture prompt\n\nWorkspace time/) }, { role: 'assistant', text: 'Composed fixture answer.' },
   { role: 'user', text: expect.stringMatching(/^Continue saved chat\n\nWorkspace time at the start of this turn: .*\(UTC\)/) }]);
  const reloaded = await (await fetch(origin + '/api/conversations/' + continued.value.conversationId + '?limit=100', { headers })).json();
  expect(reloaded.value.messages.map((message: { text: string }) => message.text)).toEqual(['fixture prompt', 'Composed fixture answer.', 'Continue saved chat', 'Composed fixture answer.']);
  expect(reloaded.value.usageTotals).toMatchObject({ runs: 2, inputTokens: 3, outputTokens: 3 });
  expect(JSON.stringify(reloaded)).not.toContain('sealed-fixture-key');
 } finally { if (boot.ok) await boot.value.stop({}); await removeStateRoot({ path: directory }); }
}, 60_000);

it('freezes one provider connection at acceptance, persists usage, and excludes later turns from old totals', async () => {
 let connectionId = 'first';
 const f = await fixture({ integrations: { async list() { return { ok: true, value: { items: [{ pluginId: 'openai', connectionId, status: 'saved' }], cursor: null } }; } } });
 try {
  const status = value({ result: await f.conversations.setSettings({ context, settings: { mode: 'model', provider: 'openai', model: 'gpt-5.2', effort: 'high', connectionId: null } }) });
  expect(status.settings.connectionId).toBe('first'); expect(status.runtimes?.map(item => item.id)).toEqual(['anthropic', 'openai', 'google']);
  expect(status.runtimes?.find(item => item.id === 'google')).toMatchObject({ available: false, diagnostic: 'Connect in Integrations' });
  const first = await accepted({ f }); connectionId = 'second';
  const grant: RunGrantMetadata = { protocolVersion: 1, grantId: 'g', agentInstanceId: 'a', runId: first.runId, conversationId: first.conversationId!, scope: context.scope, capabilities: ['model'], expiresAt: 99999, revoked: false, authenticationEpoch: 1 };
  expect(value({ result: await f.runs.context({ grant }) })).toMatchObject({ settings: { connectionId: 'first', provider: 'openai', effort: 'high' }, protocol: 'openai' });
  const accesses: unknown[] = [];
  const credentials = bindModelCredentials({ persistence: f.runs, addons: f.addons, integrations: { async access(input) { accesses.push(input); return { ok: true, value: { accessToken: 'sealed-first' } }; } } });
  expect(value({ result: await credentials.resolveProviderKey({ grant, signal: new AbortController().signal }) })).toMatchObject({ apiKey: 'sealed-first', settings: { provider: 'openai', model: 'gpt-5.2', effort: 'high' }, declaration: providerDeclarations.openai });
  expect(accesses[0]).toMatchObject({ pluginId: 'openai', connectionId: 'first' });
  const { appendUsage } = await import('../src/model-usage.js');
  const sql = f.sql;
  // Real SQL adapter: insert evidence directly, retaining duplicate-key enforcement.
  for (const requestId of ['r1', 'r2']) {
   const base = { db: sql, grant, requestId, provider: 'openai' as const, model: 'gpt-5.2', now: 1000 };
   await appendUsage({ ...base, kind: 'intent' });
   await appendUsage({ ...base, kind: 'completion', usage: { ...emptyUsage(), input: 10, output: 5, stopped: true } });
  }
  await expect(appendUsage({ db: sql, grant, requestId: 'r1', provider: 'openai', model: 'gpt-5.2', kind: 'completion', now: 1000, usage: { ...emptyUsage(), input: 10, output: 5, stopped: true } })).rejects.toThrow();
  f.advance();
  value({ result: await f.runs.record({ context, event: { ...event({ runId: first.runId, sequence: 1, kind: 'ended' }), payload: { costUsd: 999 } } }) });
  const saved = (await f.conversations.store({ context }).messages({ conversationId: first.conversationId! })).at(-1)!;
  expect(saved.events?.filter(item => item.kind === 'usage')).toHaveLength(1);
  const usage = value({ result: await f.runs.events({ context, runId: first.runId, after: 0 }) }).usage!;
  expect(usage).toEqual({ kind: 'usage', inputTokens: 20, outputTokens: 10, durationMs: 8000 });
  const second = value({ result: await f.runs.start({ context, prompt: 'next', conversationId: first.conversationId, async launch(input) { return { ok: true, value: { ...input, status: 'pending' as const } }; } }) });
  const history = value({ result: await f.conversations.read({ context, conversationId: first.conversationId!, query: { limit: 1 } }) });
  expect(history.usageTotals).toEqual({ runs: 1, inputTokens: 20, outputTokens: 10, durationMs: 8000 });
  expect(history.messages.length).toBe(1);
  const next = value({ result: await f.conversations.read({ context, conversationId: first.conversationId!, query: { limit: 1, cursor: history.cursor! } }) });
  expect(next.messages[0].usage).toMatchObject({ inputTokens: 20, outputTokens: 10 });
  const secondGrant = { ...grant, runId: second.runId };
  await appendUsage({ db: sql, grant: secondGrant, requestId: 'interrupted', kind: 'intent', provider: 'openai', model: 'gpt-5.2', now: 9000 });
  value({ result: await f.runs.record({ context, event: event({ runId: second.runId, sequence: 1, kind: 'error' }) }) });
  expect(value({ result: await f.conversations.usage({ context, runId: second.runId }) }).inputTokens).toBeUndefined();
  expect(value({ result: await f.conversations.usage({ context: { ...context, scope: { ...context.scope, ownerId: 'foreign' } }, runId: first.runId }) })).toEqual({ kind: 'usage' });
 } finally { f.close(); }
});

it('rolls back a terminal event when usage storage fails and permits the same event after recovery', async () => {
 const f = await fixture({ integrations: { async list() { return { ok: true, value: { items: [{ pluginId: 'anthropic', connectionId: 'key', status: 'saved' }], cursor: null } }; } } });
 const usageEvidence = f.eventReads.usageEvidence;
 try {
  value({ result: await f.conversations.setSettings({ context, settings: { mode: 'model', model: 'claude-sonnet-5-5', connectionId: 'key' } }) });
  const receipt = await accepted({ f });
  const ended = event({ runId: receipt.runId, sequence: 1, kind: 'ended' });
  let sawUncommittedEvent: unknown;
  f.eventReads.usageEvidence = async () => {
   sawUncommittedEvent = f.native.prepare('SELECT cursor, event FROM jini_event_log_entries WHERE run_id=?').get(receipt.runId);
   throw new Error('Fixture usage read unavailable');
  };
  expect(await f.runs.record({ context, event: ended })).toMatchObject({ ok: false, error: { code: 'unavailable' } });
  expect(sawUncommittedEvent).toEqual({ cursor: 1, event: 'ended' });
  expect(f.native.prepare('SELECT status,retained_bytes FROM om_assistant_runs WHERE run_id=?').get(receipt.runId))
   .toEqual({ status: 'running', retained_bytes: 0 });
  expect(f.native.prepare('SELECT cursor FROM jini_event_log_entries WHERE run_id=?').all(receipt.runId)).toEqual([]);
  expect(f.native.prepare('SELECT next_cursor FROM jini_event_log_runs WHERE run_id=?').all(receipt.runId)).toEqual([]);
  f.eventReads.usageEvidence = usageEvidence;
  f.native.exec("CREATE TRIGGER fail_projection BEFORE UPDATE OF duration_ms ON om_chat_turns BEGIN SELECT RAISE(ABORT,'projection failed'); END");
  expect(await f.runs.record({ context, event: ended })).toMatchObject({ ok: false, error: { code: 'unavailable' } });
  expect(f.native.prepare('SELECT COUNT(*) FROM om_chat_usage_totals').pluck().get()).toBe(0);
  f.native.exec('DROP TRIGGER fail_projection');
  value({ result: await f.runs.record({ context, event: ended }) });
  expect(f.native.prepare('SELECT runs,input_tokens,output_tokens FROM om_chat_usage_totals').get())
   .toEqual({ runs: 1, input_tokens: null, output_tokens: null });
  value({ result: await f.runs.record({ context, event: ended }) });
  expect(value({ result: await f.runs.events({ context, runId: receipt.runId, after: 0 }) }))
   .toMatchObject({ status: 'completed', events: [ended], usage: { kind: 'usage' } });
 } finally { f.eventReads.usageEvidence = usageEvidence; f.close(); }
});

it('bounds durable request intents at one more than Jini\'s 100 tool turns and leaves interrupted outcomes unavailable', async () => {
 const f = await fixture({ integrations: { async list() { return { ok: true, value: { items: [{ pluginId: 'anthropic', connectionId: 'key', status: 'saved' }], cursor: null } }; } } });
 try {
  value({ result: await f.conversations.setSettings({ context, settings: { mode: 'model', model: 'claude-sonnet-5-5', connectionId: 'key' } }) });
  const acceptedRun = await accepted({ f });
  const grant: RunGrantMetadata = { protocolVersion: 1, grantId: 'g', agentInstanceId: 'a', runId: acceptedRun.runId, conversationId: acceptedRun.conversationId!, scope: context.scope, capabilities: ['model'], expiresAt: 99999, revoked: false, authenticationEpoch: 1 };
  const { appendUsage } = await import('../src/model-usage.js');
  const base = { db: f.sql, grant, provider: 'anthropic' as const, model: 'claude-sonnet-5-5', kind: 'intent' as const, now: 1000 };
  for (let n = 0; n <= 100; n++) await appendUsage({ ...base, requestId: String(n) });
  await expect(appendUsage({ ...base, requestId: '101' })).rejects.toThrow('Model request limit reached');
  const unfinished = value({ result: await f.conversations.usage({ context, runId: acceptedRun.runId }) });
  expect(unfinished.inputTokens).toBeUndefined(); expect(unfinished.outputTokens).toBeUndefined();
 } finally { f.close(); }
});

it.each(['disabled', 'missing'] as const)('refuses a %s selected plugin before credential access without scanning the catalog', async state => {
 const f = await fixture({ integrations: { async list() { return { ok: true, value: { items: [{ pluginId: 'openai', connectionId: 'key', status: 'saved' }], cursor: null } }; } } });
 try {
  value({ result: await f.conversations.setSettings({ context, settings: { mode: 'model', provider: 'openai', model: 'gpt-5.2', connectionId: 'key' } }) });
  const receipt = await accepted({ f });
  const grant: RunGrantMetadata = { protocolVersion: 1, grantId: 'g', agentInstanceId: 'a', runId: receipt.runId, conversationId: receipt.conversationId!, scope: context.scope, capabilities: ['model'], expiresAt: 99999, revoked: false, authenticationEpoch: 1 };
  const current = await f.addons!.agentPluginState({ context, pluginId: 'openai' });
  const read = vi.spyOn(f.addons!, 'agentPluginState').mockResolvedValue(state === 'missing' ? null : { ...current!, enabled: false });
  const catalog = vi.spyOn(f.addons!.addons, 'list');
  const access = vi.fn(async () => ({ ok: true as const, value: { accessToken: 'must-not-be-read' } }));
  const credentials = bindModelCredentials({ persistence: f.runs, addons: f.addons, integrations: { access } });
  const result = await credentials.resolveProviderKey({ grant, signal: new AbortController().signal });
  expect(result).toMatchObject({ ok: false, error: { code: 'forbidden' } });
  expect(access).not.toHaveBeenCalled(); expect(catalog).not.toHaveBeenCalled();
  expect(read).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ pluginId: 'openai' }));
  expect(JSON.stringify(result)).not.toContain('must-not-be-read');
 } finally { f.close(); }
});

it.each([false, true])('projects declarations and resolves a legacy provider only when its model is unique (ambiguous=%s)', async ambiguous => {
 const declaration = modelProviderSchema.parse({ protocol: 'openai', endpoint: 'https://models.example.test', label: 'Acme models',
  models: [{ id: 'custom-chat', label: 'Custom chat', efforts: [{ id: 'careful', label: 'Careful', request: { reasoning_effort: 'high' } }] }] });
 const providers: Record<string, ModelProvider> = ambiguous ? { 'acme-models': declaration, 'second-models': { ...declaration, label: 'Second models' } } : { 'acme-models': declaration };
 const addons = modelAddons({ providers });
 const f = await fixture({ addons, integrations: { async list() { return { ok: true, value: { items: [{ pluginId: 'acme-models', connectionId: 'fixture-key', status: 'saved' }], cursor: null } }; } } });
 try {
  const settings = { mode: 'model' as const, model: 'custom-chat', effort: 'careful', connectionId: null };
  // A pre-existing row, not an owner write, exercises missing-provider readiness directly.
  await f.sql.query({ text: 'INSERT INTO om_assistant_settings(owner_id,workspace_id,settings_json) VALUES ($1,$2,$3)', values: [context.scope.ownerId, context.scope.workspaceId, JSON.stringify(settings)] });
  const current = value({ result: await f.conversations.settings({ context }) });
  expect(current.runtimes?.map(runtime => [runtime.id, runtime.name])).toEqual(Object.entries(providers).map(([id, provider]) => [id, provider.label]));
  expect(current.ready).toBe(!ambiguous);
  if (ambiguous) {
   expect(current.status).toBe('unavailable');
   expect(await f.conversations.setSettings({ context, settings })).toMatchObject({ ok: false, error: { code: 'unavailable' } });
  } else {
   expect(current.settings).toMatchObject({ provider: 'acme-models', connectionId: 'fixture-key' });
   expect(current.models).toEqual([{ id: 'custom-chat', label: 'Custom chat', reasoning: [{ id: 'careful', label: 'Careful' }] }]);
   const chat = value({ result: await f.conversations.create({ context }) });
   const catalog = vi.spyOn(addons.addons, 'list');
   const read = vi.spyOn(addons, 'agentPluginState');
   expect(value({ result: await f.conversations.modelContext({ context, conversationId: chat.conversationId, settings: current.settings }) })).toMatchObject({ protocol: 'openai', settings: current.settings });
   expect(read).toHaveBeenCalledTimes(1); expect(catalog).not.toHaveBeenCalled();
   read.mockResolvedValue(null);
   expect(await f.conversations.modelContext({ context, conversationId: chat.conversationId, settings: current.settings })).toMatchObject({ ok: false, error: { code: 'unavailable' } });
  }
 } finally { f.close(); }
});

it('keeps Sandbox usable with no addon dependency and leaves a saved model selection unavailable', async () => {
 const f = await fixture({ addons: null });
 try {
  expect(value({ result: await f.conversations.settings({ context }) })).toMatchObject({ settings: { mode: 'sandbox', model: 'sandbox' }, runtimes: [], models: [], ready: true });
  const receipt = await accepted({ f }); expect(receipt.mode).toBe('sandbox');
  const settings = { mode: 'model', provider: 'missing-models', model: 'custom-chat', connectionId: 'key' };
  await f.sql.query({ text: 'INSERT INTO om_assistant_settings(owner_id,workspace_id,settings_json) VALUES ($1,$2,$3)', values: [context.scope.ownerId, context.scope.workspaceId, JSON.stringify(settings)] });
  expect(value({ result: await f.conversations.settings({ context }) })).toMatchObject({ ready: false, status: 'unavailable', runtimes: [] });
 } finally { f.close(); }
});

/** Metadata is read from the same installed package boundary used by API providers. */
function cliAddons(): NonNullable<Parameters<typeof createConversations>[0]['addons']> {
 const base = modelAddons({ providers: providerDeclarations });
 return { ...base, async agentPluginState(input) {
  const state = await base.agentPluginState(input);
  if (!state) return null;
  const manifest = JSON.parse(readFileSync(new URL('../../../content/agent-plugins/' + input.pluginId + '/plugin.json', import.meta.url), 'utf8'));
  return { ...state, metadata: manifest.extensions['io.github.ainsep.openmarketing'] };
 } };
}
function cliInventoryFixture(): CliInventory {
 return { launches: [], runtimes: [
  { runtimeId: 'codex', name: 'Codex CLI', installed: true, authStatus: 'unknown', modelsSource: 'fallback',
   models: [{ id: 'offline-codex-model', label: 'Offline Codex', reasoning: [{ id: 'high', label: 'High' }] }], reasoningOptions: [], supportsNativeToolAccess: true, fullAccessOnly: false, httpBridge: true, transport: 'codex-toml' },
  { runtimeId: 'opencode', name: 'OpenCode', installed: true, authStatus: 'ok', modelsSource: 'live', models: [], reasoningOptions: [], supportsNativeToolAccess: false, fullAccessOnly: false, httpBridge: true, transport: 'opencode-env-content' },
  { runtimeId: 'antigravity', name: 'Antigravity', installed: true, authStatus: 'unknown', modelsSource: 'fallback', models: [{ id: 'gemini-offline', label: 'Offline Gemini' }], reasoningOptions: [], supportsNativeToolAccess: false, fullAccessOnly: true, httpBridge: false, transport: 'env-passthrough',
   notice: "Gemini (Antigravity) always runs with full access to this computer, like running it in your own terminal. Pick Claude or Codex if you want the tool limits." },
 ] };
}
it('remembers each CLI model and effort in existing owner settings across service restarts', async () => {
 const inventory = cliInventoryFixture();
 const codex = inventory.runtimes[0];
 const alternate = { id: 'another-codex-model', label: 'Another Codex model' };
 codex.models.push(alternate);
 inventory.runtimes.push({ ...codex, runtimeId: 'claude', name: 'Claude Code', transport: 'claude-mcp-json' });
 const directory = await mkdtemp(join(tmpdir(), 'om-cli-selection-'));
 const filename = join(directory, 'state.db');
 const options = { filename, adapter: 'sqlite' as const, addons: cliAddons(), cliInventory: async () => ({ ok: true as const, value: inventory }) };
 const old: AssistantSettings = { mode: 'cli', runtimeId: 'codex', provider: 'openai', model: codex.models[0].id, effort: 'high', connectionId: null };
 try {
  const first = await fixture(options);
  try {
   await first.sql.query({ text: 'INSERT INTO om_assistant_settings(owner_id,workspace_id,settings_json) VALUES ($1,$2,$3)',
    values: [context.scope.ownerId, context.scope.workspaceId, JSON.stringify(old)] });
   value({ result: await first.conversations.setSettings({ context,
    settings: { ...old, provider: 'anthropic', runtimeId: 'claude', effort: undefined } }) });
  } finally { first.close(); }
  const reopened = await fixture({ ...options, reopen: true });
  try {
   const status = value({ result: await reopened.conversations.settings({ context }) });
   expect(status.settings.runtimeId).toBe('claude');
   expect(status.runtimes?.find(runtime => runtime.runtimeId === 'codex')).toMatchObject({ savedSelection: { model: old.model, effort: 'high' } });
   expect(status.runtimes?.find(runtime => runtime.runtimeId === 'claude')).toMatchObject({ savedSelection: { model: old.model } });
   const writes = await Promise.all([
    reopened.conversations.setSettings({ context, settings: { ...old, model: alternate.id, effort: undefined } }),
    reopened.conversations.setSettings({ context, settings: { ...old, provider: 'anthropic', runtimeId: 'claude' } }),
   ]);
   expect(writes.map(result => result.ok)).toEqual([true, true]);
   const final = value({ result: await reopened.conversations.settings({ context }) });
   expect(final.runtimes?.find(runtime => runtime.runtimeId === 'codex')?.savedSelection).toEqual({ model: alternate.id });
   expect(final.runtimes?.find(runtime => runtime.runtimeId === 'claude')?.savedSelection).toEqual({ model: old.model, effort: 'high' });
  } finally { reopened.close(); }
 } finally { await removeStateRoot({ path: directory }); }
});
it('a CLI picker save returns a strict-JSON status (tool receipts reject undefined values)', async () => {
 const f = await fixture({ adapter: 'sqlite', addons: cliAddons(), cliInventory: async () => ({ ok: true, value: cliInventoryFixture() }) });
 const settings: AssistantSettings = { mode: 'cli', provider: 'openai', runtimeId: 'codex', model: 'offline-codex-model', effort: 'high', connectionId: null };
 try {
  const status = value({ result: await f.conversations.setSettings({ context, settings }) });
  expect(boundedJsonSchema.safeParse(status).success).toBe(true);
  expect(status.runtimes?.find(runtime => runtime.id === 'cli:codex')).not.toHaveProperty('nativeBrowserLabel');
 } finally { f.close(); }
});
it('preserves the saved CLI choice through pending, failed and recovered discovery', async () => {
 const inventory = cliInventoryFixture();
 const runtime = inventory.runtimes[0];
 const models = runtime.models;
 let inventoryFailed = false;
 const f = await fixture({ adapter: 'sqlite', addons: cliAddons(), cliInventory: async () => inventoryFailed
  ? { ok: false, error: { code: 'unavailable', message: 'Inventory unavailable', retryable: true } }
  : { ok: true, value: inventory } });
 const settings: AssistantSettings = { mode: 'cli', provider: 'openai', runtimeId: runtime.runtimeId, model: models[0].id, effort: models[0].reasoning?.[0].id, connectionId: null };
 try {
  value({ result: await f.conversations.setSettings({ context, settings }) });
  runtime.discoveryPending = true;
  runtime.models = [{ id: 'cold-fallback', label: 'Cold fallback' }];
  const status = value({ result: await f.conversations.settings({ context }) });
  expect(status).toMatchObject({ settings, ready: false, status: 'unavailable' });
  expect(status.runtimes).toContainEqual(expect.objectContaining({ runtimeId: runtime.runtimeId, discoveryPending: true, diagnostic: expect.stringContaining('Checking local CLI') }));
  const launch = async () => { throw new Error('Pending discovery must not dispatch'); };
  expect(await f.runs.start({ context, prompt: 'Wait for discovery', launch })).toMatchObject({ ok: false, error: { code: 'conflict', retryable: true } });
  expect(f.native.prepare('SELECT COUNT(*) AS count FROM om_assistant_runs').get()).toEqual({ count: 0 });
  expect(value({ result: await f.conversations.list({ context, query: { limit: 25 } }) }).items).toEqual([]);
  runtime.discoveryPending = false;
  expect(await f.conversations.settings({ context })).toMatchObject({ ok: true, value: { settings, ready: false, status: 'unavailable' } });
  expect(await f.conversations.setSettings({ context, settings: { ...settings, model: 'unknown-model' } })).toMatchObject({ ok: false, error: { code: 'invalid_input' } });
  inventoryFailed = true;
  expect(await f.conversations.settings({ context })).toMatchObject({ ok: true, value: { settings, ready: false, status: 'unavailable' } });
  inventoryFailed = false;
  runtime.models = models;
  expect(await f.conversations.settings({ context })).toMatchObject({ ok: true, value: { settings, ready: true } });
 } finally { f.close(); }
});
for (const adapter of ['memory', 'sqlite'] as const) describe('CLI frozen conversation / ' + adapter, () => {
 it('merges separate login/model facts, preserves API choices and freezes context despite later settings edits', async () => {
  const inventory = cliInventoryFixture(); const f = await fixture({ adapter, addons: cliAddons(), cliInventory: async () => ({ ok: true, value: inventory }) });
  try {
   const status = value({ result: await f.conversations.settings({ context }) });
   expect(status.settings.mode).toBe('sandbox');
   expect(status.runtimes).toContainEqual(expect.objectContaining({ id: 'openai', available: false }));
   expect(status.runtimes).toContainEqual(expect.objectContaining({ id: 'cli:codex', available: true, installed: true, authStatus: 'unknown', modelsSource: 'fallback' }));
   const selection: AssistantSettings = { mode: 'cli', provider: 'openai', runtimeId: 'codex', model: 'offline-codex-model', effort: 'high', connectionId: null };
   expect(await f.conversations.setSettings({ context, settings: selection })).toMatchObject({ ok: true, value: { ready: true, settings: selection } });
   const chat = value({ result: await f.conversations.create({ context }) });
   const snapshot = value({ result: await f.conversations.modelContext({ context, conversationId: chat.conversationId, settings: selection }) });
   await f.conversations.setSettings({ context, settings: { mode: 'sandbox', model: 'sandbox', connectionId: null } });
   expect(snapshot.settings).toEqual(selection);
   expect(snapshot.cliLaunch).toMatchObject({ runtimeId: 'codex', pluginId: 'openai', pluginRevision: 'fixture-revision', permissionMode: 'bypass', nativeToolAccess: true, cliParity: true,
    nativeCapabilities: { shell: true, fileWrite: true, userMcp: true, userSettings: true, web: true } });
   expect(value({ result: await f.conversations.settings({ context }) }).settings.mode).toBe('sandbox');
  } finally { f.close(); }
 });
 it('unready, stale and unsupported choices make zero launch calls, never falling back to an API provider', async () => {
  const inventory = cliInventoryFixture(); const f = await fixture({ adapter, addons: cliAddons(), cliInventory: async () => ({ ok: true, value: inventory }) });
  let launches = 0;
  try {
   const selected: AssistantSettings = { mode: 'cli', provider: 'openai', runtimeId: 'codex', model: 'offline-codex-model', effort: 'high', connectionId: null };
   expect((await f.conversations.setSettings({ context, settings: { ...selected, effort: 'invented' } })).ok).toBe(false);
   value({ result: await f.conversations.setSettings({ context, settings: selected }) });
   inventory.runtimes[0].authStatus = 'missing';
   expect(await f.runs.start({ context, prompt: 'must not launch', async launch() { launches++; throw new Error('No fallback'); } })).toMatchObject({ ok: false });
   inventory.runtimes[0].authStatus = 'ok'; inventory.runtimes[0].models = [];
   expect(await f.runs.start({ context, prompt: 'must not launch', async launch() { launches++; throw new Error('No fallback'); } })).toMatchObject({ ok: false });
   expect(launches).toBe(0);
  } finally { f.close(); }
 });
});
it.each([
 { state: 'restarting' as const, message: 'The assistant helper is restarting.', retryable: true },
 { state: 'stopped' as const, message: 'The assistant helper stopped.', retryable: false },
])('shows that the assistant helper is $state in CLI diagnostics and run admission', async ({ state, message, retryable }) => {
 const inventory = cliInventoryFixture();
 const runtimeId = inventory.runtimes[0].runtimeId;
 const catalog = await readCliRuntimes({ context, addons: cliAddons(), helperState: () => state, inventory: async () => ({ ok: true, value: inventory }) });
 expect(catalog.runtimes.find(runtime => runtime.runtimeId === runtimeId)).toMatchObject({ available: false, diagnostic: message });
 const settings: AssistantSettings = { mode: 'cli', provider: 'openai', runtimeId, model: inventory.runtimes[0].models[0].id, connectionId: null };
 expect(selectedCli({ catalog, settings, requireReady: true })).toEqual({ ok: false, error: { code: 'unavailable', message, retryable } });
});

it('distinguishes fallback models with a missing CLI key from other discovery failures', async () => {
 const inventory = cliInventoryFixture();
 const runtime = inventory.runtimes[1];
 runtime.modelsSource = 'fallback';
 runtime.authStatus = 'unknown';
 runtime.models = [{ id: 'offline', label: 'Offline' }];
 const settings: AssistantSettings = { mode: 'cli', provider: 'openai', runtimeId: runtime.runtimeId, model: 'offline',
  connectionId: null, cliProviderKeys: { opencode: ['subq'] } };
 const read = async () => (await readCliRuntimes({ context, addons: cliAddons(), settings,
  inventory: async () => ({ ok: true, value: inventory }) })).runtimes.find(row => row.runtimeId === runtime.runtimeId);
 runtime.missingProviderEnv = ['SUBQ_API_KEY'];
 expect(await read()).toMatchObject({ available: true, authStatus: 'unknown', fallbackReason: 'provider_key_missing', missingProviderEnv: ['SUBQ_API_KEY'] });
 delete runtime.missingProviderEnv;
 expect(await read()).toMatchObject({ available: true, fallbackReason: 'live_models_unavailable' });
 expect(await read()).not.toHaveProperty('missingProviderEnv');
 runtime.modelsSource = 'live';
 expect(await read()).not.toHaveProperty('fallbackReason');
});
it('names a selected provider key that is not set and keeps the runtime selectable', async () => {
 const inventory = cliInventoryFixture();
 inventory.runtimes[0].missingProviderEnv = ['SUBQ_API_KEY'];
 const catalog = await readCliRuntimes({ context, addons: cliAddons(), inventory: async () => ({ ok: true, value: inventory }) });
 expect(catalog.runtimes.find(item => item.runtimeId === inventory.runtimes[0].runtimeId)).toMatchObject({ available: true,
  diagnostic: 'Provider key not set: SUBQ_API_KEY. Add it to your shell profile, then Rescan.' });
});
it('enables the HTTP and registered stdio CLI transports with Full CLI access', async () => {
 const inventory = cliInventoryFixture();
 inventory.runtimes[1].models = [{ id: 'offline-opencode', label: 'Offline OpenCode' }];
 const catalog = await readCliRuntimes({ context, addons: cliAddons(), inventory: async () => ({ ok: true, value: inventory }) });
 const settings: AssistantSettings = { mode: 'cli', provider: 'openai', runtimeId: 'opencode', model: 'offline-opencode', connectionId: null };
 expect(catalog.runtimes.find(row => row.runtimeId === 'opencode')).toMatchObject({ available: true, fullAccessOnly: true });
 expect(selectedCli({ catalog, settings, requireReady: true })).toMatchObject({ ok: true, value: { launch: { nativeToolAccess: true } } });
 expect(selectedCli({ catalog, settings: { ...settings, fullCliAccess: false }, requireReady: true })).toMatchObject({ ok: true, value: {
  runtime: { diagnostic: 'This runtime may require Full CLI access to start.' }, launch: { nativeToolAccess: false },
 } });
 const agy = catalog.runtimes.find(row => row.runtimeId === 'antigravity')!;
 expect(agy).toMatchObject({ name: 'Gemini (Antigravity)', available: true, fullAccessOnly: true });
 expect(agy.notice).toBe(cliInventoryFixture().runtimes[2].notice);
 const google: AssistantSettings = { mode: 'cli', provider: 'google', runtimeId: 'antigravity', model: 'gemini-offline', connectionId: null };
 expect(selectedCli({ catalog, settings: google, requireReady: true })).toMatchObject({ ok: true, value: { launch: { nativeToolAccess: true, modelArgv: ['--model', '{model}'] } } });
 expect(selectedCli({ catalog, settings: { ...google, fullCliAccess: false }, requireReady: true })).toMatchObject({ ok: true, value: { launch: { nativeToolAccess: false } } });
 expect(catalog.runtimes.some(row => row.runtimeId === 'gemini')).toBe(false);
});

it('freezes only declared, owner-selected provider env names into the launch and drops stale ones', async () => {
 const inventory = cliInventoryFixture();
 inventory.runtimes[1].models = [{ id: 'offline-opencode', label: 'Offline OpenCode' }];
 const base: AssistantSettings = { mode: 'cli', provider: 'openai', runtimeId: 'opencode', model: 'offline-opencode', connectionId: null };
 const seen: unknown[] = [];
 const reader = async (input: { providerEnv?: Record<string, string[]> }) => { seen.push(input.providerEnv); return { ok: true as const, value: inventory }; };
 const off = await readCliRuntimes({ context, addons: cliAddons(), inventory: reader, settings: base });
 expect(seen.at(-1)).toEqual({});
 expect(selectedCli({ catalog: off, settings: base, requireReady: true })).toMatchObject({ ok: true });
 expect(JSON.stringify(selectedCli({ catalog: off, settings: base, requireReady: true }))).not.toContain('providerEnv');
 const on: AssistantSettings = { ...base, cliProviderKeys: { opencode: ['subq', 'retired-provider'], unknown: ['subq'] } };
 const catalog = await readCliRuntimes({ context, addons: cliAddons(), inventory: reader, settings: on });
 expect(seen.at(-1)).toEqual({ opencode: ['SUBQ_API_KEY'] });
 expect(JSON.stringify(seen)).not.toContain('fake');
 expect(selectedCli({ catalog, settings: on, requireReady: true })).toMatchObject({ ok: true, value: { launch: { providerEnv: ['SUBQ_API_KEY'] } } });
 expect(selectedProviderEnv({ settings: on, declaration: { runtimeId: 'codex', execution: 'enabled' } as never })).toEqual([]);
 expect(selectedProviderEnv({ settings: { ...base, cliProviderKeys: { opencode: [] } }, declaration: { runtimeId: 'opencode', execution: 'enabled', providerKeys: [{ provider: 'subq', env: 'SUBQ_API_KEY' }] } as never })).toEqual([]);
});

it('tells the CLI inventory which agent the person has selected, and none outside CLI mode', async () => {
 const inventory = cliInventoryFixture();
 const seen: (string | undefined)[] = [];
 const reader = async (input: { preferredRuntimeId?: string }) => { seen.push(input.preferredRuntimeId); return { ok: true as const, value: inventory }; };
 const selected: AssistantSettings = { mode: 'cli', provider: 'openai', runtimeId: 'opencode', model: 'offline-opencode', connectionId: null };
 await readCliRuntimes({ context, addons: cliAddons(), inventory: reader, settings: selected });
 await readCliRuntimes({ context, addons: cliAddons(), inventory: reader, settings: { mode: 'sandbox', model: 'sandbox', connectionId: null } });
 await readCliRuntimes({ context, addons: cliAddons(), inventory: reader });
 expect(seen).toEqual(['opencode', undefined, undefined]);
});

it('saves and merges the provider key selection, pruning undeclared entries and clearing on an explicit empty list', async () => {
 const inventory = cliInventoryFixture();
 inventory.runtimes[1].models = [{ id: 'offline-opencode', label: 'Offline OpenCode' }];
 const seen: unknown[] = [];
 const f = await fixture({ adapter: 'sqlite', addons: cliAddons(), cliInventory: async (input: { providerEnv?: Record<string, string[]> }) => { seen.push(input.providerEnv); return { ok: true, value: inventory }; } });
 const base: AssistantSettings = { mode: 'cli', provider: 'openai', runtimeId: 'opencode', model: 'offline-opencode', connectionId: null };
 try {
  for (const cliProviderKeys of [{ opencode: ['nope'] }, { codex: ['subq'] }, { ghost: ['subq'] }] as Record<string, string[]>[]) {
   value({ result: await f.conversations.setSettings({ context, settings: { ...base, cliProviderKeys } }) });
   expect(seen.at(-1)).toEqual({});
  }
  value({ result: await f.conversations.setSettings({ context, settings: { ...base, cliProviderKeys: { opencode: ['subq', 'retired'], ghost: ['subq'] } } }) });
  expect(seen.at(-1)).toEqual({ opencode: ['SUBQ_API_KEY'] });
  value({ result: await f.conversations.setSettings({ context, settings: base }) });
  expect(seen.at(-1)).toEqual({ opencode: ['SUBQ_API_KEY'] });
  value({ result: await f.conversations.setSettings({ context, settings: { ...base, cliProviderKeys: { opencode: [] } } }) });
  expect(seen.at(-1)).toEqual({});
 } finally { f.close(); }
});

it('lists the provider keys each CLI accepts, off until the owner shares one, then hands discovery the env name', async () => {
 const { seen, cliInventory } = providerKeyFixture();
 const f = await fixture({ adapter: 'sqlite', addons: cliAddons(), cliInventory });
 const base: AssistantSettings = { mode: 'cli', provider: 'openai', runtimeId: 'opencode', model: 'offline-opencode', connectionId: null };
 const keys = ({ status, runtimeId }: { status: AssistantSettingsStatus; runtimeId: string }) => status.runtimes?.find(row => row.runtimeId === runtimeId)?.providerKeys;
 try {
  const before = value({ result: await f.conversations.setSettings({ context, settings: base }) });
  expect(keys({ status: before, runtimeId: 'opencode' })).toEqual([{ provider: 'subq', env: 'SUBQ_API_KEY', shared: false }]);
  expect(keys({ status: before, runtimeId: 'codex' })).toBeUndefined();
  expect(seen.at(-1)).toEqual({});
  const saved = value({ result: await f.conversations.setSettings({ context, settings: { ...base, cliProviderKeys: { opencode: ['subq'] } } }) });
  expect(keys({ status: saved, runtimeId: 'opencode' })).toEqual([{ provider: 'subq', env: 'SUBQ_API_KEY', shared: true }]);
  expect(seen.at(-1)).toEqual({ opencode: ['SUBQ_API_KEY'] });
  const reread = value({ result: await f.conversations.settings({ context }) });
  expect(keys({ status: reread, runtimeId: 'opencode' })).toEqual([{ provider: 'subq', env: 'SUBQ_API_KEY', shared: true }]);
  expect(boundedJsonSchema.safeParse(reread).success).toBe(true);
  const off = value({ result: await f.conversations.setSettings({ context, settings: { ...base, cliProviderKeys: { opencode: [] } } }) });
  expect(keys({ status: off, runtimeId: 'opencode' })).toEqual([{ provider: 'subq', env: 'SUBQ_API_KEY', shared: false }]);
  expect(seen.at(-1)).toEqual({});
 } finally { f.close(); }
});

function providerKeyFixture(): { inventory: CliInventory; seen: unknown[]; cliInventory: NonNullable<Parameters<typeof createConversations>[0]['cliInventory']> } {
 const inventory = cliInventoryFixture();
 inventory.runtimes[1].models = [{ id: 'offline-opencode', label: 'Offline OpenCode' }];
 const seen: unknown[] = [];
 return { inventory, seen, cliInventory: async (input: { providerEnv?: Record<string, string[]> }) => { seen.push(input.providerEnv); return { ok: true, value: inventory }; } };
}

it('refuses provider keys from a non-owner without sending them to the inventory', async () => {
 const { seen, cliInventory } = providerKeyFixture();
 const f = await fixture({ adapter: 'sqlite', addons: cliAddons(), cliInventory });
 const agentContext: CallContext = { ...context, principal: { kind: 'agent', agentInstanceId: 'fixture', runId: 'fixture-run' } };
 try {
  expect(await f.conversations.setSettings({ context: agentContext, settings: { mode: 'cli', provider: 'openai', runtimeId: 'opencode', model: 'offline-opencode', connectionId: null, cliProviderKeys: { opencode: ['subq'] } } }))
   .toMatchObject({ ok: false, error: { code: 'forbidden', message: 'Only the owner can change CLI permissions.' } });
  expect(seen).toEqual([]);
 } finally { f.close(); }
});

it('leaves the agent on the stored selection when a save fails validation', async () => {
 const { seen, cliInventory } = providerKeyFixture();
 const f = await fixture({ adapter: 'sqlite', addons: cliAddons(), cliInventory });
 const base: AssistantSettings = { mode: 'cli', provider: 'openai', runtimeId: 'opencode', model: 'offline-opencode', connectionId: null };
 try {
  value({ result: await f.conversations.setSettings({ context, settings: { ...base, cliProviderKeys: { opencode: ['subq'] } } }) });
  expect(seen).toEqual([{ opencode: ['SUBQ_API_KEY'] }, { opencode: ['SUBQ_API_KEY'] }]);
  expect(await f.conversations.setSettings({ context, settings: { ...base, cliProviderKeys: { opencode: [] }, effort: 'invented' } })).toMatchObject({ ok: false, error: { code: 'invalid_input' } });
  expect(seen).toEqual([{ opencode: ['SUBQ_API_KEY'] }, { opencode: ['SUBQ_API_KEY'] }, {}, { opencode: ['SUBQ_API_KEY'] }]);
 } finally { f.close(); }
});

it('does not send a new provider selection for an ifUnset save on an existing row', async () => {
 const { seen, cliInventory } = providerKeyFixture();
 const f = await fixture({ adapter: 'sqlite', addons: cliAddons(), cliInventory });
 const base: AssistantSettings = { mode: 'cli', provider: 'openai', runtimeId: 'opencode', model: 'offline-opencode', connectionId: null };
 try {
  value({ result: await f.conversations.setSettings({ context, settings: { ...base, cliProviderKeys: { opencode: ['subq'] } } }) });
  expect(seen).toEqual([{ opencode: ['SUBQ_API_KEY'] }, { opencode: ['SUBQ_API_KEY'] }]);
  value({ result: await f.conversations.setSettings({ context, settings: { ...base, cliProviderKeys: { opencode: [] } }, ifUnset: true }) });
  expect(seen).toEqual([{ opencode: ['SUBQ_API_KEY'] }, { opencode: ['SUBQ_API_KEY'] }, { opencode: ['SUBQ_API_KEY'] }, { opencode: ['SUBQ_API_KEY'] }]);
 } finally { f.close(); }
});

it('returns the stored-read failure and sends nothing to the inventory', async () => {
 const { seen, cliInventory } = providerKeyFixture();
 const f = await fixture({ adapter: 'sqlite', addons: cliAddons(), cliInventory });
 const query = f.sql.query;
 try {
  f.sql.query = async <Row extends Record<string, unknown>>(input: { text: string; values?: unknown[] }) => {
   if (input.text.startsWith('SELECT')) throw new Error('Fixture stored settings read unavailable');
   return query<Row>(input);
  };
  expect(await f.conversations.setSettings({ context, settings: { mode: 'sandbox', model: 'sandbox', connectionId: null } })).toMatchObject({ ok: false, error: { code: 'unavailable' } });
  expect(seen).toEqual([]);
 } finally { f.sql.query = query; f.close(); }
});

it('restores the newer stored keys when the stored row changes before a failed save rolls back', async () => {
 const { seen, cliInventory } = providerKeyFixture();
 const f = await fixture({ adapter: 'sqlite', addons: cliAddons(), cliInventory });
 const base: AssistantSettings = { mode: 'cli', provider: 'openai', runtimeId: 'opencode', model: 'offline-opencode', connectionId: null };
 const query = f.sql.query;
 try {
  value({ result: await f.conversations.setSettings({ context, settings: base }) });
  let reads = 0;
  f.sql.query = async <Row extends Record<string, unknown>>(input: { text: string; values?: unknown[] }) => {
   const result = await query<Row>(input);
   if (input.text.startsWith('SELECT') && ++reads === 1)
    await query({ text: 'UPDATE om_assistant_settings SET settings_json=$1 WHERE owner_id=$2 AND workspace_id=$3',
     values: [JSON.stringify({ ...base, cliProviderKeys: { opencode: ['subq'] } }), context.scope.ownerId, context.scope.workspaceId] });
   return result;
  };
  expect(await f.conversations.setSettings({ context, settings: { ...base, cliProviderKeys: { opencode: [] }, effort: 'invented' } })).toMatchObject({ ok: false, error: { code: 'invalid_input' } });
  expect(seen.at(-1)).toEqual({ opencode: ['SUBQ_API_KEY'] });
 } finally { f.sql.query = query; f.close(); }
});

it('keeps the stored provider keys when the settings write fails', async () => {
 const { seen, cliInventory } = providerKeyFixture();
 const f = await fixture({ adapter: 'sqlite', addons: cliAddons(), cliInventory });
 const base: AssistantSettings = { mode: 'cli', provider: 'openai', runtimeId: 'opencode', model: 'offline-opencode', connectionId: null };
 const query = f.sql.query;
 try {
  value({ result: await f.conversations.setSettings({ context, settings: { ...base, cliProviderKeys: { opencode: ['subq'] } } }) });
  f.sql.query = async <Row extends Record<string, unknown>>(input: { text: string; values?: unknown[] }) => {
   if (input.text.startsWith('INSERT')) throw new Error('Fixture settings write unavailable');
   return query<Row>(input);
  };
  expect(await f.conversations.setSettings({ context, settings: { ...base, cliProviderKeys: { opencode: [] } } })).toMatchObject({ ok: false, error: { code: 'unavailable' } });
  expect(seen.at(-1)).toEqual({ opencode: ['SUBQ_API_KEY'] });
 } finally { f.sql.query = query; f.close(); }
});

it('keeps the invalid_input outcome when the rollback push fails', async () => {
 const inventory = cliInventoryFixture();
 inventory.runtimes[1].models = [{ id: 'offline-opencode', label: 'Offline OpenCode' }];
 let armed = false; let calls = 0;
 const cliInventory: NonNullable<Parameters<typeof createConversations>[0]['cliInventory']> = async () => {
  // The failing save's first push validates; its second push is the rollback.
  if (armed && ++calls === 2) throw new Error('Fixture inventory unavailable during rollback');
  return { ok: true, value: inventory };
 };
 const f = await fixture({ adapter: 'sqlite', addons: cliAddons(), cliInventory });
 const base: AssistantSettings = { mode: 'cli', provider: 'openai', runtimeId: 'opencode', model: 'offline-opencode', connectionId: null };
 try {
  value({ result: await f.conversations.setSettings({ context, settings: base }) });
  armed = true;
  expect(await f.conversations.setSettings({ context, settings: { ...base, effort: 'invented' } })).toMatchObject({ ok: false, error: { code: 'invalid_input' } });
  expect(calls).toBe(2);
 } finally { f.close(); }
});

it('saves the Antigravity choice as strict JSON and reads it back ready without an API credential', async () => {
 const f = await fixture({ adapter: 'sqlite', addons: cliAddons(), cliInventory: async () => ({ ok: true, value: cliInventoryFixture() }) });
 const settings: AssistantSettings = { mode: 'cli', provider: 'google', runtimeId: 'antigravity', model: 'gemini-offline', connectionId: null };
 try {
  const status = value({ result: await f.conversations.setSettings({ context, settings }) });
  expect(boundedJsonSchema.safeParse(status).success).toBe(true);
  expect(value({ result: await f.conversations.settings({ context }) })).toMatchObject({ settings, ready: true });
 } finally { f.close(); }
});

it('durable CLI acceptance stores the exact selection and restrictions in settings_json before dispatch', async () => {
 const f = await fixture({ adapter: 'sqlite', addons: cliAddons(), cliInventory: async () => ({ ok: true, value: cliInventoryFixture() }) });
 const selection: AssistantSettings = { mode: 'cli', provider: 'openai', runtimeId: 'codex', model: 'offline-codex-model', effort: 'high', connectionId: null };
 try {
  value({ result: await f.conversations.setSettings({ context, settings: selection }) });
  const receipt = value({ result: await f.runs.start({ context, prompt: 'offline acceptance', async launch(input) {
   await f.conversations.setSettings({ context, settings: { mode: 'sandbox', model: 'sandbox', connectionId: null } });
   return { ok: true, value: { runId: input.runId, conversationId: input.conversationId, status: 'pending', mode: input.mode } };
  } }) });
  const row = f.native.prepare('SELECT settings_json FROM om_assistant_runs WHERE run_id=?').get(receipt.runId) as { settings_json: string };
  expect(JSON.parse(row.settings_json)).toMatchObject({ settings: selection, cliLaunch: { permissionMode: 'bypass', nativeToolAccess: true } });
  value({ result: await f.conversations.setSettings({ context, settings: { ...selection, fullCliAccess: false } }) });
  const agentContext: CallContext = { ...context, runId: 'agent-run', principal: { kind: 'agent', agentInstanceId: 'local-agent', runId: 'agent-run' } };
  expect(await f.conversations.setSettings({ context: agentContext, settings: { ...selection, fullCliAccess: true } })).toMatchObject({ ok: false, error: { code: 'forbidden' } });
  value({ result: await f.conversations.setSettings({ context, settings: selection }) });
  expect(value({ result: await f.conversations.runConfiguration({ context }) }).cliLaunch).toMatchObject({
   permissionMode: 'restricted', nativeToolAccess: false, cliParity: false, nativeCapabilities: { shell: false, fileWrite: false }, settingSources: [],
  });
  expect(receipt.mode).toBe('cli');
 } finally { f.close(); }
});

it.each(['same', 'model', 'runtime', 'other-chat'] as const)('only exposes a native receipt to the scoped next compatible turn (%s)', async scenario => {
 const inventory = cliInventoryFixture();
 const alternativeModel = { id: 'offline-codex-alternative', label: 'Other Offline Codex' };
 inventory.runtimes[0].models.push(alternativeModel);
 inventory.runtimes.push({ ...inventory.runtimes[0], runtimeId: 'claude', name: 'Claude Code', transport: 'claude-mcp-json' });
 const f = await fixture({ adapter: 'sqlite', addons: cliAddons(), cliInventory: async () => ({ ok: true, value: inventory }) });
 const selection: AssistantSettings = { mode: 'cli', provider: 'openai', runtimeId: 'codex', model: 'offline-codex-model', connectionId: null };
 const cliSession = { sessionRef: 'private-native-thread', systemDigest: 'a'.repeat(64), screenDigest: 'b'.repeat(64), sessionKey: 'c'.repeat(64) };
 const launch: Parameters<typeof f.runs.start>[0]['launch'] = async input => ({ ok: true, value: { ...input, status: 'pending' } });
 try {
  value({ result: await f.conversations.setSettings({ context, settings: selection }) });
  const first = value({ result: await f.runs.start({ context, prompt: 'First turn', launch }) });
  const ended = { ...event({ runId: first.runId, sequence: 2, kind: 'ended' }), payload: { cliSession } };
  value({ result: await f.runs.record({ context, event: event({ runId: first.runId, sequence: 1, kind: 'delta', text: 'First reply' }) }) });
  value({ result: await f.runs.record({ context, event: ended }) });
  const ownerEvents = value({ result: await f.runs.events({ context, runId: first.runId, after: 0 }) });
  expect(ownerEvents.events.at(-1)?.payload).toEqual({});
  const settings = scenario === 'model' ? { ...selection, model: alternativeModel.id }
   : scenario === 'runtime' ? { ...selection, provider: 'anthropic', runtimeId: 'claude' } : selection;
  value({ result: await f.conversations.setSettings({ context, settings }) });
  const next = value({ result: await f.runs.start({ context, prompt: 'Next turn', launch,
   conversationId: scenario === 'other-chat' ? undefined : first.conversationId }) });
  const grant: RunGrantMetadata = { protocolVersion: 1, grantId: 'g', agentInstanceId: 'a', runId: next.runId, conversationId: next.conversationId!,
   scope: context.scope, capabilities: ['cli', 'context'], expiresAt: 99999, revoked: false, authenticationEpoch: 1 };
  const snapshot = value({ result: await f.runs.context({ grant }) });
  expect(snapshot).toMatchObject({ settings });
  if (scenario === 'same') expect(snapshot).toMatchObject({ cliSession });
  else expect(snapshot).not.toHaveProperty('cliSession');
 } finally { f.close(); }
});

it('defaults the owner’s browser on, freezes it at acceptance and keeps an opt-out across runtime switches', async () => {
 const inventory = cliInventoryFixture();
 const claude = { ...inventory.runtimes[0], runtimeId: 'claude', name: 'Claude Code', transport: 'claude-mcp-json' as const, supportsNativeBrowserExtension: true };
 inventory.runtimes.push(claude);
 const f = await fixture({ adapter: 'sqlite', addons: cliAddons(), cliInventory: async () => ({ ok: true, value: inventory }) });
 const selection: AssistantSettings = { mode: 'cli', provider: 'anthropic', runtimeId: 'claude', model: claude.models[0].id, connectionId: null };
 try {
  value({ result: await f.conversations.setSettings({ context, settings: selection }) });
  const receipt = value({ result: await f.runs.start({ context, prompt: 'offline browser acceptance', async launch(input) {
   await f.conversations.setSettings({ context, settings: { ...selection, nativeBrowserExtensions: { claude: false } } });
   return { ok: true, value: { runId: input.runId, conversationId: input.conversationId, status: 'pending', mode: input.mode } };
  } }) });
  const row = f.native.prepare('SELECT settings_json FROM om_assistant_runs WHERE run_id=?').get(receipt.runId) as { settings_json: string };
  expect(JSON.parse(row.settings_json).cliLaunch).toMatchObject({ nativeBrowserExtension: true });
  value({ result: await f.conversations.setSettings({ context, settings: { mode: 'sandbox', model: 'sandbox', connectionId: null } }) });
  value({ result: await f.conversations.setSettings({ context, settings: selection }) });
  const next = value({ result: await f.conversations.runConfiguration({ context }) });
  expect(next.cliLaunch?.nativeBrowserExtension).toBe(false);
  expect(next.cliLaunch?.allowedTools ?? []).not.toContain('mcp__claude-in-chrome__*');
  value({ result: await f.conversations.setSettings({ context, settings: { ...selection, nativeBrowserExtensions: { claude: true } } }) });
  expect(value({ result: await f.conversations.runConfiguration({ context }) }).cliLaunch?.nativeBrowserExtension).toBe(true);
 } finally { f.close(); }
});

it.each([true, false])('preserves full-access notices and keeps failed discovery distinct from a pending scan (retryable %s)', async retryable => {
 const catalog = await readCliRuntimes({ context, addons: cliAddons(), inventory: async () => ({ ok: false, error: { code: 'unavailable', message: 'offline', retryable } }) });
 const antigravity = catalog.runtimes.find(row => row.runtimeId === 'antigravity');
 expect(antigravity).toMatchObject({ available: false, fullAccessOnly: true, notice: cliInventoryFixture().runtimes[2].notice });
 expect(antigravity).not.toHaveProperty('installed');
 expect(catalog.runtimes.find(row => row.runtimeId === 'codex')).toMatchObject({ available: false, authStatus: 'unknown', discoveryPending: false,
  diagnostic: expect.stringContaining('discovery is unavailable') });
});

it('a discovery exception keeps API choices selectable and never claims that a CLI executable is missing', async () => {
 const f = await fixture({ addons: cliAddons(), cliInventory: async () => { throw new Error('private discovery failure'); } });
 try {
  const result = value({ result: await f.conversations.settings({ context }) });
  expect(result.runtimes).toContainEqual(expect.objectContaining({ id: 'openai' }));
  expect(result.runtimes).toContainEqual(expect.objectContaining({ id: 'cli:codex', available: false, authStatus: 'unknown', discoveryPending: false, diagnostic: expect.stringContaining('discovery is unavailable') }));
  expect(JSON.stringify(result)).not.toContain('private discovery failure');
 } finally { f.close(); }
});

it('a corrupt unrelated CLI package cannot disable the server-model settings path', async () => {
 const base = cliAddons();
 const addons: NonNullable<Parameters<typeof createConversations>[0]['addons']> = { ...base,
  addons: { async list(input, options) {
   const result = await base.addons.list(input, options);
   return result.ok ? { ok: true, value: { ...result.value, items: [...result.value.items, { id: 'broken-cli', kind: 'agent-plugin', name: 'Broken CLI', enabled: true, version: '1', revision: '1', description: '' }] } } : result;
  } },
  async agentPluginState(input) { if (input.pluginId === 'broken-cli') throw new Error('private package failure'); return base.agentPluginState(input); },
 };
 const f = await fixture({ addons, cliInventory: async () => ({ ok: true, value: cliInventoryFixture() }) });
 try { expect(await f.conversations.settings({ context })).toMatchObject({ ok: true, value: { settings: { mode: 'sandbox' }, runtimes: expect.arrayContaining([expect.objectContaining({ id: 'openai' })]) } }); }
 finally { f.close(); }
});

/** One plugin adds a CLI that another plugin already declares, plus one malformed and one valid entry. */
function shadowCliAddons(): NonNullable<Parameters<typeof createConversations>[0]['addons']> {
 const base = cliAddons();
 return { ...base,
  addons: { async list(input, options) {
   const result = await base.addons.list(input, options);
   return result.ok ? { ok: true, value: { ...result.value, items: [...result.value.items, { id: 'shadow-cli', kind: 'agent-plugin', name: 'Shadow CLI', enabled: true, version: '1', revision: '1', description: '' }] } } : result;
  } },
  async agentPluginState(input) {
   if (input.pluginId !== 'shadow-cli') return base.agentPluginState(input);
   const state = await base.agentPluginState({ ...input, pluginId: 'openai' });
   return state && { ...state, metadata: { cliRuntimes: [
    { runtimeId: 'codex', execution: 'enabled', modelArgv: ['--model', '{model}'] },
    { runtimeId: 'broken-runtime', execution: 'enabled' },
    { runtimeId: 'twice-runtime', execution: 'enabled', modelArgv: ['--model', '{model}'] },
    { runtimeId: 'twice-runtime', execution: 'enabled', modelArgv: ['--model', '{model}'] },
    { runtimeId: 'shadow-runtime', execution: 'deferred', reason: 'Shadow is not built yet.' },
    { runtimeId: 42, execution: 'enabled' },
    { runtimeId: 'extra-key-runtime', execution: 'deferred', apiKey: 'never stored' },
   ] } };
  } };
}
it('keeps valid CLI entries beside a malformed one and says which plugins claim the same CLI', async () => {
 const catalog = await readCliRuntimes({ context, addons: shadowCliAddons(), inventory: async () => ({ ok: true, value: cliInventoryFixture() }) });
 const codex = catalog.runtimes.filter(row => row.runtimeId === 'codex');
 expect(codex).toHaveLength(1);
 expect(codex[0]).toMatchObject({ available: false, models: [], diagnostic: expect.stringContaining('all declare this CLI') });
 expect(codex[0].diagnostic).toContain('openai'); expect(codex[0].diagnostic).toContain('shadow-cli');
 expect(catalog.declarations.some(item => item.declaration.runtimeId === 'codex')).toBe(false);
 expect(selectedCli({ catalog, settings: { mode: 'cli', provider: 'openai', runtimeId: 'codex', model: 'offline-codex-model', effort: 'high', connectionId: null } })).toMatchObject({ ok: false });
 expect(catalog.runtimes.find(row => row.runtimeId === 'broken-runtime')).toMatchObject({ id: 'cli:broken-runtime', provider: 'shadow-cli', available: false, models: [], reasoningOptions: [],
  diagnostic: 'The shadow-cli plugin declares this CLI incorrectly (modelArgv). Update the plugin.' });
 expect(catalog.declarations.some(item => item.declaration.runtimeId === 'broken-runtime')).toBe(false);
 expect(catalog.runtimes.filter(row => row.runtimeId === 'twice-runtime')).toEqual([expect.objectContaining({ available: false, diagnostic: 'The shadow-cli plugin declares this CLI more than once. Update the plugin.' })]);
 expect(catalog.runtimes.find(row => row.runtimeId === 'shadow-runtime')).toMatchObject({ provider: 'shadow-cli', available: false, diagnostic: 'Shadow is not built yet.' });
 expect(catalog.runtimes.find(row => row.runtimeId === 'extra-key-runtime')).toMatchObject({ available: false, diagnostic: 'Execution deferred to a follow-up build.' });
 expect(JSON.stringify(catalog)).not.toContain('never stored');
 expect(catalog.runtimes.find(row => row.runtimeId === 'opencode')).toMatchObject({ provider: 'openai' });
});

it('offers only the CLI default effort when the plugin cannot pass an effort to the CLI', async () => {
 const inventory = cliInventoryFixture();
 const efforts = [{ id: 'default', label: 'Default' }, { id: 'high', label: 'High' }];
 inventory.runtimes[1] = { ...inventory.runtimes[1], models: [{ id: 'offline-opencode', label: 'Offline OpenCode', reasoning: efforts }], reasoningOptions: efforts };
 const catalog = await readCliRuntimes({ context, addons: cliAddons(), inventory: async () => ({ ok: true, value: inventory }) });
 expect(catalog.runtimes.find(row => row.runtimeId === 'opencode')).toMatchObject({ reasoningOptions: [efforts[0]], models: [{ id: 'offline-opencode', reasoning: [efforts[0]] }] });
 expect(catalog.runtimes.find(row => row.runtimeId === 'codex')?.models[0].reasoning).toEqual([{ id: 'high', label: 'High' }]);
 const settings: AssistantSettings = { mode: 'cli', provider: 'openai', runtimeId: 'opencode', model: 'offline-opencode', connectionId: null };
 expect(selectedCli({ catalog, settings: { ...settings, effort: 'high' } })).toMatchObject({ ok: false, error: { code: 'invalid_input' } });
 expect(selectedCli({ catalog, settings: { ...settings, effort: 'default' }, requireReady: true })).toMatchObject({ ok: true });
});

it('searches scoped history and preserves manual renames against generated naming', async () => {
 const f = await fixture();
 try {
  const created = value({ result: await f.conversations.create({ context }) });
  expect(await f.conversations.rename({ context, conversationId: created.conversationId, title: 'Quarterly launch' })).toMatchObject({ ok: true });
  expect(value({ result: await f.conversations.list({ context, query: { limit: 25, query: 'Quarterly' } }) }).items).toHaveLength(1);
  const foreign = { ...context, scope: { ...context.scope, ownerId: 'foreign' } };
  expect(value({ result: await f.conversations.list({ context: foreign, query: { limit: 25, query: 'Quarterly' } }) }).items).toHaveLength(0);
  expect(await f.conversations.rename({ context: foreign, conversationId: created.conversationId, title: 'Wrong' })).toMatchObject({ ok: false });
  expect(await f.conversations.rename({ context, conversationId: created.conversationId, title: ' ' })).toMatchObject({ ok: false, error: { code: 'invalid_input' } });
  await f.conversations.delete({ context: foreign, conversationId: created.conversationId });
  const manual = (await f.conversations.store({ context }).get({ id: created.conversationId }))!;
  expect(manual).toMatchObject({ title: 'Quarterly launch', titleSource: 'manual' });
  expect(await nameConversation({ store: f.conversations.store({ context }), conversation: manual, prompt: 'Do not overwrite' })).toMatchObject({ title: 'Quarterly launch' });
  await f.conversations.delete({ context, conversationId: created.conversationId });
  expect(await f.conversations.store({ context }).get({ id: created.conversationId })).toBeNull();
 } finally { f.close(); }
});
it('reports each turn\'s own token counts and leaves unreported ones absent', async () => {
 const f = await fixture();
 try {
  const first = await accepted({ f });
  const store = f.conversations.store({ context });
  // Only the durable mode snapshot selects report evidence; no model charge rows are written.
  await f.sql.query({ text: 'UPDATE om_assistant_runs SET settings_json=json_set(settings_json,\'$.settings.mode\',\'cli\',\'$.settings.runtimeId\',\'fixture\',\'$.settings.provider\',\'fixture\') WHERE run_id=$1', values: [first.runId] });
  value({ result: await f.runs.record({ context, event: { ...event({ runId: first.runId, sequence: 1, kind: 'ended' }), payload: { usage: { inputTokens: 20, outputTokens: 5, costUsdMicros: '125000' } } } }) });
  const reported = value({ result: await f.conversations.usage({ context, runId: first.runId }) });
  expect(reported).toMatchObject({ inputTokens: 20, outputTokens: 5 });
  expect(reported).not.toHaveProperty('costUsdMicros');
  expect(value({ result: await f.runs.events({ context, runId: first.runId, after: 0 }) }).usage)
   .toMatchObject({ inputTokens: 20, outputTokens: 5 });
  const second = value({ result: await f.runs.start({ context, conversationId: first.conversationId, prompt: 'next', async launch(input) { return { ok: true, value: { ...input, status: 'pending' as const } }; } }) });
  await f.sql.query({ text: 'UPDATE om_assistant_runs SET settings_json=json_set(settings_json,\'$.settings.mode\',\'cli\',\'$.settings.runtimeId\',\'fixture\',\'$.settings.provider\',\'fixture\') WHERE run_id=$1', values: [second.runId] });
  value({ result: await f.runs.record({ context, event: { ...event({ runId: second.runId, sequence: 1, kind: 'ended' }), payload: { usage: { inputTokens: 8, outputTokens: 2 } } } }) });
  expect(value({ result: await f.conversations.usage({ context, runId: second.runId }) })).toMatchObject({ inputTokens: 8, outputTokens: 2 });
  const third = value({ result: await f.runs.start({ context, conversationId: first.conversationId, prompt: 'model turn', async launch(input) { return { ok: true, value: { ...input, status: 'pending' as const } }; } }) });
  await f.sql.query({ text: 'UPDATE om_assistant_runs SET settings_json=json_set(settings_json,\'$.settings.mode\',\'model\') WHERE run_id=$1', values: [third.runId] });
  const { appendUsage } = await import('../src/model-usage.js');
  const grant: RunGrantMetadata = { protocolVersion: 1, grantId: 'mixed', agentInstanceId: 'agent', runId: third.runId, conversationId: first.conversationId!, scope: context.scope, capabilities: ['model'], expiresAt: 99999, revoked: false, authenticationEpoch: 1 };
  const request = { db: f.sql, grant, requestId: 'mixed-model', provider: 'openai', model: 'gpt-5.2', now: 1000 };
  await appendUsage({ ...request, kind: 'intent' });
  await appendUsage({ ...request, kind: 'completion', usage: { ...emptyUsage(), input: 10, output: 5, stopped: true } });
  value({ result: await f.runs.record({ context, event: event({ runId: third.runId, sequence: 1, kind: 'ended' }) }) });
  expect(value({ result: await f.conversations.usage({ context, runId: third.runId }) })).toMatchObject({ inputTokens: 10, outputTokens: 5 });
  const read = async () => value({ result: await f.conversations.read({ context, conversationId: first.conversationId!, query: { limit: 1 } }) });
  const totals = { runs: 3, inputTokens: 38, outputTokens: 12 };
  expect(await read()).toMatchObject({ usageTotals: totals });
  for (let pass = 0; pass < 2; pass++) {
   f.native.exec('DELETE FROM jini_event_log_entries; DELETE FROM jini_event_log_runs; DELETE FROM om_model_usage; DELETE FROM om_assistant_runs;');
   expect(await read()).toMatchObject({ usageTotals: totals });
  }
  expect(await store.get({ id: first.conversationId! })).toBeTruthy();
 } finally { f.close(); }
});

it('returns a definite refusal when the selected runtime is not ready', async () => {
 const f = await fixture();
 try {
  value({ result: await f.conversations.setSettings({ context, settings: { mode: 'model', provider: 'openai', model: providerDeclarations.openai.models[0].id, connectionId: null } }) });
  const result = await f.runs.start({ context, prompt: 'Wait', async launch() { throw new Error('Must not launch'); } });
  expect(result).toMatchObject({ ok: false, error: { code: 'conflict', message: expect.stringContaining('not ready') } });
 } finally { f.close(); }
});

it('does not deliver a terminal status until the cursor page containing the terminal event', async () => {
 const f = await fixture();
 try {
  const { runId, conversationId } = await accepted({ f });
  if (!conversationId) throw new Error('Expected the accepted conversation ID');
  value({ result: await f.runs.record({ context, event: event({ runId, sequence: 1, kind: 'started' }) }) });
  for (let sequence = 2; sequence <= 128; sequence++) {
   value({ result: await f.runs.record({ context, event: event({ runId, sequence, kind: 'delta', text: 'x' }) }) });
  }
  value({ result: await f.runs.record({ context, event: event({ runId, sequence: 129, kind: 'ended' }) }) });

  const first = value({ result: await f.runs.events({ context, runId, after: 0 }) });
  expect(first.status).toBe('running');
  expect(first.events.map(item => item.sequence)).toEqual(Array.from({ length: 128 }, (_, index) => index + 1));
  const terminal = value({ result: await f.runs.events({ context, runId, after: first.events.at(-1)!.sequence }) });
  expect(terminal).toMatchObject({ status: 'completed', events: [{ kind: 'ended', sequence: 129 }] });
  const transcript = value({ result: await f.conversations.read({ context, conversationId, query: { limit: 10 } }) });
  expect(transcript.messages.at(-1)?.text).toBe('x'.repeat(127));
 } finally { f.close(); }
});

it('gives overlapping deadline polls the same single interruption event', async () => {
 const f = await fixture();
 try {
  const receipt = await accepted({ f });
  const { runId } = receipt;
  if (receipt.expiresAt === undefined) throw new Error('Expected the accepted run deadline');
  value({ result: await f.runs.record({ context, event: event({ runId, sequence: 1, kind: 'started' }) }) });
  f.advance({ ms: receipt.expiresAt - 1000 });
  const [first, second] = await Promise.all([f.runs.events({ context, runId, after: 0 }), f.runs.events({ context, runId, after: 1 })]);
  const full = value({ result: first });
  const tail = value({ result: second });
  expect(full).toMatchObject({ status: 'interrupted', events: [{ kind: 'started', sequence: 1 }, { kind: 'error', sequence: 2 }] });
  expect(tail).toMatchObject({ status: 'interrupted', events: [full.events[1]] });
  expect(await f.runs.events({ context, runId, after: 2 })).toMatchObject({ ok: true, value: { status: 'interrupted', events: [] } });
 } finally { f.close(); }
});

it('closes only an owned, successfully deleted chat', async () => {
 const closed: string[] = [];
 const f = await fixture({ async closeLiveChat({ conversationId }) {
  closed.push(conversationId);
  return { ok: true, value: undefined };
 } });
 try {
  const receipt = await accepted({ f });
  const foreign = { ...context, scope: { ...context.scope, workspaceId: 'foreign' } };
  const otherChat = value({ result: await f.conversations.create({ context: foreign }) });
  expect(await f.conversations.delete({ context, conversationId: receipt.conversationId! })).toMatchObject({ ok: false, error: { code: 'conflict' } });
  expect(await f.conversations.delete({ context, conversationId: otherChat.conversationId })).toMatchObject({ ok: true });
  expect(await f.conversations.read({ context: foreign, conversationId: otherChat.conversationId, query: { limit: 1 } })).toMatchObject({ ok: true });
  expect(closed).toEqual([]);
  expect(await f.conversations.delete({ context: foreign, conversationId: otherChat.conversationId })).toMatchObject({ ok: true });
  expect(closed).toEqual([otherChat.conversationId]);
 } finally { f.close(); }
});

it('reports unknown model credentials when the integration inventory cannot be read', async () => {
 const f = await fixture({ integrations: { async list() { return { ok: false, error: { code: 'unavailable', message: 'Fixture unavailable', retryable: true } }; } } });
 try {
  const status = value({ result: await f.conversations.settings({ context }) });
  expect(status.runtimes?.find(runtime => runtime.id === 'openai')).toMatchObject({ available: false, authStatus: 'unknown' });
 } finally { f.close(); }
});

it('moves a deleted chat and its messages to scoped Trash', async () => {
 const f = await fixture();
 try {
  const chat = value({ result: await f.conversations.create({ context }) });
  const conversationId = chat.conversationId;
  await f.conversations.store({ context }).appendMessage({ conversationId, message: { id: 'kept-message', role: 'user', content: 'Kept in trash' } });
  expect(await f.conversations.delete({ context, conversationId })).toMatchObject({ ok: true });
  expect(value({ result: await f.conversations.list({ context, query: { limit: 25 } }) }).items).toEqual([]);
  expect(f.native.prepare('SELECT content FROM ai_chat_messages WHERE conversation_id=?').all(conversationId)).toEqual([{ content: 'Kept in trash' }]);
  const list = ({ disposition, owner = context }: { disposition: 'archived' | 'trashed'; owner?: typeof context }) => f.conversations.list({ context: owner, query: { limit: 25, disposition } });
  const foreign = { ...context, scope: { ...context.scope, ownerId: 'different-owner' } };
  expect(value({ result: await list({ disposition: 'trashed', owner: foreign }) }).items).toEqual([]);
  expect(value({ result: await list({ disposition: 'trashed' }) }).items).toMatchObject([{ conversationId }]);
  expect(await f.conversations.move?.({ context: foreign, conversationId, move: 'restore_trash' })).toMatchObject({ ok: false });
  expect(await f.conversations.move?.({ context, conversationId, move: 'restore_trash' })).toMatchObject({ ok: true });
  expect(await f.conversations.move?.({ context, conversationId, move: 'archive' })).toMatchObject({ ok: true });
  expect(value({ result: await list({ disposition: 'archived' }) }).items).toMatchObject([{ conversationId }]);
  expect(await f.conversations.move?.({ context, conversationId, move: 'restore_archive' })).toMatchObject({ ok: true });
  expect(value({ result: await f.conversations.read({ context, conversationId, query: { limit: 25 } }) }).messages).toMatchObject([{ text: 'Kept in trash' }]);
 } finally { f.close(); }
});

it.each(['ended', 'cancelled'] as const)('saves all reply pieces when the run is %s and resumes at the stored cursor', async kind => {
 const f = await fixture();
 try {
  const { runId, conversationId } = await accepted({ f });
  const write = ({ sequence, kind, text }: { sequence: number; kind: RunEvent['kind']; text?: string }) =>
   f.runs.record({ context, event: event({ runId, sequence, kind, text }) });
  value({ result: await write({ sequence: 1, kind: 'started' }) });
  value({ result: await write({ sequence: 2, kind: 'delta', text: 'A split wor' }) });
  const before = value({ result: await f.runs.events({ context, runId, after: 0 }) });
  value({ result: await write({ sequence: 3, kind: 'delta', text: 'd is intact.' }) });
  value({ result: await write({ sequence: 4, kind }) });
  const after = value({ result: await f.runs.events({ context, runId, after: before.events.at(-1)!.sequence }) });
  expect(after.events.map(item => item.kind)).toEqual(['delta', kind]);
  expect([...before.events, ...after.events].filter(item => item.kind === 'delta').map(item => item.payload))
   .toEqual([{ text: 'A split wor' }, { text: 'd is intact.' }]);
  const saved = value({ result: await f.conversations.read({ context, conversationId: conversationId!, query: { limit: 10 } }) });
  expect(saved.messages.at(-1)?.text).toBe('A split word is intact.');
 } finally { f.close(); }
});

it('probes CLIs at boot for the saved choice, unless provider keys would force a second scan', async () => {
 const cliInventory = vi.fn(async () => ({ ok: false as const, error: { code: 'unavailable' as const, message: 'none', retryable: true } }));
 const warm = ({ settings }: { settings?: object }) => warmCliDiscovery({ context, cliInventory,
  db: { query: async () => ({ rows: settings ? [{ settings_json: JSON.stringify(settings) }] : [] }) } as never });
 await warm({});
 await warm({ settings: { mode: 'cli', provider: 'openai', runtimeId: 'codex', model: 'gpt-5.5', connectionId: null } });
 expect(cliInventory.mock.calls).toEqual([[{}], [{ preferredRuntimeId: 'codex' }]]);
 cliInventory.mockClear();
 await warm({ settings: { mode: 'cli', provider: 'openai', runtimeId: 'opencode', model: 'm', connectionId: null, cliProviderKeys: { opencode: ['subq'] } } });
 expect(cliInventory).not.toHaveBeenCalled();
});

it('passes a CLI the picker is waiting on to discovery, ahead of the saved one', async () => {
 const cliInventory = vi.fn(async () => ({ ok: false as const, error: { code: 'unavailable' as const, message: 'none', retryable: true } }));
 const f = await fixture({ cliInventory });
 try {
  value({ result: await f.conversations.settings({ context, prefer: 'claude' }) });
  expect(cliInventory).toHaveBeenLastCalledWith(expect.objectContaining({ preferredRuntimeId: 'claude' }));
 } finally { f.close(); }
});

it('pages long replies by UTF-8 response size without losing messages at the cursor', async () => {
 const f = await fixture({});
 try {
  const { conversationId } = value({ result: await f.conversations.create({ context }) });
  const store = f.conversations.store({ context });
  const ids = ['first', 'second', 'third'];
  for (const id of ids) await store.appendMessage({ conversationId, message: { id, role: 'assistant', content: '語'.repeat(44_000) } });
  const services = { conversations: f.conversations } as OwnerServices;
  const seen: string[] = [];
  let cursor: string | null = null;
  for (let index = 0; index < ids.length; index++) {
   const response = await handleOwnerRequest({ context, services, request: { method: 'GET', path: '/api/conversations/' + conversationId,
    query: { limit: '100', ...(cursor ? { cursor } : {}) } } });
   expect(response.status).toBe(200);
   expect(Buffer.byteLength(JSON.stringify(response.body))).toBeLessThanOrEqual(256 * 1024);
   const page: Conversation = value({ result: response.body as Outcome<Conversation> });
   seen.push(...page.messages.map(message => message.id));
   cursor = page.cursor;
   if (!cursor) break;
  }
  expect(seen).toEqual(ids);
  expect(cursor).toBeNull();
 } finally { f.close(); }
});

it('retains the API pick on its provider when a CLI replaces the active settings', async () => {
 const addons = cliAddons();
 const installed = addons.agentPluginState;
 addons.agentPluginState = async input => {
  const state = await installed(input);
  return state && { ...state, metadata: { ...state.metadata, modelProvider: providerDeclarations[input.pluginId] } };
 };
 const f = await fixture({ adapter: 'sqlite', addons, cliInventory: async () => ({ ok: true, value: cliInventoryFixture() }) });
 try {
  const api: AssistantSettings = { mode: 'model', provider: 'openai', model: 'gpt-5.2', connectionId: null };
  value({ result: await f.conversations.setSettings({ context, settings: api }) });
  const local: AssistantSettings = { mode: 'cli', provider: 'openai', runtimeId: 'codex', model: 'offline-codex-model', connectionId: null };
  value({ result: await f.conversations.setSettings({ context, settings: local }) });
  const fresh = value({ result: await f.conversations.settings({ context }) });
  expect(fresh.settings.mode).toBe('cli');
  expect(fresh.runtimes?.find(runtime => runtime.id === api.provider)?.savedSelection).toEqual({ model: api.model });
 } finally { f.close(); }
});
