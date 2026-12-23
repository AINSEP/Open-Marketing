import { useI18n, type LanguageTabProps } from '@jini-ai/ui';
import { localeSchema, type Locale } from '@open-marketing/contracts';
import { useRef, useState } from 'react';
import type { StudioApiPort } from '../../../shared/api/index.js';
import type { StudioWords } from './studio-words.js';

export function useWorkspaceLanguage({ api, unavailable, words }: { api: StudioApiPort; unavailable: boolean; words: StudioWords }) {
  const { locale, setLocale } = useI18n();
  const [saving, setSaving] = useState(false);
  const [failed, setFailed] = useState(unavailable);
  const pending = useRef(false);
  const lastChoice = useRef<string>(undefined);

  /** The screen changes language only once that language's words are here. */
  const show = async (choice: { locale: Locale }) => {
    await words.load(choice);
    setLocale(choice.locale);
  };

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

  /** The failure is either the last save or, before any save, the read at start-up. */
  const reload = async () => {
    try {
      const result = await api.workspaceLanguage?.({});
      if (!result?.ok) return;
      await show(result.value);
      setFailed(false);
    } catch { /* The failure stays on screen, so the person can try again. */ }
  };
  const retry = () => { void (lastChoice.current ? select(lastChoice.current) : reload()); };

  return { select, retry, saving, failed, writable: Boolean(api.setWorkspaceLanguage) };
}
