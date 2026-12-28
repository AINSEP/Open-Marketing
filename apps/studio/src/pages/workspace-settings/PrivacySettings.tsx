import { useT } from '@jini-ai/ui';
import { Button, TextField } from '@jini-ai/ui-kit/react';
import type { StudioApiPort, StudioRuntime } from '../../shared/api/index.js';
import { erasurePhase, requestErasurePrompt, usePrivacySettings } from './privacy-settings.hooks.js';

export function PrivacySettings({ api, runtime, openPrompt }: { api: StudioApiPort; runtime: StudioRuntime; openPrompt(input: { text: string }): void }) {
  const t = useT();
  const view = usePrivacySettings({ api, runtime });
  const open = requestErasurePrompt({ openPrompt, text: t('Help me find a contact and prepare a request to erase their personal data for my review.') });
  return <section className="settings-card" aria-label={t('Privacy')}>
    <Button variant="danger" onPress={open}>{t('Request data erasure')}</Button>
    <p>{t('Find the contact in chat and review the erasure request before it starts.')}</p>
    <TextField label={t('Erasure request ID')} value={view.input} onValueChange={view.change} disabled={view.busy} />
    <Button variant="secondary" onPress={view.check} pending={view.busy} disabled={!view.valid}>{t('Check status')}</Button>
    {view.error && <p role="alert">{t('Erasure status unavailable. Check the request ID and try again.')}</p>}
    {view.request && <div role="status">
      <h3>{t(erasurePhase({ request: view.request }))}</h3>
      <p>{view.request.summary.state}</p>
      <p>{view.request.summary.note}</p>
    </div>}
  </section>;
}
