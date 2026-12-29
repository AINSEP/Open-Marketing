import { useEffect, useState, type ChangeEvent, type FormEvent } from 'react';
import { defaultRecordTableLimitMb, defaultRecordTotalLimitMb, type DiagnosticRetentionSettings, type Outcome } from '@open-marketing/contracts';
import type { StudioRuntime } from '../../shared/api/index.js';

/** The server takes these writes only from a signed-in owner, so that refusal needs its own words: trying again cannot help. */
export type SaveFailureReason = 'signed_out' | 'failed';

export function useLocalStorageSettings<T extends { enabled: boolean }, V>({ api, runtime }: {
  api: { read(input: { signal: AbortSignal }): Promise<Outcome<V>>; write(input: T): Promise<Outcome<V>> };
  runtime: StudioRuntime;
}) {
  const [view, setView] = useState<V>();
  const [failedAttempt, setFailedAttempt] = useState<number>();
  const [saveFailure, setSaveFailure] = useState<SaveFailureReason>();
  const [busy, setBusy] = useState(false);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    const controller = runtime.abort();
    void api.read({ signal: controller.signal }).then(result => {
      if (controller.signal.aborted) return;
      setFailedAttempt(result.ok ? undefined : attempt);
      if (result.ok) setView(result.value);
    }, () => { if (!controller.signal.aborted) setFailedAttempt(attempt); });
    return () => controller.abort();
  }, [api, runtime, attempt]);

  async function save(settings: T) {
    setBusy(true);
    setSaveFailure(undefined);
    try {
      const result = await api.write(settings);
      if (result.ok) setView(result.value);
      else setSaveFailure(result.error.code === 'unauthenticated' ? 'signed_out' : 'failed');
    } catch { setSaveFailure('failed'); }
    finally { setBusy(false); }
  }

  function refresh() {
    setAttempt(value => value + 1);
  }

  // A failure belongs to the read that hit it, so a refresh clears it.
  return { view, loadFailed: failedAttempt === attempt, saveFailure, busy, save, refresh };
}

export function useAgeSettings({ view, save }: { view: DiagnosticRetentionSettings; save(input: DiagnosticRetentionSettings): Promise<void> }) {
  const [enabled, setEnabled] = useState(view.enabled);
  const [days, setDays] = useState(String(view.days));
  const [failureNotices, setFailureNotices] = useState(view.failureNotices ?? true);
  const [recordsEnabled, setRecordsEnabled] = useState(view.recordsEnabled ?? true);
  const [recordsDays, setRecordsDays] = useState(String(view.recordsDays ?? 60));
  const [recordTableLimitMb, setRecordTableLimitMb] = useState(String(view.recordTableLimitMb ?? defaultRecordTableLimitMb));
  const [recordTotalLimitMb, setRecordTotalLimitMb] = useState(String(view.recordTotalLimitMb ?? defaultRecordTotalLimitMb));
  return {
    enabled, days, failureNotices, recordsEnabled, recordsDays, recordTableLimitMb, recordTotalLimitMb,
    changeRecordTableLimit: (event: ChangeEvent<HTMLInputElement>) => setRecordTableLimitMb(event.currentTarget.value),
    changeRecordTotalLimit: (event: ChangeEvent<HTMLInputElement>) => setRecordTotalLimitMb(event.currentTarget.value),
    changeRecordsEnabled: (event: ChangeEvent<HTMLInputElement>) => setRecordsEnabled(event.currentTarget.checked),
    changeRecordsDays: (event: ChangeEvent<HTMLInputElement>) => setRecordsDays(event.currentTarget.value),
    changeFailureNotices: (event: ChangeEvent<HTMLInputElement>) => setFailureNotices(event.currentTarget.checked),
    changeEnabled: (event: ChangeEvent<HTMLInputElement>) => setEnabled(event.currentTarget.checked),
    changeDays: (event: ChangeEvent<HTMLInputElement>) => setDays(event.currentTarget.value),
    submit: (event: FormEvent<HTMLFormElement>) => { event.preventDefault(); void save({ enabled, days: Number(days), failureNotices, recordsEnabled, recordsDays: Number(recordsDays),
      recordTableLimitMb: Number(recordTableLimitMb), recordTotalLimitMb: Number(recordTotalLimitMb) }); },
  };
}
