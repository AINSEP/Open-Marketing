import { useRetryRecoveredRead } from './read-recovery.hooks.js';
import { useEffect, useMemo, useState } from 'react';
import { copyToClipboard, useT } from '@jini-ai/ui';
import { readMessageConnections, type MessageConnection } from './message-composer.hooks.js';
import type { IntegrationsPageProps } from './integrations.hooks.js';

const labels: Readonly<Record<string, string>> = { sms: 'SMS', whatsapp: 'WhatsApp' };

export function useMessagingSenders(host: IntegrationsPageProps) {
  const { api, runtime } = host;
  const [attempt, setAttempt] = useState(0);
  const request = useMemo(() => ({ api, runtime, attempt }), [api, runtime, attempt]);
  const [response, setResponse] = useState<{ request: typeof request; result: Awaited<ReturnType<typeof readMessageConnections>> }>();
  useEffect(() => {
    const active = request.runtime.abort();
    void readMessageConnections({ api: request.api, runtime: request.runtime, signal: active.signal }).then(result => {
      if (!active.signal.aborted) setResponse({ request, result });
    });
    return () => active.abort();
  }, [request]);
  const reading = response?.request !== request;
  // A failed read stays on screen while it is read again, so Try again keeps its place and focus.
  const failedBefore = response?.request.api === api && response.request.runtime === runtime && !response.result.ok;
  const result = response && (!reading || failedBefore) ? response.result : null;
  const retry = () => setAttempt(current => current + 1);
  // busy follows the read itself: the last failure stays on screen while it is read again.
  useRetryRecoveredRead({ ...host, busy: reading, failed: result?.ok === false, retry });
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
