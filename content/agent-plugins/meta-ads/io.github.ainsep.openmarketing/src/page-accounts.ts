import { z } from 'zod';
import { vendorIdSchema } from './commands.js';
import type { InstagramGraphCall } from './instagram-post.js';
import { decodeInstagramResponse } from './instagram-publish.js';

export const pageAccountSchema = z.templateLiteral(['page-', vendorIdSchema]);
const pageList = z.object({
  data: z.array(z.object({ id: vendorIdSchema, name: z.string().min(1).max(256) })).max(100),
  paging: z.object({ next: z.string().optional() }).optional(),
});

export type PageAccounts = { accounts: { accountId: string; label: string }[]; hasMore: boolean };

/** List Page bindings separately from numeric advertising accounts. */
export async function discoverPageAccounts({ call, selected }: { call: InstagramGraphCall; selected?: string }) {
  const result = await call({ method: 'GET', path: 'me/accounts', parameters: { fields: 'id,name', limit: '100' } });
  if (!result.ok) return result;
  const parsed = decodeInstagramResponse({ input: result.value, schema: pageList });
  if (!parsed.ok) return parsed;
  const accounts = parsed.value.data.map(page => ({ accountId: 'page-' + page.id, label: page.name }))
    .filter(page => selected === undefined || page.accountId === selected);
  return { ok: true as const, value: { accounts, hasMore: parsed.value.paging?.next !== undefined } };
}
