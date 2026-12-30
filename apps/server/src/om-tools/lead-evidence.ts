import { z } from 'zod';
import { timeWindowSchema, type CallContext, type CallOptions } from '@open-marketing/contracts';
import { inboxPageSchema, matchesCampaign, stageSchema, type Lead, type LeadsService } from '@open-marketing/leads';
import { leadEvidenceSelection } from '@open-marketing/measure';
import { localFailure } from '../composition/local-auth.js';
import { leadInboxHref } from './lead-links.js';
import { serviceDefinition } from './service-definition.js';

const matchInput = z.strictObject({ evidence: leadEvidenceSelection.describe('Evidence used to select leads by their frozen campaign attribution.'), createdAt: timeWindowSchema.optional().describe('Optional creation-time filter for the cohort.') });
const list = matchInput.extend({ page: inboxPageSchema.describe('Page size and continuation for verified leads.') });
const qualify = matchInput.extend(stageSchema.pick({ leadId: true, expectedRevision: true }).shape);

function noAdEvidence() {
    return localFailure<never>({ code: 'unavailable', message: 'Open Marketing can verify the campaign for these leads, not the individual ad. No lead was changed.' });
}
/** Summary projection only, even when the source is a form that carries protected answers. */
function leadMatch({ lead }: { lead: Lead }) {
    const labels = { form: 'Form submission', call: 'Phone enquiry', booking: 'Booking enquiry', manual: 'Manual lead' };
    return { leadId: lead.leadId, label: lead.manual?.name ?? labels[lead.source.kind],
        stage: lead.stage, revision: lead.revision, href: leadInboxHref({ leadId: lead.leadId }),
        evidence: { grain: 'campaign', campaign: lead.attribution.campaign } };
}
async function verifiedList(input: { leads: LeadsService; context: CallContext; value: z.infer<typeof list> }, options?: CallOptions) {
    const { context, leads, value: { evidence, page, createdAt } } = input;
    if (evidence.grain === 'ad') return noAdEvidence();
    const campaign = evidence.campaign;
    const result = await leads.list({ context, query: { campaign, page, createdAt } }, options);
    return result.ok ? { ok: true as const, value: { items: result.value.items.map(lead => leadMatch({ lead })),
        cursor: result.value.cursor, href: leadInboxHref({ campaign, createdAt }), grain: 'campaign' } } : result;
}
async function qualifyVerified(input: { leads: LeadsService; context: CallContext; value: z.infer<typeof qualify>; changeId: string }, options?: CallOptions) {
    const { context, leads, value } = input;
    if (value.evidence.grain === 'ad') return noAdEvidence();
    const result = await leads.get({ context, leadId: value.leadId }, options);
    if (!result.ok) return result;
    const lead = result.value;
    if (!lead || !qualifies({ lead, value })) return localFailure<never>({ code: 'forbidden', message: 'No matching verified new lead. Nothing was changed.' });
    const changed = await leads.setStage({ context, leadId: value.leadId, expectedRevision: value.expectedRevision, changeId: input.changeId, to: 'qualified' }, options);
    if (!changed.ok) return changed;
    const { conversionSharing } = changed.value;
    return { ok: true as const, value: { ...leadMatch({ lead: changed.value }), ...(conversionSharing ? { conversionSharing } : {}) } };
}
function qualifies({ lead, value }: { lead: Lead; value: z.infer<typeof qualify> }) {
    const range = value.createdAt;
    return lead.stage === 'new' && matchesCampaign({ lead, campaign: value.evidence.campaign })
        && (!range || (lead.createdAt >= range.start && lead.createdAt < range.end));
}
export function leadEvidenceDefinitions({ leads }: { leads: LeadsService }) {
    return [
        { ...serviceDefinition({ name: 'om_leads_verified_list', capability: `Find leads with verified attribution to a campaign.
Use when: You need to identify prospects linked to a specific campaign or creation-time cohort.
Don't use when: You only need general inbox filters — use om_leads_list instead.
Arguments: Provide the plugin, account and vendor campaign IDs. Campaign evidence cannot establish the individual ad.
Returns: An items page with leadId, revision, stage and evidence, plus a filtered inbox href.
Side effects: None; read-only.
Fails when: The requested evidence requires individual ad attribution (unavailable)`,
            schema: list, policy: 'read', invoke: ({ context, value, signal }) => verifiedList({ leads, context, value }, { signal }) }),
            search: { keywords: ['enquiries from campaign', 'which ad', 'verified source'],
                queries: ['Who came in through the spring campaign?', 'Show me the leads we can tie to that ad campaign.'] } },
        { ...serviceDefinition({ name: 'om_leads_qualify_verified', capability: `Qualify one new lead whose stored attribution matches a campaign.
Use when: You have the matching campaign evidence and want to qualify the verified prospect.
Don't use when: You only need to find leads with matching evidence — use om_leads_verified_list instead.
Arguments: Use leadId, revision and campaign evidence from the verified list. Individual ad attribution is unsupported.
Returns: The changed lead summary with stage, revision, evidence and inbox href. conversionSharing says queued or not_shared. Queued means recorded for delivery.
Side effects: Changes one verified new lead to qualified. It does not assign new attribution or modify other leads.
Fails when: The lead is missing, outside the cohort, already qualified or unmatched (forbidden), or only ad-level evidence was supplied (unavailable)`,
            schema: qualify, policy: 'write', sideEffects: 'local-record', invoke: ({ context, value, operationId, signal }) => operationId
                ? qualifyVerified({ leads, context, value, changeId: operationId }, { signal })
                : Promise.resolve(localFailure({ code: 'invalid_input', message: 'A lead operation ID is required.' })) }),
            search: { keywords: ['qualify campaign lead', 'verified attribution', 'qualified prospect'],
                queries: ['Can you qualify the lead from that campaign?', 'Mark that prospect as qualified if we can verify where they came from.'] } },
    ];
}
