import { useI18n, type LanguageTabProps } from '@jini-ai/ui';
import { localeSchema, type Locale } from '@open-marketing/contracts';
import { useCallback, useEffect, useRef, useState } from 'react';
import type { StudioApiPort, StudioRuntime } from '../../../shared/api/index.js';
import { useProjectionRevision } from '../../../shared/api/projections.js';
import type { StudioWords } from './studio-words.js';

export function useWorkspaceLanguage({ api, runtime, unavailable, words }: {
  api: StudioApiPort; runtime: StudioRuntime; unavailable: boolean; words: StudioWords;
}) {
  const { locale, setLocale } = useI18n();
  const [saving, setSaving] = useState(false);
  const [failed, setFailed] = useState(unavailable);
  const revision = useProjectionRevision({ revisions: api.projections, projection: 'language' });
  const [readAttempt, setReadAttempt] = useState(0);
  const handledRead = useRef({ revision: 0, readAttempt: 0 });
  const pending = useRef(false);
  const lastChoice = useRef<string>(undefined);

  /** The screen changes language only once that language's words are here. */
  const show = useCallback(async (choice: { locale: Locale }, { signal }: { signal?: AbortSignal } = {}) => {
    await words.load(choice);
    if (!signal?.aborted) setLocale(choice.locale);
  }, [words, setLocale]);

  useEffect(() => {
    if (saving || (handledRead.current.revision === revision && handledRead.current.readAttempt === readAttempt)) return;
    const controller = runtime.abort();
    lastChoice.current = undefined;
    async function reload() {
      const { signal } = controller;
      const loaded = await reloadLanguage({ api, signal, show });
      if (signal.aborted) return;
      handledRead.current = { revision, readAttempt };
      setFailed(!loaded);
    }
    void reload();
    return () => controller.abort();
  }, [api, runtime, revision, readAttempt, saving, show]);

  // LanguageTab calls this with the tile's code. Apply only the acknowledged server value.
  const select: LanguageTabProps['onSelectLocale'] = async code => {
    const selected = localeSchema.safeParse(code);
    if (!api.setWorkspaceLanguage || pending.current || !selected.success) return;
    if (selected.data === locale && !failed) return;
    pending.current = true;
    lastChoice.current = selected.data;
    setSaving(true);
    setFailed(false);
    try {
      const result = await api.setWorkspaceLanguage({ locale: selected.data });
      if (result.ok) await show(result.value);
      else setFailed(true);
    } catch { setFailed(true); }
    finally {
      pending.current = false;
      setSaving(false);
    }
  };

  const retry = () => {
    if (lastChoice.current) void select(lastChoice.current);
    else setReadAttempt(value => value + 1);
  };

  return { select, retry, saving, failed, writable: Boolean(api.setWorkspaceLanguage) };
}

async function reloadLanguage({ api, signal, show }: {
  api: StudioApiPort; signal: AbortSignal;
  show(choice: { locale: Locale }, options: { signal: AbortSignal }): Promise<void>;
}): Promise<boolean> {
  try {
    const result = await api.workspaceLanguage?.({ signal });
    if (signal.aborted || !result?.ok) return false;
    await show(result.value, { signal });
    return true;
  } catch { /* Keep the current language if the replacement fails to load. */ return false; }
}
