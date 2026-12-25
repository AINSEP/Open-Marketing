import { useEffect, useState, type ChangeEvent } from 'react';
import type { BudgetAlertSettings } from '@open-marketing/contracts';
import type { SettingsHost } from './forms-settings.hooks.js';

/** The saved link is never read back; the field holds only what the user is typing now. */
export function useBudgetAlertSettings(host: SettingsHost) {
  const [settings, setSettings] = useState<BudgetAlertSettings | null>(null);
  const [attempt, setAttempt] = useState(0);
  const [link, setLink] = useState('');
  const [busy, setBusy] = useState(false);
  const [reading, setReading] = useState(false);
  const [loadFailed, setLoadFailed] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    if (!host.api.budgetAlerts) return;
    const active = host.runtime.abort();
    setReading(true);
    void host.api.budgetAlerts.read({ signal: active.signal }).then(result => {
      if (active.signal.aborted) return;
      setReading(false);
      setLoadFailed(!result.ok);
      if (result.ok) setSettings(result.value);
    }, () => {
      if (active.signal.aborted) return;
      setReading(false);
      setLoadFailed(true);
    });
    return () => active.abort();
  }, [host.api, host.runtime, attempt]);

  async function save(input: { pauseOnAlert: boolean } | { notificationLink: string | null }) {
    const api = host.api.budgetAlerts;
    if (!api || busy) return;
    setBusy(true); setError('');
    const result = 'pauseOnAlert' in input ? await api.setSwitch({ request: input }) : await api.setLink({ request: input });
    setBusy(false);
    if (result.ok) { setSettings(result.value); setLink(''); return; }
    setError(result.error.code === 'invalid_input' && 'notificationLink' in input
      ? 'That link does not work here. Use a Slack or Discord webhook link.' : 'Could not save that change. Try again.');
  }

  return { settings, link, busy, error, reading, loadFailed,
    retry: () => setAttempt(current => current + 1),
    changeSwitch: ({ checked }: { checked: boolean }) => { void save({ pauseOnAlert: checked }); },
    changeLink: (event: ChangeEvent<HTMLInputElement>) => setLink(event.target.value),
    saveLink: () => { void save({ notificationLink: link.trim() }); },
    removeLink: () => { void save({ notificationLink: null }); },
    canSave: !busy && link.trim().length > 0 };
}
