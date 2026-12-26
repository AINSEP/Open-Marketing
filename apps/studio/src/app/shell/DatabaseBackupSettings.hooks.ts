import { useEffect, useState, type ChangeEvent, type FormEvent } from 'react';
import type { DatabaseBackupView } from '@open-marketing/contracts';
import type { StudioApiPort, StudioRuntime } from '../../shared/api/index.js';

export type BackupApi = NonNullable<StudioApiPort['databaseBackup']>;

export function useDatabaseBackup({ api, runtime }: { api: BackupApi; runtime: StudioRuntime }) {
  const [view, setView] = useState<DatabaseBackupView>();
  const [loadFailed, setLoadFailed] = useState(false);
  const [saveFailed, setSaveFailed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    const controller = runtime.abort();
    void api.read({ signal: controller.signal }).then(result => {
      if (controller.signal.aborted) return;
      setLoadFailed(!result.ok);
      if (result.ok) setView(result.value);
    }, () => { if (!controller.signal.aborted) setLoadFailed(true); });
    return () => controller.abort();
  }, [api, runtime, attempt]);

  async function save(settings: Parameters<BackupApi['write']>[0]) {
    setBusy(true);
    setSaveFailed(false);
    try {
      const result = await api.write(settings);
      if (result.ok) setView(result.value);
      else setSaveFailed(true);
    } catch { setSaveFailed(true); }
    finally { setBusy(false); }
  }

  function refresh() {
    setLoadFailed(false);
    setAttempt(value => value + 1);
  }

  return { view, loadFailed, saveFailed, busy, save, refresh };
}

export function useBackupForm({ view, save }: { view: DatabaseBackupView; save: ReturnType<typeof useDatabaseBackup>['save'] }) {
  const [enabled, setEnabled] = useState(view.enabled);
  const [keep, setKeep] = useState(String(view.keep));
  return {
    enabled, keep,
    changeEnabled: (event: ChangeEvent<HTMLInputElement>) => setEnabled(event.currentTarget.checked),
    changeKeep: (event: ChangeEvent<HTMLInputElement>) => setKeep(event.currentTarget.value),
    submit: (event: FormEvent<HTMLFormElement>) => { event.preventDefault(); void save({ enabled, keep: Number(keep) }); },
  };
}
