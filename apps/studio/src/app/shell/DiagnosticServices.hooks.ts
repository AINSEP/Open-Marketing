import { useEffect, useState } from 'react';
import { useProviderSettingsFocus, type ProviderSettingsCard, type ProviderSettingsController } from '@jini-ai/plugins/react/PluginProviderSettingsDialog';
import { useT } from '@jini-ai/ui';
import type { StudioApiPort, StudioRuntime } from '../../shared/api/index.js';
import { integrationSummarySchema } from '@open-marketing/contracts';
import { useAddonOperation } from '../../shared/api/addon-operation.hooks.js';
import { saveKey } from '../../widgets/om-chat/index.js';
import { filledValues, readDiagnosticServices, settingsCard, type DiagnosticService } from './diagnostic-services.rules.js';

export type ServicesHost = { api: StudioApiPort; runtime: StudioRuntime };

export function useDiagnosticServices({ api, runtime }: ServicesHost) {
  const [services, setServices] = useState<DiagnosticService[]>();
  const [attempt, setAttempt] = useState(0);
  const [failedAttempt, setFailedAttempt] = useState<number>();
  const operation = useAddonOperation({ api, runtime });
  const [open, setOpen] = useState<DiagnosticService>();
  useEffect(() => {
    const addons = api.addons;
    if (!addons) return;
    const controller = runtime.abort();
    void readDiagnosticServices({ addons, signal: controller.signal }).then(
      found => { if (!controller.signal.aborted) setServices(found); },
      () => { if (!controller.signal.aborted) setFailedAttempt(attempt); });
    return () => controller.abort();
  }, [api, attempt, runtime]);
  const reload = () => setAttempt(current => current + 1);
  const close = () => setOpen(undefined);
  const saved = () => { setOpen(undefined); reload(); };
  /** The same tool the Integrations page runs, so the disconnect is carded and audited as there. */
  async function turnOff(service: DiagnosticService) {
    for (const { connectionId } of service.row.connections.filter(item => item.status === 'saved')) {
      const result = await operation.run({ name: 'integrations_disconnect', input: { connectionId }, schema: integrationSummarySchema });
      if (!result.ok) { setFailedAttempt(attempt); return; }
    }
    reload();
  }
  return { services, failed: failedAttempt === attempt, open, setOpen, close, saved, reload, turnOff };
}

function useProviderFocus({ card, fieldId }: { card: ProviderSettingsCard | null; fieldId: string }) {
  useProviderSettingsFocus({ card, fieldId, document });
}

/** Binds Jini's settings card to the sealed credential route. */
export function useServiceSettings({ api, runtime, service }: ServicesHost & { service: DiagnosticService }) {
  const t = useT();
  const [values, setValues] = useState<Record<string, string>>({});
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const setValue = ({ name, value }: { name: string; value: string }) => setValues(current => ({ ...current, [name]: value }));
  async function save(): Promise<boolean> {
    setSaving(true);
    setError(null);
    const { ok: stored } = await saveKey({ api, addons: api.addons!, runtime, row: service.row, values: filledValues({ values }), signal: runtime.abort().signal })
      .catch(() => /* The caller reports an unconfirmed save, because an error here can echo input. */ ({ ok: false }));
    setSaving(false);
    if (!stored) setError(t('Could not save. Check the values and try again.'));
    return stored;
  }
  const controller: ProviderSettingsController = { card: settingsCard({ card: service.row.card }), values, setValue, save,
    // Jini words the card for a site; this app keeps the key on this computer.
    useSavedKey: async () => false, saving, error, t: key => t(key === 'Saved for this site' ? 'Saved on this computer' : key) };
  const useSettings = () => controller;
  return { useSettings, useProviderFocus };
}
