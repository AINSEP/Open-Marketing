/** The pause-on-budget-alert switch and its job, queued with the notice in the existing outbox. */
import { z } from 'zod';
import { campaignKeySchema } from '@open-marketing/contracts';
import type { CallContext, ClockPort, IdPort, Outcome, UnitOfWork } from '@open-marketing/contracts';
import { createSqlJobRepo, type JobRequest } from '@open-marketing/jobs';
import { formRetryPolicy } from '../composition/forms.js';
import { budgetPauseKey } from './rules.js';

export const budgetPausePayloadSchema = z.strictObject({ campaign: campaignKeySchema, localDay: z.iso.date() });
export type BudgetPausePayload = z.infer<typeof budgetPausePayloadSchema>;
const SETTING = 'alerts.pauseOnBudget';

/** One job per campaign and account-local day, so a campaign the user turns back on stays on. O(1). */
export function budgetPauseJob(required: { context: CallContext; payload: BudgetPausePayload }): JobRequest {
    const { context, payload } = required;
    const digest = budgetPauseKey({ parts: [context.scope.ownerId, context.scope.workspaceId, payload.campaign, payload.localDay] });
    return { handler: 'alerts.pause', operationId: digest, idempotencyKey: 'alerts.pause:' + digest, argumentsDigest: digest, payload };
}
/** On unless the user turned it off. A supplied session joins its transaction. O(1) indexed read. */
export async function readPauseOnBudget(required: { context: CallContext; unit: UnitOfWork }): Promise<boolean> {
    const { ownerId, workspaceId } = required.context.scope;
    return required.unit.transaction({ work: async ({ session }) => {
        const { rows } = await session.query({ text: 'SELECT value_json FROM om_owner_settings WHERE owner_id=$1 AND workspace_id=$2 AND key=$3',
            values: [ownerId, workspaceId, SETTING] });
        return rows[0]?.value_json !== 'false';
    } });
}
/** @example await writePauseOnBudget({ context, unit, enabled: false }) */
export async function writePauseOnBudget(required: { context: CallContext; unit: UnitOfWork; enabled: boolean }): Promise<void> {
    const { ownerId, workspaceId } = required.context.scope;
    await required.unit.transaction({ work: async ({ session }) => {
        await session.query({ text: `INSERT INTO om_owner_settings(owner_id,workspace_id,key,value_json) VALUES ($1,$2,$3,$4)
            ON CONFLICT(owner_id,workspace_id,key) DO UPDATE SET value_json=excluded.value_json`,
            values: [ownerId, workspaceId, SETTING, JSON.stringify(required.enabled)] });
    } });
}
/** Claim the pause before dispatch; only the first insert may send it. O(1). */
export async function writePauseSent(required: { context: CallContext; unit: UnitOfWork; operationId: string }): Promise<boolean> {
    const { ownerId, workspaceId } = required.context.scope;
    return required.unit.transaction({ work: async ({ session }) => {
        const { rows } = await session.query({ text: 'INSERT INTO om_owner_settings(owner_id,workspace_id,key,value_json) VALUES ($1,$2,$3,$4) ON CONFLICT(owner_id,workspace_id,key) DO NOTHING RETURNING key',
            values: [ownerId, workspaceId, 'alerts.pauseSent:' + required.operationId, 'true'] });
        return rows.length > 0;
    } });
}
export async function readPauseSent(required: { context: CallContext; unit: UnitOfWork; operationId: string }): Promise<boolean> {
    const { ownerId, workspaceId } = required.context.scope;
    return required.unit.transaction({ work: async ({ session }) => {
        const { rows } = await session.query({ text: 'SELECT 1 AS sent FROM om_owner_settings WHERE owner_id=$1 AND workspace_id=$2 AND key=$3',
            values: [ownerId, workspaceId, 'alerts.pauseSent:' + required.operationId] });
        return rows.length > 0;
    } });
}
/** Queue the pause when the switch is on. Re-enqueueing the same campaign/day returns the first job.
 * @complexity One setting read and one bounded outbox enqueue. */
export async function enqueueBudgetPause(required: { context: CallContext; payload: BudgetPausePayload; unit: UnitOfWork; clock: ClockPort; ids: IdPort }): Promise<Outcome<void>> {
    if (!await readPauseOnBudget(required)) return { ok: true, value: undefined };
    const repo = createSqlJobRepo({ database: required.unit, clock: required.clock, ids: required.ids, retryPolicy: formRetryPolicy });
    const queued = await repo.enqueue({ context: required.context, job: budgetPauseJob(required) });
    return queued.ok ? { ok: true, value: undefined } : queued;
}
