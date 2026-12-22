import { useEffect, useState } from 'react';
import { z } from 'zod';
import { read } from './form-responses.hooks.js';
import type { SettingsHost } from './forms-settings.hooks.js';

type Form = { slug: string; publicationId: string };
export type FormCounts = { fields?: number; responses?: string };
const shape = z.object({ fields: z.array(z.unknown()) });
const answers = z.object({ items: z.array(z.unknown()), cursor: z.string().nullable() });

/** A count stays blank when its read fails, so a form is never shown as empty by mistake. */
async function countForm({ host, form }: { host: SettingsHost; form: Form }): Promise<FormCounts> {
  const [published, page] = await Promise.all([
    read({ host, schema: shape, call: { name: 'om_forms_get', input: { slug: form.slug } } }),
    read({ host, schema: answers, call: { name: 'om_forms_submissions',
      input: { publicationId: form.publicationId, allVersions: true, page: { limit: 100 } } } }),
  ]);
  // One page is enough for the list; a longer history reads as "100+".
  return { fields: published?.fields.length, responses: page ? page.items.length + (page.cursor ? '+' : '') : undefined };
}

export function useFormCounts({ api, runtime, forms }: SettingsHost & { forms: readonly Form[] }) {
  const [counts, setCounts] = useState<Record<string, FormCounts>>({});
  useEffect(() => {
    const active = runtime.abort();
    for (const form of forms) void countForm({ host: { api, runtime }, form }).then(value => {
      if (!active.signal.aborted) setCounts(current => ({ ...current, [form.publicationId]: value }));
    });
    return () => active.abort();
  }, [api, runtime, forms]);
  return counts;
}
