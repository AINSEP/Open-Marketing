import { Button, Spinner } from '@jini-ai/ui-kit/react';
import { useT } from '@jini-ai/ui';
import { LoadFailureNotice } from '@jini-ai/ui/panel-kit';
import { MailProviderCard } from './IntegrationsPage.js';
import { useMailProvider, type IntegrationsPageProps } from '../model/integrations.hooks.js';
import type { MessageConnection } from '../model/message-composer.hooks.js';
import { useMessagingSender, useMessagingSenders } from '../model/messaging-settings.hooks.js';

export function MessagingSettings(props: IntegrationsPageProps) {
  const t = useT();
  const mail = useMailProvider(props);
  const messaging = useMessagingSenders(props);
  return <>
    <section className="settings-card messaging-card" data-shell-surface="card" aria-label={t('Email sender')}>
      <h2>{t('Email sender')}</h2>
      <p>{t('Choose the address that sends your workspace emails.')}</p>
      <MailProviderCard mail={mail} showEmpty embedded />
      <a href="#/addons/agent-plugins">{t('Manage sender connections')}</a>
    </section>
    <section className="settings-card messaging-card" data-shell-surface="card" aria-label={t('Consent and opt-outs')}>
      <h2>{t('Consent and opt-outs')}</h2>
      <p>{t('Ask each person if they want marketing messages on that channel. Open Marketing checks their saved permission before sending SMS or WhatsApp messages and blocks messages when someone opts out.')}</p>
      <a href="#/settings/forms">{t('Open Forms')}</a>
    </section>
    <section className="settings-card messaging-card" data-shell-surface="card" aria-label={t('SMS and WhatsApp senders')}>
      <h2>{t('SMS and WhatsApp senders')}</h2>
      {messaging.loading && <Spinner label={t('Loading senders…')} />}
      {messaging.error && <LoadFailureNotice retryLabel={t('Try again')} retryingLabel={t('Trying again…')} message={t('Could not load SMS and WhatsApp senders.')} retrying={messaging.reading} onRetry={messaging.retry} />}
      {!messaging.loading && !messaging.error && !messaging.senders.length && <p>{t('No SMS or WhatsApp senders are connected.')}</p>}
      {messaging.senders.map(renderSender)}
    </section>
  </>;
}

function renderSender(sender: MessageConnection) {
  return <MessagingSender key={sender.pluginId + '/' + sender.connectionId + '/' + sender.accountId} sender={sender} />;
}

function MessagingSender({ sender }: { sender: MessageConnection }) {
  const t = useT();
  const view = useMessagingSender(sender);
  return <section aria-label={view.label}>
    <h3>{view.label}</h3>
    {sender.inboundWebhookUrl ? <div data-agent-private="true">
      <p>{t('Add this address in your messaging service so Open Marketing receives opt-out requests.')}</p>
      <code>{sender.inboundWebhookUrl}</code>
      <Button variant="secondary" onPress={view.copy}>{t('Copy opt-out address')}</Button>
      {view.notice && <p role="status">{view.notice}</p>}
    </div> : <p>{t('No opt-out address is available for this sender.')}</p>}
  </section>;
}
