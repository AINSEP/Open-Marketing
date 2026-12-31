/** The stored text a later erasure cleans, one bounded page at a time. */
import { setImmediate as yieldToRequests } from 'node:timers/promises';
import { z } from 'zod';
import type { CallContext, SqlSession, UnitOfWork } from '@open-marketing/contracts';
import { conversationScope } from '../conversation-disposition.js';

export type Scrub = (required: { text: string }) => string;
type Access = { unit: UnitOfWork; context: CallContext; scrub: Scrub; now: number };
/** Cleans what follows `after`; returns the last position it reached, or null when nothing was left. */
export type TextArea = (required: Access & { after: number }) => Promise<number | null>;
type CleanText = (required: { text: string; scrub: Scrub }) => string;

const pageRows = 16;
const pageRuns = 4;
/** A page stops early past this much text, so one tick stays short. */
const pageLength = 131_072;
/** The most text one `delta` event may hold. */
const deltaLength = 65_536;

/** IDs, digests and file paths keep records joined and files reachable. A person's email or spaced name is still removed. */
function isReference({ key, value }: { key: string; value: string }): boolean {
    return key === 'path' || (/(?:^id|Ids?|Digest|Key|[uU]rl)$/.test(key) && !/[\s@]/.test(value));
}
function cleanValue({ value, scrub, key = '' }: { value: unknown; scrub: Scrub; key?: string }): unknown {
    if (typeof value === 'string') return isReference({ key, value }) ? value : scrub({ text: value });
    if (Array.isArray(value)) return value.map(item => cleanValue({ value: item, scrub, key }));
    if (value === null || typeof value !== 'object') return value;
    return Object.fromEntries(Object.entries(value).map(([name, item]) => [name, cleanValue({ value: item, scrub, key: name })]));
}
function parsed({ text }: { text: string }): unknown {
    try { return JSON.parse(text); } catch { /* Non-JSON text is scrubbed directly. */ return undefined; }
}
const plain: CleanText = ({ text, scrub }) => scrub({ text });
/** Text that is not JSON is cleaned as it stands. */
const json: CleanText = ({ text, scrub }) => {
    const value = parsed({ text });
    if (value === undefined) return scrub({ text });
    const cleaned = JSON.stringify(cleanValue({ value, scrub }));
    return cleaned === JSON.stringify(value) ? text : cleaned;
};
/** The sending address is the owner's, and a recipient is an address or nothing. */
const emailDraft: CleanText = ({ text, scrub }) => {
    const draft = z.looseObject({ recipient: z.string().nullable().default(null), subject: z.string(), body: z.string() }).safeParse(parsed({ text }));
    if (!draft.success) return json({ text, scrub });
    const { recipient, subject, body } = draft.data;
    const theirs = recipient !== null && scrub({ text: recipient }) !== recipient;
    const words = { subject: scrub({ text: subject }), body: scrub({ text: body }) };
    if (!theirs && words.subject === subject && words.body === body) return text;
    return JSON.stringify({ ...draft.data, ...words, recipient: theirs ? null : recipient });
};

const query = ({ unit, text, values }: Parameters<SqlSession['query']>[0] & { unit: UnitOfWork }) =>
    unit.transaction({ work: ({ session }) => session.query({ text, values }) });

/** Every area binds the same list; a statement uses the ones it names. */
function pageValues({ context, now, after }: Access & { after: number }): unknown[] {
    const { ownerId, workspaceId } = context.scope;
    return [ownerId, workspaceId, conversationScope({ context, disposition: 'archived' }).scopeId,
        conversationScope({ context, disposition: 'trashed' }).scopeId, now, after];
}

/** The old text must still be there: a record that changed meanwhile fails this page, which is then read again. */
async function replaceText(required: { session: SqlSession; table: string; column: string; position: unknown; before: string; after: string }): Promise<void> {
    const { table, column, position, before, after } = required;
    if (before === after) return;
    const saved = await required.session.query({ text: `UPDATE ${table} SET ${column}=$1 WHERE rowid=$2 AND ${column}=$3`, values: [after, position, before] });
    if (saved.rowCount !== 1) throw new Error('A record changed while it was being cleaned');
}

type TableText = { table: string; where: string; columns: Readonly<Record<string, CleanText>> };
function tableArea({ table, where, columns }: TableText): TextArea {
    const entries = Object.entries(columns);
    return async required => {
        const page = await query({ unit: required.unit, values: pageValues(required), text: `SELECT t.rowid AS position, ${entries.map(([name]) => 't.' + name).join(', ')}
            FROM ${table} t WHERE ${where} AND t.rowid>$6 ORDER BY t.rowid LIMIT ${pageRows}` });
        let position: number | null = null;
        let read = 0;
        for (const row of page.rows) {
            await yieldToRequests();
            const texts = entries.flatMap(([column, clean]) => {
                const before = row[column];
                return typeof before === 'string' ? [{ column, before, after: clean({ text: before, scrub: required.scrub }) }] : [];
            });
            await required.unit.transaction({ work: async ({ session }) => {
                for (const text of texts) await replaceText({ session, table, position: row.position, ...text });
            } });
            position = Number(row.position);
            read += texts.reduce((total, { before }) => total + before.length, 0);
            if (read > pageLength) break;
        }
        return position;
    };
}

type LogRow = { position: unknown; data: string; event: unknown };
const deltaSchema = z.looseObject({ kind: z.literal('delta'), payload: z.looseObject({ text: z.string() }) });
type Delta = z.infer<typeof deltaSchema>;

/** A reply is streamed in pieces, and a name can be split between two of them. So the pieces are cleaned as one
 * text, which then fills the first pieces and leaves the others empty. */
function cleanDeltas({ rows, scrub }: { rows: readonly (LogRow & { event: Delta })[]; scrub: Scrub }): string[] {
    const text = rows.map(row => row.event.payload.text).join('');
    const cleaned = scrub({ text });
    if (cleaned === text) return rows.map(row => row.data);
    return rows.map(({ event }, index) => JSON.stringify({ ...event,
        payload: { ...event.payload, text: cleaned.slice(index * deltaLength, (index + 1) * deltaLength) } }));
}
function cleanEvent({ row, scrub }: { row: LogRow; scrub: Scrub }): string {
    const event = z.looseObject({ payload: z.unknown() }).safeParse(row.event);
    if (!event.success) return json({ text: row.data, scrub });
    const payload = cleanValue({ value: event.data.payload, scrub });
    return JSON.stringify(payload) === JSON.stringify(event.data.payload) ? row.data : JSON.stringify({ ...event.data, payload });
}
/** The log's new text, row by row. */
async function cleanLog({ rows, scrub }: { rows: readonly LogRow[]; scrub: Scrub }): Promise<string[]> {
    const cleaned: string[] = [];
    let deltas: (LogRow & { event: Delta })[] = [];
    const flush = () => { cleaned.push(...cleanDeltas({ rows: deltas, scrub })); deltas = []; };
    for (const row of rows) {
        const delta = deltaSchema.safeParse(row.event);
        if (delta.success) { deltas.push({ ...row, event: delta.data }); continue; }
        await yieldToRequests();
        flush();
        cleaned.push(cleanEvent({ row, scrub }));
    }
    flush();
    return cleaned;
}

/** A run's log is saved whole: half of a joined reply would repeat the other half. */
type LogTable = 'jini_event_log_entries' | 'om_chat_turn_events';
async function cleanRun({ unit, scrub, runId, table }: Access & { runId: unknown; table: LogTable }): Promise<number> {
    const found = await query({ unit, text: `SELECT rowid AS position, data FROM ${table} WHERE run_id=$1 ORDER BY cursor`, values: [runId] });
    const rows = found.rows.map(row => ({ position: row.position, data: String(row.data), event: parsed({ text: String(row.data) }) }));
    const cleaned = await cleanLog({ rows, scrub });
    await unit.transaction({ work: async ({ session }) => {
        for (const [index, { position, data }] of rows.entries()) await replaceText({ session, table, column: 'data', position, before: data, after: cleaned[index] });
    } });
    return rows.reduce((total, row) => total + row.data.length, 0);
}
function runLogs({ runs, table }: { runs: 'om_assistant_runs' | 'om_chat_turns'; table: LogTable }): TextArea {
    return async required => {
        const page = await query({ unit: required.unit, values: pageValues(required), text: `SELECT rowid AS position, run_id FROM ${runs}
            WHERE owner_id=$1 AND workspace_id=$2 AND rowid>$6 ORDER BY rowid LIMIT ${pageRuns}` });
        let position: number | null = null;
        let read = 0;
        for (const row of page.rows) {
            read += await cleanRun({ ...required, table, runId: row.run_id });
            position = Number(row.position);
            if (read > pageLength) break;
        }
        return position;
    };
}

const owned = 't.owner_id=$1 AND t.workspace_id=$2';
/** Active, archived and trashed chats. */
const ownedChat = "owner_id=$1 AND ((owner_kind='user' AND scope_id=$2) OR (owner_kind='guest' AND scope_id IN ($3,$4)))";

/** In order; a saved position counts from the start of this list. Approval cards wait until they can no longer be answered,
 * and tool records until the tool has ended. */
export const textAreas: readonly TextArea[] = [
    tableArea({ table: 'ai_chats', where: `t.id IN (SELECT id FROM ai_chats WHERE ${ownedChat})`, columns: { title: plain } }),
    tableArea({ table: 'ai_chat_messages', where: `t.conversation_id IN (SELECT id FROM ai_chats WHERE ${ownedChat})`,
        columns: { content: plain, events_json: json, attachments_json: json } }),
    tableArea({ table: 'om_assistant_runs', where: owned, columns: { settings_json: json } }),
    runLogs({ runs: 'om_assistant_runs', table: 'jini_event_log_entries' }),
    tableArea({ table: 'server_email_draft', where: owned, columns: { payload: emailDraft } }),
    tableArea({ table: 'server_post_draft', where: owned, columns: { payload: json } }),
    tableArea({ table: 'server_saved_report', where: owned, columns: { payload: json } }),
    tableArea({ table: 'server_tool_operations', where: `${owned} AND t.status NOT IN ('pending','dispatching')`, columns: { payload: json } }),
    tableArea({ table: 'safety_confirmations', where: `${owned} AND t.expires_at<$5`, columns: { payload: json } }),
    // Add areas at the end so existing erasure cursors still refer to the same records.
    runLogs({ runs: 'om_chat_turns', table: 'om_chat_turn_events' }),
    tableArea({ table: 'om_chat_turns', where: owned, columns: { runtime_id: plain, model: plain } }),
    tableArea({ table: 'om_retired_tool_operation', where: owned, columns: { payload: json } }),
    tableArea({ table: 'om_retired_run', where: owned, columns: { attachments: json } }),
];
