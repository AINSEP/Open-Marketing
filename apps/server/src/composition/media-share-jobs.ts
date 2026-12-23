import { createHash } from 'node:crypto';
import type { CallContext, ClockPort, IdPort, Outcome, UnitOfWork } from '@open-marketing/contracts';
import { createSqlOutboxStore, enqueueInlineJob, JobStoreError, jobTenant } from '@open-marketing/jobs';
import { createMediaShareStore, type MediaShareJobs } from '@open-marketing/media-library';
import { digestArguments } from '@open-marketing/safety';
import { localFailure } from './local-auth.js';

const jobKey = ({ action, operationId }: { action: string; operationId: string }) =>
    'media-share:' + createHash('sha256').update(JSON.stringify([action, operationId])).digest('hex');

export type MediaShareHistory = (input: { context: CallContext; operationId: string }) => Promise<Outcome<unknown>>;

/** Whether a public-link job was ever recorded for this operation; `forbidden` means none was.
 * @complexity One scoped job lookup.
 */
function publishHistory({ database }: { database: UnitOfWork }): MediaShareHistory {
    return async ({ context, operationId }) => {
        try {
            return await database.transaction({ work: async ({ session }): Promise<Outcome<unknown>> => {
                const found = await session.query({ text: 'SELECT id FROM job WHERE tenant_id=$1 AND idempotency_key=$2',
                    values: [jobTenant({ context }), jobKey({ action: 'publish', operationId })] });
                return found.rows[0] ? { ok: true, value: found.rows[0] } : localFailure({ code: 'forbidden', message: 'Share job unavailable in scope' });
            } });
        } catch { return localFailure({ message: 'Share history unavailable' }); }
    };
}

/** Atomically record the media reservation and the existing jobs outbox intent before dispatch. */
export function bindMediaShareJobs(deps: { database: UnitOfWork; clock: ClockPort; ids: IdPort }): MediaShareJobs & { history: MediaShareHistory } {
    const outbox = createSqlOutboxStore(deps);
    return { history: publishHistory(deps), async run(input) {
        const { context, intent, operationId, reserve, signal } = input;
        const digest = digestArguments({ arguments: intent });
        if (!digest.ok) return digest;
        const claim = await enqueueInlineJob({ ...deps, context, leaseMs: 1_800_000,
            job: { operationId, handler: 'media.share.' + intent.action, argumentsDigest: digest.value,
                idempotencyKey: jobKey({ action: intent.action, operationId }), payload: intent },
        }, reserve ? { async beforeInsert({ session }) {
            if (!await createMediaShareStore({ db: session }).reserve(reserve)) throw new JobStoreError({ code: 'conflict', message: 'Share already reserved' });
        } } : undefined);
        if (!claim.ok) return claim;
        if (claim.value.kind !== 'inserted') return localFailure({ code: 'conflict', message: 'Share operation already recorded. Refresh the media share.' });
        const { id, tenantId, leaseToken, leaseExpiresAt } = claim.value.job;
        const fence = { id, tenantId, token: leaseToken!, now: deps.clock.now({}) };
        if (!await outbox.beginDispatch(fence) || deps.clock.now({}) >= leaseExpiresAt!)
            return localFailure({ code: 'conflict', message: 'Sharing job lease expired' });
        const result = await executeJob({ work: input.work, signal });
        const state = result.ok ? 'succeeded' : 'reconcile';
        if (!await outbox.complete({ ...fence, now: deps.clock.now({}) }, { state }))
            return localFailure({ message: 'Sharing outcome unconfirmed. Refresh the media share.' });
        return result;
    } };
}

async function executeJob<T>({ work, signal }: { work(): Promise<Outcome<T>>; signal?: AbortSignal }): Promise<Outcome<T>> {
    if (signal?.aborted) return localFailure({ code: 'cancelled', message: 'Sharing cancelled' });
    return work().catch(() => localFailure({ message: 'Sharing outcome unconfirmed. Open Share in Media to check or revoke it.' }));
}
