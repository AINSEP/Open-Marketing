import { idSchema, type Outcome, pageQuerySchema } from '@open-marketing/contracts';
import { z } from 'zod';
import type { ContactService, Subject } from '@open-marketing/contacts';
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
        serviceDefinition({ name: 'om_contacts_resolve', sideEffects: 'none', capability: 'Contact resolve', policy: 'read', schema: z.strictObject({ identifier: identifierInput }),
            invoke: async ({ context, value, signal }) => contactOutput({ outcome: await service.resolve({ context, ...value }, { signal }) }) }),
        serviceDefinition({ name: 'om_contacts_upsert', sideEffects: 'local', capability: 'Contact upsert', policy: 'write', schema: z.strictObject({ identifiers: identifierInput.array().min(1).max(20), timezone: z.string().min(1).max(100).optional() }),
            invoke: async ({ context, value, signal }) => contactOutput({ outcome: await service.upsert({ context, ...value }, { signal }) }) }),
        serviceDefinition({ name: 'om_contacts_merge', sideEffects: 'local', capability: 'Contact merge', policy: 'destructive', schema: z.strictObject({ sourceSubjectId: idSchema, targetSubjectId: idSchema }),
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
        serviceDefinition({ name: 'om_forms_publish', sideEffects: 'local', capability: 'Form publish', policy: 'write', schema: z.strictObject({ publication: publicationSchema.omit({ scope: true }) }),
            invoke: ({ context, value, signal }) => service.publish({ context, publication: { ...value.publication, scope: context.scope } }, { signal }) }),
        serviceDefinition({ name: 'om_forms_preview', sideEffects: 'none', capability: 'Form preview', policy: 'read', schema: z.strictObject({ slug: idSchema }),
            invoke: ({ context, value, signal }) => service.renderHostedForm({ context, ...value }, { signal }) }),
        serviceDefinition({ name: 'om_forms_submissions', sideEffects: 'none', capability: 'Form submissions', policy: 'read', schema: z.strictObject({ publicationId: idSchema, page: pageQuerySchema }),
            invoke: ({ context, value, signal }) => service.listSubmissions({ context, ...value }, { signal }) }),
    ];
}

/** Privacy request blocks further processing; advance remains its server worker's responsibility. */
export function privacyDefinitions(required: { privacy?: PrivacyService }) {
    const service = required.privacy;
    if (!service) return [];
    return [
        serviceDefinition({ name: 'om_privacy_request_erasure', sideEffects: 'local', capability: 'Privacy erasure request', policy: 'destructive', schema: z.strictObject({ subjectId: idSchema }),
            invoke: ({ context, value, signal }) => service.requestErasure({ context, ...value }, { signal }) }),
        serviceDefinition({ name: 'om_privacy_status', sideEffects: 'none', capability: 'Privacy erasure status', policy: 'read', schema: z.strictObject({ requestId: idSchema }),
            invoke: ({ context, value, signal }) => service.status({ context, ...value }, { signal }) }),
    ];
}

/** Existing lifecycle schemas own inputs; stage mutations require a fresh exact owner card.
 * O(1) declarations and one bounded service operation per call. No lead store is created here. */
export function leadDefinitions(required: { leads?: LeadsService }) {
    const leads = required.leads;
    if (!leads) return [];
    return [
        serviceDefinition({ name: 'om_leads_list', sideEffects: 'none', capability: 'Lead inbox', policy: 'read', schema: leadListInputSchema.omit({ context: true }),
            invoke: ({ context, value, signal }) => leads.list({ context, ...value }, { signal }) }),
        serviceDefinition({ name: 'om_leads_get', sideEffects: 'none', capability: 'Lead detail', policy: 'read', schema: leadGetInputSchema.omit({ context: true }),
            invoke: ({ context, value, signal }) => leads.get({ context, ...value }, { signal }) }),
        serviceDefinition({ name: 'om_leads_history', sideEffects: 'none', capability: 'Lead stage history', policy: 'read', schema: leadHistoryInputSchema.omit({ context: true }),
            invoke: ({ context, value, signal }) => leads.history({ context, ...value }, { signal }) }),
        serviceDefinition({ name: 'om_leads_set_stage', sideEffects: 'local', capability: 'Lead stage change', policy: 'write', ownerOnly: true, ownerRoute: 'setLeadStage',
            schema: leadStageInputSchema.omit({ context: true }),
            invoke: ({ context, value, signal }) => leads.setStage({ context, ...value }, { signal }) }),
    ];
}
