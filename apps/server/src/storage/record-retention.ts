import { z } from 'zod';
import { retentionTableSchema, type RetentionTable, type Scope, type SqlSession } from '@open-marketing/contracts';
import { compactToolOperation, decodeToolOperation } from '../tool-operations.js';
import { recordCandidatesSql, recordTargetsSql } from './record-retention-sql.js';

const candidateSchema = z.object({
    kind: retentionTableSchema,
    key: z.string(), cursor: z.number(),
    /** Stored content size. A lower bound on what deleting the row can free. */
    bytes: z.number(),
});
type Candidate = z.infer<typeof candidateSchema>;
// Finding candidates reads every internal table, so take enough per transaction to finish a large first sweep.
const batchSize = 200;

type Selection = { session: SqlSession; scope: Scope; before: number; now: number };

function selectionValues({ scope, before, now }: Selection) {
    return [scope.ownerId, scope.workspaceId, JSON.stringify([scope.ownerId, scope.workspaceId]), before, now];
}

export async function recordCandidates(required: Selection & { limit?: number; tables?: readonly RetentionTable[] }) {
    const { session, tables } = required;
    const { rows } = await session.query({ text: recordCandidatesSql, values: [
        ...selectionValues(required), tables ? JSON.stringify(tables) : null, required.limit ?? batchSize,
    ] });
    return candidateSchema.array().parse(rows);
}

export async function recordTargets(required: Selection) {
    const { rows } = await required.session.query({ text: recordTargetsSql, values: selectionValues(required) });
    return new Set(z.array(z.object({ name: retentionTableSchema })).parse(rows).map(({ name }) => name));
}

type Deletion = { session: SqlSession; scope: Scope; candidate: Candidate };

async function retireJob({ session, candidate }: Deletion): Promise<number> {
    // The newest transition stays until the last batch, so eligibility remains provable on resume.
    const values = [candidate.key];
    const removed = await session.query({ text: `DELETE FROM job_attempt WHERE job_id=$1 AND sequence IN
        (SELECT sequence FROM job_attempt WHERE job_id=$1 ORDER BY sequence LIMIT 24) RETURNING sequence`, values });
    const remaining = await session.query({ text: 'SELECT 1 FROM job_attempt WHERE job_id=$1 LIMIT 1', values });
    if (remaining.rows.length) return removed.rows.length;
    await session.query({ text: `INSERT INTO om_retired_job (id,tenant_id,idempotency_key,operation,request_digest,state)
        SELECT id,tenant_id,idempotency_key,operation,request_digest,state FROM job WHERE id=$1`, values });
    return removed.rows.length + await deleteCount({ session, text: 'DELETE FROM job WHERE id=$1 RETURNING id', values });
}

async function retireToolOperation({ session, scope, candidate }: Deletion): Promise<number> {
    const values = [scope.ownerId, scope.workspaceId, candidate.key];
    const where = 'owner_id=$1 AND workspace_id=$2 AND operation_id=$3';
    const read = await session.query({ text: 'SELECT payload FROM server_tool_operations WHERE ' + where, values });
    const operation = decodeToolOperation({ payload: read.rows[0]?.payload, scope, operationId: candidate.key });
    const payload = JSON.stringify(compactToolOperation({ operation }));
    await session.query({ text: 'INSERT INTO om_retired_tool_operation (owner_id,workspace_id,operation_id,payload) VALUES ($1,$2,$3,$4)',
        values: [...values, payload] });
    return deleteCount({ session, text: 'DELETE FROM server_tool_operations WHERE ' + where + ' RETURNING operation_id', values });
}

async function retireRun({ session, candidate }: Deletion): Promise<number> {
    const values = [candidate.key];
    await session.query({ text: `INSERT INTO om_retired_run (run_id,owner_id,workspace_id,correlation_id,conversation_id,message_id,expires_at,mode,attachments)
        SELECT run_id,owner_id,workspace_id,json_extract(context_json,'$.correlationId'),conversation_id,message_id,expires_at,
            json_extract(settings_json,'$.settings.mode'),(SELECT json_group_array(json_object('path',json_extract(value,'$.path')))
                FROM json_each(settings_json,'$.attachments'))
        FROM om_assistant_runs WHERE run_id=$1`, values });
    return deleteCount({ session, text: 'DELETE FROM om_assistant_runs WHERE run_id=$1 RETURNING run_id', values });
}

async function deleteCount({ session, text, values }: { session: SqlSession; text: string; values: (string | number)[] }) {
    return (await session.query({ text, values })).rows.length;
}

export async function retireRecord(required: Deletion): Promise<number> {
    const { session, candidate } = required;
    const values = [candidate.key, candidate.cursor];
    switch (candidate.kind) {
        case 'job': return retireJob(required);
        case 'job_attempt': return deleteCount({ session, text: 'DELETE FROM job_attempt WHERE job_id=$1 AND sequence=$2 RETURNING sequence', values });
        case 'server_tool_operations': return retireToolOperation(required);
        case 'jini_event_log_entries': return deleteCount({ session, text: 'DELETE FROM jini_event_log_entries WHERE run_id=$1 AND cursor=$2 RETURNING cursor', values });
        case 'jini_event_log_runs': return deleteCount({ session, text: 'DELETE FROM jini_event_log_runs WHERE run_id=$1 RETURNING run_id', values: [candidate.key] });
        case 'om_assistant_runs': return retireRun(required);
    }
}
