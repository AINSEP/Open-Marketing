import { useCallback, useEffect, useMemo, useState } from 'react';
import { useT } from '@jini-ai/ui';
import { addonListSchema, type AddonSummary } from '@open-marketing/contracts';
import type { ComposerCapability, ComposerCapabilityProjection } from '@jini-ai/admin/screens/plugins/composer-capabilities';
import { isSafeUiValue, type StudioApiPort, type StudioRuntime } from '../../shared/api/index.js';

export const connectAccountItem = { id: 'om-connect-account', label: 'Connect an account', insertText: '' };

export function useDockAddons({ api, runtime, available, addonRevision }: { api: StudioApiPort; runtime: StudioRuntime; available: boolean; addonRevision?: number }) {
  const t = useT();
  const [addons, setAddons] = useState<readonly AddonSummary[]>([]);
  const [revision, setRevision] = useState(0);
  const refreshAddons = useCallback(() => setRevision(current => current + 1), []);
  useEffect(() => {
    if (!api.addons || !available) return;
    const controller = runtime.abort();
    void api.addons.list({ query: { limit: 100 }, signal: controller.signal }).then(result => {
      if (!result.ok || controller.signal.aborted) return;
      const parsed = addonListSchema.safeParse(result.value);
      if (parsed.success && isSafeUiValue({ value: parsed.data, maxCharacters: 262144 })) setAddons(parsed.data.items.filter(addon => addon.enabled));
    }, () => {});
    return () => controller.abort();
  }, [api, runtime, available, addonRevision, revision]);
  const composerCapabilities = useMemo((): ComposerCapabilityProjection => {
    const groupLabel = t('Enabled add-ons');
    const rows = addons.map(addon => addonCapability({ addon, groupLabel }));
    return {
      byItemId: new Map(rows.map(row => [row.item.id, row])),
      byPluginRefId: new Map(rows.flatMap(row => row.pluginRefId ? [[row.pluginRefId, row] as const] : [])),
      groups: [
        { id: 'addons', label: groupLabel, items: rows.map(row => row.item) },
        { id: 'connections', label: t('Connections'), items: [{ ...connectAccountItem, label: t(connectAccountItem.label) }] },
      ],
    };
  }, [addons, t]);
  return { composerCapabilities, refreshAddons };
}

function addonCapability({ addon, groupLabel }: { addon: AddonSummary; groupLabel: string }): ComposerCapability {
  const row = {
    item: { id: addon.id, label: addon.name, insertText: '', kind: addon.kind, description: addon.description },
    groupId: 'addons', groupLabel,
  };
  return addon.kind === 'skill'
    ? { ...row, resolve: () => ({ kind: 'installed-skill', toolId: addon.id }) }
    : { ...row, pluginRefId: addon.id };
}
