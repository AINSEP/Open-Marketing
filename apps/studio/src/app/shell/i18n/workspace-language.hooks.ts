import { useI18n, type LanguageTabProps } from '@jini-ai/ui';
import { localeSchema } from '@open-marketing/contracts';
import { useRef, useState } from 'react';
import type { StudioApiPort } from '../../../shared/api/index.js';

export function useWorkspaceLanguage({ api, unavailable }: { api: StudioApiPort; unavailable: boolean }) {
  const { locale, setLocale } = useI18n();
  const [saving, setSaving] = useState(false);
  const [failed, setFailed] = useState(unavailable);
  const pending = useRef(false);

  // LanguageTab calls this with the tile's code. Apply only the acknowledged server value.
  const select: LanguageTabProps['onSelectLocale'] = async code => {
    const selected = localeSchema.safeParse(code);
    if (!api.setWorkspaceLanguage || pending.current || !selected.success) return;
    if (selected.data === locale && !failed) return;
    pending.current = true;
    setSaving(true);
    setFailed(false);
    try {
      const result = await api.setWorkspaceLanguage({ locale: selected.data });
      if (result.ok) setLocale(result.value.locale);
      else setFailed(true);
    } catch { setFailed(true); }
    finally {
      pending.current = false;
      setSaving(false);
    }
  };

  return { select, saving, failed, writable: Boolean(api.setWorkspaceLanguage) };
}
