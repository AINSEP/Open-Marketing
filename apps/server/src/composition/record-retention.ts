import { setImmediate as yieldToRequests } from 'node:timers/promises';
import type { CallContext, Scope, SqlSession, UnitOfWork } from '@open-marketing/contracts';
import { digestArguments, type ConfirmationExchangePort } from '@open-marketing/safety';
import { recordCandidates, recordTargets, retireRecord } from '../storage/record-retention.js';

import { measureRecordStorage, storagePressure, type RecordLimits } from '../storage/record-storage-size.js';

export const recordRetentionDayMs = 24 * 60 * 60 * 1000;
const approvalOperation = 'local-record-cleanup';
const review = {
    reviewTitle: 'Allow automatic cleanup of finished internal records?',
    reviewFacts: [{ label: 'Daily cleanup', value: 'Finished internal records can be permanently removed by age or size. Chats, saved work, and records needed for approvals, recovery or replay are kept.' }],
};
export type RecordRetentionInput = { unit: UnitOfWork; context: CallContext; confirmations: ConfirmationExchangePort };

type Pass = { now: number; days: number; limits: RecordLimits };

async function candidatesForPass({ now, days, limits, session, scope, preview }: Pass & { session: SqlSession; scope: Scope; preview: boolean }) {
    const age = await recordCandidates({ session, scope, now, before: now - days * recordRetentionDayMs, limit: preview ? 1 : undefined });
    if (age.length) return age;
    const pressure = storagePressure({ size: await measureRecordStorage({ session }), limits });
    if (!pressure.total && !pressure.tables.length) return [];
    const oldest = await recordCandidates({ session, scope, now, before: now + 1,
        tables: pressure.total ? undefined : pressure.tables, limit: preview ? 1 : undefined });
    return leadingRows({ candidates: oldest, bytes: pressure.excessBytes });
}

/** Only as many of the oldest rows as cover the excess; the budget is measured again before the next batch.
 * Measuring after every row instead would keep a large first sweep running for hours. */
function leadingRows<T extends { bytes: number }>({ candidates, bytes }: { candidates: readonly T[]; bytes: number }) {
    const rows: T[] = [];
    let remaining = bytes;
    for (const candidate of candidates) {
        rows.push(candidate);
        remaining -= candidate.bytes;
        if (remaining <= 0) break;
    }
    return rows;
}

export function bindRecordRetention(required: RecordRetentionInput) {
    const { context, unit } = required;
    const { scope } = context;
    const scopeValues = [scope.ownerId, scope.workspaceId];

    async function status() {
        const result = await unit.transaction({ work: ({ session }) => session.query({ text: `
            SELECT r.approved,r.last_sweep_at,r.card_id,c.expires_at,
                CASE WHEN c.status='answered' AND json_valid(c.payload)
                    AND json_extract(c.payload,'$.answer.response.operationId')=$3
                    AND json_extract(c.payload,'$.answer.approver.kind')<>'test_agent'
                    THEN json_extract(c.payload,'$.answer.response.choice') END AS choice
            FROM om_record_retention r LEFT JOIN safety_confirmations c ON c.owner_id=r.owner_id
                AND c.workspace_id=r.workspace_id AND c.card_id=r.card_id
            WHERE r.owner_id=$1 AND r.workspace_id=$2`, values: [...scopeValues, approvalOperation] }) });
        return result.rows[0];
    }

    async function approvalStatus({ now }: { now: number }) {
        const row = await status();
        if (row?.approved === 1 || row?.choice === 'allow') return 'approved' as const;
        if (row?.choice === 'cancel') return 'declined' as const;
        if (typeof row?.expires_at === 'number' && row.expires_at > now) return 'pending' as const;
        return 'unreviewed' as const;
    }

    async function prompt() {
        const digest = digestArguments({ arguments: review });
        if (!digest.ok) throw new Error('Cleanup review cannot be prepared');
        const card = await required.confirmations.present({ context, classification: 'destructive', irreversible: true,
            ttlMs: 7 * recordRetentionDayMs,
            request: { arguments: review, pluginDigest: digest.value, schemaFingerprint: digest.value,
                envelope: { effects: ['destructive'], operationId: approvalOperation, connectionId: 'local-storage',
                    accountId: null, argumentsDigest: digest.value, moneyExposure: null, requiredLimit: null } } });
        if (!card.ok) throw new Error('Cleanup approval cannot be shown');
        await unit.transaction({ work: ({ session }) => session.query({ text: `
            INSERT INTO om_record_retention (owner_id,workspace_id,card_id) VALUES ($1,$2,$3)
            ON CONFLICT (owner_id,workspace_id) DO UPDATE SET card_id=excluded.card_id WHERE approved=0`,
            values: [...scopeValues, card.value.cardId] }) });
    }

    async function begin(pass: Pass) {
        const { now } = pass;
        const row = await status();
        if (row?.choice === 'cancel') return false;
        if (typeof row?.last_sweep_at === 'number' && now - row.last_sweep_at < recordRetentionDayMs) return false;
        const candidates = await unit.transaction({ work: ({ session }) => candidatesForPass({ ...pass, session, scope, preview: true }) });
        if (!candidates.length) return false;
        if (row?.approved !== 1 && row?.choice !== 'allow') {
            if (typeof row?.expires_at !== 'number' || row.expires_at <= now) await prompt();
            return false;
        }
        await unit.transaction({ work: ({ session }) => session.query({ text: `
            UPDATE om_record_retention SET approved=1,last_sweep_at=$3 WHERE owner_id=$1 AND workspace_id=$2`,
            values: [...scopeValues, now] }) });
        return true;
    }

    async function batch(pass: Pass) {
        return unit.transaction({ work: async ({ session }) => {
            const candidates = await candidatesForPass({ ...pass, session, scope, preview: false });
            let removed = 0;
            for (const candidate of candidates) removed += await retireRecord({ session, scope, candidate });
            return removed;
        } });
    }

    async function storage({ now, limits }: Pick<Pass, 'now' | 'limits'>) {
        return unit.transaction({ work: async ({ session }) => {
            const size = await measureRecordStorage({ session });
            const pressure = storagePressure({ size, limits });
            const eligible = pressure.total || pressure.tables.length
                ? await recordTargets({ session, scope, now, before: now + 1 }) : new Set();
            return { ...size, protectedTablesOverLimit: pressure.tables.filter(name => !eligible.has(name)),
                protectedTotalOverLimit: pressure.total && eligible.size === 0 };
        } });
    }

    async function measure() {
        const { recordsBytes } = await unit.transaction({ work: measureRecordStorage });
        return { bytes: recordsBytes };
    }

    async function resetDeclined() {
        if ((await status())?.choice !== 'cancel') return;
        await unit.transaction({ work: ({ session }) => session.query({ text: `
            UPDATE om_record_retention SET card_id=NULL WHERE owner_id=$1 AND workspace_id=$2 AND approved=0`,
            values: scopeValues }) });
    }

    return { begin, batch, approvalStatus, resetDeclined, storage, measure };
}

export async function sweepRecordBatches(required: { runBatch(): Promise<number>; stopped(): boolean }) {
    let removed = 0;
    // Yield between transactions, including during the first sweep on a large existing database.
    while (!required.stopped()) {
        const count = await required.runBatch();
        if (!count) break;
        removed += count;
        await yieldToRequests();
    }
    return { removed, freedBytes: null };
}
