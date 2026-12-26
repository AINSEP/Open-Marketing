import { useState, type ChangeEvent, type FormEvent } from 'react';
import type { DatabaseBackupView } from '@open-marketing/contracts';
import type { StudioApiPort } from '../../shared/api/index.js';

export type BackupApi = NonNullable<StudioApiPort['databaseBackup']>;

export function useBackupForm({ view, save }: { view: DatabaseBackupView; save: (input: Parameters<BackupApi['write']>[0]) => Promise<void> }) {
  const [enabled, setEnabled] = useState(view.enabled);
  const [keep, setKeep] = useState(String(view.keep));
  return {
    enabled, keep,
    changeEnabled: (event: ChangeEvent<HTMLInputElement>) => setEnabled(event.currentTarget.checked),
    changeKeep: (event: ChangeEvent<HTMLInputElement>) => setKeep(event.currentTarget.value),
    submit: (event: FormEvent<HTMLFormElement>) => { event.preventDefault(); void save({ enabled, keep: Number(keep) }); },
  };
}
