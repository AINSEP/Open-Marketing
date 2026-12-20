import { idSchema, pageQuerySchema } from '@open-marketing/contracts';
import type { OmFeatureServices } from './feature-services.js';
import { serviceDefinition } from './service-definition.js';
import { z } from 'zod';
import { alertQuerySchema } from '../alerts/index.js';
import { routes } from '../cli/http.js';

export function auditDefinitions({ services }: { services: Pick<OmFeatureServices, 'audit'> }) {
    if (!services.audit) return [];
    return [
        { ...serviceDefinition({ name: 'om_audit_list', capability: `Read the audit trail for workspace changes.
Use when: you want evidence about who did what or want to trace one operation.
Don't use when: you need recent local developer events — use om_dev_events_list instead.
Arguments: Use an operation ID from the relevant action receipt to narrow the page.
Returns: A page with items and cursor. Use the cursor to continue the audit trail.
Side effects: None; read-only.
Fails when: Audit storage is unavailable (unavailable), the read is cancelled (cancelled), or the repository returns inconsistent evidence (protocol_mismatch).`, policy: 'read', schema: pageQuerySchema.extend({ operationId: idSchema.optional().describe('Filter by the operation ID from an action receipt.') }),
            invoke: ({ context, value: query, signal }) => services.audit!.list({ context, query }, { signal }) }),
            search: { keywords: ['audit trail', 'change log', 'who changed'],
                queries: ['Who changed this campaign?', 'Show what happened during that operation.'] } },
    ];
}

export function alertDefinitions({ services }: { services: Pick<OmFeatureServices, 'alerts'> }) {
    if (!services.alerts) return [];
    return [
        { ...serviceDefinition({ name: 'om_alerts_list', capability: `Read the workspace alert feed and see which alerts were acknowledged.
Use when: you are checking notices, warnings, or previously acknowledged items.
Don't use when: you want to record that you saw an alert — use om_alerts_acknowledge instead.
Arguments: Reuse the cursor from the previous page for additional notices.
Returns: A page of items with noticeId and acknowledgement, plus a cursor. Use noticeId to acknowledge an item.
Side effects: None; read-only.
Fails when: The cursor or request is invalid (invalid_input), or alerts cannot be loaded from storage (unavailable).`, policy: 'read', schema: alertQuerySchema,
            invoke: ({ context, value: query }) => services.alerts!.list({ context, query }) }),
            search: { keywords: ['warnings', 'notifications', 'alerts'],
                queries: ['Are there any warnings I should see?', 'What\'s in my alert feed?'] } },
        { ...serviceDefinition({ name: 'om_alerts_acknowledge', capability: `Record that you have seen a workspace alert.
Use when: you want to mark a notice as reviewed without removing the underlying alert.
Don't use when: you want to browse warnings — use om_alerts_list instead.
Arguments: Get noticeId from the alert feed.
Returns: An object with status set to acknowledged. Reopen the feed to see acknowledgement evidence.
Side effects: Records acknowledgement for the notice. The notice remains in the feed.
Fails when: The notice is inaccessible or the acknowledging identity is not allowed (forbidden), or acknowledgement storage fails (unavailable).`, policy: 'write', ownerRoute: 'acknowledgeAlert',
            schema: z.strictObject({ noticeId: idSchema.describe('Notice ID from the workspace alert feed.') }), outputSchema: routes.acknowledgeAlert.schema,
            invoke: async ({ context, value }) => {
                const result = await services.alerts!.acknowledge({ context, ...value });
                return result.ok ? { ok: true, value: { status: 'acknowledged' } } : result;
            } }),
            search: { keywords: ['dismiss', 'mark read', 'acknowledge notification'],
                queries: ['Can you mark this warning as read?', 'Clear this alert from my unread list.'] } },
    ];
}

export function jobDefinitions({ services }: { services: Pick<OmFeatureServices, 'jobs'> }) {
    const jobId = z.strictObject({ jobId: idSchema.describe('Job ID returned by the workspace job list or by a scheduling receipt.') });
    if (!services.jobs) return [];
    return [
        { ...serviceDefinition({ name: "om_jobs_get", capability: `Check the state of a single background job.
Use when: you have its job ID and want its status, attempt count or next available time.
Don't use when: you need to find a job ID — use om_jobs_list instead.
Arguments: Use jobId from the jobs list or a receipt that includes one.
Returns: The job's state, attempts and timing fields, or null if no matching job is visible.
Side effects: None; read-only.
Fails when: Job storage cannot be read (unavailable), or the single-job lookup is cancelled (cancelled).`, policy: "read", schema: jobId,
            invoke: ({ context, value, signal }) => services.jobs!.get({ context, ...value }, { signal }) }),
            search: { keywords: ['job progress', 'finished', 'task status'],
                queries: ['Did that background task finish?', 'Can you check on this job?'] } },
        { ...serviceDefinition({ name: "om_jobs_list", capability: `List the workspace's background jobs and their scheduling state.
Use when: you are checking the queue or looking for a job ID across pending and completed work.
Don't use when: you have one job ID already — use om_jobs_get instead.
Arguments: Jobs are ordered by ID. Pass the last page's cursor unchanged to continue.
Returns: A page with items and cursor. Each item has jobId and state for follow-up.
Side effects: None; read-only.
Fails when: The list query is invalid (invalid_input), the read is cancelled (cancelled), or the job store is unavailable (unavailable).`, policy: "read", schema: pageQuerySchema,
            invoke: ({ context, value: query, signal }) => services.jobs!.list({ context, query }, { signal }) }),
            search: { keywords: ['queue', 'background tasks', 'pending jobs'],
                queries: ['What\'s running in the background?', 'Show me the recent jobs.'] } },
        { ...serviceDefinition({ name: "om_jobs_cancel", capability: `Cancel a pending job before a worker claims it.
Use when: you want to withdraw queued work that has never started.
Don't use when: you only want to see whether a job has started — use om_jobs_get instead.
Arguments: Get jobId from om_jobs_list, and check state and attempts before cancelling.
Returns: An object with cancelled. False means no eligible pending job was changed.
Side effects: Marks the eligible job cancelled and records its transition. Work already claimed is left in its existing state.
Fails when: The request is interrupted (cancelled), input fails validation (invalid_input), or the cancellation cannot be stored (unavailable).`, policy: "write", schema: jobId,
            invoke: ({ context, value, signal }) => services.jobs!.cancel({ context, ...value }, { signal }) }),
            search: { keywords: ['stop task', 'cancel job', 'pending work', 'withdraw queued job'],
                queries: ['Can you cancel the job I just queued?', 'Take that task out of the job queue.'] } },
    ];
}
