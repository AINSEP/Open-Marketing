import { useEffect, useState } from 'react';
import { z } from 'zod';
import { idSchema } from '@open-marketing/contracts';
import { useFieldCounts } from './form-counts.hooks.js';
import { useAddonOperation } from '../../shared/api/addon-operation.hooks.js';
import type { StudioApiPort, StudioRuntime } from '../../shared/api/index.js';

export type SettingsHost = { api: StudioApiPort; runtime: StudioRuntime };
type Read = SettingsHost & { signal?: AbortSignal };
const formsList = z.array(z.object({ slug: idSchema, publicationId: idSchema, responseCount: z.number().int().min(0) })).max(10);
const formField = z.object({ id: idSchema, label: z.string().max(200), required: z.boolean() });
const formPublication = z.object({ slug: idSchema, publicationId: idSchema, fields: formField.array().min(1).max(20),
  consent: z.array(z.object({ fieldId: idSchema, wording: z.string().max(5000) })).max(20) });
type Field = z.infer<typeof formField>;
type Publication = z.infer<typeof formPublication>;
type FormItem = z.infer<typeof formsList>[number];

async function read<T>(input: Read & ({ name: 'om_forms_list'; slug?: never } | { name: 'om_forms_get'; slug: string }) & { schema: z.ZodType<T> }) {
  const result = await input.api.tool?.({ call: { name: input.name, operationId: input.runtime.ids.next({}),
    input: input.slug ? { slug: input.slug } : {} }, signal: input.signal });
  if (!result?.ok || result.value.status !== 'completed') throw new Error('Form read unavailable');
  return input.schema.parse(result.value.output);
}

/** Publications carry no title, so the public address name is shown as words. */
export function formTitle({ slug }: { slug: string }) {
  const words = slug.replace(/[-_]+/g, ' ').trim();
  return words.charAt(0).toUpperCase() + words.slice(1);
}

export function useFormsSettings(host: SettingsHost) {
  const [items, setItems] = useState<FormItem[]>([]);
  const [slug, setSlug] = useState('');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    const active = host.runtime.abort();
    setLoading(true);
    setError('');
    void read({ ...host, name: 'om_forms_list', schema: formsList, signal: active.signal }).then(
      value => { if (!active.signal.aborted) { setItems(value); setLoading(false); } },
      () => { if (!active.signal.aborted) { setError('Could not load your forms.'); setLoading(false); } },
    );
    return () => active.abort();
  }, [host.api, host.runtime, attempt]);
  const fields = useFieldCounts({ api: host.api, runtime: host.runtime, forms: items });
  function row(item: FormItem) {
    return { ...item, fields: fields[item.publicationId], title: formTitle({ slug: item.slug }), edit: () => setSlug(item.slug) };
  }
  return { rows: items.map(row), slug, loading, error, retry: () => setAttempt(count => count + 1), close: () => setSlug('') };
}

export function useFormEditor(host: SettingsHost & { slug: string }) {
  const operation = useAddonOperation(host);
  const [publication, setPublication] = useState<Publication | null>(null);
  const [fields, setFields] = useState<Field[]>([]);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  useEffect(() => {
    const active = host.runtime.abort();
    setPublication(null);
    setError('');
    const schema = z.union([formPublication, z.strictObject({ found: z.literal(false) })]);
    void read({ ...host, name: 'om_forms_get', schema, signal: active.signal }).then(
      value => {
        if (active.signal.aborted) return;
        if ('found' in value) { setError('This form is no longer available.'); return; }
        setPublication(value); setFields(value.fields);
      },
      () => { if (!active.signal.aborted) setError('Could not open this form. Open it again to retry.'); },
    );
    return () => active.abort();
  }, [host.api, host.runtime, host.slug]);

  async function save() {
    if (!publication) return;
    setNotice('');
    setError('');
    const result = await operation.run({ name: 'om_forms_edit', target: host.slug,
      input: { slug: host.slug, expectedPublicationId: publication.publicationId, fields }, schema: formPublication });
    if (!result.ok) { setError('Could not confirm the change. Open this form again to check its latest version.'); return; }
    setPublication(result.value);
    setFields(result.value.fields);
    setNotice('Form published.');
  }

  function change(input: Partial<Field> & { id: string }) {
    setFields(current => current.map(field => field.id === input.id ? { ...field, ...input } : field));
  }
  function row(field: Field) {
    return { ...field, consent: publication?.consent.find(item => item.fieldId === field.id),
      changeLabel: ({ value }: { value: string }) => change({ id: field.id, label: value }),
      changeRequired: ({ checked }: { checked: boolean }) => change({ id: field.id, required: checked }) };
  }
  return { rows: fields.map(row), operation, save, notice, error, loading: !publication && !error,
    canSave: !!publication && !operation.waiting && fields.every(field => field.label.trim().length > 0) };
}
