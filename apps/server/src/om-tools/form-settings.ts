import { z } from 'zod';
import { idSchema, type CallContext, type ClockPort, type IdPort } from '@open-marketing/contracts';
import { publicationSchema, type FormPublicationPort, type FormsService } from '@open-marketing/forms';
import { localFailure } from '../composition/local-auth.js';
import { serviceDefinition } from './service-definition.js';

export type FormSettings = {
    forms: FormsService;
    publications: Pick<FormPublicationPort, 'findBySlug'>;
    clock: ClockPort;
    ids: IdPort;
};

const getForm = z.strictObject({ slug: idSchema });
const fieldEdit = z.strictObject({ id: idSchema, label: z.string().trim().min(1).max(200), required: z.boolean() });
const editForm = getForm.extend({ expectedPublicationId: idSchema, fields: fieldEdit.array().min(1).max(20) });
type Edit = z.infer<typeof editForm>;
const publishedItems = z.array(z.strictObject({ slug: idSchema, publicationId: idSchema })).max(10);

async function readPublication(input: { settings: FormSettings; context: CallContext; slug: string; signal?: AbortSignal }) {
    const found = await input.settings.publications.findBySlug(input, { signal: input.signal });
    if (!found.ok) return found;
    return found.value ? { ok: true as const, value: found.value }
        : localFailure<never>({ code: 'not_implemented', message: 'Published form unavailable' });
}

/** Keep field identity and consent evidence intact across immutable publication versions. */
async function prepareEdit(input: { settings: FormSettings; context: CallContext; value: Edit; signal?: AbortSignal }) {
    const current = await readPublication({ ...input, slug: input.value.slug });
    if (!current.ok) return current;
    if (current.value.publicationId !== input.value.expectedPublicationId)
        return localFailure<never>({ code: 'conflict', message: 'This form changed. Open it again before publishing.' });
    const changes = new Map(input.value.fields.map(field => [field.id, field]));
    if (changes.size !== current.value.fields.length || input.value.fields.length !== changes.size ||
        current.value.fields.some(field => !changes.has(field.id)))
        return localFailure<never>({ code: 'invalid_input', message: 'Edit the fields in the current form.' });
    const consentFields = new Set(current.value.consent.map(item => item.fieldId));
    const fields = current.value.fields.map(field => consentFields.has(field.id) ? field : { ...field, ...changes.get(field.id)! });
    return { ok: true as const, value: { ...current.value, fields } };
}

export function formSettingsDefinitions(required: { formSettings?: FormSettings }) {
    const settings = required.formSettings;
    if (!settings) return [];
    return [
        serviceDefinition({ name: 'om_forms_list', capability: 'List published lead forms', policy: 'read', schema: z.strictObject({}),
            outputSchema: publishedItems, invoke: ({ context, signal }) => settings.forms.listPublished({ context }, { signal }) }),
        serviceDefinition({ name: 'om_forms_get', capability: 'Read the current version of a published form', policy: 'read', schema: getForm,
            outputSchema: publicationSchema, invoke: ({ context, value, signal }) => readPublication({ settings, context, ...value, signal }) }),
        { ...serviceDefinition({ name: 'om_forms_edit', capability: 'Publish a new version with updated lead form labels and required fields',
            policy: 'write', effects: ['publish'], schema: editForm, outputSchema: publicationSchema,
            invoke: async ({ context, value, signal }) => {
                const prepared = await prepareEdit({ settings, context, value, signal });
                if (!prepared.ok) return prepared;
                const publication = { ...prepared.value, publicationId: settings.ids.next({}), version: prepared.value.version + 1, publishedAt: settings.clock.now({}) };
                return settings.forms.publish({ context, publication }, { signal });
            } }),
            preflight: async ({ context, input, signal }: { context: CallContext; input: unknown; signal?: AbortSignal }) => {
                const prepared = await prepareEdit({ settings, context, value: editForm.parse(input), signal });
                return prepared.ok ? { ok: true as const, value: undefined } : prepared;
            },
        },
    ];
}
