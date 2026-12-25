import { useEffect, useState } from 'react';
import { copyToClipboard, useT } from '@jini-ai/ui';
import { readMessageConnections, type MessageConnection } from './message-composer.hooks.js';
import type { IntegrationsPageProps } from './integrations.hooks.js';

const labels: Readonly<Record<string, string>> = { sms: 'SMS', whatsapp: 'WhatsApp' };

export function useMessagingSenders(host: IntegrationsPageProps) {
  const [result, setResult] = useState<Awaited<ReturnType<typeof readMessageConnections>> | null>(null);
  const [reading, setReading] = useState(false);
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    const active = host.runtime.abort();
    setReading(true);
    setResult(previous => previous?.ok === false ? previous : null);
    void readMessageConnections({ ...host, signal: active.signal }).then(value => {
      if (!active.signal.aborted) { setResult(value); setReading(false); }
    });
    return () => active.abort();
  }, [host.api, host.runtime, attempt]);
  const retry = () => setAttempt(current => current + 1);
  return { retry, reading, loading: result === null, error: result?.ok === false, senders: result?.ok ? result.value : [] };
}

export function useMessagingSender(sender: MessageConnection) {
  const t = useT();
  const [notice, setNotice] = useState('');
  const channel = labels[sender.channel] ?? sender.channel;
  async function copy() {
    if (sender.inboundWebhookUrl) setNotice(await copyToClipboard({ text: sender.inboundWebhookUrl }) ? t('Address copied.') : t('Select the address to copy it.'));
  }
  return { label: channel + ' ' + sender.accountId, notice, copy };
}
