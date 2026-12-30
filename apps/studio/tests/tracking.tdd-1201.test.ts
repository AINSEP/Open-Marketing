/** @vitest-environment jsdom */
import { createElement } from 'react';
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import { boundedJsonSchema } from '@open-marketing/contracts';
import { afterEach, expect, it } from 'vitest';
import { TrackingPage } from '../src/pages/tracking/index.js';
import { createSampleStudioApi } from '../src/shared/api/index.js';
import type { StudioApiPort } from '../src/shared/api/index.js';
import { testRuntime } from './support/runtime.js';
import { TestStudioUi } from './support/studio.js';
import { adAddons } from './support/ad-addons.js';

type Tool = NonNullable<StudioApiPort['tool']>;
const destinationUrl = 'https://owner.example/landing';
const fallbackUrl = 'https://forms.example/f/contact';
const campaign = { pluginId: 'fixture-ads', accountId: 'owner-account', vendorCampaignId: 'spring-campaign' };
const template = 'https://owner.example/landing?campaign={id}';
const output = { source: '<script>window.fixture = true;</script>', campaignUrlTemplates: [{ campaignKey: campaign, template }],
  consentBanner: { head: '<script src="/consent.js"></script>', body: '<div id="consent"></div>' } };
const readiness = { status: 'stale', heartbeatAt: 1000, fallbackUrl };
const setupInput = { destinationUrl, campaignKeys: [], consentBanner: true };
afterEach(cleanup);

function complete({ output }: { output: unknown }): Awaited<ReturnType<Tool>> {
  return { ok: true, value: { status: 'completed', output: boundedJsonSchema.parse(output) } };
}
function trackingFixture({ tool }: { tool: Tool }) {
  const host = testRuntime();
  const sample = createSampleStudioApi({ runtime: host.runtime });
  const addons = adAddons({ addons: sample.addons!, connections: [{ pluginId: campaign.pluginId, name: 'Fixture Ads', connectionId: 'main' }] });
  const api = { ...sample, addons, tool: (async input => input.call.name === 'om_measure_account_default'
    ? complete({ output: { account: null } }) : tool(input)) as Tool };
  const view = render(createElement(TrackingPage, { api: api, runtime: host.runtime }), { wrapper: TestStudioUi });
  setInput({ label: 'Destination URL', value: destinationUrl });
  return { host, view, api };
}
function setInput({ label, value }: { label: string; value: string }) {
  fireEvent.change(screen.getByLabelText(label), { target: { value } });
}
function request({ name = 'Generate setup' }: { name?: 'Generate setup' | 'Check readiness' } = {}) {
  fireEvent.click(screen.getByRole('button', { name }));
}
function checkSetup({ call, input = setupInput }: { call: Parameters<Tool>[0]['call']; input?: unknown }) {
  expect([call.name, call.input]).toEqual(['om_web_events_snippet', input]);
}
function checkReadiness({ call, fallbackSlug }: { call: Parameters<Tool>[0]['call']; fallbackSlug?: string }) {
  expect([call.name, call.input]).toEqual(['om_tracking_readiness', { destinationUrl, fallbackSlug }]);
}

it('T1 rejects partial attribution and sends exactly the completed campaign on retry', async () => {
  const accepted: unknown[] = [];
  trackingFixture({ tool: async ({ call }) => {
    checkSetup({ call, input: { ...setupInput, campaignKeys: [campaign] } });
    accepted.push(call.input);
    return complete({ output });
  } });
  const user = userEvent.setup();
  const row = within(await screen.findByRole('group', { name: 'Campaign 2' }));
  await user.click(row.getByRole('combobox', { name: 'Ad platform' }));
  await user.click(await screen.findByRole('option', { name: 'Fixture Ads' }));
  request();
  expect(screen.getByRole('alert').textContent).toBe('Enter an HTTPS destination. For each campaign, fill in all three fields or leave the row blank.');
  expect(accepted).toEqual([]);
  fireEvent.change(row.getByLabelText('Ad account number'), { target: { value: campaign.accountId } });
  fireEvent.change(row.getByLabelText('Campaign number'), { target: { value: campaign.vendorCampaignId } });
  request();
  expect((await screen.findByLabelText<HTMLTextAreaElement>('Installation source')).value).toBe(output.source);
  expect(accepted).toEqual([{ ...setupInput, campaignKeys: [campaign] }]);
});

it('T2 rejects an unsafe slug locally and uses the corrected slug on retry', async () => {
  const accepted: unknown[] = [];
  trackingFixture({ tool: async ({ call }) => {
    checkReadiness({ call, fallbackSlug: 'contact_2' });
    accepted.push(call.input);
    return complete({ output: readiness });
  } });
  setInput({ label: 'Fallback form slug (optional)', value: '../private' });
  request({ name: 'Check readiness' });
  expect(screen.getByRole('alert').textContent).toBe('Enter an HTTPS destination and a valid optional form slug.');
  expect(accepted).toEqual([]);
  setInput({ label: 'Fallback form slug (optional)', value: 'contact_2' });
  request({ name: 'Check readiness' });
  expect((await screen.findByText('Collector: stale')).textContent).toBe('Collector: stale');
  expect(accepted).toEqual([{ destinationUrl, fallbackSlug: 'contact_2' }]);
});

it('T3 aborts setup at the 25 second boundary and allows a fresh setup request', async () => {
  let pending: AbortSignal | undefined;
  const { host } = trackingFixture({ tool: ({ call, signal }) => {
    checkSetup({ call });
    if (pending) return Promise.resolve(complete({ output }));
    pending = signal;
    return new Promise((_, reject) => signal?.addEventListener('abort', () => reject(new DOMException('Daily setup timed out', 'AbortError')), { once: true }));
  } });
  request();
  await act(async () => host.advance({ ms: 24999 }));
  expect(pending?.aborted).toBe(false);
  expect(screen.getByRole('status').textContent).toBe('Checking tracking…');
  await act(async () => host.advance({ ms: 1 }));
  expect(pending?.aborted).toBe(true);
  expect(screen.getByRole('alert').textContent).toBe('Tracking request cancelled or timed out. (unavailable)');
  request();
  expect((await screen.findByLabelText<HTMLTextAreaElement>('Installation source')).value).toBe(output.source);
});

it('T4 rejects a shape-valid envelope with invalid source and renders the replacement on retry', async () => {
  let data: unknown = { ...output, source: 42 };
  trackingFixture({ tool: async ({ call }) => { checkSetup({ call }); return complete({ output: data }); } });
  request();
  expect((await screen.findByRole('alert')).textContent).toBe('Could not generate tracking setup. Check the destination and connected accounts.');
  expect(screen.queryByLabelText('Installation source')).toBeNull();
  data = output;
  request();
  expect((await screen.findByLabelText<HTMLTextAreaElement>('Installation source')).value).toBe(output.source);
});

// Regression: a setup response from a replaced API stayed active and published the previous scope's source.
it('T5 discards a previous API scope’s setup after the scope changes in flight', async () => {
  const deferred = Promise.withResolvers<Awaited<ReturnType<Tool>>>();
  const { host, view, api } = trackingFixture({ tool: ({ call }) => { checkSetup({ call }); return deferred.promise; } });
  request();
  expect(screen.getByRole('status').textContent).toBe('Checking tracking…');
  const replacement: Tool = async ({ call }) => { checkSetup({ call }); return complete({ output: { ...output, source: 'new scope' } }); };
  view.rerender(createElement(TrackingPage, { api: { ...api, tool: replacement }, runtime: host.runtime }));
  await act(async () => deferred.resolve(complete({ output })));
  expect(screen.queryByLabelText('Installation source')).toBeNull();
});

it('T6 shows collector evidence without a link or action when no fallback is published', async () => {
  trackingFixture({ tool: async ({ call }) => { checkReadiness({ call }); return complete({ output: { ...readiness, fallbackUrl: null } }); } });
  request({ name: 'Check readiness' });
  expect((await screen.findByText('Collector: stale')).getAttribute('role')).toBe('status');
  expect(screen.queryByRole('button', { name: 'Use hosted form' })).toBeNull();
  expect(screen.queryByRole('link', { name: /forms\.example/ })).toBeNull();
});

it('T7 announces busy and locks both request controls until the port settles', async () => {
  const deferred = Promise.withResolvers<Awaited<ReturnType<Tool>>>();
  trackingFixture({ tool: ({ call }) => { checkSetup({ call }); return deferred.promise; } });
  request();
  const region = screen.getByRole('region', { name: 'Tracking setup', busy: true });
  const controls = within(region);
  expect(controls.getByRole('status').textContent).toBe('Checking tracking…');
  expect(controls.getByRole('button', { name: 'Generate setup' }).matches(':disabled')).toBe(true);
  expect(controls.getByRole('button', { name: 'Check readiness' }).matches(':disabled')).toBe(true);
  await act(async () => deferred.resolve(complete({ output })));
  expect(region.getAttribute('aria-busy')).toBe('false');
  expect(controls.getByRole('button', { name: 'Check readiness' }).matches(':disabled')).toBe(false);
});

it('T8 exposes exact inert snippets and lets a keyboard user select the complete source', async () => {
  trackingFixture({ tool: async ({ call }) => { checkSetup({ call }); return complete({ output }); } });
  request();
  const source = await screen.findByLabelText<HTMLTextAreaElement>('Installation source');
  const head = screen.getByLabelText<HTMLTextAreaElement>('Consent banner head (put in <head>)');
  const body = screen.getByLabelText<HTMLTextAreaElement>('Consent banner body (put before </body>)');
  expect([source.value, head.value, body.value]).toEqual([output.source, output.consentBanner.head, output.consentBanner.body]);
  expect([source.readOnly, head.readOnly, body.readOnly]).toEqual([true, true, true]);
  expect(document.querySelector('script')).toBeNull();
  const user = userEvent.setup();
  screen.getByRole('button', { name: 'Select source to copy' }).focus();
  await user.keyboard('{Enter}');
  expect(document.activeElement).toBe(source);
  expect(source.value.slice(source.selectionStart, source.selectionEnd)).toBe(output.source);
});

it('T9 links to the exact returned fallback and selects it as the new destination', async () => {
  trackingFixture({ tool: async ({ call }) => { checkReadiness({ call }); return complete({ output: readiness }); } });
  request({ name: 'Check readiness' });
  expect((await screen.findByRole('link', { name: fallbackUrl })).getAttribute('href')).toBe(fallbackUrl);
  await userEvent.setup().click(screen.getByRole('button', { name: 'Use hosted form' }));
  expect(screen.getByLabelText<HTMLInputElement>('Destination URL').value).toBe(fallbackUrl);
  expect(screen.queryByText('Collector: stale')).toBeNull();
});

it('T10 labels the returned URL template with its plugin and campaign', async () => {
  trackingFixture({ tool: async ({ call }) => { checkSetup({ call }); return complete({ output }); } });
  request();
  const list = within(await screen.findByRole('list', { name: 'Campaign URL templates' }));
  expect(list.getByRole('listitem').textContent).toBe(`${campaign.pluginId} / ${campaign.vendorCampaignId}${template}`);
});

it('T11 surfaces noncompleted readiness as an error and accepts evidence on explicit retry', async () => {
  let completeRead = false;
  trackingFixture({ tool: async ({ call }) => {
    checkReadiness({ call });
    return completeRead ? complete({ output: readiness }) : { ok: true, value: { status: 'pending', operationId: 'pending-readiness' } };
  } });
  request({ name: 'Check readiness' });
  expect((await screen.findByRole('alert')).textContent).toBe('Tracking request unavailable. Check connections and try again. (unavailable)');
  expect(screen.queryByText(/^Collector:/)).toBeNull();
  completeRead = true;
  request({ name: 'Check readiness' });
  expect((await screen.findByText('Collector: stale')).textContent).toBe('Collector: stale');
  expect(screen.queryByRole('alert')).toBeNull();
});

it('T12 aborts active tracking I/O on unmount and clears the timer on settlement', async () => {
  let requestSignal: AbortSignal | undefined;
  const detached = Promise.withResolvers<void>();
  const { view, host } = trackingFixture({ tool: ({ call, signal }) => {
    checkReadiness({ call });
    requestSignal = signal;
    return new Promise((_, reject) => signal?.addEventListener('abort', () => {
      detached.resolve();
      reject(new DOMException('Tracking page was detached', 'AbortError'));
    }, { once: true }));
  } });
  request({ name: 'Check readiness' });
  expect(requestSignal?.aborted).toBe(false);
  view.unmount();
  expect(requestSignal?.aborted).toBe(true);
  await act(async () => detached.promise);
  expect(host.pending()).toBe(0);
});

it('T13 rejects a setup response arriving after its deadline even when the port resolves successfully', async () => {
  const deferred = Promise.withResolvers<Awaited<ReturnType<Tool>>>();
  let pending: AbortSignal | undefined;
  const { host } = trackingFixture({ tool: ({ call, signal }) => { checkSetup({ call }); pending = signal; return deferred.promise; } });
  request();
  await act(async () => {
    host.advance({ ms: 25000 });
    expect(pending?.aborted).toBe(true);
    deferred.resolve(complete({ output }));
  });
  expect(screen.getByRole('alert').textContent).toBe('Tracking request cancelled or timed out. (unavailable)');
  expect(screen.queryByLabelText('Installation source')).toBeNull();
});

it('T14 invalidates installed source when the consent preference changes and generates the replacement value', async () => {
  let banner = true;
  const manual = 'window.omGrantConsent();';
  trackingFixture({ tool: async ({ call }) => {
    checkSetup({ call, input: { ...setupInput, consentBanner: banner } });
    return complete({ output: banner ? output : { ...output, source: manual, consentBanner: { head: '', body: '' } } });
  } });
  request();
  expect((await screen.findByLabelText<HTMLTextAreaElement>('Installation source')).value).toBe(output.source);
  banner = false;
  await userEvent.setup().click(screen.getByRole('checkbox', { name: /Show OM consent banner/ }));
  expect(screen.queryByLabelText('Installation source')).toBeNull();
  request();
  expect((await screen.findByLabelText<HTMLTextAreaElement>('Installation source')).value).toBe(manual);
});

it('keeps the specific refusal returned by the tracking tool', async () => {
  trackingFixture({ tool: async ({ call }) => {
    checkSetup({ call });
    return { ok: false, error: { code: 'forbidden', message: 'Tracking setup requires workspace access.', retryable: false } };
  } });
  request();
  expect((await screen.findByRole('alert')).textContent).toBe('Tracking setup requires workspace access. (forbidden)');
});
