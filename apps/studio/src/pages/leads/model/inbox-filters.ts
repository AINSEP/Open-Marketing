import { campaignKeySchema, idSchema, timeWindowSchema } from '@open-marketing/contracts';
import type { z } from 'zod';
import { useHashSelection } from '../../../shared/ui/hash-selection.hooks.js';

function readJson<T>({ value, schema }: { value: string | null; schema: z.ZodType<T> }): T | undefined {
  if (!value || value.length > 1024) return undefined;
  try { return schema.safeParse(JSON.parse(value)).data; }
  catch { /* Invalid saved filters leave the inbox at its default selection. */ return undefined; }
}

export function useInboxFilters() {
  const lead = useHashSelection({ page: 'activity', key: 'lead' });
  const tag = useHashSelection({ page: 'activity', key: 'tag' });
  const campaign = useHashSelection({ page: 'activity', key: 'campaign' });
  const createdAt = useHashSelection({ page: 'activity', key: 'createdAt' });
  const readTag = tag && tag.length <= 64 ? tag : undefined;
  return { leadId: idSchema.safeParse(lead).data, tag: readTag || undefined,
    campaign: readJson({ value: campaign, schema: campaignKeySchema }), createdAt: readJson({ value: createdAt, schema: timeWindowSchema }),
    key: JSON.stringify([lead, tag, campaign, createdAt]) };
}
export function tagLink({ tag }: { tag: string }) {
  return '#activity?' + new URLSearchParams({ tab: 'leads', tag }).toString();
}
