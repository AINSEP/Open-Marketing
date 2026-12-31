import Database from 'better-sqlite3';
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { createSqliteChatStore } from '@jini-ai/chat/store/sqlite';
import { createDurableRunStore, createChatRunLedger } from '@jini-ai/chat/store/runtime';
import { openSqliteConnection } from '@jini-ai/db/sqlite';
import type { KyselyKernel } from '@jini-ai/db/kernel';
import type { CallContext } from '@open-marketing/contracts';
import { bindAssistantEventReads } from '../src/assistant-event-reads.js';
import { createKernelSqliteEventLog } from '../src/composition/assistant-event-log.js';
import { bindServerDatabase } from '../src/composition/database.js';
import { createConversations } from '../src/conversations.js';
import { assistantEventLimit } from '../src/run-limits.js';
import { createAssistantRuns, type AssistantDatabase } from '../src/runs.js';

type ConversationInputs = Parameters<typeof createConversations>[0];
type RunInputs = Parameters<typeof createAssistantRuns>[0];

export const restartTurnContext: CallContext = {
 scope: { ownerId: 'owner', workspaceId: 'workspace' },
 principal: { kind: 'owner', ownerId: 'owner' },
 correlationId: 'om-chat-send-fixture', traceId: 'fixture',
};

async function prepareDatabase(required: { native: Database.Database; beforeChatUpgrade?(required: { native: Database.Database }): void }) {
 const { native } = required;
 const apply = async ({ files }: { files: string[] }) => {
  for (const file of files) native.exec(await readFile(new URL('../migrations/' + file, import.meta.url), 'utf8'));
 };
 await apply({ files: ['0001_assistant.sql', '0005_chat_backend.sql', '0006_alerts.sql'] });
 required.beforeChatUpgrade?.({ native });
 await apply({ files: ['0008_chat_store_compatibility.sql', '0009_assistant_run_retention.sql', '0014_assistant_event_log.sql', '0020_chat_history.sql', '0022_run_receipts.sql', '0027_chat_usage.sql'] });
}

export async function conversationRuntime(required: {
 context: CallContext; filename?: string; reopen?: boolean;
 stores?: ConversationInputs['stores']; addons?: ConversationInputs['addons'];
 integrations?: ConversationInputs['integrations']; cliInventory?: ConversationInputs['cliInventory'];
 closeLiveChat?: ConversationInputs['closeLiveChat']; observeRun?: RunInputs['observeRun']; reportDeadline?: RunInputs['reportDeadline'];
 beforeChatUpgrade?(required: { native: Database.Database }): void;
}) {
 const { context, addons, closeLiveChat, cliInventory } = required;
 const native = required.filename
  ? openSqliteConnection({ filePath: required.filename, open: ({ filePath }) => new Database(filePath) })
  : new Database(':memory:');
 native.pragma('foreign_keys = ON');
 if (!required.reopen) await prepareDatabase({ ...required, native });
 let now = 1000;
 let id = 0;
 // Reopening the file starts a new process ID source, as production does.
 const ids = { next: () => required.filename ? randomUUID() : 'id-' + ++id };
 const clock = { now: () => now };
 const observer = { observe() {} };
 const db = bindServerDatabase({ native, context, observer });
 const sql: ConversationInputs['db'] = { query: input => db.unit.transaction({ work: ({ session }) => session.query(input) }) };
 const kernel = db.kernel as unknown as KyselyKernel<AssistantDatabase>;
 const eventReads = bindAssistantEventReads({ kernel });
 const conversations = createConversations({ eventReads, storedCharts: { chartOperations: eventReads.chartOperations, clock, ids },
  addons, closeLiveChat, cliInventory, stores: required.stores ?? (({ scope }) => createSqliteChatStore({ kernel, scope, clock: { nowMs: () => 1000 } })),
  db: sql, kernel, ids, observer,
  integrations: required.integrations ?? { async list() { return { ok: true, value: { items: [], cursor: null } }; } } });
 const eventLog = await createKernelSqliteEventLog({ kernel, clock: { nowMs: () => clock.now() } },
  { schemaSetup: 'host', maxEntriesPerRun: assistantEventLimit });
 const runs = createAssistantRuns({ observeRun: required.observeRun, reportDeadline: required.reportDeadline, kernel, eventLog, eventReads, conversations, clock, ids, observer,
  media: { readImage: async () => ({ ok: false as const, error: { code: 'unavailable' as const, message: 'unused', retryable: false } }) },
  durable: createDurableRunStore({ kernel, isDaemonRunId: () => true }), ledger: createChatRunLedger({ kernel, isDaemonRunId: () => true }) });
 return { conversations, runs, eventReads, kernel, native, sql, addons, unit: db.unit,
  advance(required: { ms?: number } = {}) { now += required.ms ?? 8000; }, close() { native.close(); } };
}
