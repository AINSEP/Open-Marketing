import { idSchema, pageQuerySchema } from '@open-marketing/contracts';
import type { OmFeatureServices } from './feature-services.js';
import { serviceDefinition } from './service-definition.js';
import { z } from 'zod';
import { alertQuerySchema } from '../alerts/index.js';
import { routes } from '../cli/http.js';

export function auditDefinitions({ services }: { services: Pick<OmFeatureServices, 'audit'> }) {
    if (!services.audit) return [];
    return [
        { ...serviceDefinition({ name: 'om_audit_list', capability: 'See the activity log for workspace changes', policy: 'read', schema: pageQuerySchema.extend({ operationId: idSchema.optional() }),
            invoke: ({ context, value: query, signal }) => services.audit!.list({ context, query }, { signal }) }),
            search: { keywords: ['audit trail', 'change log', 'who changed'],
                queries: ['Who changed this campaign?', 'Show what happened during that operation.'] } },
    ];
}

export function alertDefinitions({ services }: { services: Pick<OmFeatureServices, 'alerts'> }) {
    if (!services.alerts) return [];
    return [
        { ...serviceDefinition({ name: 'om_alerts_list', capability: 'See alerts for this workspace', policy: 'read', schema: alertQuerySchema,
            invoke: ({ context, value: query }) => services.alerts!.list({ context, query }) }),
            search: { keywords: ['warnings', 'notifications', 'alerts'],
                queries: ['Are there any warnings I should see?', 'What\'s in my alert feed?'] } },
        { ...serviceDefinition({ name: 'om_alerts_acknowledge', capability: 'Mark an alert as seen', policy: 'write', ownerRoute: 'acknowledgeAlert',
            schema: z.strictObject({ noticeId: idSchema }), outputSchema: routes.acknowledgeAlert.schema,
            invoke: async ({ context, value }) => {
                const result = await services.alerts!.acknowledge({ context, ...value });
                return result.ok ? { ok: true, value: { status: 'acknowledged' } } : result;
            } }),
            search: { keywords: ['dismiss', 'mark read', 'acknowledge notification'],
                queries: ['Can you mark this warning as read?', 'Clear this alert from my unread list.'] } },
    ];
}

export function jobDefinitions({ services }: { services: Pick<OmFeatureServices, 'jobs'> }) {
    const jobId = z.strictObject({ jobId: idSchema });
    if (!services.jobs) return [];
    return [
        { ...serviceDefinition({ name: "om_jobs_get", capability: 'Check the status of one background job', policy: "read", schema: jobId,
            invoke: ({ context, value, signal }) => services.jobs!.get({ context, ...value }, { signal }) }),
            search: { keywords: ['job progress', 'finished', 'task status'],
                queries: ['Did that background task finish?', 'Can you check on this job?'] } },
        { ...serviceDefinition({ name: "om_jobs_list", capability: 'See recent background jobs', policy: "read", schema: pageQuerySchema,
            invoke: ({ context, value: query, signal }) => services.jobs!.list({ context, query }, { signal }) }),
            search: { keywords: ['queue', 'background tasks', 'pending jobs'],
                queries: ['What\'s running in the background?', 'Show me the recent jobs.'] } },
        { ...serviceDefinition({ name: "om_jobs_cancel", capability: 'Cancel a queued background job', policy: "write", schema: jobId,
            invoke: ({ context, value, signal }) => services.jobs!.cancel({ context, ...value }, { signal }) }),
            search: { keywords: ['stop task', 'cancel job', 'pending'],
                queries: ['Can you cancel the job I just queued?', 'Take that task out of the job queue.'] } },
    ];
}
