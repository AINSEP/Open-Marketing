import { z } from 'zod';
import type { Outcome } from '@open-marketing/contracts';
import { vendorIdSchema } from './commands.js';
import { decodeInstagramResponse } from './instagram-publish.js';
import type { InstagramGraphCall } from './instagram-post.js';

export const tokenAccessInput = z.strictObject({});
const nameSchema = z.string().regex(/^[\w.:-]{1,128}$/);
const timeSchema = z.number().int().nonnegative();
const debugSchema = z.object({ data: z.object({ is_valid: z.boolean(), type: nameSchema.optional(), app_id: vendorIdSchema.optional(),
  expires_at: timeSchema.optional(), data_access_expires_at: timeSchema.optional(), scopes: z.array(nameSchema).max(500).optional(),
  granular_scopes: z.array(z.object({ scope: nameSchema, target_ids: z.array(vendorIdSchema).max(5000).optional() })).max(500).optional() }) });
/** Times are Meta's Unix seconds; expiresAt 0 means no expiry. target_ids null means Meta listed no target limit for that scope. */
export interface TokenAccessResult { isValid: boolean; type: string | null; appId: string | null; expiresAt: number | null; dataAccessExpiresAt: number | null;
  scopes: readonly string[]; granularScopes: readonly { scope: string; target_ids: readonly string[] | null }[] }

/** Read what the saved token may reach. The transport alone names the inspected token, so this request carries none.
 * Only the listed fields leave this boundary; unknown fields and malformed responses never do.
 * @complexity One bounded GET plus O(n) mapping, n<=500 scopes.
 */
export async function readTokenAccess(required: { call: InstagramGraphCall }): Promise<Outcome<TokenAccessResult>> {
  const response = await required.call({ method: 'GET', path: 'debug_token', parameters: {} });
  if (!response.ok) return response;
  const parsed = decodeInstagramResponse({ input: response.value, schema: debugSchema });
  if (!parsed.ok) return parsed;
  const data = parsed.value.data;
  return { ok: true, value: { isValid: data.is_valid, type: data.type ?? null, appId: data.app_id ?? null, expiresAt: data.expires_at ?? null,
    dataAccessExpiresAt: data.data_access_expires_at ?? null, scopes: data.scopes ?? [],
    granularScopes: (data.granular_scopes ?? []).map(grant => ({ scope: grant.scope, target_ids: grant.target_ids ?? null })) } };
}
