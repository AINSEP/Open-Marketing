/** @vitest-environment jsdom */
import { createElement, useLayoutEffect } from 'react';
import { act, cleanup, render, renderHook, screen, waitFor, within } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { MessagingSettings } from '../src/pages/addons/index.js';
import { createSampleStudioApi } from '../src/shared/api/index.js';
import type { StudioApiPort } from '../src/shared/api/index.js';
import { useMessagingSenders } from '../src/pages/addons/model/messaging-settings.hooks.js';
import { testStudio } from './support/studio.js';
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

it('says the mail provider did not load and offers Try again instead of an empty form', async () => {
  const { runtime } = testRuntime();
  const sample = createSampleStudioApi({ runtime });
  const api: StudioApiPort = { ...sample, addons: { ...sample.addons!,
    async mailProviderSettings() { return { ok: false, error: { code: 'unavailable', message: 'Down', retryable: true } }; },
  } };
  render(createElement(MessagingSettings, { api, runtime }));
  const card = within(await screen.findByRole('region', { name: 'Mail provider' }));
  expect((await card.findByRole('alert')).textContent).toBe('Could not load the mail provider.');
  expect(card.getByRole('button', { name: 'Try again' })).toBeTruthy();
  expect(card.queryByRole('textbox', { name: 'From address' })).toBeNull();
});

function senderResponse({ accountId }: { accountId: string }): Awaited<ReturnType<NonNullable<StudioApiPort['tool']>>> {
  return { ok: true, value: { status: 'completed', output: { items: [{
    pluginId: 'fixture-plugin', connectionId: 'fixture-connection', accountId, channel: 'sms', inboundWebhookUrl: null,
  }] } } };
}

it('never renders the previous server’s senders when switching ports or retrying', async () => {
  const { props: { api, runtime } } = testStudio();
  const commits: Array<string | undefined> = [];
  const first = vi.fn(async () => senderResponse({ accountId: 'first' }));
  const next = vi.fn(async () => senderResponse({ accountId: 'next' }));
  const view = renderHook(({ host }: { host: StudioApiPort }) => {
    const senders = useMessagingSenders({ api: host, runtime });
    const accountId = senders.senders[0]?.accountId;
    useLayoutEffect(() => { commits.push(accountId); });
    return senders;
  }, { initialProps: { host: { ...api, tool: first } } });
  await waitFor(() => expect(view.result.current.senders[0]?.accountId).toBe('first'));
  commits.length = 0;
  view.rerender({ host: { ...api, tool: next } });
  expect(commits[0]).toBeUndefined();
  await waitFor(() => expect(view.result.current.senders[0]?.accountId).toBe('next'));
  commits.length = 0;
  act(() => view.result.current.retry());
  expect(commits[0]).toBeUndefined();
  await waitFor(() => expect(view.result.current.senders[0]?.accountId).toBe('next'));
  expect(first).toHaveBeenCalledOnce();
  expect(next).toHaveBeenCalledTimes(2);
});

it('hides the previous mail address immediately when the server changes', async () => {
  const { runtime } = testRuntime();
  const sample = createSampleStudioApi({ runtime });
  const host = ({ alertFrom }: { alertFrom: string }): StudioApiPort => ({ ...sample, addons: { ...sample.addons!,
    async mailProviderSettings() { return { ok: true, value: { selected: null, alertFrom, candidates: [] } }; },
  } });
  const view = render(createElement(MessagingSettings, { api: host({ alertFrom: 'first@example.test' }), runtime }));
  await screen.findByDisplayValue('first@example.test');
  view.rerender(createElement(MessagingSettings, { api: host({ alertFrom: 'next@example.test' }), runtime }));
  expect(screen.queryByDisplayValue('first@example.test')).toBeNull();
  expect(screen.getByRole<HTMLButtonElement>('button', { name: 'Save mail provider' }).disabled).toBe(true);
  await screen.findByDisplayValue('next@example.test');
});

it('offers retry when the mail reader throws before returning a promise', async () => {
  const { runtime } = testRuntime();
  const sample = createSampleStudioApi({ runtime });
  const api: StudioApiPort = { ...sample, addons: { ...sample.addons!,
    mailProviderSettings() { throw new Error('offline'); },
  } };
  render(createElement(MessagingSettings, { api, runtime }));
  const card = within(screen.getByRole('region', { name: 'Mail provider' }));
  expect(await card.findByRole('button', { name: 'Try again' })).toBeTruthy();
});
