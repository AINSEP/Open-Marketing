import { useEffect, useState } from 'react';
import { z } from 'zod';
import type { StudioApiPort, StudioRuntime } from '../../shared/api/index.js';

type Form = { slug: string; publicationId: string };
const shape = z.object({ fields: z.array(z.unknown()) });

type Host = { api: StudioApiPort; runtime: StudioRuntime };

/** This file imports no sibling hook: the settings hooks import it, so that would be a cycle. */
async function fieldCount({ api, runtime, slug }: Host & { slug: string }): Promise<number | undefined> {
  const result = await api.tool?.({ call: { name: 'om_forms_get', input: { slug }, operationId: runtime.ids.next({}) } }).catch(() => null);
  if (!result?.ok || result.value.status !== 'completed') return undefined;
  return shape.safeParse(result.value.output).data?.fields.length;
}

/** A count stays blank when its read fails, so a form is never shown as empty by mistake. */
export function useFieldCounts({ api, runtime, forms }: Host & { forms: readonly Form[] }) {
  const [counts, setCounts] = useState<Record<string, number | undefined>>({});
  useEffect(() => {
    const active = runtime.abort();
    for (const form of forms) {
      void fieldCount({ api, runtime, slug: form.slug }).then(count => {
        if (!active.signal.aborted) setCounts(current => ({ ...current, [form.publicationId]: count }));
      });
    }
    return () => active.abort();
  }, [api, runtime, forms]);
  return counts;
}
