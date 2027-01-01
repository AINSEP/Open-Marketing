import { useEffect, useRef, useState, type FormEvent } from 'react';
import type { ObservabilityExportSettings } from '@jini-ai/core/contracts/observability-module';
import { diagnosticExportSettingsSchema, type DiagnosticExportView } from '@open-marketing/contracts';
import type { StudioApiPort, StudioRuntime } from '../../shared/api/index.js';

export type ExportApi = NonNullable<StudioApiPort['diagnosticExport']>;

export function useDiagnosticExportSettings({ api, runtime }: { api: Pick<ExportApi, 'read' | 'write'>; runtime: Pick<StudioRuntime, 'abort'> }) {
  const [view, setView] = useState<DiagnosticExportView>();
  const [attempt, setAttempt] = useState(0);
  const [failedAttempt, setFailedAttempt] = useState<number>();

  useEffect(() => {
    const controller = runtime.abort();
    void api.read({ signal: controller.signal }).then(result => {
      if (controller.signal.aborted) return;
      if (result.ok) setView(result.value);
      else setFailedAttempt(attempt);
    }, () => { if (!controller.signal.aborted) setFailedAttempt(attempt); });
    return () => controller.abort();
  }, [api, attempt, runtime]);

  const pending = useRef<Promise<void> | null>(null);
  function onSave(settings: ObservabilityExportSettings) {
    pending.current ??= write(settings).finally(() => { pending.current = null; });
    return pending.current;
  }

  async function write(settings: ObservabilityExportSettings) {
    const result = await api.write(diagnosticExportSettingsSchema.parse(settings));
    if (!result.ok) throw new Error(result.error.message);
    setView(result.value);
  }

  function retry() { setAttempt(value => value + 1); }
  const endpoint = view?.settings.enabled ? view.settings.target.endpoint : '';
  return { view, endpoint, failed: failedAttempt === attempt, onSave, retry };
}

export function useExportCredentialForm({ api }: { api: Pick<ExportApi, 'storeCredential'> }) {
  const [status, setStatus] = useState<'saving' | 'saved' | 'failed'>();
  const saving = useRef(false);
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (saving.current) return;
    const form = event.currentTarget;
    const data = new FormData(form);
    const secret = form.elements.namedItem('value') as HTMLInputElement;
    secret.value = '';
    saving.current = true;
    setStatus('saving');
    try {
      const result = await api.storeCredential({ endpoint: String(data.get('endpoint')), ref: String(data.get('ref')), value: String(data.get('value')) });
      setStatus(result.ok ? 'saved' : 'failed');
    } catch { setStatus('failed'); }
    finally { saving.current = false; }
  }
  return { status, submit };
}
