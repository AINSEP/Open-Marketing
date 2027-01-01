import { unsentRefusal } from './unsent-refusal.js';
import { z } from 'zod';
import { idSchema, type CallContext, type ClockPort, type IdPort } from '@open-marketing/contracts';
import { publicationSchema, publishedFormLimit, type FormPublicationPort, type FormsService } from '@open-marketing/forms';
import { localFailure } from '../composition/local-auth.js';
import { serviceDefinition } from './service-definition.js';

export type FormSettings = {
    forms: FormsService;
    publications: Pick<FormPublicationPort, 'findBySlug'>;
    clock: ClockPort;
    ids: IdPort;
    /** Where visitors reach hosted forms from outside this computer, when the owner set one. */
    publicOrigin?: string;
};

const getForm = z.strictObject({ slug: idSchema.describe('Published form slug from om_forms_list.') });
const fieldEdit = z.strictObject({
    id: idSchema.describe('Field ID from the current form publication.'),
    label: z.string().trim().min(1).max(200).describe('Label shown beside this field.'),
    required: z.boolean().describe('Whether visitors must complete this field. Existing consent settings are preserved.'),
});
const editForm = getForm.extend({
    expectedPublicationId: idSchema.describe('Current publicationId returned by om_forms_get.'),
    fields: fieldEdit.array().min(1).max(20).describe('Every field on the current form, once each.'),
    title: z.string().trim().min(1).max(200).optional().describe('New readable name of the form. Omit to keep the current one.'),
});
type Edit = z.infer<typeof editForm>;
const publishedItems = z.array(z.strictObject({ slug: idSchema, publicationId: idSchema, fieldCount: z.number().int().min(1).max(20),
    title: z.string().optional(), url: z.url().optional(), responseCount: z.number().int().min(0) })).max(publishedFormLimit);

async function readPublication(input: { settings: FormSettings; context: CallContext; slug: string; signal?: AbortSignal }) {
    return input.settings.publications.findBySlug(input, { signal: input.signal });
}

/** The list carries each form's answer count, so no answers leave the server just to be counted. */
async function listForms({ forms, publicOrigin, context, signal }: Pick<FormSettings, 'forms' | 'publicOrigin'> & { context: CallContext; signal?: AbortSignal }) {
    const listed = await forms.listPublished({ context }, { signal });
    if (!listed.ok) return listed;
    const rows: z.infer<typeof publishedItems> = [];
    for (const item of listed.value) {
        const counted = await forms.countSubmissions({ context, publicationId: item.publicationId }, { signal });
        if (!counted.ok) return counted;
        const url = publicOrigin ? { url: new URL('/f/' + item.slug, publicOrigin).href } : {};
        rows.push({ ...item, ...url, responseCount: counted.value });
    }
    return { ok: true as const, value: rows };
}

/** Keep field identity and consent evidence intact across immutable publication versions. */
async function prepareEdit(input: { settings: FormSettings; context: CallContext; value: Edit; signal?: AbortSignal }) {
    const current = await readPublication({ ...input, slug: input.value.slug });
    if (!current.ok) return current;
    if (!current.value) return localFailure<never>({ code: 'not_implemented', message: 'Published form unavailable' });
    if (current.value.publicationId !== input.value.expectedPublicationId)
        return localFailure<never>({ code: 'conflict', message: 'This form changed. Open it again before publishing.' });
    const changes = new Map(input.value.fields.map(field => [field.id, field]));
    if (changes.size !== current.value.fields.length || input.value.fields.length !== changes.size ||
        current.value.fields.some(field => !changes.has(field.id)))
        return localFailure<never>({ code: 'invalid_input', message: 'Edit the fields in the current form.' });
    const consentFields = new Set(current.value.consent.map(item => item.fieldId));
    const fields = current.value.fields.map(field => consentFields.has(field.id) ? field : { ...field, ...changes.get(field.id)! });
    const { title } = input.value;
    return { ok: true as const, value: { ...current.value, fields, ...(title === undefined ? {} : { title }) } };
}

export function formSettingsDefinitions(required: { formSettings?: FormSettings }) {
    const settings = required.formSettings;
    if (!settings) return [];
    return [
        { ...serviceDefinition({ name: 'om_forms_list', capability: `List published lead forms in this workspace.
Use when: You need to find a live lead form before inspecting its fields.
Don't use when: You know the form slug and need its current fields — use om_forms_get instead.
Arguments: The workspace comes from the current session.
Returns: Up to 100 forms with slug, publicationId, fieldCount and responseCount (responses held across all versions), the title when the form has one, and url: the public address to share, absent when the workspace has none. Pass slug to om_forms_get.
Side effects: None; read-only.
Fails when: The forms service receives a cancellation (cancelled) or the result exceeds the publication listing bound (unavailable)`, policy: 'read', schema: z.strictObject({}),
            outputSchema: publishedItems, invoke: ({ context, signal }) => listForms({ forms: settings.forms, publicOrigin: settings.publicOrigin, context, signal }) }),
            search: { keywords: ['published forms', 'lead form list', 'form slugs'],
                queries: ['Which enquiry forms are live?', 'Find the signup forms we have published.'] } },
        { ...serviceDefinition({ name: 'om_forms_get', capability: `Read the latest published version of a lead form.
Use when: You have a form slug and need its field labels, required fields or consent settings.
Don't use when: You need to discover form slugs — use om_forms_list instead.
Arguments: Get slug from om_forms_list.
Returns: The current publication, or {found:false} when that slug has no published form. Use fields and publicationId to prepare an update with om_forms_edit.
Side effects: None; read-only.
Fails when: The input is malformed (invalid_input) or the form store cannot be read (unavailable)`, policy: 'read', schema: getForm,
            outputSchema: z.union([publicationSchema, z.strictObject({ found: z.literal(false) })]), async invoke({ context, value, signal }) {
                const found = await readPublication({ settings, context, ...value, signal });
                return found.ok ? { ok: true, value: found.value ?? { found: false } } : found;
            } }),
            search: { keywords: ['inspect form', 'published form fields', 'form consent'],
                queries: ['Which fields are required on our enquiry form?', 'Show the live signup form settings.'] } },
        { ...serviceDefinition({ name: 'om_forms_edit', capability: `Publish updated labels and required field settings for a lead form.
Use when: An existing published form needs a wording change or a different required field setting.
Don't use when: You only need to inspect field settings — use om_forms_get instead.
Arguments: Copy publicationId into expectedPublicationId and send all field IDs from om_forms_get.
Returns: The saved publication. Use its publicationId for the new version.
Side effects: Adds a published version and preserves earlier versions and consent fields.
Fails when: The form is absent (not_implemented), the current publication changed (conflict), or the field IDs do not match (invalid_input)`,
            policy: 'write', effects: ['publish'], schema: editForm, outputSchema: publicationSchema,
            invoke: async ({ context, value, signal }) => {
                const prepared = await prepareEdit({ settings, context, value, signal });
                if (!prepared.ok) return unsentRefusal({ result: prepared });
                const publication = { ...prepared.value, publicationId: settings.ids.next({}), version: prepared.value.version + 1, publishedAt: settings.clock.now({}) };
                return settings.forms.publish({ context, publication }, { signal });
            } }),
            search: { keywords: ['edit form labels', 'required fields', 'update published form'],
                queries: ['Make the company field mandatory on our enquiry form.', 'Change the label on the work email field.'] },
            preflight: async ({ context, input, signal }: { context: CallContext; input: unknown; signal?: AbortSignal }) => {
                const prepared = await prepareEdit({ settings, context, value: editForm.parse(input), signal });
                return prepared.ok ? { ok: true as const, value: undefined } : prepared;
            },
        },
    ];
}
