import { idSchema, pageQuerySchema } from '@open-marketing/contracts';
import type { OmFeatureServices } from './feature-services.js';
import { serviceDefinition } from './service-definition.js';
import { z } from 'zod';
import { alertQuerySchema } from '../alerts/index.js';
import { routes } from '../cli/http.js';

export function auditDefinitions({ services }: { services: Pick<OmFeatureServices, 'audit'> }) {
    if (!services.audit) return [];
    return [
        serviceDefinition({ name: 'om_audit_list', sideEffects: 'none', capability: 'Audit list', policy: 'read', schema: pageQuerySchema.extend({ operationId: idSchema.optional() }),
            invoke: ({ context, value: query, signal }) => services.audit!.list({ context, query }, { signal }) }),
    ];
}

export function alertDefinitions({ services }: { services: Pick<OmFeatureServices, 'alerts'> }) {
    if (!services.alerts) return [];
    return [
        serviceDefinition({ name: 'om_alerts_list', sideEffects: 'none', capability: 'Alert feed', policy: 'read', schema: alertQuerySchema,
            invoke: ({ context, value: query }) => services.alerts!.list({ context, query }) }),
        serviceDefinition({ name: 'om_alerts_acknowledge', sideEffects: 'local', capability: 'Acknowledge alert', policy: 'write', ownerOnly: true, ownerRoute: 'acknowledgeAlert',
            schema: z.strictObject({ noticeId: idSchema }), outputSchema: routes.acknowledgeAlert.schema,
            invoke: async ({ context, value }) => {
                const result = await services.alerts!.acknowledge({ context, ...value });
                return result.ok ? { ok: true, value: { status: 'acknowledged' } } : result;
            } }),
    ];
}

export function jobDefinitions({ services }: { services: Pick<OmFeatureServices, 'jobs'> }) {
    const jobId = z.strictObject({ jobId: idSchema });
    if (!services.jobs) return [];
    return [
        serviceDefinition({ name: "om_jobs_get", sideEffects: 'none', capability: "Job get", policy: "read", schema: jobId,
            invoke: ({ context, value, signal }) => services.jobs!.get({ context, ...value }, { signal }) }),
        serviceDefinition({ name: "om_jobs_list", sideEffects: 'none', capability: "Job list", policy: "read", schema: pageQuerySchema,
            invoke: ({ context, value: query, signal }) => services.jobs!.list({ context, query }, { signal }) }),
        serviceDefinition({ name: "om_jobs_cancel", sideEffects: 'local', capability: "Job cancel", policy: "write", schema: jobId,
            invoke: ({ context, value, signal }) => services.jobs!.cancel({ context, ...value }, { signal }) }),
    ];
}
