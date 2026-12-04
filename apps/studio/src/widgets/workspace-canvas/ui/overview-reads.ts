import { addonListSchema, integrationListSchema } from '@open-marketing/contracts';
import type { AddonList, Outcome } from '@open-marketing/contracts';
import type { StudioApiPort } from '../../../shared/api/index.js';
import { listMediaStatus } from './media-admin-port.js';

/** Every backing collection has a 1,000-record service bound and uses 100-row pages. */
async function readPages<T>(required: { read(input: { cursor?: string }): Promise<{ items: T[]; cursor: string | null }> }): Promise<T[]> {
  const rows: T[] = [];
  let cursor: string | undefined;
  for (let page = 0; page < 10; page++) {
    const result = await required.read({ cursor });
    rows.push(...result.items);
    if (!result.cursor) return rows;
    cursor = result.cursor;
  }
  throw new Error('Collection exceeded the workspace read limit');
}

function value<T>({ result }: { result: Outcome<T> }): T {
  if (!result.ok) throw new Error(result.error.code);
  return result.value;
}

type Addons = NonNullable<StudioApiPort['addons']>;
export function readOverviewAddons({ api }: { api: Addons }) {
  return readPages<AddonList['items'][number]>({ read: async ({ cursor }) =>
    addonListSchema.parse(value({ result: await api.list({ query: { limit: 100, kind: 'agent-plugin', cursor } }) })) });
}

export async function readSavedConnections({ api }: { api: Addons }) {
  const rows = await readPages({ read: async ({ cursor }) =>
    integrationListSchema.parse(value({ result: await api.integrations({ query: { limit: 100, cursor } }) })) });
  return new Set(rows.filter(row => row.status === 'saved').map(row => row.pluginId));
}

export async function readOverviewMedia({ api }: { api: NonNullable<StudioApiPort['media']> }) {
  const items = await listMediaStatus({ api, status: 'active' });
  const recent = items.filter(item => /^(image|video)\//.test(item.contentType ?? ''))
    .sort((left, right) => right.createdAt.localeCompare(left.createdAt)).slice(0, 6);
  return { recent, uploaded: items.some(item => item.origin === 'upload' || item.origin === 'picked-folder') };
}
