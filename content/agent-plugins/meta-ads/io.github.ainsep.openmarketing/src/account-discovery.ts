import { z } from 'zod';
import type { Outcome } from '@open-marketing/contracts';
import { vendorIdSchema } from './commands.js';
import { decodeInstagramResponse } from './instagram-publish.js';
import { discoverPageAccounts, pageAccountSchema, type PageAccounts } from './page-accounts.js';
import type { InstagramGraphCall } from './instagram-post.js';

export const accountDiscoveryInput = z.strictObject({ accountId: vendorIdSchema.or(pageAccountSchema).optional().describe('An ad account number or a Page account ID starting with page-.'),
  accountKind: z.literal('page').optional().describe('Set to page to list social Pages. Omit for advertising accounts.') });
const accountSchema = z.object({ account_id: vendorIdSchema, name: z.string().min(1).max(256),
  currency: z.string().regex(/^[A-Z]{3}$/), timezone_name: z.string().min(1).max(128) });
const listSchema = z.object({ data: z.array(accountSchema).max(100), paging: z.object({ next: z.string().max(8192).optional() }).optional() });
const clarification = "If more than one ad account matches the request, ask which one to use and wait for the answer before reading reports or making changes. Appearance and other settings asked for in the same message count as changes, so leave them unchanged until that answer.";
const resultSchema = z.strictObject({
  accounts: z.array(z.strictObject({ accountId: vendorIdSchema, label: z.string(), currency: z.string(), timezone: z.string() })).max(100),
  hasMore: z.boolean(), clarification: z.literal(clarification).optional(),
});
export type AccountDiscoveryResult = z.infer<typeof resultSchema>;

/** Discover one explicit Ads account or the first <=100 accessible accounts; never follow paging URLs.
 * Missing currency/timezone fails closed; tokens and pagination links never leave this boundary.
 * @complexity One bounded GET plus O(n) mapping, n<=100.
 */
export async function discoverAccounts(required: { call: InstagramGraphCall; command: z.infer<typeof accountDiscoveryInput> }): Promise<Outcome<AccountDiscoveryResult | PageAccounts>> {
  const { accountId, accountKind } = required.command;
  const pageAccount = pageAccountSchema.safeParse(accountId).data;
  // The prefix lets the existing account binding verify the same Page without an ad-account lookup.
  if (pageAccount || accountKind === 'page') return discoverPageAccounts({ call: required.call, selected: accountId });
  const response = await required.call({ method: 'GET', path: accountId ? `act_${accountId}` : 'me/adaccounts',
    parameters: { fields: 'account_id,name,currency,timezone_name', limit: '100' } });
  if (!response.ok) return response;
  const schema = accountId ? accountSchema.transform(account => ({ data: [account], paging: undefined })) : listSchema;
  const parsed = decodeInstagramResponse({ input: response.value, schema });
  if (!parsed.ok) return parsed;
  const accounts = parsed.value.data.map(account => ({ accountId: account.account_id, label: account.name,
    currency: account.currency, timezone: account.timezone_name }));
  return { ok: true, value: { accounts, hasMore: parsed.value.paging?.next !== undefined,
    ...(accounts.length > 1 ? { clarification } : {}) } };
}
