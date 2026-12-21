import { useCallback, useMemo } from 'react';
import { useT } from '@jini-ai/ui';
import type { AddonSummary } from '@open-marketing/contracts';
import type { ComposerCapability, ComposerCapabilityProjection } from '@jini-ai/admin/screens/plugins/composer-capabilities';
import type { StudioApiPort, StudioRuntime } from '../../shared/api/index.js';
import { displayName, type ResolveAddonName } from '../../shared/api/addon-display-name.js';
import { useInstalledAddons, type InstalledAddons } from '../../shared/api/installed-addons.hooks.js';

export const connectAccountItem = { id: 'om-connect-account', label: 'Connect an account', insertText: '' };

export function useDockAddons({ api, runtime, available, addonRevision, installedAddons }: { api: StudioApiPort; runtime: StudioRuntime; available: boolean; addonRevision?: number; installedAddons?: InstalledAddons }) {
  const t = useT();
  const fallback = useInstalledAddons({ api, runtime, addonRevision, enabled: available && !installedAddons });
  const { items, refresh: refreshAddons } = installedAddons ?? fallback;
  const resolveName = useCallback<ResolveAddonName>(input => displayName({ ...input, catalog: items }), [items]);
  const composerCapabilities = useMemo((): ComposerCapabilityProjection => {
    const groupLabel = t('Enabled add-ons');
    const rows = items.filter(addon => addon.enabled).map(addon => addonCapability({ addon, groupLabel }));
    return {
      byItemId: new Map(rows.map(row => [row.item.id, row])),
      byPluginRefId: new Map(rows.flatMap(row => row.pluginRefId ? [[row.pluginRefId, row] as const] : [])),
      groups: [
        { id: 'addons', label: groupLabel, items: rows.map(row => row.item) },
        { id: 'connections', label: t('Connectors (MCP)'), items: [{ ...connectAccountItem, label: t(connectAccountItem.label) }] },
      ],
    };
  }, [items, t]);
  return { composerCapabilities, refreshAddons, resolveName };
}

function addonCapability({ addon, groupLabel }: { addon: AddonSummary; groupLabel: string }): ComposerCapability {
  const row = {
    item: { id: addon.id, label: displayName(addon), insertText: '', kind: addon.kind, description: addon.description },
    groupId: 'addons', groupLabel,
  };
  return addon.kind === 'skill'
    ? { ...row, resolve: () => ({ kind: 'installed-skill', toolId: addon.id }) }
    : { ...row, pluginRefId: addon.id };
}
