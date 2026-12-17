import { generationAllowanceSettingsSchema, idSchema, pageQuerySchema, type CallContext } from '@open-marketing/contracts';
import { resourceId } from '../om-tool-schema.js';
import { z } from 'zod';
import { paidSendingAllowanceSchema } from '@open-marketing/safety';
import { readCard } from '../cli/approval.js';
import { readApprovals, type OwnerServices } from '../inbound/owner.js';
import { routes } from '../cli/http.js';
import { localFailure } from '../composition/local-auth.js';
import type { OmFeatureServices } from './feature-services.js';
import { serviceDefinition } from './service-definition.js';

export function safetyReadDefinitions({ services }: { services: OwnerServices }) {
    const empty = z.strictObject({});
    const id = z.strictObject({ id: resourceId });
    return [
        serviceDefinition({ name: 'om_approvals_list', capability: 'Scoped pending approvals', schema: pageQuerySchema, policy: 'read', ownerRoute: 'approvals', outputSchema: routes.approvals.schema,
            invoke: ({ context, value: query, signal }) => readApprovals({ context, services, query }, { signal }) }),
        serviceDefinition({ name: 'om_approvals_get', capability: 'Scoped exact approval', schema: id, policy: 'read', ownerRoute: 'approval', outputSchema: routes.approval.schema,
            invoke: async ({ context, value, signal }) => {
                const found = await services.confirmations.get({ context, cardId: value.id }, { signal });
                if (!found.ok) return found;
                return found.value ? readCard({ input: found.value }) : localFailure({ code: 'forbidden', message: 'Card unavailable in scope' });
            } }),
        serviceDefinition({ name: 'om_allowance_view', capability: 'Generation allowance view', schema: empty, policy: 'read', ownerRoute: 'allowance', outputSchema: routes.allowance.schema,
            invoke: ({ context, signal }) => services.safety.getGenerationAllowanceView({ context }, { signal }) }),
    ];
}

/** Repository-owned safety operations are available in the existing boot. Halt records local
 * authority first and reports remote pending; it never fabricates an unbound backend stop.
 */
export function safetyDefinitions({ services, context }: { services: OwnerServices; context: CallContext }) {
    const empty = z.strictObject({});
    const account = z.strictObject({ accountId: idSchema });
    // A chat request needs an exact one-time owner answer. Direct owner controls retain
    // their existing behavior, and the safety service still checks the caller's identity.
    const exactApproval = context.principal.kind === 'agent' ? true as const : undefined;
    return [
        serviceDefinition({ name: 'om_safety_status', capability: 'Ad account safety status: whether all ads on this account are halted by the emergency stop, or allowed to run', schema: account, policy: 'read',
            searchKeywords: ['halt', 'halted', 'stopped', 'paused', 'emergency stop', 'kill switch', 'ad account'],
            invoke: ({ context, value, signal }) => services.safety.snapshot({ context, ...value }, { signal }) }),
        serviceDefinition({ name: 'om_allowance_get', capability: 'Generation allowance settings', schema: empty, policy: 'read',
            invoke: ({ context, signal }) => services.safety.getGenerationAllowance({ context }, { signal }) }),
        { ...serviceDefinition({ name: 'om_allowance_set', capability: 'Owner-only generation allowance setting. In Studio chat, open Settings → Allowance and stage a revision-checked owner proposal with page.fill instead of applying a change', schema: generationAllowanceSettingsSchema, policy: 'write', ownerOnly: true,
            invoke: ({ context, value: settings, signal }) => services.safety.setGenerationAllowance({ context, settings }, { signal }) }), exactApproval },
        { ...serviceDefinition({ name: 'om_halt_account', sideEffects: 'local', capability: 'Emergency stop: halt (pause) all ads on one ad account. Records a durable local halt first; the ad platform may still be pending, so do not report remote ads as stopped until it confirms', schema: account, policy: 'write', ownerOnly: true, ownerRoute: 'halt',
            searchKeywords: ['halt', 'stop all ads', 'pause all ads', 'emergency stop', 'kill switch', 'stop spending', 'ad account'],
            invoke: ({ context, value, signal }) => services.safety.halt({ context, adAccountId: value.accountId }, { signal }) }), exactApproval },
    ];
}

export function paidSendingDefinitions({ services }: { services: Pick<OmFeatureServices, 'paidSending'> }) {
    if (!services.paidSending) return [];
    return [
        serviceDefinition({ name: "om_paid_sending_allowance_get", capability: "Paid-sending allowance get", policy: "read", schema: z.strictObject({}),
            invoke: ({ context, signal }) => services.paidSending!.get({ context }, { signal }) }),
        serviceDefinition({ name: "om_paid_sending_allowance_set", capability: "Paid-sending allowance set", policy: "write", delegatedOwnerApproval: true, schema: paidSendingAllowanceSchema,
            invoke: ({ context, value: settings, signal }) => services.paidSending!.set({ context, settings }, { signal }) }),
    ];
}
