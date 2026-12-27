/** @vitest-environment jsdom */
import { addonCall, completedTool } from './support/addon-calls.js';
import { createElement } from 'react';
import { act, cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { renderWithStudioUi as render } from './support/render.js';
import { userEvent } from '@testing-library/user-event';
import { afterEach, expect, it, vi } from 'vitest';
import { AgentPluginsPage } from '../src/pages/addons/index.js';
import { createHttpStudioApi, createSampleStudioApi } from '../src/shared/api/index.js';
import type { StudioApiPort } from '../src/shared/api/index.js';
import { sampleCredentialCards } from '../src/shared/api/sample-data.js';
import { testRuntime } from './support/runtime.js';
import { screenDriver } from './support/page-driver.js';

type Addons = NonNullable<StudioApiPort['addons']>;
const pluginId = 'sample-key-service';
const connectionId = 'owner-token';
const connectName = 'Connect Sample key service';
const oauthPortError = { code: 'unavailable', message: 'Fixture is temporarily offline', retryable: true } as const;
afterEach(() => { cleanup(); sessionStorage.clear(); window.history.replaceState(null, '', '/'); });

async function fixture() {
  const host = testRuntime();
  const api = createSampleStudioApi({ runtime: host.runtime });
  const addons = api.addons!;
  expect(await addons.connect({ request: { pluginId, connectionId, plaintext: 'sample-test-token' } })).toEqual({
    ok: true, value: { pluginId, connectionId, status: 'saved' },
  });
  return { host, api, addons };
}
async function openConnection(user: ReturnType<typeof userEvent.setup>) {
  const connect = await screen.findByRole('button', { name: connectName });
  await user.click(connect);
  expect(connect.getAttribute('aria-expanded')).toBe('true');
  return within(screen.getByRole('listitem', { name: 'Sample key service' }));
}
async function openAdvanced(user: ReturnType<typeof userEvent.setup>) {
  await user.click(await screen.findByRole('tab', { name: 'Advanced' }));
  return within(screen.getByRole('tabpanel', { name: 'Advanced' }));
}

it('I1 announces loading credential choices then explains that the saved service has no setup options', async () => {
  const { api, addons, host } = await fixture();
  const lookup = Promise.withResolvers<Awaited<ReturnType<Addons['oauthStatus']>>>();
  const oauthStatus: Addons['oauthStatus'] = input => 'pluginId' in input.query && input.query.pluginId === pluginId ? lookup.promise : addons.oauthStatus(input);
  render(createElement(AgentPluginsPage, { api: { ...api, addons: { ...addons, oauthStatus } }, runtime: host.runtime }));
  const row = await openConnection(userEvent.setup());
  expect(row.getByRole('status').textContent).toBe('Loading connection options…');
  await act(async () => lookup.resolve({ ok: true, value: { configured: false } }));
  const hint = 'Ask the assistant to help connect this service. Connection options are not available yet.';
  expect(row.getByText(hint).textContent).toBe(hint);
  expect(row.getByRole('button', { name: 'Disconnect' }).matches(':disabled')).toBe(false);
});

it('I2 preserves the saved connection on refusal and disables disconnect after the explicit retry', async () => {
  const { api, addons, host } = await fixture();
  let accept = false;
  const tool: StudioApiPort['tool'] = async input => {
    if (input.call.name !== 'integrations_disconnect') return api.tool!(input);
    expect(input.call.input).toEqual({ connectionId });
    return accept ? api.tool!(input) : { ok: false, error: { ...oauthPortError, code: 'conflict' } };
  };
  const user = userEvent.setup();
  const { container } = render(createElement(AgentPluginsPage, { api: { ...api, tool }, runtime: host.runtime }));
  const row = await openConnection(user);
  const action = row.getByRole('button', { name: 'Disconnect' });
  const page = screenDriver({ root: container, runtime: host.runtime });
  expect(await page.driver.describeState?.({ handle: 'connection-row-' + connectionId })).toMatchObject({ text: expect.stringContaining('Saved') });
  await page.driver.scrollTo({ handle: 'connection-row-' + connectionId }); expect(page.scroll).toHaveBeenCalledWith(expect.objectContaining({ element: action.closest('li') }));
  await expect(page.driver.click({ handle: 'connection-row-' + connectionId })).rejects.toThrow('This control cannot be clicked by the assistant. Use the tool catalog for business actions.'); expect(row.getByText('Saved')).toBeDefined();
  await user.click(action);
  expect((await screen.findByRole('alert')).textContent).toBe('Disconnect response unavailable. Refresh before another submission.');
  expect(row.getByText('Saved').textContent).toBe('Saved');
  accept = true;
  await user.click(action);
  expect((await row.findByText('Disconnected')).textContent).toBe('Disconnected');
  expect(action.matches(':disabled')).toBe(true);
  expect(await addons.integrations({ query: { limit: 100 } })).toEqual({ ok: true, value: { items: [{ connectionId, pluginId, status: 'disconnected' }], cursor: null } });
});

it('I3 keeps unconnected mail providers unavailable and saves the plugin default From address', async () => {
  const { api, addons, host } = await fixture();
  await addonCall({ api, name: 'om_mail_provider_set', input: { selected: 'sample-mail-service', alertFrom: 'overridden@example.test' } });
  const user = userEvent.setup();
  const { container } = render(createElement(AgentPluginsPage, { api: api, runtime: host.runtime }));
  const panel = await openAdvanced(user);
  const mail = within(panel.getByRole('region', { name: 'Mail provider' }));
  const picker = mail.getByRole<HTMLSelectElement>('combobox', { name: 'Mail provider' });
  expect(picker.labels?.[0]?.getAttribute('data-jini-part')).toBe('kit.field-label');
  const page = screenDriver({ root: container, runtime: host.runtime });
  await page.driver.scrollTo({ handle: 'mail-provider' }); expect(page.scroll).toHaveBeenCalledWith(expect.objectContaining({ element: picker.closest('section') }));
  const disconnected = mail.getByRole<HTMLOptionElement>('option', { name: 'Sample mail relay (Unavailable)' });
  expect(disconnected.disabled).toBe(true);
  await user.selectOptions(picker, disconnected);
  expect(picker.value).toBe('sample-mail-service');
  const from = mail.getByRole<HTMLInputElement>('textbox', { name: 'From address' });
  expect(from.value).toBe('overridden@example.test');
  await user.click(mail.getByRole('button', { name: 'Use plugin default' }));
  expect(from.value).toBe('');
  await user.click(mail.getByRole('button', { name: 'Save mail provider' }));
  expect((await mail.findByRole('status')).textContent).toBe('Mail provider saved.');
  const saved = await addons.mailProviderSettings({});
  if (!saved.ok) throw new Error(saved.error.message);
  expect([saved.value.selected, saved.value.alertFrom]).toEqual(['sample-mail-service', null]);
});

it('keeps the token form private without advertising a stale catalog action', async () => {
  const { api, host } = await fixture();
  const { container } = render(createElement(AgentPluginsPage, { api, runtime: host.runtime }));
  const user = userEvent.setup();
  const row = await openConnection(user);
  const save = await row.findByRole('button', { name: 'Save token' });
  save.setAttribute('data-agent-element', 'fixture-save');
  const { driver } = screenDriver({ root: container, runtime: host.runtime });
  expect(await driver.findElements({}, { query: 'fixture-save' })).toEqual([]);
  await expect(driver.click({ handle: 'fixture-save' })).rejects.toThrow('Control is unavailable to the page driver');
  expect(save.hasAttribute('data-action')).toBe(false);
  expect(save.closest('form')?.getAttribute('data-agent-private')).toBe('true');
  expect(save.closest('form')?.hasAttribute('data-action')).toBe(false);
  const token = row.getByLabelText<HTMLInputElement>('Access token');
  expect(token.value).toBe('');
  await user.type(token, 'new-fixture-token');
  const reveal = row.getByRole('button', { name: 'Show Access token' });
  expect(reveal.parentElement).toBe(token.parentElement);
  await user.click(reveal);
  expect(token.type).toBe('text');
  expect(token.hasAttribute('data-agent-private')).toBe(true);
  expect(reveal.hasAttribute('data-agent-private')).toBe(true);
  expect(JSON.stringify(await driver.findElements({}))).not.toContain('new-fixture-token');
  await user.click(save);
  const outcome = await screen.findByText('Credentials saved on the server. Vendor access is unverified.');
  expect(outcome.getAttribute('role')).toBe('status');
  expect(token.value).toBe('');
  expect(token.type).toBe('password');
  expect(container.textContent).not.toContain('new-fixture-token');
});

it('keeps Save token off while the field is empty or only spaces', async () => {
  const { api, host } = await fixture();
  render(createElement(AgentPluginsPage, { api, runtime: host.runtime }));
  const user = userEvent.setup();
  const row = await openConnection(user);
  const save = await row.findByRole<HTMLButtonElement>('button', { name: 'Save token' });
  const token = row.getByLabelText('Access token');
  await waitFor(() => expect(token.matches(':disabled')).toBe(false));
  expect(save.disabled).toBe(true);
  await user.type(token, '   ');
  expect(save.disabled).toBe(true);
  await user.type(token, 'fixture-token');
  expect(save.disabled).toBe(false);
  await user.clear(token);
  expect(save.disabled).toBe(true);
});

it.each(['list', 'integrations'] as const)('shows the integration load error from %s', async endpoint => {
  const { api, addons, host } = await fixture();
  const message = 'Fixture storage could not read ' + endpoint + '.';
  render(createElement(AgentPluginsPage, { api: { ...api, addons: { ...addons,
    [endpoint]: async () => ({ ok: false, error: { ...oauthPortError, message } }),
  } }, runtime: host.runtime }));
  await waitFor(() => expect(screen.queryAllByRole('alert').map(alert => alert.textContent)).toEqual([message]));
});

it.each(['', ' Refresh before another submission.'])('shows the credential save error with one refresh hint (%j)', async hint => {
  const { api, addons, host } = await fixture();
  const message = 'Fixture conflict while saving the connection.';
  const connect = vi.fn<Addons['connect']>(async () => ({ ok: false, error: { ...oauthPortError, message: message + hint } }));
  render(createElement(AgentPluginsPage, { api: { ...api, addons: { ...addons, connect } }, runtime: host.runtime }));
  const user = userEvent.setup();
  const row = await openConnection(user);
  const save = await row.findByRole('button', { name: 'Save token' });
  await user.type(row.getByLabelText('Access token'), 'new-fixture-token');
  await user.click(save);
  expect((await screen.findByRole('alert')).textContent).toBe(message + ' Refresh before another submission.');
  expect(connect).toHaveBeenCalledTimes(1);
});

it('shows a quotable incident ID with the HTTP failure in Studio', async () => {
  const { api, addons, host } = await fixture();
  const message = 'Fixture connection repository unavailable.';
  const incidentId = 'fixture-request-trace';
  const http = createHttpStudioApi({ baseUrl: 'http://fixture.test', runtime: host.runtime, observer: { observe() {} },
    fetch: async () => Response.json({ ok: false, error: { ...oauthPortError, message, incidentId } }, { status: 503 }) });
  if (!http.addons) throw new Error('HTTP add-on port missing');
  render(createElement(AgentPluginsPage, { api: { ...api, addons: { ...addons, integrations: http.addons.integrations } }, runtime: host.runtime }));
  expect((await screen.findByRole('alert')).textContent).toBe(message + ' (Incident ID: ' + incidentId + ')');
});

it('I4 makes the conversion assistant action available only when the owner can open chat', async () => {
  const { api, addons, host } = await fixture();
  const conversionSettings: Addons['conversionSettings'] = async input => {
    expect(input.pluginId).toBe(pluginId);
    return { ok: true, value: { pluginId, declaration: { fields: [{ name: 'code', label: 'Source code', kind: 'string', format: 'code' }] }, values: null } };
  };
  const props = { api: { ...api, addons: { ...addons, conversionSettings } }, runtime: host.runtime };
  const view = render(createElement(AgentPluginsPage, { ...props }));
  const user = userEvent.setup();
  const panel = await openAdvanced(user);
  const section = within(await panel.findByRole('region', { name: 'Sample key service conversion sharing' }));
  const action = section.getByRole('button', { name: 'Ask the assistant to configure conversions' });
  expect(action.matches(':disabled')).toBe(true);
  const opened = document.createElement('dialog');
  view.rerender(createElement(AgentPluginsPage, { ...props, onOpenChat: () => { opened.open = true; } }));
  await user.click(action);
  expect(opened.open).toBe(true);
});

it('reads lead conversion settings only in Advanced and saves the switch through the settings tool', async () => {
  const { api, host } = await fixture();
  const settingsCalls: string[] = [];
  const tool: NonNullable<StudioApiPort['tool']> = async input => {
    const { call } = input;
    if (call.name === 'om_lead_conversions_get') {
      settingsCalls.push(call.name);
      return completedTool({ output: { enabled: false, hasAccountAccess: false } });
    }
    if (call.name === 'om_lead_conversions_set') {
      settingsCalls.push(call.name);
      expect(call.input).toEqual({ enabled: true });
      return completedTool({ output: { enabled: true, hasAccountAccess: false } });
    }
    return api.tool!(input);
  };
  render(createElement(AgentPluginsPage, { api: { ...api, tool }, runtime: host.runtime }));
  await screen.findByRole('button', { name: connectName });
  expect(settingsCalls).toEqual([]);
  const user = userEvent.setup();
  const panel = await openAdvanced(user);
  await panel.findByText('Connect an ad account and grant conversion access before leads can be shared.');
  const toggle = panel.getByRole<HTMLInputElement>('switch', { name: 'Share qualified and won lead conversions' });
  expect(toggle.checked).toBe(false);
  await user.click(toggle);
  await waitFor(() => expect(toggle.checked).toBe(true));
  expect(settingsCalls).toEqual(['om_lead_conversions_get', 'om_lead_conversions_set']);
});

it('I5 exposes safe help and withholds form controls for an unsupported credential declaration', async () => {
  const { api, addons, host } = await fixture();
  const token = sampleCredentialCards.find(card => card.pluginId === pluginId && card.saveKind === 'api-key')!;
  const oauthStatus: Addons['oauthStatus'] = async input => {
    if (!('pluginId' in input.query) || input.query.pluginId !== pluginId) return addons.oauthStatus(input);
    return { ok: true, value: { configured: false, credentialCards: [{ ...token, actionSupported: false }], connections: [], connectionsCursor: null } };
  };
  render(createElement(AgentPluginsPage, { api: { ...api, addons: { ...addons, oauthStatus } }, runtime: host.runtime }));
  const row = await openConnection(userEvent.setup());
  const card = within(await row.findByRole('article', { name: 'Token connection' }));
  const help = card.getByRole('link', { name: 'Token help' });
  expect([help.getAttribute('href'), help.getAttribute('rel')]).toEqual([token.helpUrl, 'noopener noreferrer']);
  expect(card.getByText('Setup unavailable on this server.').textContent).toBe('Setup unavailable on this server.');
  expect(card.queryByRole('button', { name: 'Save token' })).toBeNull();
  await waitFor(() => expect(row.getByRole('button', { name: 'Disconnect' }).matches(':disabled')).toBe(false));
});

it('I6 announces clipboard failure and leaves the exact inbound webhook visible for manual copy', async () => {
  const { api, host } = await fixture();
  const url = 'https://owner.example/hooks/test-account';
  const tool: NonNullable<StudioApiPort['tool']> = async ({ call }) => {
    expect([call.name, call.input]).toEqual(['om_message_connections', {}]);
    return { ok: true, value: { status: 'completed', output: { items: [{ pluginId, connectionId, accountId: 'fixture-account', channel: 'sms', inboundWebhookUrl: url }] } } };
  };
  const user = userEvent.setup();
  let copied: string | undefined;
  const clipboard = vi.spyOn(navigator.clipboard, 'writeText').mockImplementation(async text => {
    copied = text;
    throw new DOMException('Clipboard permission denied', 'NotAllowedError');
  });
  try {
    const { container } = render(createElement(AgentPluginsPage, { api: { ...api, tool }, runtime: host.runtime }));
    const row = await openConnection(user);
    await user.click(await row.findByRole('button', { name: 'Copy webhook URL' }));
    const feedback = 'Copy failed. Select the URL manually.';
    expect((await row.findByText(feedback)).getAttribute('role')).toBe('status');
    expect(row.getByText(url).textContent).toBe(url);
    expect(copied).toBe(url);
    const { driver } = screenDriver({ root: container, runtime: host.runtime });
    expect(await driver.describeState?.({ handle: 'connection-row-' + connectionId })).toMatchObject({ text: expect.not.stringContaining(url) });
  } finally { clipboard.mockRestore(); }
});

// Regression: the Advanced panel hid a messaging connections error whenever the tool returned zero rows.
it('I7 exposes messaging failure in Advanced even when the messaging read supplied no rows', async () => {
  const { api, host } = await fixture();
  const tool: NonNullable<StudioApiPort['tool']> = async ({ call }) => {
    expect([call.name, call.input]).toEqual(['om_message_connections', {}]);
    return { ok: false, error: oauthPortError };
  };
  render(createElement(AgentPluginsPage, { api: { ...api, tool }, runtime: host.runtime }));
  const panel = await openAdvanced(userEvent.setup());
  expect(panel.getByRole('region', { name: 'Mail provider' }).getAttribute('aria-label')).toBe('Mail provider');
  const reason = `Messaging connections could not be loaded: ${oauthPortError.message}`;
  expect((await panel.findByText(reason)).getAttribute('role')).toBe('status');
});

it('I8 ignores credential options from the old API after credentials for the current scope render', async () => {
  const { api, addons, host } = await fixture();
  const stale = Promise.withResolvers<Awaited<ReturnType<Addons['oauthStatus']>>>();
  let oldSignal: AbortSignal | undefined;
  const oauthStatus: Addons['oauthStatus'] = input => {
    if (!('pluginId' in input.query) || input.query.pluginId !== pluginId) return addons.oauthStatus(input);
    oldSignal = input.signal;
    return stale.promise;
  };
  const view = render(createElement(AgentPluginsPage, { api: { ...api, addons: { ...addons, oauthStatus } }, runtime: host.runtime }));
  const row = await openConnection(userEvent.setup());
  expect(row.getByRole('status').textContent).toBe('Loading connection options…');
  view.rerender(createElement(AgentPluginsPage, { api, runtime: host.runtime }));
  const credential = await row.findByRole('article', { name: 'Token connection' });
  expect(within(credential).getByRole('heading').textContent).toBe('Access token');
  await act(async () => stale.resolve({ ok: false, error: oauthPortError }));
  expect(oldSignal?.aborted).toBe(true);
  expect(row.queryByRole('alert')).toBeNull();
  expect(within(credential).getByRole('button', { name: 'Save token' }).textContent).toBe('Save token');
});

it('shows a neutral plugin monogram before and after reopening a credential card with no logo', async () => {
  const { api, host } = await fixture();
  render(createElement(AgentPluginsPage, { api, runtime: host.runtime }));
  const user = userEvent.setup();
  const row = await openConnection(user);
  const card = await row.findByRole('article', { name: 'Token connection' });
  const monogram = card.querySelector('.plugin-logo')?.textContent;
  expect(monogram).toMatch(/^\p{L}{2}$/u);
  expect(card.querySelector('img')).toBeNull();
  expect(row.getByRole('heading', { name: 'Sample key service' }).textContent).toContain('Sample key service');
  await user.click(row.getByRole('button', { name: connectName }));
  await user.click(row.getByRole('button', { name: connectName }));
  expect((await row.findByRole('article', { name: 'Token connection' })).querySelector('.plugin-logo')?.textContent).toBe(monogram);
});

it('uses only the OM credential asset route and falls back when the plugin PNG breaks', async () => {
  const { api, addons, host } = await fixture();
  const icon = 'io.github.ainsep.openmarketing/assets/logo.png';
  const iconDigest = 'a'.repeat(64);
  const oauthStatus: Addons['oauthStatus'] = async input => {
    const result = await addons.oauthStatus(input);
    if (!result.ok || !('credentialCards' in result.value)) return result;
    return { ok: true, value: { ...result.value, credentialCards: result.value.credentialCards.map(card => ({ ...card, icon, iconDigest })) } };
  };
  render(createElement(AgentPluginsPage, { api: { ...api, addons: { ...addons, oauthStatus } }, runtime: host.runtime }));
  const row = await openConnection(userEvent.setup());
  const card = await row.findByRole('article', { name: 'Token connection' });
  const image = card.querySelector('img');
  expect(image?.src).toBe(window.location.origin + '/api/addons/v1/integrations/credential-asset?pluginId=' + pluginId + '&digest=' + iconDigest);
  if (!image) throw new Error('Expected the plugin logo image');
  fireEvent.error(image);
  expect(card.querySelector('img')).toBeNull();
  expect(card.querySelector('.plugin-logo')?.textContent).toMatch(/^\p{L}{2}$/u);
  expect(row.getByRole('heading', { name: 'Sample key service' }).textContent).toContain('Sample key service');
});
