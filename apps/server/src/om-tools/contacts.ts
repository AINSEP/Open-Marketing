import { idSchema, phoneValidationReason, type CallContext, type Locale, type Outcome, pageQuerySchema } from '@open-marketing/contracts';
import { z } from 'zod';
import type { ContactService, IdentifierInput, Subject } from '@open-marketing/contacts';
import { workspacePhone } from '../owner-language.js';
import { localFailure } from '../composition/local-auth.js';
import { unsentRefusal } from './unsent-refusal.js';
import { leadTagDefinitions } from './lead-tags.js';
import { leadEvidenceDefinitions } from './lead-evidence.js';
import { leadEditDefinitions, type LeadAddresses } from './lead-edit.js';
import { serviceDefinition } from './service-definition.js';
import type { OmToolDefinition } from '../om-tool-types.js';
import { publicationSchema, type FormsService } from '@open-marketing/forms';
import type { PrivacyService } from '@open-marketing/privacy';
import type { TextErasure } from '../composition/text-erasure.js';
import { cleanedLater, describeErasure, notSearched } from './erasure-status.js';
import { stageSchema as leadStageInputSchema, getSchema as leadGetInputSchema, listSchema as leadListInputSchema, historySchema as leadHistoryInputSchema, type LeadsService } from '@open-marketing/leads';

const identifierInput = z.strictObject({ kind: z.enum(['email', 'phone', 'external_customer_id', 'fbclid', 'fbc', 'fbp', 'gclid', 'gbraid', 'wbraid']).describe('The kind of identifier supplied in raw.'), raw: z.string().min(1).max(2048).describe('The original email, phone number, external ID or click identifier.') });

/** Bind contacts without reimplementing canonicalization, merge lineage or erasure suppression. */
export function contactDefinitions(required: { contacts?: ContactService; language?: Parameters<typeof workspacePhone>[0]['language'] }) {
    const service = required.contacts;
    if (!service) return [];
    return [
        { ...serviceDefinition({ name: 'om_contacts_resolve', capability: `Find a saved contact by email, phone number or external customer ID.
Use when: You have a known identifier and need to check whether it belongs to an existing contact.
Don't use when: You want to save the identifier on a contact — use om_contacts_upsert instead.
Arguments: Supply the real identifier and its kind. Click identifiers cannot resolve a contact on their own.
Returns: The resolved contact record, or {found:false} when there is no match. Use subjectId in follow-up calls.
Side effects: None; read-only.
Fails when: The identifier is invalid or click-only (invalid_input), or the contact store is unavailable (unavailable)`, policy: 'read', schema: z.strictObject({ identifier: identifierInput.describe('Stable email, phone number or external customer ID to look up.') }),
            async invoke({ context, value, signal }) {
                const identifier = await toolIdentifier({ ...value, path: 'identifier.raw', context, language: required.language });
                if (!identifier.ok) return identifier;
                const outcome = await service.resolve({ context, identifier: identifier.value }, { signal });
                return !outcome.ok && outcome.error.reason === 'not_found'
                    ? { ok: true, value: { found: false } } : contactOutput({ outcome });
            } }),
            search: { keywords: ['find person', 'lookup email', 'phone number'],
                queries: ['Do we already have a contact for this email?', 'Who has this phone number?'] } },
        { ...serviceDefinition({ name: 'om_contacts_upsert', capability: `Save a new contact or add identifiers to an existing contact.
Use when: You have an email, phone number or external customer ID and want to save it for a person.
Don't use when: You have two existing records to combine — use om_contacts_merge instead. Names and tags are kept on the lead — use om_leads_add for a name (om_leads_rename to correct one) and om_leads_tag_add for a tag.
Arguments: Include at least one stable identifier such as email. Omit timezone to retain the saved value.
Returns: A contact record with subjectId for later lookup, merge or privacy requests.
Side effects: Creates or updates a contact and saves its identifiers. No name or tag is saved. Separate contacts are never merged by this call.
Fails when: Stable identity is missing (invalid_input) or the supplied identifiers resolve to different contacts (conflict)`, policy: 'write', schema: z.strictObject({ identifiers: identifierInput.array().min(1).max(20).describe('Identifiers for one person, including at least one stable identifier.'), timezone: z.string().min(1).max(100).optional().describe('Saved time zone for the contact. Omit to retain the current value.') }),
            async invoke({ context, value, signal }) {
                const normalized = await contactToolIdentifiers({ context, identifiers: value.identifiers, language: required.language });
                if (!normalized.ok) return unsentRefusal({ result: normalized });
                const { identifiers, warnings } = normalized.value;
                const result = contactOutput({ outcome: await service.upsert({ context, timezone: value.timezone, identifiers }, { signal }) });
                return result.ok && warnings.length ? { ok: true, value: { ...result.value, warnings } } : result;
            } }),
            search: { keywords: ['add person', 'update contact', 'timezone'],
                queries: ['Can you save this person\'s phone and email?', 'Change the time zone on this contact.'] } },
        { ...serviceDefinition({ name: 'om_contacts_merge', capability: `Combine two duplicate contact records into one.
Use when: You have verified that two saved contacts represent the same person and picked the record to keep.
Don't use when: You are still finding the contact IDs — use om_contacts_resolve instead.
Arguments: Get both subject IDs with om_contacts_resolve. Pass the record to keep as targetSubjectId.
Returns: The contact that survives the merge. Use its subjectId on later calls.
Side effects: Consolidates identifiers and records merge history. The kept record remains available.
Fails when: An input ID is malformed (invalid_input) or a required contact cannot be found (unavailable)`, policy: 'write', schema: z.strictObject({ sourceSubjectId: idSchema.describe('Subject ID of the duplicate record.'), targetSubjectId: idSchema.describe('Subject ID of the record to keep.') }),
            invoke: async ({ context, value, signal }) => contactOutput({ outcome: await service.merge({ context, ...value }, { signal }) }) }),
            search: { keywords: ['merge people', 'duplicates', 'same person'],
                queries: ['Can you merge these two contacts?', 'Those profiles are the same person. Can you combine them?'] } },
        ...addressDefinitions({ service, language: required.language }),
    ];
}
type ToolPhone = { context: CallContext; language?: Parameters<typeof workspacePhone>[0]['language'] };
const removalReview: Record<Locale, readonly [title: string, address: string]> = {
    en: ['Remove this contact address?', 'Address'],
    es: ['¿Eliminar este dato de contacto?', 'Dato de contacto'],
    id: ['Hapus alamat kontak ini?', 'Alamat kontak'],
    de: ['Diese Kontaktdaten entfernen?', 'Kontaktdaten'],
    'zh-CN': ['移除此联系方式？', '联系方式'],
    'zh-TW': ['移除此聯絡方式？', '聯絡方式'],
    'pt-BR': ['Remover este dado de contato?', 'Dado de contato'],
    ru: ['Удалить эти контактные данные?', 'Контактные данные'],
    fa: ['این اطلاعات تماس حذف شود؟', 'اطلاعات تماس'],
    ar: ['إزالة بيانات الاتصال هذه؟', 'بيانات الاتصال'],
    ja: ['この連絡先情報を削除しますか？', '連絡先情報'],
    ko: ['이 연락처 정보를 삭제할까요?', '연락처 정보'],
    pl: ['Usunąć te dane kontaktowe?', 'Dane kontaktowe'],
    hu: ['Eltávolítod ezt az elérhetőséget?', 'Elérhetőség'],
    fr: ['Supprimer cette coordonnée ?', 'Coordonnée'],
    uk: ['Видалити ці контактні дані?', 'Контактні дані'],
    tr: ['Bu iletişim bilgisi kaldırılsın mı?', 'İletişim bilgisi'],
    th: ['ลบข้อมูลติดต่อรายการนี้หรือไม่', 'ข้อมูลติดต่อ'],
    it: ['Rimuovere questo recapito?', 'Recapito'],
    hi: ['यह संपर्क पता हटाएँ?', 'संपर्क पता'],
    ur: ['یہ رابطے کی تفصیل ہٹائیں؟', 'رابطے کی تفصیل'],
    bn: ['এই যোগাযোগের তথ্য সরাবেন?', 'যোগাযোগের তথ্য'],
};

const savedAddress = z.strictObject({
    subjectId: idSchema.describe('Contact ID from contact lookup or the lead record.'),
    kind: z.enum(['email', 'phone']).describe('Which type of address to change.'),
    oldValue: z.string().min(1).max(2048).describe('The saved email address or phone number.'),
});
const correctedAddress = savedAddress.extend({ newValue: z.string().min(1).max(2048).describe('The corrected email address or phone number.') });
const emailCorrection = ({ input }: { input: unknown }) => correctedAddress.safeParse(input).data?.kind === 'email';

function addressDefinitions({ service, language }: { service: ContactService; language?: ToolPhone['language'] }) {
    return [
        { ...serviceDefinition({
            name: 'om_contacts_correct_address', policy: 'write',
            capability: `Correct a saved email address or phone number on a contact.
Use when: a saved address has a typo or the person's address has changed.
Don't use when: adding a second address (use om_contacts_upsert) or removing one (use om_contacts_remove_address).
Arguments: the contact ID, kind, saved old value and replacement.
Returns: the updated contact; existing consent and opt-outs stay with it.
Side effects: the old value is no longer shown or used for sending. Replacing a saved email requires owner approval.
Fails when: the old value is no longer saved, the contact already has the replacement (remove the old one instead), or another contact owns it (suggest merging if they are one person)`,
            schema: correctedAddress,
            prepareReview: async ({ value }) => ({ ok: true, value: value.kind === 'email' ? {
                reviewTitle: 'Replace this contact email?', reviewFacts: [
                    { label: 'Contact', value: value.subjectId }, { label: 'Current email', value: value.oldValue.slice(0, 500) },
                    { label: 'Replacement email', value: value.newValue.slice(0, 500) },
                ],
            } : {} }),
            invoke: ({ context, value, signal, reviewedArguments }) => value.kind === 'email' && !reviewedArguments
                ? Promise.resolve(unsentRefusal({ result: localFailure({ code: 'forbidden', message: 'Replacing a saved email requires approval.' }) }))
                : editToolAddress({ service, context, language, value, signal }),
        }), argumentPolicy: (input: { input: unknown }) => emailCorrection(input) ? 'destructive' : 'write',
            search: { keywords: ['correct email', 'correct phone', 'contact address typo'], queries: ['Fix the typo in this contact’s email.', 'Correct this lead’s phone number.'] } },
        bindReviewedAddress({ ...serviceDefinition({
            name: 'om_contacts_remove_address', policy: 'destructive',
            capability: `Remove a saved email address or phone number from a contact after approval.
Use when: the user asks to delete one address from a contact.
Don't use when: replacing a mistyped address (use om_contacts_correct_address).
Arguments: the contact ID, kind and exact saved value.
Returns: the updated contact; the contact and its opt-outs remain.
Side effects: the saved value is deleted and no longer used for sending.
Fails when: the address is not saved on that contact, approval is declined, or the contact was erased`,
            schema: savedAddress,
            prepareReview: ({ context, value }) => addressReview({ context, language, value }),
            invoke: ({ context, value, signal }) => editToolAddress({ service, context, language, value, signal }),
        }), search: { keywords: ['remove email', 'remove phone', 'delete address'], queries: ['Remove this contact’s old email address.', 'Delete this phone number from the contact.'] } }),
    ];
}

const reviewedAddress = z.object({ reviewFacts: z.array(z.object({ value: z.string() })).min(1) });

/** Remove exactly the address shown on the approved card: a language changed since then could read
 * the same national-format number as another country's. */
function bindReviewedAddress(definition: OmToolDefinition): OmToolDefinition {
    return { ...definition, invoke: request => {
        const card = reviewedAddress.safeParse(request.reviewed?.arguments);
        return definition.invoke(card.success
            ? { ...request, input: { ...(request.input as Record<string, unknown>), oldValue: card.data.reviewFacts[0].value } }
            : request);
    } };
}

async function addressReview({ context, language, value }: ToolPhone & { value: z.infer<typeof savedAddress> }) {
    const locale = await language?.read({ scope: context.scope });
    const identifier = await toolIdentifier({ context, language, path: 'oldValue', identifier: { kind: value.kind, raw: value.oldValue } });
    if (!identifier.ok) return identifier;
    const [reviewTitle, label] = removalReview[locale?.ok ? locale.value : 'en'];
    return { ok: true as const, value: { reviewTitle, reviewFacts: [{ label, value: identifier.value.raw.slice(0, 500) }] } };
}

async function editToolAddress({ service, context, language, value, signal }: ToolPhone & {
    service: ContactService; value: z.infer<typeof savedAddress> & { newValue?: string }; signal?: AbortSignal;
}) {
    const { subjectId, kind } = value;
    const old = await toolIdentifier({ context, language, path: 'oldValue', identifier: { kind, raw: value.oldValue } });
    if (!old.ok) return unsentRefusal({ result: old });
    const updated = value.newValue === undefined ? undefined : await toolIdentifier({ context, language, path: 'newValue', identifier: { kind, raw: value.newValue } });
    if (updated && !updated.ok) return unsentRefusal({ result: updated });
    return contactOutput({ outcome: await service.editAddress({ context, subjectId, kind, oldValue: old.value.raw, newValue: updated?.value.raw }, { signal }) });
}

async function toolIdentifier({ identifier, path, context, language }: ToolPhone & { identifier: IdentifierInput; path: string }): Promise<Outcome<IdentifierInput>> {
    if (identifier.kind !== 'phone') return { ok: true, value: identifier };
    const phone = await workspacePhone({ raw: identifier.raw, path, scope: context.scope, language });
    return phone.ok ? { ok: true, value: { kind: 'phone', raw: phone.value } } : phone;
}

async function contactToolIdentifiers(input: ToolPhone & { identifiers: readonly IdentifierInput[] }) {
    const identifiers: IdentifierInput[] = [];
    const warnings: { path: string; reason: string }[] = [];
    for (const [index, identifier] of input.identifiers.entries()) {
        const path = 'identifiers[' + index + '].raw';
        const normalized = await toolIdentifier({ ...input, identifier, path });
        if (normalized.ok) identifiers.push(normalized.value);
        else if (normalized.error.code === 'invalid_input') warnings.push({ path, reason: phoneValidationReason });
        else return normalized;
    }
    const warning = warnings[0];
    const hasIdentity = identifiers.some(({ kind }) => kind === 'email' || kind === 'phone' || kind === 'external_customer_id');
    return warning && !hasIdentity
        ? { ok: false as const, error: { code: 'invalid_input' as const, message: warning.path + ': ' + warning.reason, retryable: false } }
        : { ok: true as const, value: { identifiers, warnings } };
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
        { ...serviceDefinition({ name: 'om_forms_publish', capability: `Publish a versioned form that visitors can fill out.
Use when: You have finalized a form's field definitions and consent wording and want to make that version available.
Don't use when: You only want to see an already published form — use om_forms_preview instead.
Arguments: Supply the exact publication and form IDs, a slug, version and approved consent wording. The workspace is bound by the server.
Returns: The saved publication with publicationId, slug, version and fields. Use slug to load the hosted form.
Side effects: Stores the public form definition and publication. It does not submit answers or consent for anyone.
Fails when: The definition identity conflicts (conflict) or its fields or consent wording are invalid (invalid_input)`, policy: 'write', effects: ['publish'], schema: z.strictObject({ publication: publicationSchema.omit({ scope: true }).describe('Complete versioned publication with fields and consent wording.') }),
            invoke: ({ context, value, signal }) => service.publish({ context, publication: { ...value.publication, scope: context.scope } }, { signal }) }),
            search: { keywords: ['go live', 'public lead form', 'publish'],
                queries: ['Can you put my signup form live?', 'Publish the new enquiry form.'] } },
        { ...serviceDefinition({ name: 'om_forms_preview', capability: `Render a preview of an existing hosted form.
Use when: You want to inspect the layout of a published signup or enquiry form.
Don't use when: The form has not been published and you are ready to make it available — use om_forms_publish instead.
Arguments: Use the live form slug from the publication result or om_tracking_readiness.
Returns: An object with html and publicationId. Read html to inspect the rendered form.
Side effects: None; read-only.
Fails when: The requested form cannot be found (unavailable) or its loaded publication has a different slug (conflict)`, policy: 'read', schema: z.strictObject({ slug: idSchema.describe('Slug of the already published hosted form.') }),
            invoke: ({ context, value, signal }) => service.renderHostedForm({ context, ...value }, { signal }) }),
            search: { keywords: ['check signup form', 'preview', 'what it looks like'],
                queries: ['What does the published signup form look like?', 'Can I preview that form?'] } },
        { ...serviceDefinition({ name: 'om_forms_submissions', capability: `Read the recorded responses for one form.
Use when: You want to see which answers were submitted to an existing hosted form.
Don't use when: You only want to inspect the form layout — use om_forms_preview instead.
Arguments: Pass publicationId returned by the form lookup and the previous cursor for later pages. Each edit of a form gets a new publicationId; set allVersions to also read the answers sent before the latest edit.
Returns: A response page with items containing submission IDs, answers and submission time. Continue with cursor even if an intermediate page is empty.
Side effects: None; read-only.
Fails when: The publication is missing or the response page exceeds its bound (unavailable), or the stored publication ID differs (conflict)`, policy: 'read', schema: z.strictObject({ publicationId: idSchema.describe('Exact form publication whose responses you want.'), allVersions: z.boolean().optional().describe('Include answers sent to earlier versions of the same form.'), page: pageQuerySchema.describe('Pagination for the form responses.') }),
            invoke: ({ context, value, signal }) => service.listSubmissions({ context, ...value }, { signal }) }),
            search: { keywords: ['form entries', 'answers', 'submissions'],
                queries: ['Who filled in my form?', 'Show me the responses to the signup form.'] } },
    ];
}

/** Privacy request blocks further processing; advance remains its server worker's responsibility. */
export function privacyDefinitions(required: { privacy?: PrivacyService; textErasure?: Pick<TextErasure, 'progress'> }) {
    const service = required.privacy;
    if (!service) return [];
    return [
        { ...serviceDefinition({ name: 'om_privacy_request_erasure', capability: `Request erasure of a contact's personal data and block further processing.
Use when: A verified contact has asked for their data to be removed.
Don't use when: An erasure request is already recorded and you only need an update — use om_privacy_status instead.
Arguments: Resolve the contact with om_contacts_resolve and use its subjectId.
Returns: An erasure request with requestId, phase and status. Use requestId to follow progress.
Side effects: Blocks processing, records the request and queues the erasure, which runs in the background. It is not finished when this call returns. It removes their name, email and phone from past alerts, and stays unfinished while scheduled reminder history still names them. Form submissions sent later are not turned into contacts or leads, and what was typed is erased when it carries the person\'s email or phone. ${cleanedLater} ${notSearched}
Fails when: The subject identifier is invalid (invalid_input) or erasure participants or storage are unavailable (unavailable)`, policy: 'destructive', schema: z.strictObject({ subjectId: idSchema.describe('Contact subject ID returned by contact lookup.') }),
            invoke: ({ context, value, signal }) => service.requestErasure({ context, ...value }, { signal }) }),
            search: { keywords: ['forget me', 'erase data', 'privacy deletion'],
                queries: ['Can you request removal of this person\'s data?', 'A contact asked to be forgotten. Can you start that?'] } },
        { ...serviceDefinition({ name: 'om_privacy_status', capability: `Check the recorded progress of a contact data erasure request.
Use when: You have a privacy request ID and need its phase, completion status or participant progress.
Don't use when: You need to start a new erasure — use om_privacy_request_erasure instead.
Arguments: Use the requestId returned when erasure was requested.
Returns: The saved erasure record and a summary of what has been removed, what is still waiting and why. Only status complete means the erasure has finished.
Side effects: None; read-only.
Fails when: The request ID is malformed (invalid_input) or no matching erasure request can be loaded (unavailable)`, policy: 'read', schema: z.strictObject({ requestId: idSchema.describe('Request ID returned when starting an erasure.') }),
            async invoke({ context, value, signal }) {
                const found = await service.status({ context, ...value }, { signal });
                if (!found.ok) return found;
                const laterText = await required.textErasure?.progress({ context, ...value });
                return { ok: true, value: { ...found.value, summary: describeErasure({ request: found.value, laterText }) } };
            } }),
            search: { keywords: ['erasure progress', 'deletion status', 'privacy'],
                queries: ['Has that data deletion gone through?', 'Where is my erasure request up to?'] } },
    ];
}

const manualStage = leadStageInputSchema.omit({ context: true });
/** Manual lifecycle changes and evidence-scoped changes are distinct local tools. */
export function leadDefinitions(required: { leads?: LeadsService; addresses?: LeadAddresses }) {
    const leads = required.leads;
    if (!leads) return [];
    return [
        { ...serviceDefinition({ name: 'om_leads_list', capability: `List leads in the workspace inbox.
Use when: You want to browse saved enquiries or filter by tag, source, stage, lead ID, name or campaign with adId. Missing attribution.adId means the ad is not known.
Don't use when: You need verified campaign attribution — use om_leads_verified_list instead.
Arguments: Tag and manual Source are separate filters. For one contact's leads and tags, pass query.subjectId from om_contacts_resolve. Carry the returned cursor into the next page request.
Returns: A page of lead records in items. Use leadId and revision to work with a specific lead.
Side effects: None; read-only.
Fails when: Lead filters or pagination arguments fail validation (invalid_input)`, policy: 'read', schema: leadListInputSchema.omit({ context: true }),
            invoke: ({ context, value, signal }) => leads.list({ context, ...value }, { signal }) }),
            search: { keywords: ['show saved leads lead inbox enquiries', 'prospects', 'tagged leads', 'spring fair'],
                queries: ['Where are my saved enquiries?', 'Show me everyone tagged spring fair.'] } },
        { ...serviceDefinition({ name: 'om_leads_get', capability: `Read the details and current stage of one lead.
Use when: You know the lead ID and need its record before making an update.
Don't use when: You need the sequence of stage changes — use om_leads_history instead.
Arguments: Use leadId from om_leads_list or a lead creation result.
Returns: A single lead record or null. Use revision to make a later change against the same version.
Side effects: None; read-only.
Fails when: The lead ID is malformed (invalid_input) or the lead store cannot serve the lookup (unavailable)`, policy: 'read', schema: leadGetInputSchema.omit({ context: true }),
            invoke: ({ context, value, signal }) => leads.get({ context, ...value }, { signal }) }),
            search: { keywords: ['prospect details', 'enquiry', 'lead record'],
                queries: ['Can you look up this lead?', 'Show me the details of that enquiry.'] } },
        { ...serviceDefinition({ name: 'om_leads_history', capability: `Show how one lead moved through its stages over time.
Use when: You want to see the recorded stages, actors and revisions for one lead.
Don't use when: You only need its current details — use om_leads_get instead.
Arguments: Use leadId from the lead inbox and copy the history cursor unchanged to continue.
Returns: A page of stage events. Read the from and to fields to understand each transition.
Side effects: None; read-only.
Fails when: The history request, lead identity or page cursor is invalid (invalid_input)`, policy: 'read', schema: leadHistoryInputSchema.omit({ context: true }),
            invoke: ({ context, value, signal }) => leads.history({ context, ...value }, { signal }) }),
            search: { keywords: ['lead timeline', 'stage history', 'qualified when'],
                queries: ['When did that lead become qualified?', 'Can I see the history for this prospect?'] } },
        { ...serviceDefinition({ name: 'om_leads_set_stage', capability: `Move an existing lead to a different stage.
Use when: You are updating sales progress, such as recording contact, a win or a loss.
Don't use when: You want to qualify a lead using verified attribution — use om_leads_qualify_verified instead.
Arguments: Read the lead's revision first. Manual qualification is available without verified attribution. Use a stable changeId for the event.
Returns: The updated lead with stage and revision. For qualified or won outcomes, conversionSharing says queued or not_shared. Queued means recorded for delivery.
Side effects: Records a stage event and updates the saved stage. It does not alter the lead's verified attribution.
Fails when: The lead is missing (unavailable) or its revision changed (conflict)`, policy: 'write', sideEffects: 'local', ownerRoute: 'setLeadStage',
            schema: manualStage, invoke: ({ context, value, signal }) => leads.setStage({ context, ...value }, { signal }) }),
            search: { keywords: ['change sales stage', 'mark lead', 'move prospect'],
                queries: ['Can you move this lead to contacted?', 'Mark this prospect as lost.'] } },
        ...leadTagDefinitions({ leads }),
        ...leadEvidenceDefinitions({ leads }),
        ...leadEditDefinitions({ leads }, { addresses: required.addresses }),
    ];
}
