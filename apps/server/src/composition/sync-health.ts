/** Which connected accounts' results cannot be fetched, read from the connection, binding and job
 * records that already exist. Nothing is stored here and no provider is called. */
import { appErrorSchema } from '@open-marketing/contracts';
import type { CallContext, CallOptions, Outcome, SyncProblem, UnitOfWork } from '@open-marketing/contracts';
import { credentialConnectTimes, listCredentialConnections, type ConnectionSummary, type CredentialSqlPort } from '@open-marketing/credentials';
import { readReportingHistory, type HistoryRow } from '../storage/reporting-job-store.js';
import { assessSync, type SyncAssessment, type SyncHistory } from '@open-marketing/measure';
import type { AccountBinding, AccountBindingListPort } from '@open-marketing/workspaces';
import { readBoundedPages } from '../addon-tools.js';
import { localFailure } from './local-auth.js';

/** Job evidence carrying the plain failure code of one result fetch. */
export const reportingFailureEvent = 'reporting.failed';

type SyncKey = { pluginId: string; connectionId: string; accountId: string };
type Source = { context: CallContext; db: CredentialSqlPort; unit: UnitOfWork };

type ReadReportingHistory = (required: { context: CallContext; connectionId: string | null; event: string }) => Promise<HistoryRow[]>;

function syncKey(required: SyncKey): string {
    return JSON.stringify([required.pluginId, required.connectionId, required.accountId]);
}

function history(required: { row: HistoryRow }): SyncHistory {
    const code = appErrorSchema.shape.code.safeParse(required.row.last_code?.slice(16));
    return { lastSuccessAt: required.row.last_success, failingSince: required.row.failing_since,
        lastFailureAt: required.row.last_failure, lastCode: code.success ? code.data : null };
}

async function readHistories(required: { context: CallContext; connectionId: string | null; read: ReadReportingHistory }): Promise<Map<string, SyncHistory>> {
    const rows = await required.read({ ...required, event: reportingFailureEvent });
    return new Map(rows.map(row => [syncKey({ pluginId: row.plugin_id,
        connectionId: row.connection_id, accountId: row.account_id }), history({ row })]));
}

/** True while a refused account waits for its next scheduled try. An unreadable record never holds a fetch.
 * @complexity Two bounded indexed reads for one connection. */
export async function syncWaiting(required: Source & SyncKey & { now: number }): Promise<boolean> {
    try {
        const times = await credentialConnectTimes({ context: required.context, db: required.db });
        if (!times.ok) return false;
        const histories = await readHistories({ ...required, connectionId: required.connectionId, read: input => readReportingHistory({ ...input, unit: required.unit }) });
        const assessment = assessSync({ history: histories.get(syncKey(required)), reconnectRequired: false,
            connectedAt: times.value.get(required.connectionId) ?? null });
        return (assessment?.nextAttemptAt ?? 0) > required.now;
    } catch { /* Missing history cannot establish a retry delay. */ return false; }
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
        const histories = await readHistories({ ...required, context, connectionId: null, read: input => readReportingHistory({ ...input, unit: required.unit }) });
        const problems = accountAssessments({ connections: connections.value, bindings: bindings.value, times: times.value, histories });
        return { ok: true, value: problems.slice(0, 100) };
    } catch { return localFailure({ code: 'unavailable', message: 'Result fetch status unavailable' }); }
}
