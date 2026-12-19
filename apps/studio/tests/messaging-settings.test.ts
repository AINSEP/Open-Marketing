/** @vitest-environment jsdom */
import { createElement } from 'react';
import { cleanup, render, screen, within } from '@testing-library/react';
import { afterEach, expect, it } from 'vitest';
import { MessagingSettings } from '../src/pages/workspace-settings/index.js';
import { createSampleStudioApi } from '../src/shared/api/index.js';
import type { StudioApiPort } from '../src/shared/api/index.js';
import { testRuntime } from './support/runtime.js';

afterEach(cleanup);

it('shows the connected email sender and the separate opt-out setup for SMS and WhatsApp', async () => {
  const { runtime } = testRuntime();
  const sample = createSampleStudioApi({ runtime });
  const tool: NonNullable<StudioApiPort['tool']> = async () => ({ ok: true, value: { status: 'completed', output: { items: [
    { channel: 'sms', pluginId: 'text', connectionId: 'text-profile', accountId: 'text-sender', inboundWebhookUrl: 'https://forms.example.test/stop' },
    { channel: 'whatsapp', pluginId: 'message', connectionId: 'message-profile', accountId: 'chat-sender', inboundWebhookUrl: null },
  ] } } });
  const api: StudioApiPort = { ...sample, tool, addons: { ...sample.addons!,
    async mailProviderSettings() { return { ok: true, value: { selected: 'mail', alertFrom: 'updates@example.test',
      candidates: [{ pluginId: 'mail', label: 'Example Mail', status: 'connected' }] } }; },
  } };
  render(createElement(MessagingSettings, { api, runtime }));
  const email = await screen.findByRole<HTMLInputElement>('textbox', { name: 'From address' });
  expect(email.value).toBe('updates@example.test');
  const sms = await screen.findByRole('region', { name: 'SMS text-sender' });
  expect(within(sms).getByText('https://forms.example.test/stop').textContent).toBe('https://forms.example.test/stop');
  const chat = screen.getByRole('region', { name: 'WhatsApp chat-sender' });
  expect(within(chat).getByText('No opt-out address is available for this sender.').textContent).toBe('No opt-out address is available for this sender.');
  expect(screen.getByRole('link', { name: 'Open Forms' }).getAttribute('href')).toBe('#/settings/forms');
});
