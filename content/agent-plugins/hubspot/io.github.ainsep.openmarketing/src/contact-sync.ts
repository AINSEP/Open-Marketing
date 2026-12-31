import { z } from 'zod';
import { digestSchema, idSchema, type ContactSync, type ContactSyncCall, type ContactSyncHost, type Outcome } from '@open-marketing/contracts';
import { contactSyncCommand } from './commands.js';

const reference = z.strictObject({ subjectId: idSchema.optional(), remoteId: idSchema.optional() });
const change = reference.extend({ action: z.enum(['import', 'export', 'link']), fields: z.array(z.enum(['email', 'phone'])).max(2) });
const pageSchema = z.object({ status: z.literal('succeeded'), nextCursor: idSchema.nullable(),
    records: z.array(z.object({ id: idSchema, properties: z.object({ email: z.string().max(320).nullish(), phone: z.string().max(128).nullish() }) })).max(25) });
const checkpoint = z.object({ phase: z.enum(['remote', 'local']), position: idSchema.nullable(), revision: z.int().nonnegative() });
const mapping = z.object({ subjectId: idSchema, remoteId: idSchema, baseline: digestSchema });
type Address = { email: string; phone?: string };
type Cursor = z.infer<typeof checkpoint>;
type Ref = z.infer<typeof reference>;
type Row = Ref & { local?: Address; remote?: Address; baseline?: string; action: 'import' | 'export' | 'link' | 'conflict' | 'skip' };
type Run = ContactSyncCall & ContactSyncHost & { key: string };
type Page = { current: Cursor; next: Cursor; rows: Row[] };

// One baseline per linked contact and one checkpoint per workspace and CRM account.
// Adopt existing stores in place, including a partially applied page.
async function initialize({ unit }: Run) {
    await unit.transaction({ work: async ({ session }) => {
        await session.query({ text: `CREATE TABLE IF NOT EXISTS server_contact_sync_map (
    binding TEXT NOT NULL,
    subject_id TEXT NOT NULL,
    remote_id TEXT NOT NULL,
    baseline TEXT NOT NULL,
    PRIMARY KEY (binding, subject_id),
    UNIQUE (binding, remote_id)
)` });
        await session.query({ text: `CREATE TABLE IF NOT EXISTS server_contact_sync_cursor (
    binding TEXT PRIMARY KEY,
    phase TEXT NOT NULL CHECK (phase IN ('remote','local')),
    position TEXT,
    revision INTEGER NOT NULL
)` });
    } });
}

function invoke(run: Run, { operationId, command }: { operationId: string; command: Parameters<typeof contactSyncCommand>[0] }) {
    return run.invoke({ operationId, effect: command.action === 'save' ? 'write' : 'read', ...contactSyncCommand(command) });
}

async function readCursor({ unit, key }: Run): Promise<Cursor> {
    const result = await unit.transaction({ work: ({ session }) => session.query({
        text: 'SELECT phase,position,revision FROM server_contact_sync_cursor WHERE binding=$1', values: [key] }) });
    return checkpoint.parse(result.rows[0] ?? { phase: 'remote', position: null, revision: 0 });
}

async function lookup(run: Run, ref: Ref) {
    const result = await run.unit.transaction({ work: ({ session }) => session.query({
        text: 'SELECT subject_id AS subjectId,remote_id AS remoteId,baseline FROM server_contact_sync_map WHERE binding=$1 AND (subject_id=$2 OR remote_id=$3)',
        values: [run.key, ref.subjectId ?? null, ref.remoteId ?? null] }) });
    return mapping.optional().parse(result.rows[0]);
}

async function address(run: Run, { subjectId }: { subjectId: string }): Promise<Address | undefined> {
    const saved = await run.identifiersFor({ subjectId });
    if (!saved.ok) throw new Error('Cannot read contact');
    const emails = saved.value.filter(({ kind }) => kind === 'email');
    const phones = saved.value.filter(({ kind }) => kind === 'phone');
    if (emails.length !== 1 || phones.length > 1) return;
    return { email: emails[0].normalizedValue, ...(phones.length && { phone: phones[0].normalizedValue }) };
}

function coordinates(run: Run, { properties }: z.infer<typeof pageSchema>['records'][number]): Address | undefined {
    if (!properties.email) return;
    const email = run.normalizeEmail({ raw: properties.email });
    if (!email.ok) return;
    if (!properties.phone) return { email: email.value };
    const phone = run.normalizePhoneE164({ raw: properties.phone });
    if (phone.ok) return { email: email.value, phone: phone.value };
}

// An old address still resolves for suppression. Never use it to resurrect or merge a contact.
async function owner(run: Run, identifier: { kind: 'email' | 'phone'; raw: string }) {
    const found = await run.resolve({ identifier });
    if (found.ok) return found.value.subjectId;
    if (found.error.reason === 'not_found') return undefined;
    throw new Error('Cannot resolve contact');
}

function direction({ local, remote, baseline, digest }: { local: Address; remote: Address; baseline?: string; digest: ContactSyncHost['digest'] }): Row['action'] {
    const left = digest({ value: local }), right = digest({ value: remote });
    // Either write may have committed before the mapping. Re-link equal values without repeating it.
    if (left === right) return left === baseline ? 'skip' : 'link';
    if (left !== baseline && right !== baseline) return 'conflict';
    return changedSide({ local, remote, outbound: left !== baseline });
}

function changedSide({ local, remote, outbound }: { local: Address; remote: Address; outbound: boolean }): Row['action'] {
    // No blanks propagated, and never partially apply a two-field address replacement.
    if (local.email !== remote.email && local.phone !== remote.phone) return 'conflict';
    if (outbound) return remote.phone && !local.phone ? 'conflict' : 'export';
    return local.phone && !remote.phone ? 'conflict' : 'import';
}

async function compare(run: Run, record: z.infer<typeof pageSchema>['records'][number]): Promise<Row> {
    const remoteId = record.id, remote = coordinates(run, record);
    if (!remote) return { remoteId, action: 'skip' };
    const link = await lookup(run, { remoteId });
    return matchRemote(run, { remote, remoteId, link });
}

async function matchRemote(run: Run, { remote, remoteId, link }: { remote: Address; remoteId: string; link?: z.infer<typeof mapping> }): Promise<Row> {
    const emailOwner = await owner(run, { kind: 'email', raw: remote.email });
    const phoneOwner = remote.phone ? await owner(run, { kind: 'phone', raw: remote.phone }) : undefined;
    const subjectId = link?.subjectId ?? emailOwner;
    const row = { remoteId, remote, ...(subjectId && { subjectId }), ...(link && { baseline: link.baseline }) };
    if ([{ id: emailOwner }, { id: phoneOwner }].some(({ id }) => id && id !== subjectId)) return { ...row, action: 'conflict' };
    if (!subjectId) return { ...row, action: 'import' };
    if (!link && await lookup(run, { subjectId })) return { ...row, action: 'conflict' };
    const local = await address(run, { subjectId });
    if (!local) return { ...row, action: 'conflict' };
    return { ...row, local, action: direction({ local, remote, baseline: link?.baseline, digest: run.digest }) };
}

// Repeated delivery has one plan entry. Two different snapshots of one ID cannot
// be ordered safely within a page, so leave the checkpoint untouched.
function uniqueRecords({ records }: z.infer<typeof pageSchema>) {
    const seen = new Map<string, typeof records[number]>();
    for (const record of records) {
        const prior = seen.get(record.id)?.properties;
        if (prior && (prior.email !== record.properties.email || prior.phone !== record.properties.phone))
            throw new Error('Inconsistent CRM page');
        seen.set(record.id, record);
    }
    return seen.values();
}

async function remotePage(run: Run, current: Cursor): Promise<Page> {
    const response = await invoke(run, { operationId: run.digest({ value: [run.key, current] }),
        command: { action: 'list', ...(current.position && { cursor: current.position }) } });
    if (!response.ok) throw new Error('CRM read failed');
    const page = pageSchema.parse(response.value);
    const { nextCursor } = page;
    if (nextCursor && nextCursor === current.position) throw new Error('Cursor stalled');
    const rows: Row[] = [];
    for (const record of uniqueRecords(page)) rows.push(await compare(run, record));
    return { rows, current, next: { phase: nextCursor ? 'remote' : 'local', position: nextCursor, revision: current.revision + 1 } };
}

async function localPage(run: Run, current: Cursor): Promise<Page> {
    const result = await run.list({ page: { limit: 25, ...(current.position && { cursor: current.position }) } });
    if (!result.ok) throw new Error('Contact list unavailable');
    const rows: Row[] = [];
    for (const { subjectId } of result.value.items) {
        if (await lookup(run, { subjectId })) continue;
        const local = await address(run, { subjectId });
        rows.push(local ? { subjectId, local, action: 'export' } : { subjectId, action: 'skip' });
    }
    const position = result.value.cursor;
    return { rows, current, next: { phase: position ? 'local' : 'remote', position, revision: current.revision + 1 } };
}

function changedFields({ local, remote }: Row) {
    return (['email', 'phone'] as const).filter(field => local?.[field] !== remote?.[field]);
}

function summary(run: Run, page: Page) {
    const changes: z.infer<typeof change>[] = [], conflicts: Ref[] = [];
    let skipped = 0;
    for (const row of page.rows) {
        const { action, subjectId, remoteId } = row;
        const ref = { ...(subjectId && { subjectId }), ...(remoteId && { remoteId }) };
        if (action === 'skip') skipped++;
        else if (action === 'conflict') conflicts.push(ref);
        else changes.push({ ...ref, action, fields: changedFields(row) });
    }
    return { ...run.binding, changes, conflicts, skipped, more: page.next.phase !== 'remote' || page.next.position !== null,
        imports: changes.filter(({ action }) => action === 'import').length, exports: changes.filter(({ action }) => action === 'export').length,
        planDigest: run.digest({ value: [run.key, page] }) };
}

async function importContact(run: Run, row: Row) {
    const remote = row.remote!;
    const identifiers = [{ kind: 'email' as const, raw: remote.email }, ...(remote.phone ? [{ kind: 'phone' as const, raw: remote.phone }] : [])];
    if (!row.local || (!row.local.phone && remote.phone)) return run.upsert({ identifiers });
    const kind = row.local.email !== remote.email ? 'email' : 'phone';
    return run.editAddress({ subjectId: row.subjectId!, kind, oldValue: row.local[kind]!, newValue: remote[kind]! });
}

// Search only after approval. A lost create response may already have materialized in the CRM.
async function existingContact(run: Run, local: Address) {
    const command = { action: 'find' as const, email: local.email };
    const response = await invoke(run, { command, operationId: run.digest({ value: [run.key, command] }) });
    if (!response.ok) throw new Error('Cannot check CRM identity');
    const page = pageSchema.parse(response.value);
    const { nextCursor } = page;
    const matches = [...uniqueRecords(page)].filter(({ properties }) => properties.email?.trim().toLowerCase() === local.email);
    if (nextCursor || matches.length > 1) throw new Error('Ambiguous CRM identity');
    if (!matches.length) return undefined;
    const confirmed = coordinates(run, matches[0]);
    if (!confirmed || run.digest({ value: confirmed }) !== run.digest({ value: local })) return null;
    return matches[0].id;
}

type Applying = Run & { current: Cursor };

async function exportContact(run: Applying, row: Row) {
    if (!row.remoteId) {
        const existing = await existingContact(run, row.local!);
        if (existing !== undefined) return existing;
    }
    const command = { action: 'save' as const, ...row.local!, ...(row.remoteId && { remoteId: row.remoteId }) };
    const operationId = run.digest({ value: ['contact-sync', run.key, run.current.revision, row] });
    const response = await invoke(run, { command, operationId });
    if (!response.ok) {
        // Only a refused attempt gets a new job key. Keep the same page and invalidate
        // the old review. An unknown outcome must still reconcile against the same job.
        if (response.error.code === 'limit_exceeded') {
            const { current } = run;
            await advance(run, { current, next: { ...current, revision: current.revision + 1 } });
            throw new RateLimit();
        }
        throw new Error('Reconcile CRM write');
    }
    const { records } = pageSchema.parse(response.value);
    if (records.length !== 1 || (row.remoteId && row.remoteId !== records[0].id)) throw new Error('Unexpected CRM identity');
    const confirmed = coordinates(run, records[0]);
    if (!confirmed || run.digest({ value: confirmed }) !== run.digest({ value: row.local })) throw new Error('CRM write not confirmed');
    return records[0].id;
}

async function checkLocal(run: Run, { subjectId, local, remote }: Row) {
    if (!subjectId) {
        if (!remote || await owner(run, { kind: 'email', raw: remote.email })) throw new Error('Email already linked');
        if (remote.phone && await owner(run, { kind: 'phone', raw: remote.phone })) throw new Error('Phone already linked');
        return;
    }
    const current = await address(run, { subjectId });
    if (!current || run.digest({ value: current }) !== run.digest({ value: local })) throw new Error('Contact changed');
}

async function applyRow(run: Applying, row: Row) {
    if (row.action === 'skip' || row.action === 'conflict') return;
    let { subjectId, remoteId } = row;
    await checkLocal(run, row);
    if (row.action === 'export') {
        const saved = await exportContact(run, row);
        if (saved === null) return { subjectId };
        remoteId = saved;
    }
    if (row.action === 'import') {
        const saved = await importContact(run, row);
        if (!saved.ok || (subjectId && subjectId !== saved.value.subjectId)) throw new Error('Contact import failed');
        subjectId = saved.value.subjectId;
    }
    await saveMapping(run, { subjectId: subjectId!, remoteId: remoteId!, row });
}

async function saveMapping(run: Run, { subjectId, remoteId, row }: { subjectId: string; remoteId: string; row: Row }) {
    const baseline = run.digest({ value: row.action === 'export' ? row.local : row.remote });
    const result = await run.unit.transaction({ work: ({ session }) => session.query({
        text: `INSERT INTO server_contact_sync_map (binding,subject_id,remote_id,baseline) VALUES ($1,$2,$3,$4)
            ON CONFLICT(binding,subject_id) DO UPDATE SET baseline=$4 WHERE remote_id=$3 AND baseline=$5 RETURNING baseline`,
        values: [run.key, subjectId, remoteId, baseline, row.baseline ?? null] }) });
    if (!result.rows.length) throw new Error('Mapping changed');
}

async function advance(run: Run, { current, next }: Pick<Page, 'current' | 'next'>) {
    const result = await run.unit.transaction({ work: ({ session }) => session.query({
        text: `INSERT INTO server_contact_sync_cursor (binding,phase,position,revision) VALUES ($1,$2,$3,$4)
            ON CONFLICT(binding) DO UPDATE SET phase=$2,position=$3,revision=$4 WHERE revision=$5 RETURNING revision`,
        values: [run.key, next.phase, next.position, next.revision, current.revision] }) });
    if (!result.rows.length) throw new Error('Cursor changed');
}

async function applyPage(run: Run, { page, review }: { page: Page; review: ReturnType<typeof summary> }) {
    for (const row of page.rows) {
        if (run.signal?.aborted) throw new Error('Stopped');
        const conflict = await applyRow({ ...run, current: page.current }, row);
        if (!conflict) continue;
        review.conflicts.push(conflict);
        review.exports--;
        review.changes = review.changes.filter(({ subjectId }) => subjectId !== conflict.subjectId);
    }
}

class RateLimit extends Error {}

function failure(error: { code: 'conflict' | 'unavailable' | 'limit_exceeded'; message: string }): Outcome<never> {
    return { ok: false, error: { ...error, retryable: false } };
}

export const synchronizeContacts: ContactSync = async (call, host) => {
    const run = { ...host, ...call, key: host.digest({ value: [call.context.scope, call.binding] }) };
    try {
        await initialize(run);
        const cursor = await readCursor(run);
        const page = await (cursor.phase === 'remote' ? remotePage(run, cursor) : localPage(run, cursor));
        const review = summary(run, page);
        if (!call.review) return { ok: true, value: review };
        if (run.digest({ value: review }) !== run.digest({ value: call.review }))
            return failure({ code: 'conflict', message: 'Contacts changed. Preview the current page again.' });
        await applyPage(run, { page, review });
        await advance(run, page);
        return { ok: true, value: review };
    } catch (error) {
        if (error instanceof RateLimit) return failure({ code: 'limit_exceeded', message: 'CRM rate limit reached. Wait and preview this page again.' });
        return failure({ code: 'unavailable', message: 'Sync stopped. Check uncertain CRM writes and preview the saved page again.' });
    }
};
