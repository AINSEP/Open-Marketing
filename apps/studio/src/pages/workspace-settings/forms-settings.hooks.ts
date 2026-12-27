import { useEffect, useState, type FormEvent } from 'react';
import { useT, useWiredCopyToClipboard } from '@jini-ai/ui';
import { z } from 'zod';
import { idSchema } from '@open-marketing/contracts';
import { useAddonOperation } from '../../shared/api/addon-operation.hooks.js';
import type { StudioApiPort, StudioRuntime } from '../../shared/api/index.js';

export type SettingsHost = { api: StudioApiPort; runtime: StudioRuntime };
type Read = SettingsHost & { signal?: AbortSignal };
const formsList = z.array(z.object({ slug: idSchema, publicationId: idSchema,
  title: z.string().optional(), url: z.url().optional(), fieldCount: z.number().int().min(1), responseCount: z.number().int().min(0) })).max(100);
const formField = z.object({ id: idSchema, label: z.string().max(200), required: z.boolean() });
const formPublication = z.object({ slug: idSchema, publicationId: idSchema, title: z.string().optional(), fields: formField.array().min(1).max(20),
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

/** A publication without a title shows its address name as words. */
export function formTitle({ slug, title }: { slug: string; title?: string }) {
  if (title) return title;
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
    void read({ ...host, name: 'om_forms_list', schema: formsList, signal: active.signal }).then(
      value => { if (!active.signal.aborted) { setItems(value); setError(''); setLoading(false); } },
      () => { if (!active.signal.aborted) { setError('Could not load your forms.'); setLoading(false); } },
    );
    return () => active.abort();
  }, [host.api, host.runtime, attempt]);
  const share = useShareForm();
  function row(item: FormItem) {
    const title = formTitle(item);
    return { ...item, title, edit: () => setSlug(item.slug), ...share.actions({ slug: item.slug, title, url: item.url }) };
  }
  const reload = () => setAttempt(count => count + 1);
  return { rows: items.map(row), slug, loading, error, share, retry: reload, reload, close: () => { setSlug(''); reload(); },
    takenSlugs: items.map(item => item.slug), localOnly: items.some(item => !item.url) };
}

function escapeHtml({ text }: { text: string }) {
  return text.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;');
}

/** The hosted page refuses to be framed, so the website code is a link to it rather than an iframe. */
function useShareForm() {
  const clipboard = useWiredCopyToClipboard();
  const [status, setStatus] = useState<'' | 'copied' | 'failed'>('');
  const [text, setText] = useState('');
  async function copy({ value }: { value: string }) {
    setText(value);
    setStatus(await clipboard.copy(value) ? 'copied' : 'failed');
  }
  function actions({ slug, title, url }: { slug: string; title: string; url?: string }) {
    const link = url ?? window.location.origin + '/f/' + slug;
    const code = url ? `<a href="${escapeHtml({ text: url })}">${escapeHtml({ text: title })}</a>` : null;
    return { copyLink: () => copy({ value: link }), copyCode: code ? () => copy({ value: code }) : null };
  }
  return { actions, status, text };
}

/** Address names are plain ASCII; a name with no such letters becomes "form". */
function freeSlug({ title, taken }: { title: string; taken: readonly string[] }) {
  const base = title.toLowerCase().replace(/[^a-z0-9]+/g, '-').slice(0, 80).replace(/^-+|-+$/g, '') || 'form';
  let slug = base;
  for (let number = 2; taken.includes(slug); number += 1) slug = `${base}-${number}`;
  return slug;
}

export function useNewForm(host: SettingsHost & { takenSlugs: readonly string[]; created(): void }) {
  const t = useT();
  const operation = useAddonOperation(host);
  const [open, setOpen] = useState(false);
  const [title, setTitle] = useState('');
  const [notice, setNotice] = useState<'' | 'created' | 'failed'>('');
  async function create(event: FormEvent) {
    event.preventDefault();
    if (!title.trim()) return;
    setNotice('');
    const id = () => host.runtime.ids.next({});
    const publication = { publicationId: id(), formDefinitionId: id(), slug: freeSlug({ title, taken: host.takenSlugs }), title: title.trim(), version: 1,
      fields: [{ id: 'name', label: t('Name'), type: 'text', required: false }, { id: 'email', label: t('Email'), type: 'email', required: true }],
      consent: [], publishedAt: host.runtime.clock.now({}) };
    const result = await operation.run({ name: 'om_forms_publish', target: publication.slug, input: { publication }, schema: formPublication });
    if (!result.ok) { setNotice('failed'); return; }
    setNotice('created');
    setOpen(false);
    setTitle('');
    host.created();
  }
  return { open, title, notice, waiting: operation.waiting, create, start: () => { setNotice(''); setOpen(true); }, cancel: () => setOpen(false),
    changeTitle: ({ value }: { value: string }) => setTitle(value) };
}

export function useFormEditor(host: SettingsHost & { slug: string }) {
  const operation = useAddonOperation(host);
  const [publication, setPublication] = useState<Publication | null>(null);
  const [fields, setFields] = useState<Field[]>([]);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [name, setName] = useState<string | null>(null);
  useEffect(() => {
    const active = host.runtime.abort();
    setPublication(null);
    setName(null);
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
      input: { slug: host.slug, expectedPublicationId: publication.publicationId, fields,
        ...(name?.trim() ? { title: name.trim() } : {}) }, schema: formPublication });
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
  const title = formTitle({ slug: host.slug, title: publication?.title });
  return { rows: fields.map(row), operation, save, notice, error, loading: !publication && !error,
    title, name: name ?? title, changeName: ({ value }: { value: string }) => setName(value),
    canSave: !!publication && !operation.waiting && fields.every(field => field.label.trim().length > 0) };
}
