import { z } from 'zod';
import { createSqlContactRepo, normalizeEmail, normalizePhoneE164, type ContactService } from '@open-marketing/contacts';
import { digestSchema, idSchema, parseBoundary, toolDescriptorSchema, type CallContext, type Outcome, type UnitOfWork } from '@open-marketing/contracts';
import type { OmToolDefinition } from '../om-tool-types.js';
import { localFailure } from './local-auth.js';

const bindingSchema = z.strictObject({
    pluginId: idSchema.describe('Plugin providing the contact directory.'),
    connectionId: idSchema.describe('Saved connection to the directory.'),
    accountId: idSchema.describe('Account containing the contacts to compare.'),
});
const reference = z.strictObject({
    subjectId: idSchema.optional().describe('Local contact ID when known.'),
    remoteId: idSchema.optional().describe('Directory contact ID when known.'),
});
const change = reference.extend({
    action: z.enum(['import', 'export', 'link']).describe('Proposed direction or link between matching contacts.'),
    fields: z.array(z.enum(['email', 'phone'])).max(2).describe('Contact fields that differ between the records.'),
});
const count = z.int().min(0).max(25);
const reviewSchema = bindingSchema.extend({
    imports: count.describe('Number of proposed imports.'), exports: count.describe('Number of proposed exports.'),
    changes: z.array(change).max(25).describe('Exact changes from the preview.'),
    conflicts: z.array(reference).max(25).describe('Conflicting contacts excluded from writes.'),
    skipped: count.describe('Number of skipped records.'), more: z.boolean().describe('Whether another page remains.'),
    planDigest: digestSchema.describe('Digest of the reviewed page.'), operationId: idSchema,
});
const pageSchema = z.object({ status: z.literal('succeeded'), nextCursor: idSchema.nullable(),
    records: z.array(z.object({ id: idSchema, properties: z.object({ email: z.string().max(320).nullish(), phone: z.string().max(128).nullish() }) })).max(25) });
const checkpoint = z.object({ phase: z.enum(['remote', 'local']), position: idSchema.nullable(), revision: z.int().nonnegative() });
const mapping = z.object({ subjectId: idSchema, remoteId: idSchema, baseline: digestSchema });
type Address = { email: string; phone?: string };
type Binding = z.infer<typeof bindingSchema>;
type Cursor = z.infer<typeof checkpoint>;
type Ref = z.infer<typeof reference>;
type Row = Ref & { local?: Address; remote?: Address; baseline?: string; action: 'import' | 'export' | 'link' | 'conflict' | 'skip' };
type Call = { context: CallContext; signal?: AbortSignal; binding: Binding };
export type SyncRequest = Call & { operationId: string; command: { action: 'list'; cursor?: string } | { action: 'find'; email: string } | ({ action: 'save'; remoteId?: string } & Address) };
type Deps = { unit: UnitOfWork; contacts: ContactService; digest(input: { value: unknown }): string;
    invoke(input: SyncRequest): Promise<Outcome<unknown>> };
type Run = Call & Deps & { key: string; repo: ReturnType<typeof createSqlContactRepo> };
type Page = { current: Cursor; next: Cursor; rows: Row[] };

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
    const saved = await run.repo.identifiersFor({ context: run.context, subjectId });
    if (!saved.ok) throw new Error('Cannot read contact');
    const emails = saved.value.filter(({ kind }) => kind === 'email');
    const phones = saved.value.filter(({ kind }) => kind === 'phone');
    if (emails.length !== 1 || phones.length > 1) return;
    return { email: emails[0].normalizedValue, ...(phones.length && { phone: phones[0].normalizedValue }) };
}

function coordinates({ properties }: z.infer<typeof pageSchema>['records'][number]): Address | undefined {
    if (!properties.email) return;
    const email = normalizeEmail({ raw: properties.email });
    if (!email.ok) return;
    if (!properties.phone) return { email: email.value };
    const phone = normalizePhoneE164({ raw: properties.phone });
    if (phone.ok) return { email: email.value, phone: phone.value };
}

// An old address still resolves for suppression. Never use it to resurrect or merge a contact.
async function owner(run: Run, identifier: { kind: 'email' | 'phone'; raw: string }) {
    const found = await run.contacts.resolve({ context: run.context, identifier });
    if (found.ok) return found.value.subjectId;
    if (found.error.reason === 'not_found') return undefined;
    throw new Error('Cannot resolve contact');
}

function direction({ local, remote, baseline, digest }: { local: Address; remote: Address; baseline?: string; digest: Deps['digest'] }): Row['action'] {
    const left = digest({ value: local }), right = digest({ value: remote });
    if (!baseline) return left === right ? 'link' : 'conflict';
    if (left !== baseline && right !== baseline) return 'conflict';
    if (left === right) return 'skip';
    return changedSide({ local, remote, outbound: left !== baseline });
}

function changedSide({ local, remote, outbound }: { local: Address; remote: Address; outbound: boolean }): Row['action'] {
    // No blanks propagated, and never partially apply a two-field address replacement.
    if (local.email !== remote.email && local.phone !== remote.phone) return 'conflict';
    if (outbound) return remote.phone && !local.phone ? 'conflict' : 'export';
    return local.phone && !remote.phone ? 'conflict' : 'import';
}

async function compare(run: Run, record: z.infer<typeof pageSchema>['records'][number]): Promise<Row> {
    const remoteId = record.id, remote = coordinates(record);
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

async function remotePage(run: Run, current: Cursor): Promise<Page> {
    const response = await run.invoke({ ...run, operationId: run.digest({ value: [run.key, current] }),
        command: { action: 'list', ...(current.position && { cursor: current.position }) } });
    if (!response.ok) throw new Error('CRM read failed');
    const { records, nextCursor } = pageSchema.parse(response.value);
    if (nextCursor && nextCursor === current.position) throw new Error('Cursor stalled');
    const rows: Row[] = [];
    for (const record of records) rows.push(await compare(run, record));
    return { rows, current, next: { phase: nextCursor ? 'remote' : 'local', position: nextCursor, revision: current.revision + 1 } };
}

async function localPage(run: Run, current: Cursor): Promise<Page> {
    const result = await run.contacts.list({ context: run.context, page: { limit: 25, ...(current.position && { cursor: current.position }) } });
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
    const { context, contacts } = run;
    const remote = row.remote!;
    const identifiers = [{ kind: 'email' as const, raw: remote.email }, ...(remote.phone ? [{ kind: 'phone' as const, raw: remote.phone }] : [])];
    if (!row.local || (!row.local.phone && remote.phone)) return contacts.upsert({ context, identifiers });
    const kind = row.local.email !== remote.email ? 'email' : 'phone';
    return contacts.editAddress({ context, subjectId: row.subjectId!, kind, oldValue: row.local[kind]!, newValue: remote[kind]! });
}

// Search only after approval. A lost create response may already have materialized in the CRM.
async function existingContact(run: Run, local: Address) {
    const command = { action: 'find' as const, email: local.email };
    const response = await run.invoke({ ...run, command, operationId: run.digest({ value: [run.key, command] }) });
    if (!response.ok) throw new Error('Cannot check CRM identity');
    const { records, nextCursor } = pageSchema.parse(response.value);
    const matches = records.filter(({ properties }) => properties.email?.trim().toLowerCase() === local.email);
    if (nextCursor || matches.length > 1) throw new Error('Ambiguous CRM identity');
    if (!matches.length) return undefined;
    const confirmed = coordinates(matches[0]);
    if (!confirmed || run.digest({ value: confirmed }) !== run.digest({ value: local })) return null;
    return matches[0].id;
}

async function exportContact(run: Run, row: Row) {
    if (!row.remoteId) {
        const existing = await existingContact(run, row.local!);
        if (existing !== undefined) return existing;
    }
    const command = { action: 'save' as const, ...row.local!, ...(row.remoteId && { remoteId: row.remoteId }) };
    const operationId = run.digest({ value: ['contact-sync', run.key, row] });
    const response = await run.invoke({ ...run, command, operationId });
    if (!response.ok) throw new Error('Reconcile CRM write');
    const { records } = pageSchema.parse(response.value);
    if (records.length !== 1 || (row.remoteId && row.remoteId !== records[0].id)) throw new Error('Unexpected CRM identity');
    const confirmed = coordinates(records[0]);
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

async function applyRow(run: Run, row: Row) {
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

async function advance(run: Run, { current, next }: Page) {
    const result = await run.unit.transaction({ work: ({ session }) => session.query({
        text: `INSERT INTO server_contact_sync_cursor (binding,phase,position,revision) VALUES ($1,$2,$3,$4)
            ON CONFLICT(binding) DO UPDATE SET phase=$2,position=$3,revision=$4 WHERE revision=$5 RETURNING revision`,
        values: [run.key, next.phase, next.position, next.revision, current.revision] }) });
    if (!result.rows.length) throw new Error('Cursor changed');
}

async function applyPage(run: Run, { page, review }: { page: Page; review: ReturnType<typeof summary> }) {
    for (const row of page.rows) {
        if (run.signal?.aborted) throw new Error('Stopped');
        const conflict = await applyRow(run, row);
        if (!conflict) continue;
        review.conflicts.push(conflict);
        review.exports--;
        review.changes = review.changes.filter(({ subjectId }) => subjectId !== conflict.subjectId);
    }
}

async function synchronize(run: Run, options: { review?: unknown }): Promise<Outcome<unknown>> {
    try {
        const cursor = await readCursor(run);
        const page = await (cursor.phase === 'remote' ? remotePage(run, cursor) : localPage(run, cursor));
        const review = summary(run, page);
        if (!options.review) return { ok: true, value: review };
        if (run.digest({ value: review }) !== run.digest({ value: options.review }))
            return localFailure({ code: 'conflict', message: 'Contacts changed. Preview the current page again.' });
        await applyPage(run, { page, review });
        await advance(run, page);
        return { ok: true, value: review };
    } catch {
        return localFailure({ code: 'unavailable', message: 'Sync stopped. Check uncertain CRM writes and preview the saved page again.' });
    }
}

export function contactSyncDefinitions(deps: Deps): OmToolDefinition[] {
    function run(call: Call): Run {
        return { ...deps, ...call, key: deps.digest({ value: [call.context.scope, call.binding] }), repo: createSqlContactRepo({ uow: deps.unit }) };
    }
    return [{
        name: 'om_crm_sync_preview', capability: 'Preview contact sync', effects: ['read'], policy: 'read', revision: '1',
        description: `Compare one page of contacts by email and phone.
Use when: Review changes before syncing a connected directory. No consent grants or deletions.
Returns: Proposed changes, conflicts, counts and a digest. Pass the entire result to om_crm_sync_apply.
Fails when: The directory or saved contact page cannot be read.`,
        inputSchema: toolDescriptorSchema.shape.inputSchema.parse(z.toJSONSchema(bindingSchema)),
        parse: ({ input }) => parseBoundary({ schema: bindingSchema, input }),
        async invoke({ context, signal, input }) {
            const parsed = parseBoundary({ schema: bindingSchema, input });
            return parsed.ok ? synchronize(run({ context, signal, binding: parsed.value }), {}) : parsed;
        },
    }, {
        name: 'om_crm_sync_apply', capability: 'Apply reviewed contact sync page', effects: ['write'], policy: 'write', revision: '1',
        ownerOnly: true, exactApproval: true, bindOperationId: true,
        description: `Apply one reviewed contact sync page after approval.
Use when: Submit the exact om_crm_sync_preview result. Conflicting records are skipped.
Returns: Changes, conflicts and counts. Preview another page if more is true.
Fails when: The page changed or sync stopped. Check uncertain writes before previewing again.`,
        inputSchema: toolDescriptorSchema.shape.inputSchema.parse(z.toJSONSchema(reviewSchema)),
        parse: ({ input }) => parseBoundary({ schema: reviewSchema, input }),
        async invoke({ context, signal, input }) {
            const parsed = parseBoundary({ schema: reviewSchema, input });
            if (!parsed.ok) return parsed;
            const { operationId: _operation, ...review } = parsed.value;
            return synchronize(run({ context, signal, binding: bindingSchema.strip().parse(review) }), { review });
        },
    }];
}
