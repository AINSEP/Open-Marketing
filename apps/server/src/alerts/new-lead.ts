import { createHash } from 'node:crypto';
import { z } from 'zod';
import { idSchema, type CallContext, type Outcome } from '@open-marketing/contracts';
import type { JobRequest } from '@open-marketing/jobs';
import type { Lead } from '@open-marketing/leads';
import { newLeadCandidate } from './rules.js';
import type { appendAlerts } from './store.js';

export const leadAlertPayloadSchema = z.strictObject({ leadId: idSchema });
type LeadAlert = { context: CallContext; leadId: string };

/** Only the stable lead ID enters the existing worker outbox. */
export function leadAlertJob({ context, leadId }: LeadAlert): JobRequest {
    const operationId = createHash('sha256').update(JSON.stringify(['alerts.new_lead', context.scope.ownerId, context.scope.workspaceId, leadId])).digest('hex');
    return { handler: 'alerts.new_lead', operationId, idempotencyKey: 'alerts.new_lead:' + operationId,
        argumentsDigest: operationId, payload: { leadId } };
}

/** Publish via the notice store only. The worker has no recipient or sending port. */
export async function publishLeadAlert(required: LeadAlert & {
    get(input: LeadAlert): Promise<Outcome<Pick<Lead, 'scope' | 'leadId' | 'source' | 'erased'> | null>>;
    append(input: Pick<Parameters<typeof appendAlerts>[0], 'context' | 'candidates'>): ReturnType<typeof appendAlerts>;
}): Promise<Outcome<void>> {
    const { context, leadId, get, append } = required;
    const lead = await get({ context, leadId });
    if (!lead.ok) return lead;
    if (!lead.value || lead.value.erased) return { ok: true, value: undefined };
    const candidate = newLeadCandidate({ ...required, lead: lead.value });
    if (!candidate.ok) return candidate;
    const saved = await append({ context, candidates: [candidate.value] });
    return saved.ok ? { ok: true, value: undefined } : saved;
}
