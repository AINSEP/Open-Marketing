/** Which connected accounts' results cannot be fetched, read from the connection, binding and job
 * records that already exist. Nothing is stored here and no provider is called. */
import { z } from 'zod';
import { appErrorSchema, epochSchema } from '@open-marketing/contracts';
import type { CallContext, CallOptions, Outcome, SyncProblem, UnitOfWork } from '@open-marketing/contracts';
import { credentialConnectTimes, listCredentialConnections, type ConnectionSummary, type CredentialSqlPort } from '@open-marketing/credentials';
import { jobTenant } from '@open-marketing/jobs';
import { assessSync, type SyncAssessment, type SyncHistory } from '@open-marketing/measure';
import type { AccountBinding, AccountBindingListPort } from '@open-marketing/workspaces';
import { readBoundedPages } from '../addon-tools.js';
import { localFailure } from './local-auth.js';

/** Job evidence carrying the plain failure code of one result fetch. */
export const reportingFailureEvent = 'reporting.failed';

type SyncKey = { pluginId: string; connectionId: string; accountId: string };
type Source = { context: CallContext; db: CredentialSqlPort; unit: UnitOfWork };

const historyRowSchema = z.object({ plugin_id: z.string(), connection_id: z.string(), account_id: z.string(),
    last_success: epochSchema.nullable(), failing_since: epochSchema.nullable(), last_failure: epochSchema.nullable(),
    last_code: z.string().nullable() });
type HistoryRow = z.infer<typeof historyRowSchema>;

/** A failure is any settled fetch that did not succeed; a local deferral is not one. */
const historySql = `WITH sync AS (
    SELECT json_extract(j.payload,'$.payload.pluginId') AS plugin_id, json_extract(j.payload,'$.payload.connectionId') AS connection_id,
        json_extract(j.payload,'$.payload.accountId') AS account_id, a.event_type AS event, a.state AS state, a.observed_at AS at, a.evidence_id AS evidence
    FROM job j JOIN job_attempt a ON a.job_id=j.id AND a.tenant_id=j.tenant_id
    WHERE j.tenant_id=$1 AND j.operation='measure.sync_metrics'
        AND (a.event_type=$2 OR (a.event_type='complete' AND a.state IN ('succeeded','failed','retry','reconcile')))
        AND ($3 IS NULL OR json_extract(j.payload,'$.payload.connectionId')=$3)
), ok AS (SELECT plugin_id, connection_id, account_id, MAX(at) AS at FROM sync
    WHERE event='complete' AND state='succeeded' GROUP BY plugin_id, connection_id, account_id)
SELECT s.plugin_id, s.connection_id, s.account_id, ok.at AS last_success,
    MIN(CASE WHEN s.state<>'succeeded' AND s.at > COALESCE(ok.at,-1) THEN s.at END) AS failing_since,
    MAX(CASE WHEN s.state<>'succeeded' THEN s.at END) AS last_failure,
    MAX(CASE WHEN s.event=$2 AND s.at > COALESCE(ok.at,-1) THEN printf('%016d', s.at) || json_extract(s.evidence,'$.code') END) AS last_code
FROM sync s LEFT JOIN ok ON ok.plugin_id=s.plugin_id AND ok.connection_id=s.connection_id AND ok.account_id=s.account_id
GROUP BY s.plugin_id, s.connection_id, s.account_id`;

function syncKey(required: SyncKey): string {
    return JSON.stringify([required.pluginId, required.connectionId, required.accountId]);
}

function history(required: { row: HistoryRow }): SyncHistory {
    const code = appErrorSchema.shape.code.safeParse(required.row.last_code?.slice(16));
    return { lastSuccessAt: required.row.last_success, failingSince: required.row.failing_since,
        lastFailureAt: required.row.last_failure, lastCode: code.success ? code.data : null };
}

async function readHistories(required: Source & { connectionId: string | null }): Promise<Map<string, SyncHistory>> {
    const rows = await required.unit.transaction({ work: async ({ session }) => (await session.query({ text: historySql,
        values: [jobTenant({ context: required.context }), reportingFailureEvent, required.connectionId] })).rows });
    return new Map(z.array(historyRowSchema).parse(rows).map(row => [syncKey({ pluginId: row.plugin_id,
        connectionId: row.connection_id, accountId: row.account_id }), history({ row })]));
}

/** True while a refused account waits for its next scheduled try. An unreadable record never holds a fetch.
 * @complexity Two bounded indexed reads for one connection. */
export async function syncWaiting(required: Source & SyncKey & { now: number }): Promise<boolean> {
    try {
        const times = await credentialConnectTimes({ context: required.context, db: required.db });
        if (!times.ok) return false;
        const histories = await readHistories({ ...required, connectionId: required.connectionId });
        const assessment = assessSync({ history: histories.get(syncKey(required)), reconnectRequired: false,
            connectedAt: times.value.get(required.connectionId) ?? null });
        return (assessment?.nextAttemptAt ?? 0) > required.now;
    } catch { return false; }
}

function problem(required: { key: SyncKey; assessment: SyncAssessment }): SyncProblem {
    const { reason, since, lastSuccessAt, retrying } = required.assessment;
    return { ...required.key, reason, since, lastSuccessAt, retrying };
}

function accountAssessments(required: { connections: readonly ConnectionSummary[]; bindings: readonly AccountBinding[];
    times: ReadonlyMap<string, number>; histories: ReadonlyMap<string, SyncHistory> }): SyncProblem[] {
    const saved = new Map(required.connections.filter(row => row.status !== 'revoked').map(row => [row.connectionId, row]));
    return required.bindings.flatMap(binding => {
        const connection = saved.get(binding.connectionId);
        if (!connection) return [];
        const key = { pluginId: connection.pluginId, connectionId: binding.connectionId, accountId: binding.externalAccountId };
        const assessment = assessSync({ history: required.histories.get(syncKey(key)), reconnectRequired: connection.status === 'reconnect_required',
            connectedAt: required.times.get(binding.connectionId) ?? null });
        return assessment ? [problem({ key, assessment })] : [];
    });
}

/** Every bound account of a saved connection whose results cannot be fetched, at most 100.
 * Disconnected accounts are left out.
 * Reads in the workspace owner's name, because the assistant asks too and only an owner may list
 * account bindings; only plain reasons and account ids leave here.
 * @example await readSyncProblems({ context, db, unit, bindings })
 * @complexity <=20 page reads and one grouped job read; O(accounts) output. */
export async function readSyncProblems(required: Source & { bindings: AccountBindingListPort }, options?: CallOptions): Promise<Outcome<SyncProblem[]>> {
    const context: CallContext = { ...required.context, principal: { kind: 'owner', ownerId: required.context.scope.ownerId } };
    try {
        const connections = await readBoundedPages({ readPage: (input, callOptions) => listCredentialConnections({ ...input,
            context, db: required.db }, callOptions) }, options);
        if (!connections.ok) return connections;
        const bindings = await readBoundedPages({ readPage: (input, callOptions) => required.bindings.listAccountBindings({ ...input,
            context }, callOptions) }, options);
        if (!bindings.ok) return bindings;
        const times = await credentialConnectTimes({ context, db: required.db }, options);
        if (!times.ok) return times;
        const histories = await readHistories({ ...required, context, connectionId: null });
        const problems = accountAssessments({ connections: connections.value, bindings: bindings.value, times: times.value, histories });
        return { ok: true, value: problems.slice(0, 100) };
    } catch { return localFailure({ code: 'unavailable', message: 'Result fetch status unavailable' }); }
}
