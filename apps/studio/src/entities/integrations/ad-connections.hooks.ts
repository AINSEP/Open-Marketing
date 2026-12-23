/** Saved ad-platform connections under their plugin names, so people choose by name instead of typing IDs. */
import { useEffect, useState } from 'react';
import type { AddonSummary, IntegrationSummary } from '@open-marketing/contracts';
import { readInstalledAddons } from '../../shared/api/installed-addons.hooks.js';
import type { StudioApiPort, StudioRuntime } from '../../shared/api/index.js';
import { readDefaultAccount, type MeasureAccount } from './default-account.js';
import { pluginDisplayName } from './plugin-name.js';

export type AdConnection = IntegrationSummary & { name: string };
export type AdConnections = { loading: boolean; failed: boolean; connections: AdConnection[]; account: MeasureAccount | null };
export type NamedOption = { value: string; label: string };
type Scope = { api: StudioApiPort; runtime: StudioRuntime };

async function readPages<T>({ read }: { read(input: { cursor?: string }): Promise<{ items: T[]; cursor: string | null } | null> }): Promise<T[] | null> {
  const items: T[] = [];
  let cursor: string | undefined;
  for (let page = 0; page < 20; page++) {
    const next = await read({ cursor });
    if (!next) return null;
    items.push(...next.items);
    if (!next.cursor) return items;
    cursor = next.cursor;
  }
  return null;
}

async function readPlugins({ api, signal }: { api: StudioApiPort; signal: AbortSignal }): Promise<AddonSummary[] | null> {
  return readPages({ read: async ({ cursor }) => {
    const result = await readInstalledAddons({ api, kind: 'agent-plugin', cursor, signal });
    return result.ok ? result.value : null;
  } });
}

async function readIntegrations({ api, signal }: { api: StudioApiPort; signal: AbortSignal }): Promise<IntegrationSummary[] | null> {
  return readPages({ read: async ({ cursor }) => {
    const result = await api.addons?.integrations({ query: { limit: 100, cursor }, signal });
    return result?.ok ? result.value : null;
  } });
}

/** Only connections of plugins that declare an ad account, plus the account to start with. */
export async function readAdConnections({ api, runtime, signal }: Scope & { signal: AbortSignal }): Promise<AdConnections> {
  const [plugins, integrations] = await Promise.all([readPlugins({ api, signal }), readIntegrations({ api, signal })]);
  if (!plugins || !integrations) return { loading: false, failed: true, connections: [], account: null };
  const names = new Map(plugins.filter(plugin => plugin.accountKinds?.includes('ad')).map(plugin => [plugin.id, pluginDisplayName({ plugin })]));
  const connections = integrations.filter(row => row.status !== 'disconnected' && names.has(row.pluginId)).map(row => ({ ...row, name: names.get(row.pluginId)! }));
  const account = await readDefaultAccount({ api, runtime, connections, signal });
  return { loading: false, failed: false, connections, account };
}

const pending: AdConnections = { loading: true, failed: false, connections: [], account: null };

/** @example const ads = useAdConnections({ api, runtime }) */
export function useAdConnections({ api, runtime }: Scope): AdConnections & { retry(): void } {
  const [state, setState] = useState<AdConnections>(pending);
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    const controller = runtime.abort();
    setState(pending);
    void readAdConnections({ api, runtime, signal: controller.signal })
      .catch(() => ({ loading: false, failed: true, connections: [], account: null }))
      .then(next => { if (!controller.signal.aborted) setState(next); });
    return () => controller.abort();
  }, [api, runtime, attempt]);
  return { ...state, retry: () => setAttempt(current => current + 1) };
}

/** The saved connection to read one plugin's lists with; none when the choice would be a guess. */
export function connectionFor({ ads, pluginId }: { ads: AdConnections; pluginId: string }): string {
  if (ads.account?.pluginId === pluginId) return ads.account.connectionId;
  const [only, other] = ads.connections.filter(row => row.pluginId === pluginId);
  return only && !other ? only.connectionId : '';
}

/** One entry per connection; the connection ID is added only to tell two of one plugin apart. */
export function connectionOptions({ connections }: { connections: readonly AdConnection[] }): NamedOption[] {
  return connections.map(row => ({ value: row.connectionId,
    label: connections.some(other => other !== row && other.pluginId === row.pluginId) ? `${row.name} (${row.connectionId})` : row.name }));
}

export function pluginOptions({ connections }: { connections: readonly AdConnection[] }): NamedOption[] {
  return [...new Map(connections.map(row => [row.pluginId, { value: row.pluginId, label: row.name }])).values()];
}

/** A chosen value that left the list stays visible; it is never swapped for another one. */
export function keepSelected({ options, value, label }: { options: NamedOption[]; value: string; label: string }): NamedOption[] {
  return !value || options.some(option => option.value === value) ? options : [...options, { value, label }];
}
