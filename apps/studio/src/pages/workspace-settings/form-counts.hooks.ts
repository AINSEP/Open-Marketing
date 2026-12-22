import { useEffect, useState } from 'react';
import { z } from 'zod';
import { read } from './form-responses.hooks.js';
import type { SettingsHost } from './forms-settings.hooks.js';

type Form = { slug: string; publicationId: string };
const shape = z.object({ fields: z.array(z.unknown()) });

/** A count stays blank when its read fails, so a form is never shown as empty by mistake. */
export function useFieldCounts({ api, runtime, forms }: SettingsHost & { forms: readonly Form[] }) {
  const [counts, setCounts] = useState<Record<string, number | undefined>>({});
  useEffect(() => {
    const active = runtime.abort();
    for (const form of forms) {
      void read({ host: { api, runtime }, schema: shape, call: { name: 'om_forms_get', input: { slug: form.slug } } }).then(published => {
        if (!active.signal.aborted) setCounts(current => ({ ...current, [form.publicationId]: published?.fields.length }));
      });
    }
    return () => active.abort();
  }, [api, runtime, forms]);
  return counts;
}
