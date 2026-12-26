import { useT } from '@jini-ai/ui';
import { Switch } from '@jini-ai/ui-kit/react';
import { useAgentBehavior } from './AgentBehaviorSettings.hooks.js';

export function AgentBehaviorSettings(props: Parameters<typeof useAgentBehavior>[0]) {
  const t = useT();
  const behavior = useAgentBehavior(props);
  return <section className="settings-card">
    <Switch label={t('Show contact email addresses')} checked={behavior.settings?.chatBehavior?.showContactEmails === true}
      disabled={!behavior.settings || behavior.pending} onCheckedChange={behavior.toggle} />
    {behavior.failed && <p role="status">{t('Not saved. Try again.')}</p>}
  </section>;
}
