import { useEffect, useState } from 'react';
import { copyToClipboard, useT } from '@jini-ai/ui';
import { readMessageConnections, type MessageConnection } from '../addons/index.js';
import type { SettingsHost } from './forms-settings.hooks.js';

const labels: Readonly<Record<string, string>> = { sms: 'SMS', whatsapp: 'WhatsApp' };

export function useMessagingSenders(host: SettingsHost) {
  const [result, setResult] = useState<Awaited<ReturnType<typeof readMessageConnections>> | null>(null);
  useEffect(() => {
    const active = host.runtime.abort();
    setResult(null);
    void readMessageConnections({ ...host, signal: active.signal }).then(value => {
      if (!active.signal.aborted) setResult(value);
    });
    return () => active.abort();
  }, [host.api, host.runtime]);
  return { loading: result === null, error: result?.ok === false, senders: result?.ok ? result.value : [] };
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
