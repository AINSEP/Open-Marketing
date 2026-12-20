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
        { ...serviceDefinition({ name: 'om_contacts_resolve', capability: 'Find a contact by an identifier such as email or phone', policy: 'read', schema: z.strictObject({ identifier: identifierInput }),
            invoke: async ({ context, value, signal }) => contactOutput({ outcome: await service.resolve({ context, ...value }, { signal }) }) }),
            search: { keywords: ['find person', 'lookup email', 'phone number'],
                queries: ['Do we already have a contact for this email?', 'Who has this phone number?'] } },
        { ...serviceDefinition({ name: 'om_contacts_upsert', capability: 'Save a contact or update their existing details', policy: 'write', schema: z.strictObject({ identifiers: identifierInput.array().min(1).max(20), timezone: z.string().min(1).max(100).optional() }),
            invoke: async ({ context, value, signal }) => contactOutput({ outcome: await service.upsert({ context, ...value }, { signal }) }) }),
            search: { keywords: ['add person', 'update contact', 'timezone'],
                queries: ['Can you save this person\'s phone and email?', 'Change the time zone on this contact.'] } },
        { ...serviceDefinition({ name: 'om_contacts_merge', capability: 'Combine duplicate contact records. Preserves contact identifiers and merge history', policy: 'write', schema: z.strictObject({ sourceSubjectId: idSchema, targetSubjectId: idSchema }),
            invoke: async ({ context, value, signal }) => contactOutput({ outcome: await service.merge({ context, ...value }, { signal }) }) }),
            search: { keywords: ['merge people', 'duplicates', 'same person'],
                queries: ['Can you merge these two contacts?', 'Those profiles are the same person. Can you combine them?'] } },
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
        { ...serviceDefinition({ name: 'om_forms_publish', capability: 'Publish a form people can fill out', policy: 'write', effects: ['publish'], schema: z.strictObject({ publication: publicationSchema.omit({ scope: true }) }),
            invoke: ({ context, value, signal }) => service.publish({ context, publication: { ...value.publication, scope: context.scope } }, { signal }) }),
            search: { keywords: ['go live', 'public lead form', 'publish'],
                queries: ['Can you put my signup form live?', 'Publish the new enquiry form.'] } },
        { ...serviceDefinition({ name: 'om_forms_preview', capability: 'Show a preview of a published form', policy: 'read', schema: z.strictObject({ slug: idSchema }),
            invoke: ({ context, value, signal }) => service.renderHostedForm({ context, ...value }, { signal }) }),
            search: { keywords: ['check signup form', 'preview', 'what it looks like'],
                queries: ['What does the published signup form look like?', 'Can I preview that form?'] } },
        { ...serviceDefinition({ name: 'om_forms_submissions', capability: 'Show responses people sent through a form', policy: 'read', schema: z.strictObject({ publicationId: idSchema, page: pageQuerySchema }),
            invoke: ({ context, value, signal }) => service.listSubmissions({ context, ...value }, { signal }) }),
            search: { keywords: ['form entries', 'answers', 'submissions'],
                queries: ['Who filled in my form?', 'Show me the responses to the signup form.'] } },
    ];
}

/** Privacy request blocks further processing; advance remains its server worker's responsibility. */
export function privacyDefinitions(required: { privacy?: PrivacyService }) {
    const service = required.privacy;
    if (!service) return [];
    return [
        { ...serviceDefinition({ name: 'om_privacy_request_erasure', capability: 'Request deletion of a contact’s personal data', policy: 'destructive', schema: z.strictObject({ subjectId: idSchema }),
            invoke: ({ context, value, signal }) => service.requestErasure({ context, ...value }, { signal }) }),
            search: { keywords: ['forget me', 'erase data', 'privacy deletion'],
                queries: ['Can you request removal of this person\'s data?', 'A contact asked to be forgotten. Can you start that?'] } },
        { ...serviceDefinition({ name: 'om_privacy_status', capability: 'Check the progress of a privacy deletion request', policy: 'read', schema: z.strictObject({ requestId: idSchema }),
            invoke: ({ context, value, signal }) => service.status({ context, ...value }, { signal }) }),
            search: { keywords: ['erasure progress', 'deletion status', 'privacy'],
                queries: ['Has that data deletion gone through?', 'Where is my erasure request up to?'] } },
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
        { ...serviceDefinition({ name: 'om_leads_list', capability: 'Show saved leads in your inbox. Filter by tag, manual Source, stage or lead ID. Tags are separate from Source. For attribution use om_leads_verified_list', policy: 'read', schema: leadListInputSchema.omit({ context: true }),
            invoke: ({ context, value, signal }) => leads.list({ context, ...value }, { signal }) }),
            search: { keywords: ['show saved leads lead inbox enquiries', 'prospects', 'tagged leads', 'spring fair'],
                queries: ['Where are my saved enquiries?', 'Show me everyone tagged spring fair.'] } },
        { ...serviceDefinition({ name: 'om_leads_get', capability: 'Show the details for one lead', policy: 'read', schema: leadGetInputSchema.omit({ context: true }),
            invoke: ({ context, value, signal }) => leads.get({ context, ...value }, { signal }) }),
            search: { keywords: ['prospect details', 'enquiry', 'lead record'],
                queries: ['Can you look up this lead?', 'Show me the details of that enquiry.'] } },
        { ...serviceDefinition({ name: 'om_leads_history', capability: 'Show how a lead’s stage changed over time', policy: 'read', schema: leadHistoryInputSchema.omit({ context: true }),
            invoke: ({ context, value, signal }) => leads.history({ context, ...value }, { signal }) }),
            search: { keywords: ['lead timeline', 'stage history', 'qualified when'],
                queries: ['When did that lead become qualified?', 'Can I see the history for this prospect?'] } },
        { ...serviceDefinition({ name: 'om_leads_set_stage', capability: 'Move a lead to a different stage. Only the owner can qualify without verified evidence. For qualification based on a campaign or ad, use om_leads_qualify_verified', policy: 'write', ownerOnly: true, ownerRoute: 'setLeadStage',
            schema: manualStage, invoke: ({ context, value, signal }) => {
                const gate = manualQualification({ context, to: value.to });
                return gate.ok ? leads.setStage({ context, ...value }, { signal }) : Promise.resolve(gate);
            } }),
            search: { keywords: ['change sales stage', 'mark lead', 'move prospect'],
                queries: ['Can you move this lead to contacted?', 'Mark this prospect as lost.'] },
            async preflight({ context, input }: { context: CallContext; input: unknown }) {
                return manualQualification({ context, to: manualStage.parse(input).to });
            } },
        ...leadTagDefinitions({ leads }),
        ...leadEvidenceDefinitions({ leads }),
    ];
}
