import { idSchema, type CallContext, type Outcome, pageQuerySchema } from '@open-marketing/contracts';
import { z } from 'zod';
import type { ContactService, Subject } from '@open-marketing/contacts';
import { leadTagDefinitions } from './lead-tags.js';
import { leadEvidenceDefinitions } from './lead-evidence.js';
import { localFailure } from '../composition/local-auth.js';
import { serviceDefinition } from './service-definition.js';
import { publicationSchema, type FormsService } from '@open-marketing/forms';
import type { PrivacyService } from '@open-marketing/privacy';
import { stageSchema as leadStageInputSchema, getSchema as leadGetInputSchema, listSchema as leadListInputSchema, historySchema as leadHistoryInputSchema, type LeadsService } from '@open-marketing/leads';

const identifierInput = z.strictObject({ kind: z.enum(['email', 'phone', 'external_customer_id', 'fbclid', 'fbc', 'fbp', 'gclid', 'gbraid', 'wbraid']), raw: z.string().min(1).max(2048) });

/** Bind contacts without reimplementing canonicalization, merge lineage or erasure suppression. */
export function contactDefinitions(required: { contacts?: ContactService }) {
    const service = required.contacts;
    if (!service) return [];
    return [
        serviceDefinition({ name: 'om_contacts_resolve', capability: 'Contact resolve', policy: 'read', schema: z.strictObject({ identifier: identifierInput }),
            invoke: async ({ context, value, signal }) => contactOutput({ outcome: await service.resolve({ context, ...value }, { signal }) }) }),
        serviceDefinition({ name: 'om_contacts_upsert', capability: 'Contact upsert', policy: 'write', schema: z.strictObject({ identifiers: identifierInput.array().min(1).max(20), timezone: z.string().min(1).max(100).optional() }),
            invoke: async ({ context, value, signal }) => contactOutput({ outcome: await service.upsert({ context, ...value }, { signal }) }) }),
        serviceDefinition({ name: 'om_contacts_merge', capability: 'Merge contact identities, retaining identifiers and lineage', policy: 'write', schema: z.strictObject({ sourceSubjectId: idSchema, targetSubjectId: idSchema }),
            invoke: async ({ context, value, signal }) => contactOutput({ outcome: await service.merge({ context, ...value }, { signal }) }) }),
    ];
}
/** Contacts' optional timezone is deliberately omitted on the wire when absent. Other invalid
 * values still fail the dispatcher's bounded JSON guard; no generic undefined stripping occurs.
 */
function contactOutput(required: { outcome: Outcome<Subject> }): Outcome<Subject> {
    if (!required.outcome.ok) return required.outcome;
    const { timezone, ...subject } = required.outcome.value;
    return { ok: true, value: timezone === undefined ? subject : { ...subject, timezone } };
}

/** Forms owns authored publication validation, including field and consent invariants. */
export function formDefinitions(required: { forms?: FormsService }) {
    const service = required.forms;
    if (!service) return [];
    return [
        serviceDefinition({ name: 'om_forms_publish', capability: 'Form publish', policy: 'write', effects: ['publish'], schema: z.strictObject({ publication: publicationSchema.omit({ scope: true }) }),
            invoke: ({ context, value, signal }) => service.publish({ context, publication: { ...value.publication, scope: context.scope } }, { signal }) }),
        serviceDefinition({ name: 'om_forms_preview', capability: 'Form preview', policy: 'read', schema: z.strictObject({ slug: idSchema }),
            invoke: ({ context, value, signal }) => service.renderHostedForm({ context, ...value }, { signal }) }),
        serviceDefinition({ name: 'om_forms_submissions', capability: 'Form submissions', policy: 'read', schema: z.strictObject({ publicationId: idSchema, page: pageQuerySchema }),
            invoke: ({ context, value, signal }) => service.listSubmissions({ context, ...value }, { signal }) }),
    ];
}

/** Privacy request blocks further processing; advance remains its server worker's responsibility. */
export function privacyDefinitions(required: { privacy?: PrivacyService }) {
    const service = required.privacy;
    if (!service) return [];
    return [
        serviceDefinition({ name: 'om_privacy_request_erasure', capability: 'Privacy erasure request', policy: 'destructive', schema: z.strictObject({ subjectId: idSchema }),
            invoke: ({ context, value, signal }) => service.requestErasure({ context, ...value }, { signal }) }),
        serviceDefinition({ name: 'om_privacy_status', capability: 'Privacy erasure status', policy: 'read', schema: z.strictObject({ requestId: idSchema }),
            invoke: ({ context, value, signal }) => service.status({ context, ...value }, { signal }) }),
    ];
}

const manualStage = leadStageInputSchema.omit({ context: true });
function manualQualification(input: { context: CallContext; to: z.infer<typeof manualStage>['to'] }): Outcome<void> {
    return input.to === 'qualified' && input.context.principal.kind !== 'owner'
        ? localFailure({ code: 'forbidden', message: 'Use verified evidence to qualify a lead, or ask the owner to change its stage manually in Leads.' })
        : { ok: true, value: undefined };
}

/** Manual lifecycle changes and evidence-scoped changes are distinct local tools. */
export function leadDefinitions(required: { leads?: LeadsService }) {
    const leads = required.leads;
    if (!leads) return [];
    return [
        serviceDefinition({ name: 'om_leads_list', capability: 'Read the Lead inbox with exact filters for tag, manual Source, stage, or lead ID. Tags are separate from Source. For attribution questions use om_leads_verified_list', policy: 'read', schema: leadListInputSchema.omit({ context: true }),
            invoke: ({ context, value, signal }) => leads.list({ context, ...value }, { signal }) }),
        serviceDefinition({ name: 'om_leads_get', capability: 'Lead detail', policy: 'read', schema: leadGetInputSchema.omit({ context: true }),
            invoke: ({ context, value, signal }) => leads.get({ context, ...value }, { signal }) }),
        serviceDefinition({ name: 'om_leads_history', capability: 'Lead stage history', policy: 'read', schema: leadHistoryInputSchema.omit({ context: true }),
            invoke: ({ context, value, signal }) => leads.history({ context, ...value }, { signal }) }),
        { ...serviceDefinition({ name: 'om_leads_set_stage', capability: 'Manual lead stage change. Only the owner can qualify without verified evidence. To qualify from campaign or ad evidence use om_leads_qualify_verified', policy: 'write', ownerOnly: true, ownerRoute: 'setLeadStage',
            schema: manualStage, invoke: ({ context, value, signal }) => {
                const gate = manualQualification({ context, to: value.to });
                return gate.ok ? leads.setStage({ context, ...value }, { signal }) : Promise.resolve(gate);
            } }),
            async preflight({ context, input }: { context: CallContext; input: unknown }) {
                return manualQualification({ context, to: manualStage.parse(input).to });
            } },
        ...leadTagDefinitions({ leads }),
        ...leadEvidenceDefinitions({ leads }),
    ];
}
