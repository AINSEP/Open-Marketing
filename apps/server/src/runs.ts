import { createHash } from 'node:crypto';
import type { AssistantEventReads, ChatTurnHistory } from './assistant-event-reads.js';
import type { SqliteEventLogDatabase, SqliteEventLogWithReceipts } from './composition/assistant-event-log.js';
/** Jini durable acceptance/transcripts plus OM-scoped event observation. No billed request is replayed. */
import { redactUserText } from '@jini-ai/chat';
import { createRunAcceptance } from '@jini-ai/chat/server/durable-runs';
import type { DurableRunStore } from '@jini-ai/chat/server/durable-runs';
import type { ChatRunLedger, ChatDatabase as JiniDatabase } from '@jini-ai/chat/store/runtime';
import type { KyselyKernel } from '@jini-ai/db/kernel';
import { DOCUMENT_CONTENT_TYPES, decodeDocumentUtf8, DOCUMENT_EXTRACTION_LIMITS, sniffContentType, withSha256Lock } from '@jini-ai/cms/media';
import { createUnpdfDocumentTextExtractor } from '@jini-ai/cms/media/plugins/document-text/unpdf';
import { sql } from 'kysely';
import { z } from 'zod';
import type { MediaLibrary } from '@open-marketing/media-library';
import { addonZipExtension, chatDocumentMaxBytes, chatAttachmentSchema, chatAttachmentsSchema, chatImageMaxBytes, chatImagesMaxBytes, chatMaxAttachmentBytes, chatMaxImages, assistantHistoryBytes, modelBrokerMaxBytes, assistantContextSchema, callContextSchema, chatFailureSchema, idSchema, parseBoundary, runEventSchema } from '@open-marketing/contracts';
import type { AssistantUsage, AssistantRunSurface, ChatAttachmentRef, AssistantContext, CallContext, CallOptions, ClockPort, IdPort, ObserverPort, Outcome, RunEvent, RunGrantMetadata } from '@open-marketing/contracts';
import type { Conversations } from './conversations.js';
import { conversationBoundary, nameConversation, savedFailureLabel } from './conversations.js';
import { conversationCliSessions, publicAssistantEvent } from './conversation-cli-sessions.js';
import { localFailure } from './composition/local-auth.js';
import { readWorkspaceTime, type WorkspaceClock } from './composition/local-calendar.js';
import { createRunFileReader, runFileResult, type ReadRunAttachmentFile } from './om-tools/run-attachments.js';
import type { OwnerRunPort } from './ports.js';
import type { ObservedRun } from './product-usage/capture.js';
import { assistantEventLimit, runDeadlineMs } from './run-limits.js';
import { failureCauseClass, redactFailureText } from './failure-detail.js';
import { chatAttachmentLockKey, type ChatMedia } from './composition/catalog.js';

/** Extra tables belong to the server; Jini borrows the same host-owned kernel. */
export type AssistantDatabase = JiniDatabase & SqliteEventLogDatabase & {
 om_assistant_runs: { run_id: string; owner_id: string; workspace_id: string; conversation_id: string; message_id: string;
  context_json: string; settings_json: string; status: 'running' | 'completed' | 'cancelled' | 'interrupted'; expires_at: number; retained_bytes: number };
 server_media_record: { owner_id: string; workspace_id: string; kind: string; record_key: string; payload: string };
};
type Receipt = Awaited<ReturnType<OwnerRunPort['start']>>;
/** Which AI a run was admitted with. A CLI left on its default model names none here. */
export interface RunAi { provider?: string; model?: string; cli?: string }
type StartInput = { deps: Dependencies } & Parameters<AssistantRuns['start']>[0];
/** `savedText` is the person's message exactly as the chat keeps it. */
type LaunchInput = { runId: string; savedText?: string; conversationId: string; mode: 'sandbox' | 'model' | 'cli'; expiresAt: number; ai?: RunAi };
/** Extends the existing process controller; scope, grants and revocation stay with OM. */
export interface AssistantRuns {
 start(required: { context: CallContext; prompt: string; typed?: string; attachments?: ChatAttachmentRef[]; conversationId?: string; surface?: AssistantRunSurface; beforeAccept?(): Outcome<void>; launch(required: LaunchInput): Promise<Receipt> }): Promise<Receipt>;
 record(required: { context: CallContext; event: RunEvent }): Promise<Outcome<void>>;
 events(required: { context: CallContext; runId: string; after: number }): ReturnType<OwnerRunPort['events']>;
 context(required: { grant: RunGrantMetadata }): Promise<Outcome<AssistantContext | { mode: 'local-sandbox' }>>;
 document?(required: { grant: RunGrantMetadata; assetId: string; signal?: AbortSignal }): Promise<Outcome<{ bytes: Uint8Array; contentType: string }>>;
 initialize(required: { context: CallContext }): Promise<Outcome<void>>;
}
interface Dependencies { eventReads: AssistantEventReads; eventLog: Pick<SqliteEventLogWithReceipts, 'appendWithResult'>; media: Pick<MediaLibrary, 'readImage'> & Partial<Pick<ChatMedia, 'readAttachment' | 'readPublishedAttachment' | 'packageAttachment'>>; kernel: KyselyKernel<AssistantDatabase>; durable: DurableRunStore; ledger: ChatRunLedger; conversations: Conversations; clock: ClockPort; ids: IdPort; observer: ObserverPort; exactSecrets?: readonly string[]; workspaceClock?: WorkspaceClock;
 /** Told when a turn is accepted and when it settles. It must not throw. */
 observeRun?(required: ObservedRun): void;
 reportDeadline?(required: Record<string, never>): string }
type RunRow = AssistantDatabase['om_assistant_runs'];
type EventInput = { deps: Dependencies; context: CallContext; event: RunEvent };

/** Stored authority is scope-bound on every read. Tokens are never persisted. */
async function ownedRun(required: { deps: Dependencies; context: CallContext; runId: string }): Promise<RunRow | undefined> {
 return required.deps.kernel.run(db => db.selectFrom('om_assistant_runs').selectAll().where('run_id', '=', required.runId)
  .where('owner_id', '=', required.context.scope.ownerId).where('workspace_id', '=', required.context.scope.workspaceId).executeTakeFirst());
}
function finalStatus(required: { kind: RunEvent['kind'] }): RunRow['status'] {
 switch (required.kind) { case 'ended': return 'completed'; case 'cancelled': return 'cancelled'; case 'error': return 'interrupted'; default: return 'running'; }
}
/** Cursor pages stay <=128 events and <=192 KiB so the existing HTTP response cap remains honest. */
async function page(required: { deps: Dependencies; context: CallContext; row: ChatTurnHistory; after: number }): ReturnType<OwnerRunPort['events']> {
 const rows = await required.deps.eventReads.page({ runId: required.row.run_id, after: required.after });
 const events: RunEvent[] = []; let bytes = 0;
 for (const row of rows) {
  bytes += Buffer.byteLength(row.data);
  if (bytes > 196608) break;
  const parsed = parseBoundary({ schema: runEventSchema, input: JSON.parse(row.data) });
  if (!parsed.ok) return parsed;
  events.push(publicAssistantEvent({ event: parsed.value }));
 }
 // A terminal DB row may still have multiple cursor pages waiting to be read.
 const tail = events.at(-1);
 const status = tail && tail.kind !== 'ended' && tail.kind !== 'cancelled' && tail.kind !== 'error' ? 'running' : required.row.status;
 const usage = await runUsage({ ...required, mode: required.row.mode, runId: required.row.run_id });
 if (!usage.ok) return usage;
 return { ok: true, value: { runId: required.row.run_id, status, events, ...(usage.value ? { usage: usage.value } : {}) } };
}

/** No recovery engine is enabled: old authority is interrupted, saved work remains readable.
 * @example const runs = createAssistantRuns({ kernel, eventLog, eventReads, durable, ledger, conversations, media, clock, ids, observer });
 * @complexity <=8,192 events/2 MiB per run; indexed reads and one locked transaction per accepted event.
 */
export type WorkspaceDocumentReader = (input: { context: CallContext; id: string; maxBytes: number }, options?: CallOptions) => Promise<{ bytes: Uint8Array; name: string; mime?: string } | undefined>;

export function createAssistantRuns(required: Dependencies): AssistantRuns & { localImportScope(required: { context: CallContext }): ReturnType<typeof localImportScope>; readWorkspaceDocument: WorkspaceDocumentReader; readAttachmentFile: ReadRunAttachmentFile; hasRunPackage(required: { context: CallContext; id: string; name: string }): Promise<boolean>; hasLeadAttachment(required: { context: CallContext; attachmentId: string }): Promise<boolean>; leadAttachmentIdByName(required: { context: CallContext; name: string }): Promise<string | undefined> } {
 const boundary = <T>(input: { context: CallContext; operation: string; work(): Promise<Outcome<T>> }) => conversationBoundary({ ...input, observer: required.observer });
 const cliSessions = conversationCliSessions(required);
 const reader = createRunFileReader({});
 return {
  start: input => boundary({ context: input.context, operation: 'assistant.run.accept', work: () => startAssistantRun({ deps: required, ...input }) }),
  record: input => boundary({ ...input, operation: 'assistant.event.persist', work: () => persistEvent({ deps: required, ...input }) }),
  events: input => boundary({ ...input, operation: 'assistant.events.read', work: async () => {
   const scope = { ...input.context.scope, runId: input.runId };
   let row = await required.eventReads.chatTurn(scope);
   if (row?.status === 'running' && row.expires_at <= required.clock.now({})) {
    await interruptRun({ deps: required, ...input, expired: true });
    row = await required.eventReads.chatTurn(scope);
   }
   if (!row) return localFailure({ code: 'forbidden', message: 'Run unavailable in owner scope' });
   return page({ deps: required, ...input, row });
  } }),
  context: async input => {
   const context = grantContext(input);
   return boundary({ context, operation: 'assistant.context.read', work: async () => {
    const row = await ownedRun({ deps: required, context, runId: input.grant.runId });
    if (!row || row.conversation_id !== input.grant.conversationId || !runReadable({ deps: required, grant: input.grant, row })) return localFailure({ code: 'forbidden', message: 'Run context unavailable' });
    const parsed = parseBoundary({ schema: assistantContextSchema, input: JSON.parse(row.settings_json) });
    if (!parsed.ok) return localFailure({ message: 'Run context unavailable' });
    if (parsed.value.settings.mode === 'sandbox') return { ok: true, value: { mode: 'local-sandbox' as const } };
    const cliSession = await cliSessions.read({ context, frozen: parsed.value, conversationId: row.conversation_id, messageId: row.message_id });
    return resolveRunImages({ deps: required, context, frozen: cliSession ? { ...parsed.value, cliSession } : parsed.value });
   } });
  },
  document(input) {
   const context = grantContext(input);
   return boundary({ context, operation: 'assistant.document.read', work: () => runDocument({ deps: required, context, ...input }) });
  },
  localImportScope: input => localImportScope({ ...input, deps: required }),
  readWorkspaceDocument: (input, options) => workspaceDocument({ ...input, deps: required }, options),
  readAttachmentFile: input => boundary({ ...input, operation: 'assistant.document.tool', work: () => attachmentFile({ ...input, deps: required, reader }) }),
  hasRunPackage(input) {
   return acceptsRunFile({ ...input, deps: required, id: input.id, matches: ref => ref.name === input.name });
  },
  hasLeadAttachment(input) {
   return activeFileCaller({ ...input, deps: required });
  },
  leadAttachmentIdByName: input => leadFileByName({ ...input, deps: required }),
  initialize: input => boundary({ ...input, operation: 'assistant.runs.interrupt', work: async () => {
   // Bounded boot batches interrupt, never reissue a model request or restore a token.
   while (true) {
    const rows = await required.kernel.run(db => db.selectFrom('om_assistant_runs').selectAll().where('status', '=', 'running').limit(100).execute());
    if (!rows.length) break;
    for (const row of rows) {
     const context = callContextSchema.parse(JSON.parse(row.context_json));
     await interruptRun({ deps: required, context, runId: row.run_id });
    }
   }
   return { ok: true, value: undefined };
  } }),
 };
}

const localImportTurn = z.object({ userMessage: z.object({ role: z.literal('user'), content: z.string().max(65536) }), prompt: z.string().max(65536).optional() });

/** A path outside the runtime workspace must come from the accepted user turn. */
async function localImportScope(input: { context: CallContext; deps: Dependencies }) {
 const { principal, scope } = input.context;
 if (principal.kind !== 'agent') return;
 const row = await ownedRun({ ...input, runId: principal.runId });
 if (!row || !activeRun({ ...input, row })) return;
 const accepted = await input.deps.durable.find({ runId: principal.runId, principalId: scope.ownerId }, {});
 if (!accepted || accepted.conversationId !== row.conversation_id || accepted.workspaceId !== scope.workspaceId) return;
 const turn = localImportTurn.parse(JSON.parse(accepted.request.contextRef));
 return { conversationId: row.conversation_id, prompt: turn.prompt ?? turn.userMessage.content };
}

/** File receipts frozen into the authenticated current turn. Owners use scoped storage and have none here. */
async function runFileRefs(input: { context: CallContext; deps: Dependencies }): Promise<ChatAttachmentRef[]> {
 const runId = input.context.runId ?? (input.context.principal.kind === 'agent' ? input.context.principal.runId : undefined);
 if (!runId) return [];
 const row = await ownedRun({ ...input, runId });
 if (!row || !activeRun({ ...input, row })) return [];
 return assistantContextSchema.parse(JSON.parse(row.settings_json)).attachments ?? [];
}

/** Match only file receipts frozen into the authenticated current turn. Owners use scoped storage. */
async function acceptsRunFile(input: { context: CallContext; id: string; deps: Dependencies; matches(ref: ChatAttachmentRef): boolean }): Promise<boolean> {
 const runId = input.context.runId ?? (input.context.principal.kind === 'agent' ? input.context.principal.runId : undefined);
 if (!runId) return input.context.principal.kind === 'owner';
 return (await runFileRefs(input)).some(ref => ref.kind === 'file' && ref.path === input.id && input.matches(ref));
}

async function activeFileCaller(input: { context: CallContext; deps: Dependencies }): Promise<boolean> {
 const { principal } = input.context;
 if (principal.kind !== 'agent') return principal.kind === 'owner';
 return activeRun({ ...input, row: await ownedRun({ ...input, runId: principal.runId }) });
}

async function leadFileByName(input: { context: CallContext; deps: Dependencies; name: string }): Promise<string | undefined> {
 if (!/\.(csv|tsv|xlsx)$/i.test(input.name) || !await activeFileCaller(input)) return;
 const selected = await conversationFileByName(input);
 if (selected) return selected.path;
 const { scope } = input.context;
 const rows = await input.deps.kernel.run(db => db.selectFrom('server_media_record').select('record_key')
  .where('owner_id', '=', scope.ownerId).where('workspace_id', '=', scope.workspaceId).where('kind', '=', 'media')
  .where(sql`json_extract(payload,'$.kind')`, '=', 'document').where(sql`json_extract(payload,'$.chatBatch')`, 'is', null)
  .where(sql`lower(json_extract(payload,'$.originalFilename'))`, '=', input.name.toLowerCase()).limit(2).execute());
 return rows.length === 1 ? rows[0].record_key : undefined;
}

async function conversationFileByName(input: { context: CallContext; deps: Dependencies; name: string }): Promise<ChatAttachmentRef | undefined> {
 const matches = (ref: ChatAttachmentRef) => ref.kind === 'file' && ref.name.toLowerCase() === input.name.toLowerCase();
 const current = (await runFileRefs(input)).find(matches);
 if (current || input.context.principal.kind !== 'agent') return current;
 const row = await ownedRun({ ...input, runId: input.context.principal.runId });
 if (!row) return;
 // Saved pages run oldest first. A newer upload can reuse a filename.
 let latest: ChatAttachmentRef | undefined;
 let cursor: string | undefined;
 do {
  const history = await input.deps.conversations.read({ context: input.context, conversationId: row.conversation_id, query: { limit: 100, cursor } });
  if (!history.ok) return;
  latest = history.value.messages.flatMap(message => message.attachments ?? []).findLast(matches) ?? latest;
  cursor = history.value.cursor ?? undefined;
 } while (cursor);
 return latest;
}

function grantContext(required: { grant: RunGrantMetadata }): CallContext {
 const { grant } = required;
 return { scope: grant.scope, principal: { kind: 'agent', runId: grant.runId, agentInstanceId: grant.agentInstanceId }, correlationId: grant.grantId, traceId: grant.grantId };
}

function runReadable(required: { deps: Dependencies; grant: RunGrantMetadata; row: RunRow | undefined }): boolean {
 const now = required.deps.clock.now({});
 return !required.grant.revoked && required.grant.expiresAt > now && activeRun(required);
}

/** Resolve saved scope/settings before reserving a conversation slot; model failures never fall back. */
async function prepareRun(required: { deps: Dependencies; context: CallContext }, options: { requestedConversationId?: string; attachmentCount?: number } = {}): Promise<Outcome<{ conversationId: string; modelContext: AssistantContext }>> {
 const { deps, context } = required;
 const { requestedConversationId, attachmentCount } = options;

   const configuration = await deps.conversations.runConfiguration({ context });
   if (!configuration.ok) return configuration;
   const conversation = requestedConversationId ? await deps.conversations.store({ context }).get({ id: requestedConversationId }) : null;
   if (requestedConversationId && !conversation) return localFailure({ code: 'forbidden', message: 'Conversation unavailable in owner scope' });
   const created = conversation ? { ok: true as const, value: { conversationId: conversation.id } } : await deps.conversations.create({ context });
   if (!created.ok) return created;
   const conversationId = created.value.conversationId;
   const contextResult = await deps.conversations.modelContext({ context, conversationId, settings: configuration.value.settings }, { configuration: configuration.value, attachmentCount });
   if (!contextResult.ok) return contextResult;
   const workspaceTime = deps.workspaceClock && readWorkspaceTime(deps.workspaceClock);
   return { ok: true, value: { conversationId, modelContext: { ...contextResult.value, ...(workspaceTime ? { workspaceTime } : {}) } } };
}
/** Chat storage masks the person's words this way. */
function storedText({ prompt, typed }: { prompt: string; typed?: string }): string { return redactUserText({ text: typed ?? prompt }).text; }

/** The chat saves only the person's words; the composed prompt stays with the request for this turn's checks. */
function acceptedContext(required: { deps: Dependencies; prompt: string; typed?: string; messageId: string; modelContext: AssistantContext }): string {
 const { prompt, typed } = required;
 const userMessage = { id: required.messageId, role: 'user', content: typed ?? prompt, attachments: required.modelContext.attachments, createdAt: required.deps.clock.now({}) };
 return JSON.stringify({ userMessage, ...(typed ? { prompt } : {}) });
}
function runAi({ settings }: Pick<AssistantContext, 'settings'>): RunAi | undefined {
 if (settings.mode === 'sandbox') return undefined;
 return { provider: settings.provider, model: settings.model === 'default' ? undefined : settings.model,
  cli: settings.mode === 'cli' ? settings.runtimeId : undefined };
}

/** Acceptance and OM cursor metadata share one kernel transaction. The Jini launch callback only
 * records dispatch identity here; effects run after this function commits.
 */
async function acceptRun(required: { deps: Dependencies; context: CallContext; prompt: string; typed?: string; conversationId: string; modelContext: AssistantContext; deliveryId?: string }): Promise<LaunchInput> {
 const { deps, context, conversationId, modelContext } = required;
   const runId = required.deliveryId ?? deps.ids.next({});
   // Keep the delivery prefix visible so Studio can recover a lost POST response from history.
   const historyId = idSchema.safeParse(context.correlationId + ':' + runId);
   const userMessageId = context.correlationId.startsWith('om-chat-send-') && historyId.success ? historyId.data : deps.ids.next({});
   let dispatch: LaunchInput | undefined;
   const acceptance = createRunAcceptance({ store: deps.durable, now: () => deps.clock.now({}), mintRunId: () => runId,
    sanitizeContextRef: value => value.contextRef, attach() {}, async launch({ run }) {
     const expiresAt = deps.clock.now({}) + runDeadlineMs;
     await deps.kernel.run(db => db.insertInto('om_assistant_runs').values({ run_id: run.runId, owner_id: context.scope.ownerId,
      workspace_id: context.scope.workspaceId, conversation_id: conversationId, message_id: run.messageId,
      context_json: JSON.stringify(context), settings_json: JSON.stringify(modelContext), status: 'running', expires_at: expiresAt, retained_bytes: 0 }).execute());
     dispatch = { runId: run.runId, savedText: storedText(required), conversationId, mode: modelContext.settings.mode, expiresAt, ai: runAi(modelContext) };
    } });
   // Jini accepts the logical turn; its launch hook only records OM metadata in this transaction.
   // The actual process request follows commit, so callbacks never wait on an HTTP-held DB lock.
   await deps.kernel.transaction(async () => {
   const refs = modelContext.attachments ?? [];
   if (refs.length && deps.media.readAttachment) await deps.kernel.run(db => db.updateTable('server_media_record')
    .set({ payload: sql<string>`json_remove(payload,'$.chatBatch')` })
    .where('owner_id', '=', context.scope.ownerId).where('workspace_id', '=', context.scope.workspaceId)
    .where('kind', '=', 'media').where('record_key', 'in', refs.map(ref => ref.path))
    .where(sql`json_extract(payload,'$.chatBatch')`, 'is not', null).execute());
   await acceptance.accept({ principalId: context.scope.ownerId, workspaceId: context.scope.workspaceId, conversationId,
    messageId: deps.ids.next({}), request: { agentId: 'om', contextRef: acceptedContext({ ...required, messageId: userMessageId }) } });
   if (!dispatch) throw new Error('Run metadata acceptance failed');
   });
   return dispatch!;
}
/** The Studio correlation is stable across retries. Scope it before reusing the run table's primary
 * key so the receipt survives a restart and follows existing run retention. Other callers mint IDs. */
function studioDeliveryId({ context }: Pick<StartInput, 'context'>): string | undefined {
 const { correlationId, principal, scope } = context;
 if (principal.kind !== 'owner' || !correlationId.startsWith('om-chat-send-')) return;
 // Keep the UUID-length budget of the original run ID in the prefixed history message ID.
 const digest = createHash('sha256').update(JSON.stringify([scope.ownerId, scope.workspaceId, correlationId])).digest('base64url');
 return 'run-' + digest.slice(0, 32);
}

/** Older Studio deliveries used a random run ID. Seek the indexed user message prefix and verify
 * the saved run's exact correlation and owner scope before returning its receipt. */
async function findAcceptedDelivery(required: { deps: Dependencies; context: CallContext; runId: string }): Promise<RunRow | undefined> {
 const stored = await ownedRun(required);
 if (stored) return stored;
 const { correlationId, scope } = required.context;
 return required.deps.kernel.run(db => db.selectFrom('ai_chat_messages as turn')
  .innerJoin('om_assistant_runs as run', join => join
   .on('run.run_id', '=', sql<string>`substr(turn.id, length(${correlationId}) + 2)`)
   .onRef('run.conversation_id', '=', 'turn.conversation_id'))
  .selectAll('run').where('turn.role', '=', 'user')
  .where('turn.id', '>=', correlationId + ':').where('turn.id', '<', correlationId + ';')
  .where('run.owner_id', '=', scope.ownerId).where('run.workspace_id', '=', scope.workspaceId)
  .where(sql<string>`json_extract(run.context_json, '$.correlationId')`, '=', correlationId)
  .orderBy('turn.position').limit(1).executeTakeFirst());
}

// Compare the same masked text the durable store records. Attachment names and sizes
// may have been canonicalized at acceptance, so compare their ordered asset identities.
async function sameDelivery(required: StartInput & { messageId: string; attachmentsAtAcceptance: readonly { path: string }[] }): Promise<boolean> {
 const refs = required.attachments ?? [];
 const saved = required.attachmentsAtAcceptance;
 if (refs.length !== saved.length || refs.some((ref, index) => ref.path !== saved[index]?.path)) return false;
 const attempt = await required.deps.kernel.run(db => db.selectFrom('assistant_run_attempts')
  .select('accepted_json').where('message_id', '=', required.messageId).executeTakeFirst());
 if (!attempt) return false;
 const request = z.object({ contextRef: z.string() }).parse(JSON.parse(attempt.accepted_json));
 const turn = z.object({ userMessage: z.object({ content: z.string() }), prompt: z.string().optional() }).parse(JSON.parse(request.contextRef));
 return turn.userMessage.content === storedText(required)
  && (turn.prompt ?? turn.userMessage.content) === redactUserText({ text: required.prompt }).text;
}

type AcceptedStart = { dispatch: LaunchInput } | { receipt: Extract<Receipt, { ok: true }>['value'] };

/** Return the accepted receipt. The event endpoint reports the current (possibly terminal) status. */
async function replayAcceptedRun(required: StartInput & { previous: RunRow }): Promise<Outcome<AcceptedStart>> {
 const { previous } = required;
 if (required.conversationId && required.conversationId !== previous.conversation_id)
  return localFailure({ code: 'conflict', message: 'Conversation unavailable in owner scope' });
 const frozen = assistantContextSchema.parse(JSON.parse(previous.settings_json));
 if (!await sameDelivery({ ...required, messageId: previous.message_id, attachmentsAtAcceptance: frozen.attachments ?? [] }))
  return localFailure({ code: 'conflict', message: 'Delivery already used for a different message.' });
 return { ok: true, value: { receipt: { runId: previous.run_id, conversationId: previous.conversation_id,
  mode: frozen.settings.mode, status: 'pending', expiresAt: previous.expires_at } } };
}

type RetiredRun = { run_id: string; conversation_id: string; message_id: string; mode: LaunchInput['mode']; expires_at: number; attachments: string };

async function retiredDelivery(required: StartInput & { deliveryId: string }): Promise<Outcome<AcceptedStart> | undefined> {
 const { scope, correlationId } = required.context;
 const [previous] = await required.deps.kernel.query(sql<RetiredRun>`SELECT run_id,conversation_id,message_id,mode,expires_at,attachments
  FROM om_retired_run WHERE owner_id=${scope.ownerId} AND workspace_id=${scope.workspaceId} AND correlation_id=${correlationId}
  ORDER BY (run_id=${required.deliveryId}) DESC LIMIT 1`);
 if (!previous) return;
 if (required.conversationId && required.conversationId !== previous.conversation_id)
  return localFailure({ code: 'conflict', message: 'Conversation unavailable in owner scope' });
 const attachmentsAtAcceptance = z.array(z.object({ path: z.string() })).parse(JSON.parse(previous.attachments));
 if (!await sameDelivery({ ...required, messageId: previous.message_id, attachmentsAtAcceptance }))
  return localFailure({ code: 'conflict', message: 'Delivery already used for a different message.' });
 return { ok: true, value: { receipt: { runId: previous.run_id, conversationId: previous.conversation_id,
  mode: previous.mode, status: 'pending', expiresAt: previous.expires_at } } };
}

async function acceptAssistantRun(required: StartInput & { deliveryId?: string }): Promise<Outcome<AcceptedStart>> {
 const previous = required.deliveryId ? await findAcceptedDelivery({ ...required, runId: required.deliveryId }) : undefined;
 if (previous) return replayAcceptedRun({ ...required, previous });
 const retired = required.deliveryId ? await retiredDelivery({ ...required, deliveryId: required.deliveryId }) : undefined;
 if (retired) return retired;
 const admission = required.beforeAccept?.();
 if (admission && !admission.ok) return admission;
 const prepared = await prepareRun({ deps: required.deps, context: required.context }, { requestedConversationId: required.conversationId, attachmentCount: required.attachments?.length });
 if (!prepared.ok) return prepared;
 const accept = async (): Promise<Outcome<AcceptedStart>> => {
  const attachments = await acceptAttachments({ ...required, mode: prepared.value.modelContext.settings.mode });
  if (!attachments.ok) return attachments;
  const modelContext = { ...prepared.value.modelContext, ...(attachments.value.length ? { attachments: attachments.value } : {}) };
  const frozen = parseBoundary({ schema: assistantContextSchema, input: modelContext });
  if (!frozen.ok) return localFailure({ code: 'limit_exceeded', message: 'This turn exceeds the chat context limit. Remove attachments or start a new conversation.' });
  const dispatch = await acceptRun({ ...required, conversationId: prepared.value.conversationId, modelContext: frozen.value });
  return { ok: true, value: { dispatch } };
 };
 return required.attachments?.length ? withSha256Lock({ key: chatAttachmentLockKey(required.context), criticalSection: accept }) : accept();
}

async function startAssistantRun(required: StartInput): Promise<Receipt> {
 const deliveryId = studioDeliveryId(required);
 const accept = () => acceptAssistantRun({ ...required, deliveryId });
 // Serialize receipt lookup and acceptance, including new conversation creation. Dispatch stays outside the lock.
 const accepted = deliveryId ? await withSha256Lock({ key: deliveryId, criticalSection: accept }) : await accept();
 if (!accepted.ok) return accepted;
 if ('receipt' in accepted.value) return { ok: true, value: accepted.value.receipt };
 return launchAcceptedRun({ ...required, dispatch: accepted.value.dispatch });
}

async function launchAcceptedRun(required: StartInput & { dispatch: LaunchInput }): Promise<Receipt> {
 const { dispatch } = required;
 required.deps.observeRun?.({ runId: dispatch.runId, status: 'started', ...(required.surface ? { surface: required.surface } : {}) });
 let receipt: Receipt;
 try { receipt = await required.launch(dispatch); }
 catch { receipt = localFailure({ message: 'Run could not be started.' }); }
 void nameAcceptedConversation({ ...required, prompt: required.typed ?? required.prompt, conversationId: dispatch.conversationId }).catch(error => {
  try { required.deps.observer.observe({ operation: 'conversations.name', outcome: 'failed', correlationId: required.context.correlationId,
   traceId: required.context.traceId, runId: dispatch.runId, vendorMessage: failureCauseClass({ error }) }); }
  catch { /* A naming or diagnostic failure cannot change the accepted turn. */ }
 });
 if (receipt.ok) return receipt;
 const detail = redactFailureText({ text: receipt.error.message, exactSecrets: required.deps.exactSecrets });
 await interruptRun({ deps: required.deps, context: required.context, runId: dispatch.runId, detail });
 return { ...receipt, error: { ...receipt.error, message: detail || 'Run could not be started.' } };
}

async function nameAcceptedConversation(required: { deps: Dependencies; context: CallContext; conversationId: string; prompt: string }): Promise<void> {
 const store = required.deps.conversations.store({ context: required.context });
 const conversation = await store.get({ id: required.conversationId });
 if (conversation) await nameConversation({ store, conversation, prompt: required.prompt });
}

/** Validate canonical files sequentially before accepting any reference from this turn. */
async function acceptAttachments(required: { deps: Dependencies; context: CallContext; attachments?: ChatAttachmentRef[]; mode: 'sandbox' | 'model' | 'cli' }): Promise<Outcome<ChatAttachmentRef[]>> {
 const parsed = chatAttachmentsSchema.safeParse(required.attachments ?? []);
 if (!parsed.success) return localFailure({ code: 'invalid_input', message: 'Invalid attachment.' });
 if (parsed.data.length && required.mode === 'sandbox') return localFailure({ code: 'invalid_input', message: 'Choose a local CLI or model connection to send attachments.' });
 const refs: ChatAttachmentRef[] = [];
 for (const ref of parsed.data) {
  const canonical = await acceptedAttachment({ ...required, ref });
  if (!canonical.ok) return canonical;
  refs.push(canonical.value);
 }
 return checkTurnAttachments({ refs, mode: required.mode });
}
async function acceptedAttachment(required: { deps: Dependencies; context: CallContext; ref: ChatAttachmentRef }): Promise<Outcome<ChatAttachmentRef>> {
 const { deps, context, ref } = required;
 const stored = ref.kind === 'file' ? await deps.media.packageAttachment?.({ context, id: ref.path }) : undefined;
 if (stored) {
  return stored.name === ref.name && stored.size === ref.size ? { ok: true, value: ref }
   : localFailure({ code: 'invalid_input', message: 'Invalid attachment. Its name or size does not match the stored package.' });
 }
 const loaded = await readRunAttachment(required);
 if (loaded.ok) return { ok: true, value: loaded.value.ref };
 return localFailure({ code: 'invalid_input', message: `Invalid attachment. ${loaded.error.message}`.slice(0, 1024) });
}
function checkTurnAttachments(required: { refs: ChatAttachmentRef[]; mode: 'sandbox' | 'model' | 'cli' }): Outcome<ChatAttachmentRef[]> {
 const { refs } = required;
 const images = refs.filter(ref => ref.kind === 'image');
 if (images.length > chatMaxImages) return localFailure({ code: 'limit_exceeded', message: 'Send at most 100 images per turn. Remove an image and try again.' });
 if (images.reduce((sum, ref) => sum + ref.size, 0) > chatImagesMaxBytes || refs.reduce((sum, ref) => sum + ref.size, 0) > chatMaxAttachmentBytes) return localFailure({ code: 'limit_exceeded', message: 'Attachments exceed the turn byte limit. Remove a file and try again.' });
 const encodedImages = images.reduce((sum, ref) => sum + 4 * Math.ceil(ref.size / 3), 0);
 // Leave headroom for the prompt, the bounded conversation context, tools, and the provider envelope.
 if (required.mode === 'model' && encodedImages > modelBrokerMaxBytes - assistantHistoryBytes - 256 * 1024) {
  return localFailure({ code: 'limit_exceeded', message: 'These images exceed the model connection limit. Remove or resize images, or choose a local CLI.' });
 }
 return { ok: true, value: refs };
}
const imageExtensions = { 'image/png': '.png', 'image/jpeg': '.jpg', 'image/webp': '.webp' } as const;
/** Canonical name comes from the stored media record, never the caller's ref: the immutable upload name when
 * the media service keeps one, else the stored title plus the extension of the sniffed format. O(1). */
function canonicalImageName(required: { record: { originalFilename?: string | null; title: string }; mimeType: keyof typeof imageExtensions }): string {
 if (required.record.originalFilename) return required.record.originalFilename;
 const extension = imageExtensions[required.mimeType];
 return /\.(png|jpe?g|webp)$/i.test(required.record.title) ? required.record.title : required.record.title + extension;
}
/** Shared acceptance/context read: the media adapter enforces owner/workspace scope and active state.
 * Images are sniffed from stored bytes and documents use their guarded CMS format. @complexity O(bytes), <=25 MiB returned.
 */
async function readRunAttachment(required: { deps: Dependencies; context: CallContext; ref: ChatAttachmentRef; signal?: AbortSignal; maxBytes?: number }): Promise<Outcome<{ ref: ChatAttachmentRef; bytes: Uint8Array; contentType: string }>> {
 const reader = required.deps.media.readAttachment ?? required.deps.media.readImage;
 const attachment = { context: required.context, assetId: required.ref.path, maxBytes: required.maxBytes ?? (required.ref.kind === 'file' ? chatDocumentMaxBytes : chatImageMaxBytes) };
 const read = await reader(attachment, { signal: required.signal });
 if (!read.ok) return read;
 const { asset, bytes } = read.value;
 if (asset.record.id !== required.ref.path || asset.record.workspaceId !== required.context.scope.workspaceId) return localFailure({ code: 'invalid_input', message: 'Invalid attachment.' });
 if (asset.record.kind === 'document') {
  const ref = chatAttachmentSchema.safeParse({ path: asset.record.id, name: asset.record.originalFilename, kind: 'file', size: bytes.length });
  if (!ref.success) return localFailure({ code: 'invalid_input', message: 'Invalid attachment.' });
  return { ok: true, value: { ref: ref.data, bytes, contentType: asset.record.source.contentType ?? '' } };
 }
 const image = { contentType: sniffContentType({ bytes }) };
 if (!isChatImage(image)) return localFailure({ code: 'invalid_input', message: 'Invalid attachment.' });
 const mimeType = image.contentType;
 const ref = chatAttachmentSchema.safeParse({ path: asset.record.id, name: canonicalImageName({ record: asset.record, mimeType }), kind: 'image', size: bytes.length });
 if (!ref.success) return localFailure({ code: 'invalid_input', message: 'Invalid attachment.' });
 return { ok: true, value: { ref: ref.data, bytes, contentType: mimeType } };
}
function isChatImage(required: { contentType: string }): required is { contentType: keyof typeof imageExtensions } {
 return Object.hasOwn(imageExtensions, required.contentType);
}
/** Resolve only references frozen into this run; history images are deliberately deferred.
 * Any missing/trashed/refused image makes the context unavailable. @complexity <=4 reads/100 MiB.
 */
async function resolveRunImages(required: { deps: Dependencies; context: CallContext; frozen: AssistantContext }): Promise<Outcome<AssistantContext>> {
 const refs = required.frozen.attachments?.filter(attachment => attachment.kind === 'image') ?? [];
 if (!refs.length) return { ok: true, value: required.frozen };
 const images: NonNullable<AssistantContext['images']> = [];
 for (const ref of refs) {
  const read = await readRunAttachment({ ...required, ref });
  if (!read.ok || !isChatImage(read.value)) return localFailure({ message: 'Run context unavailable' });
  images.push({ mimeType: read.value.contentType, data: Buffer.from(read.value.bytes).toString('base64') });
 }
 const parsed = assistantContextSchema.safeParse({ ...required.frozen, images });
 if (!parsed.success) return localFailure({ message: 'Run context unavailable' });
 return { ok: true, value: parsed.data };
}

/** Transport one frozen document over the local context channel. The mode fixes the representation. */
async function runDocument(required: { deps: Dependencies; context: CallContext; grant: RunGrantMetadata; assetId: string; signal?: AbortSignal }): Promise<Outcome<{ bytes: Uint8Array; contentType: string }>> {
 const { grant, signal } = required;
 const input = { ...required, runId: grant.runId };
 const row = await ownedRun(input);
 if (!row || row.conversation_id !== grant.conversationId || !runReadable({ ...required, row })) return unavailableDocument();
 const frozen = assistantContextSchema.parse(JSON.parse(row.settings_json));
 const mode = frozen.settings.mode;
 if (mode === 'sandbox' || !grant.capabilities.includes(mode)) return unavailableDocument();
 const loaded = await loadRunDocument({ ...required, frozen });
 if (!loaded.ok) return loaded;
 const value = mode === 'cli' ? { bytes: loaded.value.bytes, contentType: 'application/octet-stream' } : await documentText(loaded.value);
 if (signal?.aborted || !runReadable({ ...required, row: await ownedRun(input) })) return unavailableDocument();
 return { ok: true, value };
}

function unavailableDocument() {
 return localFailure<never>({ code: 'forbidden', message: 'Run document unavailable' });
}

/** Use the exact attachment accepted for this turn, not a path or an arbitrary Library ID. */
async function loadRunDocument(required: { deps: Dependencies; context: CallContext; frozen: AssistantContext; assetId: string; signal?: AbortSignal; maxBytes?: number }) {
 const ref = required.frozen.attachments?.find(item => item.kind === 'file' && !addonZipExtension.test(item.name) && item.path === required.assetId);
 if (!ref || ref.size > (required.maxBytes ?? chatDocumentMaxBytes)) return unavailableDocument();
 const loaded = await readRunAttachment({ ...required, ref });
 if (!loaded.ok || loaded.value.ref.kind !== 'file' || loaded.value.ref.size !== ref.size) return unavailableDocument();
 return loaded;
}

function activeRun({ deps, row }: { deps: Dependencies; row?: RunRow }) {
 return row?.status === 'running' && row.expires_at > deps.clock.now({});
}

/** Read current attachments and published workspace documents under live run authority. */
async function attachmentFile(required: Parameters<ReadRunAttachmentFile>[0] & { deps: Dependencies; reader: ReturnType<typeof createRunFileReader> }): ReturnType<ReadRunAttachmentFile> {
 const { context, signal, attachmentId, cursor, sheet } = required;
 if (signal?.aborted) return unavailableDocument();
 if (!await activeFileCaller(required)) return unavailableDocument();
 let name: string | undefined;
 const result = await required.reader.read({ attachmentId, ...(cursor === undefined ? {} : { cursor }), ...(sheet === undefined ? {} : { sheet }) }, {
  signal, attachments: { async resolveAttachment(input, options) {
   const file = await workspaceDocument({ ...required, ...input }, options);
   name = file?.name;
   return file;
  } },
 });
 if (signal?.aborted || !await activeFileCaller(required)) return unavailableDocument();
 return runFileResult({ result, attachmentId, name });
}

/** Resolve opaque document IDs within the active caller's workspace, including published Library assets. */
async function workspaceDocument(required: Parameters<WorkspaceDocumentReader>[0] & { deps: Dependencies }, options?: CallOptions): ReturnType<WorkspaceDocumentReader> {
 if (options?.signal?.aborted || !await activeFileCaller(required)) return;
 const { context, id, maxBytes, deps } = required;
 const stored = await deps.media.readPublishedAttachment?.({ context, assetId: id, maxBytes }, options);
 if (!stored?.ok || options?.signal?.aborted || !await activeFileCaller(required)) return;
 const { asset, bytes } = stored.value;
 if (asset.record.kind === 'document' && asset.record.originalFilename)
  return { bytes, name: asset.record.originalFilename, mime: asset.record.source.contentType };
}

/** Jini's installed extractor supports embedded PDF text, with published page and character bounds. */
async function documentText(required: { bytes: Uint8Array; contentType: string }): Promise<{ bytes: Buffer; contentType: string }> {
 if (required.contentType === DOCUMENT_CONTENT_TYPES.xlsx || required.contentType === DOCUMENT_CONTENT_TYPES.xls)
  return { bytes: Buffer.from('[Excel attachment. Use the Spreadsheets tool with its attachment ID.]'), contentType: 'text/plain; charset=utf-8' };
 if (required.contentType === DOCUMENT_CONTENT_TYPES.docx || required.contentType === DOCUMENT_CONTENT_TYPES.pptx)
  return { bytes: Buffer.from('[Office attachment. Use the file reader with its attachment ID.]'), contentType: 'text/plain; charset=utf-8' };
 const pdf = required.contentType === 'application/pdf';
 const extracted = pdf ? await createUnpdfDocumentTextExtractor({}).extract({ bytes: required.bytes, limits: DOCUMENT_EXTRACTION_LIMITS })
  : { text: decodeDocumentUtf8(required), truncated: false };
 const text = pdf && !extracted.text.trim() ? '[No embedded PDF text. A text-based PDF is needed for this model.]' : extracted.text;
 return { bytes: Buffer.from(text + (extracted.truncated ? '\n[Document text truncated during extraction.]' : '')), contentType: 'text/plain; charset=utf-8' };
}

/** Duplicate identity must match byte-for-byte; event cursor and transcript commit together.
 * No partial mutation on gaps, wrong scope, terminal writes or retained-byte exhaustion.
 */
async function persistEvent(required: EventInput): Promise<Outcome<void>> {
 return required.deps.kernel.transaction(async () => {
  await required.deps.kernel.lockKey('om-run:' + required.event.runId);
  const row = await ownedRun({ ...required, runId: required.event.runId });
  if (!row) return localFailure({ code: 'forbidden', message: 'Run unavailable' });
  return appendEvent({ ...required, row });
 });
}

/** Append and project under the same transaction and run lock. */
async function appendEvent(required: EventInput & { row: RunRow }, optional?: { lastSequence: number }): Promise<Outcome<void>> {
 const { row } = required;
 const storedContext = callContextSchema.parse(JSON.parse(row.context_json));
 if (required.event.correlationId !== storedContext.correlationId || required.event.traceId !== storedContext.traceId) return localFailure({ code: 'invalid_input', message: 'Event tracing scope differs from accepted run' });
 const serialized = JSON.stringify(required.event);
 const previous = await required.deps.eventReads.byIdentity(required.event);
 if (previous !== undefined) return previous === serialized ? { ok: true, value: undefined } : localFailure({ code: 'conflict', message: 'Conflicting run event identity' });
 if (row.status !== 'running') return localFailure({ code: 'expired', message: 'Run already terminal' });
 const last = optional?.lastSequence ?? await required.deps.eventReads.lastSequence({ runId: row.run_id });
 if (required.event.sequence !== last + 1) return localFailure({ code: 'conflict', message: 'Event cursor gap' });
 const bytes = Buffer.byteLength(serialized); const status = finalStatus({ kind: required.event.kind });
 if (!eventFits({ sequence: required.event.sequence, status, retainedBytes: row.retained_bytes, eventBytes: bytes })) return localFailure({ code: 'limit_exceeded', message: 'Run retained event limit exceeded' });
 const appended = await required.deps.eventLog.appendWithResult({ runId: row.run_id, event: required.event.kind, data: required.event },
  { dedupeKey: required.event.eventId, detectConflicts: true, retentionPolicy: 'reject' });
 if (appended.kind !== 'inserted' || appended.entry.id !== String(required.event.sequence)) throw new Error('Assistant event append violated run cursor');
 await required.deps.kernel.run(db => db.updateTable('om_assistant_runs').set({ status, retained_bytes: row.retained_bytes + bytes }).where('run_id', '=', row.run_id).execute());
 await projectMessage({ ...required, row, status });
 return { ok: true, value: undefined };
}
/** Reserve the final slot and 2 KiB for server-owned terminal evidence. */
function eventFits(required: { sequence: number; status: RunRow['status']; retainedBytes: number; eventBytes: number }): boolean {
 const limit = required.status === 'running' ? { events: assistantEventLimit - 1, bytes: 2095104 } : { events: assistantEventLimit, bytes: 2097152 };
 return required.sequence <= limit.events && required.retainedBytes + required.eventBytes <= limit.bytes;
}
/** Jini owns terminal absorption. Streaming updates use its guarded write, avoiding checkpoint's
 * library-owned wall clock; all OM timestamps come from the injected clock.
 */
async function projectMessage(required: { deps: Dependencies; context: CallContext; event: RunEvent; row: RunRow; status: RunRow['status'] }): Promise<void> {
 const store = required.deps.conversations.store(required);
 const saved = await required.deps.durable.find({ runId: required.row.run_id, principalId: required.context.scope.ownerId }, {});
 if (!saved) throw new Error('Missing accepted assistant turn');
 // Current agents append a localized cutoff notice within the message bound.
 // Clamp older agents' output too so an overlong delta cannot roll back its event or the turn.
 const combined = saved.message.content + deltaText({ event: required.event });
 const content = combined.length > 65_536 ? combined.slice(0, 65_536).replace(/[\uD800-\uDBFF]$/u, '') : combined;
 const mode = assistantContextSchema.parse(JSON.parse(required.row.settings_json)).settings.mode;
 const usage = await runUsage({ ...required, mode, runId: required.row.run_id });
 if (!usage.ok) throw new Error('Model usage storage unavailable');
 const endedAt = required.deps.clock.now({});
 const durationMs = Math.max(0, endedAt - (saved.message.startedAt ?? saved.message.createdAt ?? endedAt));
 const events = [...(saved.message.events ?? []).filter(event => event.kind !== 'usage'), ...(usage.value ? [{ ...usage.value, durationMs }] : []),
  ...failureEvents({ event: required.event })];
 const ref = { conversationId: required.row.conversation_id, messageId: required.row.message_id, runId: required.row.run_id };
 if (required.status !== 'running') {
  await required.deps.ledger.settle({ ...ref, content, events, status: required.status === 'completed' ? 'succeeded' : required.status === 'cancelled' ? 'canceled' : 'failed', endedAt });
  await saveTurnUsage({ kernel: required.deps.kernel, runId: ref.runId, durationMs, usage: usage.value });
  required.deps.observeRun?.({ runId: required.row.run_id, status: required.status });
  return;
 }
 await required.deps.ledger.unlessSettled({ run: ref, write: async () => {
  await store.appendMessage({ conversationId: ref.conversationId, message: { ...saved.message, content, events, runStatus: 'running' } });
 } });
}
// Settle within the event transaction. A failed projection rolls back the ledger and
// event together. Late model completions still flow through the 0020 request trigger.
async function saveTurnUsage({ kernel, runId, durationMs, usage }: {
 kernel: Pick<KyselyKernel<unknown>, 'query'>; runId: string; durationMs: number; usage: AssistantUsage | undefined;
}) {
 if (!usage) return;
 const saved = await kernel.query(sql`UPDATE om_chat_turns SET duration_ms=${durationMs},
  input_tokens=CASE WHEN mode='cli' THEN ${usage.inputTokens ?? null} ELSE input_tokens END,
  output_tokens=CASE WHEN mode='cli' THEN ${usage.outputTokens ?? null} ELSE output_tokens END
  WHERE run_id=${runId} AND status<>'running' RETURNING run_id`);
 if (!saved.length) throw new Error('Missing settled chat turn');
}
/** The saved reply keeps why it failed: history reads it back onto the message. */
function failureEvents({ event }: { event: RunEvent }) {
 if (event.kind !== 'error') return [];
 const failure = chatFailureSchema.safeParse(pickFailure({ payload: event.payload })).data;
 return failure?.detail || failure?.category ? [{ kind: 'status' as const, label: savedFailureLabel, detail: JSON.stringify(failure) }] : [];
}
function pickFailure({ payload }: { payload: RunEvent['payload'] }) {
 if (typeof payload !== 'object' || payload === null || Array.isArray(payload)) return;
 const { category, detail } = payload;
 return { ...(category === undefined ? {} : { category }), ...(detail === undefined ? {} : { detail }) };
}
/** Only delta events extend the saved assistant text; other payloads contribute nothing. */
function deltaText(required: { event: RunEvent }): string {
 const payload = required.event.payload;
 if (required.event.kind !== 'delta') return '';
 return typeof payload === 'object' && payload !== null && !Array.isArray(payload) && typeof payload.text === 'string' ? payload.text : '';
}
async function interruptRun(required: { deps: Dependencies; context: CallContext; runId: string; detail?: string; expired?: true }): Promise<void> {
 const { runId } = required;
 await required.deps.kernel.transaction(async () => {
  await required.deps.kernel.lockKey('om-run:' + runId);
  const row = await ownedRun({ ...required, runId });
  if (row?.status !== 'running') return;
  const { correlationId, traceId } = callContextSchema.parse(JSON.parse(row.context_json));
  const lastSequence = await required.deps.eventReads.lastSequence({ runId });
  const incidentId = required.expired ? required.deps.reportDeadline?.({}) : undefined;
  const result = await appendEvent({ ...required, row, event: { protocolVersion: 1, eventId: required.deps.ids.next({}), runId,
   ...(incidentId ? { incidentId } : {}),
   sequence: lastSequence + 1, correlationId, traceId, kind: 'error', payload: { code: required.expired ? 'expired' : 'unavailable', ...(required.detail ? { detail: required.detail } : {}) } } }, { lastSequence });
  if (!result.ok) throw new Error('Interrupted run persistence failed');
 });
}

/** Sandbox turns carry no model charge. Model summaries come only from the server evidence. */
async function runUsage(required: { deps: Dependencies; context: CallContext; mode: ChatTurnHistory['mode']; runId: string }) {
 if (required.mode === 'sandbox') return { ok: true as const, value: undefined };
 return required.deps.conversations.usage({ context: required.context, runId: required.runId });
}
