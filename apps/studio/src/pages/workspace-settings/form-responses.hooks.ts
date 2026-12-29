import { useState } from 'react';
import { z } from 'zod';
import { idSchema, type Page } from '@open-marketing/contracts';
import type { SettingsHost } from './forms-settings.hooks.js';

const preview = z.object({ html: z.string(), publicationId: idSchema });
export type FormResponse = { id: string; data: Record<string, unknown>; submittedAt: string };
// Typed as the forms service's own page, so a renamed field fails the type check.
const submissions: z.ZodType<Page<FormResponse>> = z.object({ items: z.array(z.object({ id: idSchema, data: z.record(z.string(), z.unknown()), submittedAt: z.string() })).max(100), cursor: idSchema.nullable() });
type Call = { name: 'om_forms_preview'; input: { slug: string } }
  | { name: 'om_forms_get'; input: { slug: string } }
  | { name: 'om_forms_submissions'; input: { publicationId: string; allVersions: true; page: { limit: number; cursor?: string } } };

export async function read<T>({ host, call, schema }: { host: SettingsHost; call: Call; schema: z.ZodType<T> }): Promise<T | null> {
  const result = await host.api.tool?.({ call: { ...call, operationId: host.runtime.ids.next({}) } }).catch(() => { /* The caller displays its failure state for an unavailable result. */ return null; });
  if (!result?.ok || result.value.status !== 'completed') return null;
  const parsed = schema.safeParse(result.value.output);
  return parsed.success ? parsed.data : null;
}

/** The published form as visitors get it, and the answers sent to it. Both are read only when asked for. */
export function useFormResponses(host: SettingsHost & { slug: string }) {
  const [html, setHtml] = useState('');
  const [responses, setResponses] = useState<FormResponse[] | null>(null);
  const [cursor, setCursor] = useState<string | null>(null);
  const [error, setError] = useState('');
  async function readPreview() { return read({ host, call: { name: 'om_forms_preview', input: { slug: host.slug } }, schema: preview }); }
  async function showPreview() {
    setError('');
    const result = await readPreview();
    if (result) setHtml(result.html); else setError('Could not load the preview.');
  }
  async function showResponses({ after }: { after: string | null }) {
    setError('');
    const current = await readPreview();
    const page = current && await read({ host, schema: submissions, call: { name: 'om_forms_submissions',
      input: { publicationId: current.publicationId, allVersions: true, page: { limit: 25, ...(after ? { cursor: after } : {}) } } } });
    if (!page) { setError('Could not load responses.'); return; }
    setResponses(shown => [...(after ? shown ?? [] : []), ...page.items]);
    setCursor(page.cursor);
  }
  return { html, responses, error, preview: () => void showPreview(), show: () => void showResponses({ after: null }),
    more: cursor ? () => void showResponses({ after: cursor }) : null };
}

/** The om_ fields are bookkeeping the form sends with the answers. */
export function answerText({ data }: { data: FormResponse['data'] }) {
  return Object.entries(data).filter(([field]) => !field.startsWith('om_')).map(([field, value]) => field + ': ' + String(value)).join(', ');
}
