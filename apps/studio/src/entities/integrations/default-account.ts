import { idSchema, type IntegrationSummary } from '@open-marketing/contracts';
import { z } from 'zod';
import type { StudioApiPort, StudioRuntime } from '../../shared/api/index.js';

const accountSchema = z.strictObject({ pluginId: idSchema, connectionId: idSchema, accountId: idSchema, label: z.string().min(1).max(256) });
const defaultAccount = z.strictObject({ account: accountSchema.nullable() });
export type MeasureAccount = z.infer<typeof accountSchema>;

/** A discovered label belongs only to the currently visible saved connection and account. */
export async function readDefaultAccount(input: { api: StudioApiPort; runtime: StudioRuntime; connections: IntegrationSummary[]; signal: AbortSignal }) {
  const saved = input.connections.filter(item => item.status === 'saved');
  if (!saved.length) return null;
  try {
    const result = await input.api.tool?.({ call: { name: 'om_measure_account_default', operationId: input.runtime.ids.next({}), input: {} },
      signal: input.signal });
    if (!result?.ok || result.value.status !== 'completed') return null;
    const account = defaultAccount.safeParse(result.value.output).data?.account;
    return account && saved.some(item => item.pluginId === account.pluginId && item.connectionId === account.connectionId) ? account : null;
  } catch { /* Without a verified saved account the owner must select one. */ return null; }
}
