import { TooltipLayer } from '@jini-ai/ui';
import { useStudioTooltips } from '../src/app/shell/Tooltips.hooks.js';
/** @vitest-environment jsdom */
/** Written-only D3 contracts: sample/HTTP share lifecycle assertions; no live egress. */
import { addonCall, completedTool, installFixture } from './support/addon-calls.js';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { addonSummarySchema, credentialCardSchema, setConversionSettingsSchema } from '@open-marketing/contracts';
import { sampleCredentialCards, sampleMailCandidates } from '../src/shared/api/sample-data.js';
import { createElement } from 'react';
import type { FormEvent } from 'react';
import { useConversionSettings } from '../src/pages/addons/model/integrations.hooks.js';
import { act, cleanup, fireEvent, renderHook, screen, within, waitFor } from '@testing-library/react';
import { renderWithStudioUi as render } from './support/render.js';
import { createHttpStudioApi, createSampleStudioApi, parseStudioSnapshot, oauthChallengeSchema } from '../src/shared/api/index.js';
import type { StudioApiPort } from '../src/shared/api/index.js';
import { PluginsPage, AgentPluginsPage as IntegrationsPage } from '../src/pages/addons/index.js';
import { packageUpload } from '../src/pages/addons/model/packages.hooks.js';
import { testRuntime } from './support/runtime.js';
import { testStudio } from './support/studio.js';
import { Shell } from '../src/app/shell/Shell.js';
import { createNavigationController } from '../src/features/navigate/index.js';
import { browserRoutes } from '../src/composition/adapters/browser.js';

const upload = { kind: 'plugin' as const, upload: { kind: 'files' as const, files: [{ path: 'jini.plugin.json', base64: 'e30=' }] } };
afterEach(() => { cleanup(); sessionStorage.clear(); });
/** The HTTP double delegates to the concrete fixture, exercising both owning boundaries. */
function transport(required: { api: StudioApiPort; calls: { path: string; init?: RequestInit }[] }): typeof fetch {
  return async (input, init) => {
    const url = new URL(String(input));
    required.calls.push({ path: url.pathname, init });
    const query = { limit: Number(url.searchParams.get('limit') ?? 25), cursor: url.searchParams.get('cursor') ?? undefined };
    const request = init?.body ? JSON.parse(String(init.body)) : undefined;
    const oauthQuery = url.searchParams.has('pluginId') ? { pluginId: url.searchParams.get('pluginId')! } : { transactionId: url.searchParams.get('transactionId')! };
    const addons = required.api.addons!;
    let outcome;
    switch (url.pathname) {
      case '/api/tools/call': outcome = await required.api.tool!({ call: request }); break;
      case '/api/addons/v1/provider-settings/mail': outcome = await addons.mailProviderSettings({}); break;
      case '/api/addons/v1/packages': outcome = await addons.list({ query: { ...query, kind: (url.searchParams.get('kind') ?? undefined) as 'plugin' | undefined } }); break;
      case '/api/addons/v1/integrations/oauth/client': outcome = await addons.setOAuthClient({ request }); break;
      case '/api/addons/v1/integrations/oauth/status': outcome = await addons.oauthStatus({ query: oauthQuery }); break;
      case '/api/addons/v1/integrations/conversion-settings': outcome = await addons.conversionSettings({ pluginId: url.searchParams.get('pluginId')! }); break;
      case '/api/addons/v1/integrations/plugin-secret': outcome = init?.method === 'POST' ? await addons.setPluginSecret({ request }) : await addons.pluginSecretStatus({ pluginId: url.searchParams.get('pluginId')! }); break;
      case '/api/addons/v1/integrations': outcome = await addons.integrations({ query }); break;
      case '/api/addons/v1/integrations/token': outcome = await addons.connect({ request }); break;
      default: throw new Error('Unexpected fixture route');
    }
    return Response.json(outcome, { status: outcome.ok ? 200 : 400 });
  };
}
for (const adapter of ['sample', 'http'] as const) {
  describe(adapter + ' add-ons API', () => {
    it('sets and clears the From override, preserves omissions and refuses invalid input before requests', async () => {
      const host = testRuntime(); const sample = createSampleStudioApi({ runtime: host.runtime }); const calls: { path: string; init?: RequestInit }[] = [];
      const api = adapter === 'sample' ? sample : createHttpStudioApi({ runtime: host.runtime, baseUrl: 'http://fixture.test', observer: { observe() {} }, fetch: transport({ api: sample, calls }) });
      const addons = api.addons!;
      expect(await addons.mailProviderSettings({})).toEqual({ ok: true, value: { selected: null, alertFrom: null, candidates: sampleMailCandidates } });
      const selection = { selected: 'sample-mail-relay', alertFrom: 'owner-from@example.test' };
      expect(await addonCall({ api: api, name: 'om_mail_provider_set', input: selection })).toEqual({ ok: true, value: selection });
      expect(await addons.mailProviderSettings({})).toMatchObject({ ok: true, value: selection });
      expect(await addonCall({ api: api, name: 'om_mail_provider_set', input: { selected: 'not-a-candidate', alertFrom: 'refused@example.test' } })).toMatchObject({ ok: false, error: { code: 'invalid_input' } });
      expect(await addons.mailProviderSettings({})).toMatchObject({ ok: true, value: selection });
      expect(await addonCall({ api: api, name: 'om_mail_provider_set', input: { selected: null } })).toEqual({ ok: true, value: { selected: null } });
      expect(await addons.mailProviderSettings({})).toMatchObject({ ok: true, value: { selected: null, alertFrom: selection.alertFrom } });
      expect(await addonCall({ api: api, name: 'om_mail_provider_set', input: { selected: null, alertFrom: null } })).toEqual({ ok: true, value: { selected: null, alertFrom: null } });
      expect(await addons.mailProviderSettings({})).toMatchObject({ ok: true, value: { selected: null, alertFrom: null } });
      const invalid = await addonCall({ api: api, name: 'om_mail_provider_set', input: { selected: null, alertFrom: 'synthetic-secret-invalid-address' } });
      expect(invalid).toMatchObject({ ok: false, error: { code: 'invalid_input' } });
      expect(JSON.stringify(invalid)).not.toContain('synthetic-secret');
      if (adapter === 'http') expect(calls[1]).toMatchObject({ path: '/api/tools/call', init: { method: 'POST', body: expect.stringContaining('"name":"om_mail_provider_set"') } });
      expect(host.pending()).toBe(0);
    });
    it('installs enabled, filters kind, toggles, and removes with stale actions rejected', async () => {
      const host = testRuntime(); const sample = createSampleStudioApi({ runtime: host.runtime });
      const api = adapter === 'sample' ? sample : createHttpStudioApi({ runtime: host.runtime, baseUrl: 'http://fixture.test', observer: { observe() {} }, fetch: transport({ api: sample, calls: [] }) });
      const installed = await installFixture({ api: api, input: upload });
      expect(installed).toMatchObject({ ok: true, value: { kind: 'plugin', enabled: true } });
      if (!installed.ok) throw new Error('Missing fixture package');
      const id = installed.value.id;
      expect(await api.addons!.list({ query: { kind: 'skill', limit: 100 } })).toEqual({ ok: true, value: { items: [], cursor: null } });
      expect(await addonCall({ api: api, name: 'addons_set_enabled', input: { kind: 'plugin', id, enabled: true } })).toMatchObject({ ok: true, value: { enabled: true } });
      expect(await addonCall({ api: api, name: 'addons_set_enabled', input: { kind: 'plugin', id, enabled: false } })).toMatchObject({ ok: true, value: { enabled: false } });
      expect(await addonCall({ api: api, name: 'addons_uninstall', input: { kind: 'plugin', id } })).toEqual({ ok: true, value: { kind: 'plugin', id, removed: true } });
      expect((await addonCall({ api: api, name: 'addons_set_enabled', input: { kind: 'plugin', id, enabled: true } })).ok).toBe(false);
      expect(host.pending()).toBe(0);
    });
    it('sets, reads, replaces and clears sealed client/plugin-secret configuration without returning secrets', async () => {
      const host = testRuntime(); const sample = createSampleStudioApi({ runtime: host.runtime });
      const api = adapter === 'sample' ? sample : createHttpStudioApi({ runtime: host.runtime, baseUrl: 'http://fixture.test', observer: { observe() {} }, fetch: transport({ api: sample, calls: [] }) });
      const addons = api.addons!;
      expect(await addons.oauthStatus({ query: { pluginId: 'sample-oauth-service' } })).toMatchObject({ ok: true, value: { configured: false, credentialCards: sampleCredentialCards.filter(card => card.pluginId === 'sample-oauth-service'), connections: [], connectionsCursor: null } });
      const saved = await addons.setOAuthClient({ request: { pluginId: 'sample-oauth-service', client: { clientId: 'client-one', clientSecret: 'private-client-fixture' } } });
      expect(saved).toEqual({ ok: true, value: { configured: true, clientId: 'client-one' } });
      expect(await addons.oauthStatus({ query: { pluginId: 'sample-oauth-service' } })).toMatchObject({ ok: true, value: { configured: true, clientId: 'client-one', credentialCards: expect.any(Array) } });
      expect(credentialCardSchema.array().parse(sampleCredentialCards)).toEqual(sampleCredentialCards);
      expect(await addons.oauthStatus({ query: { pluginId: 'fixture-plugin' } })).toEqual({ ok: true, value: { configured: false } });
      expect(await addons.setOAuthClient({ request: { pluginId: 'sample-oauth-service', client: { clientId: 'fixture', clientSecret: 'private-fixture', tenantId: 'tenant-123' } } })).toMatchObject({ ok: true });
      expect(await addons.setOAuthClient({ request: { pluginId: 'sample-oauth-service', client: { clientId: 'client-two' } } })).toMatchObject({ ok: true, value: { clientId: 'client-two' } });
      expect(await addonCall({ api, name: 'integrations_oauth_client_clear', input: { pluginId: 'sample-oauth-service' } })).toEqual({ ok: true, value: { configured: false } });
      expect(await addons.oauthStatus({ query: { pluginId: 'sample-oauth-service' } })).toMatchObject({ ok: true, value: { configured: false, credentialCards: sampleCredentialCards.filter(card => card.pluginId === 'sample-oauth-service'), connections: [], connectionsCursor: null } });
      expect(await addons.setPluginSecret({ request: { pluginId: 'sample-key-service', values: { serviceKey: 'private-plugin-fixture' } } })).toEqual({ ok: true, value: { configured: true } });
      expect(await addons.pluginSecretStatus({ pluginId: 'sample-key-service' })).toEqual({ ok: true, value: { configured: true } });
      expect(await addonCall({ api, name: 'integrations_plugin_secret_clear', input: { pluginId: 'sample-key-service' } })).toEqual({ ok: true, value: { configured: false } });
      expect(await addons.pluginSecretStatus({ pluginId: 'sample-key-service' })).toEqual({ ok: true, value: { configured: false } });
      expect(JSON.stringify(saved)).not.toContain('private-client-fixture');
      expect(await addons.integrations({ query: { limit: 100 } })).toEqual({ ok: true, value: { items: [], cursor: null } });
      expect(host.pending()).toBe(0);
    });
    it('saves secret-free connections, rejects duplicate identity, paginates, disconnects', async () => {
      const host = testRuntime(); const sample = createSampleStudioApi({ runtime: host.runtime });
      const calls: { path: string; init?: RequestInit }[] = [];
      const api = adapter === 'sample' ? sample : createHttpStudioApi({ runtime: host.runtime, baseUrl: 'http://fixture.test', observer: { observe() {} }, fetch: transport({ api: sample, calls }) });
      const request = { connectionId: 'key-one', pluginId: 'sample-key-service', plaintext: 'fixture-private-value' };
      const saved = await api.addons!.connect({ request });
      expect(saved).toEqual({ ok: true, value: { connectionId: 'key-one', pluginId: 'sample-key-service', status: 'saved' } });
      expect(await api.addons!.connect({ request })).toMatchObject({ ok: false, error: { code: 'conflict' } });
      await api.addons!.connect({ request: { ...request, connectionId: 'key-two' } });
      const page = await api.addons!.integrations({ query: { limit: 1 } });
      expect(page).toMatchObject({ ok: true, value: { items: [{ connectionId: 'key-one' }], cursor: '1' } });
      if (!page.ok || !page.value.cursor) throw new Error('Missing cursor');
      expect(await api.addons!.integrations({ query: { limit: 1, cursor: page.value.cursor } })).toMatchObject({ ok: true, value: { items: [{ connectionId: 'key-two' }], cursor: null } });
      const disconnected = await addonCall({ api: api, name: 'integrations_disconnect', input: { connectionId: 'key-one' } });
      expect(disconnected).toMatchObject({ ok: true, value: { status: 'disconnected' } });
      expect(JSON.stringify([saved, page, disconnected])).not.toContain(request.plaintext);
      if (adapter === 'http') expect(calls[0].init).toMatchObject({ credentials: 'same-origin', redirect: 'manual' });
    });
  });
}
it.each(['refused', 'thrown'] as const)('saves/clears the From address and restores confirmed values when %s', async mode => {
  const host = testRuntime(); const sample = createSampleStudioApi({ runtime: host.runtime });
  const requests: unknown[] = []; let refuse = false; let reads = 0;
  const api: StudioApiPort = { ...sample, addons: { ...sample.addons!,
    async mailProviderSettings(input) {
      reads++;
      const result = await sample.addons!.mailProviderSettings(input);
      if (result.ok) for (const candidate of result.value.candidates) candidate.status = 'connected';
      return result;
    },
  }, async tool(input) {
    if (input.call.name !== 'om_mail_provider_set') return sample.tool!(input);
    requests.push(input.call.input);
    if (refuse && mode === 'thrown') throw new Error('synthetic-secret');
    if (refuse) return { ok: false, error: { code: 'invalid_input', message: 'synthetic-secret', retryable: false } };
    return sample.tool!(input);
  }, async operation(input) {
    if (refuse) return { ok: true, value: { status: 'failed', operationId: input.operationId, error: { code: 'unavailable', message: 'Unavailable', retryable: false } } };
    return sample.operation!(input);
  } };
  await sample.addons!.connect({ request: { pluginId: 'sample-key-service', connectionId: 'sample-token', plaintext: 'fixture-secret' } });
  const view = render(createElement(IntegrationsPage, { api, runtime: host.runtime }));
  await openIntegrationForms();
  fireEvent.click(screen.getByRole('tab', { name: 'Advanced' }));
  const select = await screen.findByRole('combobox', { name: 'Mail provider' }) as HTMLSelectElement;
  const save = screen.getByRole('button', { name: 'Save mail provider' }) as HTMLButtonElement;
  const from = screen.getByRole('textbox', { name: 'From address' }) as HTMLInputElement;
  const useDefault = screen.getByRole('button', { name: 'Use plugin default' }) as HTMLButtonElement;
  expect(from.disabled).toBe(false); expect(useDefault.disabled).toBe(false);
  await waitFor(() => expect(save.disabled).toBe(false));
  expect(screen.getByRole('option', { name: 'Sample mail service (Connected)' })).toBeDefined();
  expect(screen.getByRole('option', { name: 'Sample mail relay (Connected)' })).toBeDefined();
  expect(from.type).toBe('email'); expect(from.maxLength).toBe(254); expect(from.placeholder).toBe('Default from plugin');
  fireEvent.change(select, { target: { value: 'sample-mail-relay' } });
  fireEvent.change(from, { target: { value: 'owner-from@example.test' } }); fireEvent.click(save);
  await screen.findByText('Mail provider saved.');
  expect(requests).toEqual([{ selected: 'sample-mail-relay', alertFrom: 'owner-from@example.test' }]); expect(select.value).toBe('sample-mail-relay'); expect(from.value).toBe('owner-from@example.test'); expect(reads).toBe(2);
  refuse = true;
  fireEvent.change(select, { target: { value: 'sample-mail-service' } });
  fireEvent.change(from, { target: { value: 'refused@example.test' } }); fireEvent.click(save);
  await screen.findByText('Mail provider could not be confirmed. Refresh before resubmitting.');
  expect(requests).toEqual([{ selected: 'sample-mail-relay', alertFrom: 'owner-from@example.test' }, { selected: 'sample-mail-service', alertFrom: 'refused@example.test' }]);
  expect(select.value).toBe('sample-mail-relay'); expect(from.value).toBe('owner-from@example.test');
  expect(view.container.textContent).not.toContain('synthetic-secret');
  refuse = false; fireEvent.click(useDefault); expect(from.value).toBe(''); expect(requests).toHaveLength(2); fireEvent.click(save);
  await screen.findByText('Mail provider saved.');
  expect(requests[2]).toEqual({ selected: 'sample-mail-relay', alertFrom: null });
  expect(from.value).toBe(''); expect(reads).toBe(3);
  expect(within(screen.getByRole('region', { name: 'Mail provider' })).queryByText(/verified/i)).toBeNull();
  view.unmount(); expect(host.pending()).toBe(0);
});
it('keeps None available and clears a stale mail choice after the last provider disappears', async () => {
  const host = testRuntime(); const sample = createSampleStudioApi({ runtime: host.runtime });
  const requests: unknown[] = [];
  let removed = false;
  const api: StudioApiPort = { ...sample, addons: { ...sample.addons!,
    async mailProviderSettings() {
      return { ok: true, value: { selected: 'sample-mail-relay', alertFrom: null, candidates: removed ? [] : [sampleMailCandidates[1]!] } };
    },
  }, async tool(input) {
    if (input.call.name !== 'om_mail_provider_set') return sample.tool!(input);
    requests.push(input.call.input); return completedTool({ output: input.call.input });
  } };
  render(createElement(IntegrationsPage, { api, runtime: host.runtime }));
  fireEvent.click(await screen.findByRole('tab', { name: 'Advanced' }));
  const section = within(await screen.findByRole('region', { name: 'Mail provider' }));
  const select = section.getByRole('combobox', { name: 'Mail provider' }) as HTMLSelectElement;
  expect(select.value).toBe('sample-mail-relay');
  expect((section.getByRole('option', { name: 'Sample mail relay (Unavailable)' }) as HTMLOptionElement).disabled).toBe(true);
  expect((section.getByRole('button', { name: 'Save mail provider' }) as HTMLButtonElement).disabled).toBe(true);
  removed = true;
  fireEvent.click(section.getByRole('button', { name: 'Refresh mail providers' }));
  const stale = await screen.findByRole('option', { name: 'sample-mail-relay (Unavailable)' }) as HTMLOptionElement;
  expect(stale.disabled).toBe(true);
  const refreshed = within(screen.getByRole('region', { name: 'Mail provider' }));
  const refreshedSelect = refreshed.getByRole('combobox', { name: 'Mail provider' }) as HTMLSelectElement;
  expect(refreshedSelect.value).toBe('sample-mail-relay');
  fireEvent.change(refreshedSelect, { target: { value: '' } });
  fireEvent.click(refreshed.getByRole('button', { name: 'Save mail provider' }));
  await waitFor(() => expect(requests).toEqual([{ selected: null, alertFrom: null }]));
});
it('validates optional credential forms, preserving integer values in structured saves', async () => {
  const host = testRuntime(); const sample = createSampleStudioApi({ runtime: host.runtime }); let secrets = 0;
  const connect = vi.fn(sample.addons!.connect);
  const api: StudioApiPort = { ...sample, addons: { ...sample.addons!,
    async list(input) {
      const result = await sample.addons!.list(input);
      if (!result.ok) return result;
      return { ok: true, value: { ...result.value, items: [...result.value.items, { ...result.value.items[0], id: 'sample-empty-service', name: 'Empty service', hasCredentialCards: false }] } };
    },
    async oauthStatus(input) {
      if ('pluginId' in input.query && input.query.pluginId === 'sample-key-service') return { ok: true, value: { configured: false, connections: [], connectionsCursor: null, credentialCards: [
        { ...sampleCredentialCards[2], saveKind: 'app-credentials', fields: [{ name: 'applicationId', label: 'Application ID', type: 'integer' }], secretFields: [{ name: 'applicationSecret', label: 'Application secret' }] },
        { ...sampleCredentialCards[3], secretFields: [{ name: 'serviceKey', label: 'Service key' }] },
      ] } };
      return sample.addons!.oauthStatus(input);
    },
    setPluginSecret(input) { secrets++; return sample.addons!.setPluginSecret(input); },
    connect,
  } };
  const view = render(createElement(IntegrationsPage, { api, runtime: host.runtime }));
  await openIntegrationForms();
  await waitFor(() => expect((screen.getByLabelText('Service key') as HTMLInputElement).disabled).toBe(false));
  await waitFor(() => expect((screen.getByLabelText('Application ID') as HTMLInputElement).disabled).toBe(false));
  expect(await screen.findByRole('listitem', { name: 'Empty service' })).toBeDefined();
  expect(screen.queryByRole('button', { name: 'Connect Empty service' })).toBeNull();
  expect(within(screen.getByRole('listitem', { name: 'Empty service' })).queryByText('No connection saved')).toBeNull();
  fireEvent.submit((screen.getByLabelText('Service key') as HTMLInputElement).form!);
  const application = screen.getByLabelText<HTMLInputElement>('Application ID');
  fireEvent.submit(application.form!);
  await screen.findByText('Enter valid secret fields.'); await screen.findByText('Enter valid credentials and whole-number integer fields.');
  expect(secrets).toBe(0); expect(connect).not.toHaveBeenCalled();
  expect(application.type).toBe('number');
  fireEvent.change(application, { target: { value: '32.5' } });
  fireEvent.submit(application.form!);
  expect(connect).not.toHaveBeenCalled();
  fireEvent.change(application, { target: { value: '32' } });
  fireEvent.change(screen.getByLabelText('Application secret'), { target: { value: 'fixture-app-secret' } });
  fireEvent.click(screen.getByRole('button', { name: 'Save token' }));
  await screen.findByText('Credentials saved on the server. Vendor access is unverified.');
  expect(connect).toHaveBeenCalledExactlyOnceWith({ signal: expect.any(AbortSignal), request: {
    pluginId: 'sample-key-service', connectionId: 'access', replace: true,
    plaintext: JSON.stringify({ applicationId: 32, applicationSecret: 'fixture-app-secret' }),
  } });
  view.unmount(); expect(host.pending()).toBe(0);
});
it('reads credential status only for the requested connection panel after list, search and toggles', async () => {
  const host = testRuntime();
  const api = createSampleStudioApi({ runtime: host.runtime });
  const list = api.addons!.list;
  api.addons!.list = async input => {
    const result = await list(input);
    return result.ok ? { ok: true, value: { ...result.value, items: result.value.items.map(item => ({
      ...item, hasCredentialCards: item.kind === 'agent-plugin',
    })) } } : result;
  };
  const oauthStatus = vi.spyOn(api.addons!, 'oauthStatus');
  render(createElement(IntegrationsPage, { api, runtime: host.runtime }));
  const connect = await screen.findByRole('button', { name: 'Connect Sample key service' });
  const search = screen.getByRole('searchbox', { name: 'Search add-ons' });
  fireEvent.change(search, { target: { value: 'sample-oauth-service' } });
  await screen.findByRole('button', { name: 'Connect Sample OAuth service' });
  fireEvent.change(search, { target: { value: '' } });
  fireEvent.click(await screen.findByRole('switch', { name: 'Enable Sample key service', checked: false }));
  await screen.findByRole('switch', { name: 'Enable Sample key service', checked: true });
  expect(oauthStatus).not.toHaveBeenCalled();
  fireEvent.click(connect.isConnected ? connect : screen.getByRole('button', { name: 'Connect Sample key service' }));
  await screen.findByRole('button', { name: 'Save token' });
  expect(oauthStatus).toHaveBeenCalledTimes(1);
  expect(oauthStatus).toHaveBeenCalledWith(expect.objectContaining({ query: { pluginId: 'sample-key-service' } }));
});
it('lays the add-on card out with the status next to the name, no raw version, and Connect at the top right', async () => {
  const host = testRuntime();
  const api = createSampleStudioApi({ runtime: host.runtime });
  const list = api.addons!.list;
  api.addons!.list = async input => {
    const result = await list(input);
    return result.ok ? { ok: true, value: { ...result.value, items: result.value.items.map(item => ({ ...item, hasCredentialCards: item.kind === 'agent-plugin' })) } } : result;
  };
  render(createElement(IntegrationsPage, { api, runtime: host.runtime }));
  const connect = await screen.findByRole('button', { name: 'Connect Sample key service' });
  const card = connect.closest('li')!;
  const title = card.querySelector('.package-name')!;
  expect(title.querySelector('.integration-status')).not.toBeNull();
  expect(title.textContent).not.toMatch(/\d+\.\d+\.\d+/);
  expect(connect.closest('.package-actions')).toBeNull();
  expect(connect.closest('.package-connect')).not.toBeNull();
  const actions = card.querySelector('.package-actions')!;
  expect(within(actions as HTMLElement).getByRole('switch', { name: 'Enable Sample key service' })).toBeDefined();
  expect(within(actions as HTMLElement).getByRole('button', { name: /Inspect package files/ })).toBeDefined();
  expect(actions.querySelector('.integration-status')).toBeNull();
});
it('rejects malformed wire values and never retries a failed write', async () => {
  const host = testRuntime(); let calls = 0;
  const api = createHttpStudioApi({ runtime: host.runtime, baseUrl: 'http://fixture.test', observer: { observe() {} }, fetch: async () => { calls++; return Response.json({ ok: true, value: { plaintext: 'tainted' } }); } });
  expect((await api.addons!.connect({ request: { pluginId: 'sample-key-service', connectionId: 'one', plaintext: 'fixture' } })).ok).toBe(false);
  expect(calls).toBe(1); expect(host.pending()).toBe(0);
});
it('bounds aggregate file size before reading any file and preserves relative/binary bytes', async () => {
  let reads = 0;
  const file = ({ size, path }: { size: number; path: string }): File => ({ size, name: path, webkitRelativePath: path, async arrayBuffer() { reads++; return Uint8Array.from([0, 255, 1]).buffer; } }) as File;
  expect((await packageUpload({ kind: 'plugin', files: [file({ size: 20000000, path: 'a' }), file({ size: 20000000, path: 'b' })] })).ok).toBe(false);
  expect(reads).toBe(0);
  const result = await packageUpload({ kind: 'plugin', files: [file({ size: 3, path: 'root/jini.plugin.json' })] });
  expect(result).toEqual({ ok: true, value: { kind: 'plugin', upload: { kind: 'files', files: [{ path: 'root/jini.plugin.json', base64: 'AP8B' }] } } });
});
it('package controls call the same install/enable/disable/uninstall API', async () => {
  const host = testRuntime(); const api = createSampleStudioApi({ runtime: host.runtime });
  await installFixture({ api: api, input: upload });
  render(createElement(PluginsPage, { api, runtime: host.runtime }));
  fireEvent.click(await screen.findByRole('switch', { name: /^Enable /, checked: true }));
  fireEvent.click(await screen.findByRole('switch', { name: /^Enable /, checked: false }));
  await screen.findByRole('switch', { name: /^Enable /, checked: true });
  const uninstall = vi.fn(api.tool!);
  api.tool = uninstall;
  const confirm = vi.spyOn(window, 'confirm');
  fireEvent.click(screen.getByRole('button', { name: /^Uninstall / }));
  await screen.findByText('Installed add-ons will appear here. Upload a ZIP or folder to add one.');
  expect(uninstall).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ call: expect.objectContaining({ name: 'addons_uninstall' }) }));
  expect(confirm).not.toHaveBeenCalled();
  confirm.mockRestore();
});

it('shows enabled and connect controls for an enabled Agent Plugin with legacy metadata', async () => {
  const host = testRuntime(); const sample = createSampleStudioApi({ runtime: host.runtime });
  const row = { id: 'sample-key-service', kind: 'agent-plugin' as const, name: 'Sample key service', description: 'Fixture', version: '1.0.0', revision: '1', enabled: true, admitted: false };
  const api: StudioApiPort = { ...sample, addons: { ...sample.addons!, async list() { return { ok: true, value: { items: [row], cursor: null } }; } } };
  render(createElement(IntegrationsPage, { api, runtime: host.runtime }));
  const service = within(await screen.findByRole('listitem', { name: row.name }));
  expect(service.getByRole('switch', { name: 'Enable ' + row.name, checked: true })).toBeDefined();
  expect(service.getByText('Enabled')).toBeDefined();
  expect(service.queryByText('Vendor tools unavailable')).toBeNull();
  expect(await service.findByRole('button', { name: 'Connect ' + row.name })).toBeDefined();
});

it.each(['plugin', 'agent-plugin'] as const)('refreshes a stale %s switch on tab return', async kind => {
  const host = testRuntime();
  const sample = createSampleStudioApi({ runtime: host.runtime });
  const installed = await installFixture({ api: sample, input: { ...upload, kind } });
  if (!installed.ok) throw new Error('Missing fixture package');
  const { id, name } = installed.value;
  expect(await addonCall({ api: sample, name: 'addons_set_enabled', input: { id, kind, enabled: false } }))
    .toMatchObject({ ok: true, value: { enabled: false } });
  const list = vi.fn<NonNullable<StudioApiPort['addons']>['list']>(sample.addons!.list);
  const setEnabled = vi.fn(sample.tool!);
  const api = { ...sample, tool: setEnabled, addons: { ...sample.addons!, list } };
  const page = kind === 'plugin' ? PluginsPage : IntegrationsPage;
  const confirm = vi.spyOn(window, 'confirm').mockReturnValue(true);
  const visibility = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden');
  const href = window.location.href;
  try {
    window.history.replaceState(null, '', kind === 'plugin' ? '#/addons/plugins?tab=installed' : '#/addons/agent-plugins?tab=installed');
    render(createElement(page, { api, runtime: host.runtime }));
    const toggle = await screen.findByRole('switch', { name: 'Enable ' + name, checked: false }) as HTMLButtonElement;
    const readsOnMount = list.mock.calls.length;
    fireEvent(document, new Event('visibilitychange'));
    expect(list).toHaveBeenCalledTimes(readsOnMount);
    await addonCall({ api: sample, name: 'addons_set_enabled', input: { id, kind, enabled: true } });
    const fresh = await sample.addons!.list({ query: { kind, limit: 100 } });
    const read = Promise.withResolvers<typeof fresh>();
    list.mockReturnValueOnce(read.promise);
    visibility.mockReturnValue('visible');
    fireEvent(document, new Event('visibilitychange'));
    expect(toggle.disabled).toBe(true);
    fireEvent.click(toggle);
    expect(setEnabled.mock.calls.filter(([input]) => input.call.name === 'addons_set_enabled')).toEqual([]);
    await act(async () => read.resolve(fresh));
    const refreshed = screen.getByRole('switch', { name: 'Enable ' + name, checked: true }) as HTMLButtonElement;
    expect(refreshed.disabled).toBe(false);
    fireEvent.click(refreshed);
    expect(setEnabled).toHaveBeenCalledWith(expect.objectContaining({ call: expect.objectContaining({ name: 'addons_set_enabled', input: { id, kind, enabled: false } }) }));
    fireEvent(document, new Event('visibilitychange'));
    expect(list).toHaveBeenCalledTimes(readsOnMount + 1);
    await waitFor(() => expect((screen.getByRole('switch', { name: 'Enable ' + name, checked: false }) as HTMLButtonElement).disabled).toBe(false));
    expect(list.mock.calls.length).toBeGreaterThan(readsOnMount + 1);

    const readsBeforeConflict = list.mock.calls.length;
    setEnabled.mockResolvedValueOnce({ ok: false, error: { code: 'conflict', message: 'Another tab updated this add-on.', retryable: false } });
    fireEvent.click(screen.getByRole('switch', { name: 'Enable ' + name, checked: false }));
    fireEvent(document, new Event('visibilitychange'));
    expect(list).toHaveBeenCalledTimes(readsBeforeConflict);
    await waitFor(() => expect(list.mock.calls.length).toBeGreaterThan(readsBeforeConflict));
  } finally { window.history.replaceState(null, '', href); visibility.mockRestore(); confirm.mockRestore(); }
});

it('reports enabled status from the returned add-on installation', async () => {
  const host = testRuntime();
  const api = createSampleStudioApi({ runtime: host.runtime });
  const install = vi.fn(api.tool!);
  api.tool = install;
  const href = window.location.href;
  try {
    window.history.replaceState(null, '', '#/addons/plugins?tab=add');
    render(createElement(PluginsPage, { api, runtime: host.runtime }));
    const zip = { name: 'fixture.zip', size: 2, webkitRelativePath: '', async arrayBuffer() { return Uint8Array.from([80, 75]).buffer; } };
    await waitFor(() => expect((screen.getByLabelText('Upload ZIP') as HTMLInputElement).disabled).toBe(false));
    fireEvent.change(screen.getByLabelText('Upload ZIP'), { target: { files: [zip] } });
    fireEvent.click(screen.getByRole('button', { name: 'Install' }));
    await screen.findByText('Installed and enabled.');
    const added = await install.mock.results[0]?.value;
    if (!added?.ok || added.value.status !== 'completed') throw new Error('Missing fixture package');
    const row = addonSummarySchema.parse(added.value.output);
    const replay = await addonCall({ api, name: 'addons_set_enabled', input: { id: row.id, kind: 'plugin', enabled: false } });
    if (!replay.ok) throw new Error('Could not disable fixture');
    install.mockResolvedValueOnce(completedTool({ output: replay.value }));
    await waitFor(() => expect((screen.getByLabelText('Upload ZIP') as HTMLInputElement).disabled).toBe(false));
    fireEvent.change(screen.getByLabelText('Upload ZIP'), { target: { files: [zip] } });
    fireEvent.click(screen.getByRole('button', { name: 'Install' }));
    await screen.findByText('Installed disabled. Enable when you want to use it.');
    expect(install.mock.calls[0]?.[0].call.input).toMatchObject({ kind: 'plugin', upload: { kind: 'attachmentRef', ref: { name: 'fixture.zip' } } });
  } finally { window.history.replaceState(null, '', href); }
});
it('offers no uninstall on a built-in package and labels its source', async () => {
  const host = testRuntime(); const sample = createSampleStudioApi({ runtime: host.runtime });
  const row = { id: 'fixture-built-in', kind: 'plugin' as const, name: 'Fixture built-in', description: 'Fixture', version: '1.0.0', revision: '1', enabled: false, builtIn: true };
  const api: StudioApiPort = { ...sample, addons: { ...sample.addons!, async list() { return { ok: true, value: { items: [row, { ...row, id: 'fixture-uploaded', name: 'Fixture uploaded', builtIn: undefined }], cursor: null } }; } } };
  render(createElement(PluginsPage, { api, runtime: host.runtime }));
  const builtIn = await screen.findByRole('listitem', { name: 'Fixture built-in' });
  expect(within(builtIn).queryByRole('button', { name: /^Uninstall / })).toBeNull();
  expect(within(screen.getByRole('listitem', { name: 'Fixture uploaded' })).getByRole('button', { name: /^Uninstall / })).toBeDefined();
  fireEvent.click(within(builtIn).getByRole('button', { name: /^Fixture built-in/ }));
  expect(within(builtIn).getByText('Built-in')).toBeDefined();
});
it('clears the token before a failed response and redacts tainted errors from the form', async () => {
  const host = testRuntime(); const sample = createSampleStudioApi({ runtime: host.runtime });
  const pending = Promise.withResolvers<Awaited<ReturnType<NonNullable<StudioApiPort['addons']>['connect']>>>();
  const requests: unknown[] = [];
  const api: StudioApiPort = { ...sample, addons: { ...sample.addons!, connect: input => { requests.push(input.request); return pending.promise; } } };
  render(createElement(IntegrationsPage, { api, runtime: host.runtime }));
  await openIntegrationForms();
  await waitFor(() => expect((screen.getByLabelText('Access token') as HTMLInputElement).disabled).toBe(false));
  const token = screen.getByLabelText<HTMLInputElement>('Access token');
  fireEvent.change(token, { target: { value: 'fixture-secret-never-in-chat' } });
  fireEvent.click(screen.getByRole('button', { name: 'Show Access token' }));
  expect(token.type).toBe('text');
  fireEvent.click(screen.getByRole('button', { name: 'Save token' }));
  expect(token.value).toBe('');
  expect(token.type).toBe('password');
  await waitFor(() => expect(requests).toHaveLength(1));
  await act(async () => { pending.resolve({ ok: false, error: { code: 'unavailable', message: 'fixture-secret-never-in-chat', retryable: false } }); });
  const alerts = screen.getAllByRole('alert'); expect(alerts.length).toBeGreaterThan(0);
  for (const alert of alerts) expect(alert.textContent).not.toContain('fixture-secret');
});

it('reports saved Studio credentials as unverified', async () => {
  const host = testRuntime();
  const api = createSampleStudioApi({ runtime: host.runtime });
  render(createElement(IntegrationsPage, { api, runtime: host.runtime }));
  await openIntegrationForms();
  const save = await screen.findByRole<HTMLButtonElement>('button', { name: 'Save token' });
  await waitFor(() => expect((screen.getByLabelText('Access token') as HTMLInputElement).disabled).toBe(false));
  fireEvent.change(screen.getByLabelText('Access token'), { target: { value: 'fixture-token' } });
  fireEvent.click(save);
  const notice = await screen.findByText('Credentials saved on the server. Vendor access is unverified.');
  expect(notice.getAttribute('role')).toBe('status');
});

it.each([
  { route: '/addons/plugins', label: 'Plugins', kind: 'plugin' },
  { route: '/addons/agent-plugins', label: 'Agent Plugins', kind: 'agent-plugin' },
  { route: '/addons/skills', label: 'Skills', kind: 'skill' },
])('mounts $label from an ADD-ONS link and restores the hash route', async ({ route, label, kind }) => {
  const host = testStudio();
  window.location.hash = '/addons/plugins';
  const navigation = createNavigationController({ browser: browserRoutes({ host: window }), timers: host.timer.runtime.timers, timeoutMs: 5000 });
  try {
    const view = render(createElement(Shell, { ...host.props, navigation }));
    const group = screen.getByRole('region', { name: 'ADD-ONS' });
    const link = await within(group).findByRole('link', { name: label });
    expect(group.querySelectorAll('a')).toHaveLength(4);
    expect(screen.queryByRole('link', { name: 'Integrations' })).toBeNull();
    expect(screen.getByRole('link', { name: 'Connectors' }).getAttribute('href')).toBe('#/connect');
    expect(link.getAttribute('href')).toBe('#' + route);
    fireEvent.click(link);
    await waitFor(() => expect(navigation.getSnapshot()).toBe(route));
    expect(await screen.findByRole('heading', { level: 1, name: label })).toBeDefined();
    expect(link.getAttribute('aria-current')).toBe('page');
    // The page loads on demand; the page being left stays in the document, hidden, until it arrives.
    if (kind) await waitFor(() => expect(view.container.querySelector('[data-action="addons_install"]')?.getAttribute('data-addon-kind')).toBe(kind));
    else { await openIntegrationForms(); expect(await screen.findByRole('button', { name: 'Save token' })).toBeDefined(); }
    const restored = createNavigationController({ browser: browserRoutes({ host: window }), timers: host.timer.runtime.timers, timeoutMs: 5000 });
    expect(restored.getSnapshot()).toBe(route); restored.dispose();
    fireEvent.click(screen.getByRole('link', { name: 'Settings' }));
    expect(await screen.findByRole('heading', { level: 1, name: 'Settings' })).toBeDefined();
  } finally { navigation.dispose(); host.dispose(); window.location.hash = ''; }
});

it('renders declared package display names verbatim and finds them by name or package ID', async () => {
  const { runtime } = testRuntime();
  const sample = createSampleStudioApi({ runtime });
  const addons = sample.addons!;
  const api: StudioApiPort = { ...sample, addons: { ...addons, async list(input) {
    const result = await addons.list(input);
    if (!result.ok) return result;
    return { ok: true, value: { ...result.value, items: result.value.items.map(item => ({ ...item,
      name: item.id === 'sample-key-service' ? item.id : item.name })) } };
  } } };
  render(createElement(IntegrationsPage, { api, runtime }));
  fireEvent.click(screen.getByRole('tab', { name: 'Installed' }));
  await screen.findByRole('listitem', { name: 'Sample OAuth service' });
  expect(screen.getByRole('listitem', { name: 'Sample Key Service' })).toBeDefined();
  const search = screen.getByRole('searchbox', { name: 'Search add-ons' });
  fireEvent.change(search, { target: { value: 'SAMPLE OAUTH SERVICE' } });
  expect(screen.getByRole('listitem', { name: 'Sample OAuth service' })).toBeDefined();
  expect(screen.queryByRole('listitem', { name: 'Sample Key Service' })).toBeNull();
  fireEvent.change(search, { target: { value: 'sample-oauth-service' } });
  expect(screen.getByRole('listitem', { name: 'Sample OAuth service' })).toBeDefined();
  expect(screen.queryByRole('listitem', { name: 'Sample Key Service' })).toBeNull();
  expect(search.getAttribute('placeholder')).toBe('Search by name, description, or package ID');
});

it('redirects the legacy Integrations link to Agent Plugins', async () => {
  const host = testStudio(); window.location.hash = '/addons/integrations';
  const navigation = createNavigationController({ browser: browserRoutes({ host: window }), timers: host.timer.runtime.timers, timeoutMs: 5000 });
  try {
    render(createElement(Shell, { ...host.props, navigation, doc: document }));
    expect(await screen.findByRole('heading', { level: 1, name: 'Agent Plugins' })).toBeDefined();
    await waitFor(() => expect(navigation.getSnapshot()).toBe('/addons/agent-plugins'));
    expect(screen.getByRole('link', { name: 'Agent Plugins' }).getAttribute('aria-current')).toBe('page');
  } finally { navigation.dispose(); host.dispose(); window.location.hash = ''; }
});

it('accepts optional add-on snapshot rows while rejecting missing legacy or unknown rows', async () => {
  const host = testRuntime(); const api = createSampleStudioApi({ runtime: host.runtime });
  const result = await api.snapshot({});
  if (!result.ok) throw new Error('Legacy fixture snapshot must remain valid');
  const rows = { ...result.value.rows, '/addons/plugins': [], '/addons/agent-plugins': [], '/addons/skills': [], '/addons/integrations': [] };
  expect(parseStudioSnapshot({ input: { ...result.value, rows } }).ok).toBe(true);
  expect(parseStudioSnapshot({ input: { ...result.value, rows: { ...rows, '/addons/unknown': [] } } }).ok).toBe(false);
  const { campaigns: _, ...missing } = rows as Record<string, unknown>;
  expect(parseStudioSnapshot({ input: { ...result.value, rows: missing } }).ok).toBe(false);
  expect(parseStudioSnapshot({ input: { ...result.value, rows: { ...rows, '/addons/plugins': [{ id: 'malformed' }] } } }).ok).toBe(false);
});

it('renders declared OAuth extras and posts them while clearing private inputs before the response', async () => {
  const host = testRuntime(); const sample = createSampleStudioApi({ runtime: host.runtime });
  const pending = Promise.withResolvers<Awaited<ReturnType<NonNullable<StudioApiPort['addons']>['setOAuthClient']>>>();
  const requests: unknown[] = [];
  const api: StudioApiPort = { ...sample, addons: { ...sample.addons!, setOAuthClient: input => { requests.push(input.request); return pending.promise; } } };
  render(createElement(IntegrationsPage, { api, runtime: host.runtime }));
  await openIntegrationForms();
  const service = within(await screen.findByRole('listitem', { name: 'Sample OAuth service' }));
  await waitFor(() => expect(service.getByText('Client configuration required')).toBeDefined());
  fireEvent.click(service.getByText('OAuth client configuration'));
  expect(service.getByRole<HTMLButtonElement>('button', { name: 'Save client configuration' }).disabled).toBe(true);
  fireEvent.change(service.getByLabelText('Client ID'), { target: { value: 'fixture-client' } });
  fireEvent.change(service.getByLabelText('Client secret'), { target: { value: 'fixture-private-client' } });
  fireEvent.change(service.getByLabelText('Tenant ID'), { target: { value: 'tenant-fixture' } });
  expect(service.getByLabelText('Client secret').closest('[data-agent-private]')).toBeTruthy();
  fireEvent.click(service.getByRole('button', { name: 'Save client configuration' }));
  expect((service.getByLabelText('Client secret') as HTMLInputElement).value).toBe('');
  expect(requests).toEqual([{ pluginId: 'sample-oauth-service', client: { clientId: 'fixture-client', clientSecret: 'fixture-private-client', tenantId: 'tenant-fixture' } }]);
  await act(async () => pending.resolve({ ok: false, error: { code: 'unavailable', message: 'fixture-private-client', retryable: false } }));
  expect(service.getByRole('alert').textContent).not.toContain('fixture-private-client');
});
it.each(['first visit', 'reconnect', 'manual client'] as const)(
  'dynamic OAuth can sign in while manual-client OAuth waits for configuration (%s)', async mode => {
    const host = testRuntime(); const sample = createSampleStudioApi({ runtime: host.runtime });
    const pluginId = 'sample-oauth-service';
    const connections = mode === 'reconnect' ? [{ pluginId, connectionId: 'old-oauth', status: 'reconnect_required' as const }] : [];
    const credentialCards = sampleCredentialCards.filter(card => card.pluginId === pluginId && (mode === 'manual client' || card.saveKind === 'oauth'));
    const starts: unknown[] = [];
    const api: StudioApiPort = { ...sample, addons: { ...sample.addons!,
      async integrations() { return { ok: true, value: { items: connections, cursor: null } }; },
      async oauthStatus(input) {
        if ('pluginId' in input.query && input.query.pluginId === pluginId) {
          return { ok: true, value: { configured: false, credentialCards, connections, connectionsCursor: null } };
        }
        return sample.addons!.oauthStatus(input);
      },
    }, async tool(input) {
      if (input.call.name !== 'integrations_oauth_start') return sample.tool!(input);
      starts.push(input.call.input);
      return { ok: true, value: { status: 'completed', output: {
        transactionId: 'fixture-auth', authorizationUrl: 'https://accounts.example.test/authorize', expiresAt: 61000,
      } } };
    } };
    render(createElement(IntegrationsPage, { api, runtime: host.runtime }));
    await openIntegrationForms();
    const service = within(await screen.findByRole('listitem', { name: 'Sample OAuth service' }));
    const signIn = await service.findByRole('button', { name: 'Sign in with Sample OAuth service' }) as HTMLButtonElement;
    await waitFor(() => expect(signIn.disabled).toBe(mode === 'manual client'));
    fireEvent.click(signIn);
    if (mode === 'manual client') {
      expect(service.getByText('Client configuration required')).toBeDefined();
      expect(starts).toEqual([]);
      return;
    }
    expect(await service.findByRole('link', { name: 'Continue to Sample OAuth service' })).toBeDefined();
    expect(starts).toEqual([{ pluginId }]);
  });

it('starts sign-in through one policy card and reads its operation before offering an expiring HTTPS link', async () => {
  const challenge = { transactionId: 'challenge', authorizationUrl: 'https://accounts.example.test/authorize', expiresAt: 8640000000000000 };
  expect(oauthChallengeSchema.safeParse(challenge).success).toBe(true);
  expect(oauthChallengeSchema.safeParse({ ...challenge, authorizationUrl: 'http://accounts.example.test/authorize' }).success).toBe(false);
  expect(oauthChallengeSchema.safeParse({ ...challenge, authorizationUrl: 'https://user@accounts.example.test/authorize' }).success).toBe(false);
  expect(oauthChallengeSchema.safeParse({ ...challenge, authorizationUrl: 'https://:secret@accounts.example.test/authorize' }).success).toBe(false);
  expect(oauthChallengeSchema.safeParse({ ...challenge, expiresAt: 8640000000000001 }).success).toBe(false);
  const host = testRuntime(); const sample = createSampleStudioApi({ runtime: host.runtime });
  await sample.addons!.setOAuthClient({ request: { pluginId: 'sample-oauth-service', client: { clientId: 'fixture-client' } } });
  let operationId = ''; const names: string[] = []; let approved = false;
  const api: StudioApiPort = { ...sample,
    async tool(input) { if (input.call.name === 'om_message_connections' || input.call.name === 'om_measure_grants_list') return { ok: true, value: { status: 'completed', output: { items: [] } } }; names.push(input.call.name); operationId = input.call.operationId; return { ok: true, value: { status: 'pending', operationId, cardId: 'oauth-card' } }; },
    async approvalCard() { return { ok: true, value: { cardId: 'oauth-card', operationId, argumentsDigest: 'a'.repeat(64), arguments: { tool: 'integrations_oauth_start', input: { pluginId: 'sample-oauth-service' } }, classification: 'write', allowedChoices: ['allow', 'cancel'], expiresAt: 301000 } }; },
    async approve() { approved = true; return { ok: true, value: { status: 'recorded' } }; },
    async operation() { return approved ? { ok: true, value: { status: 'completed', operationId, output: { transactionId: 'transaction', authorizationUrl: 'https://accounts.example.test/authorize?state=fixture', expiresAt: 61000 } } } : { ok: true, value: { status: 'pending', operationId } }; },
  };
  const view = render(createElement(IntegrationsPage, { api, runtime: host.runtime }));
  await openIntegrationForms();
  const service = within(await screen.findByRole('listitem', { name: 'Sample OAuth service' }));
  await waitFor(() => expect((service.getByRole('button', { name: 'Sign in with Sample OAuth service' }) as HTMLButtonElement).disabled).toBe(false));
  fireEvent.click(service.getByRole('button', { name: 'Sign in with Sample OAuth service' }));
  await waitFor(() => expect(service.getByRole('article', { name: 'Review tool call' })).toBeDefined());
  expect(service.queryByRole('link', { name: 'Continue to Sample OAuth service' })).toBeNull();
  fireEvent.click(service.getByRole('button', { name: /^Allow$/ }));
  await waitFor(() => expect(approved).toBe(true));
  fireEvent.click(service.getByRole('button', { name: 'Check Sample OAuth service sign-in status' }));
  await waitFor(() => expect(service.getByRole('link', { name: 'Continue to Sample OAuth service' }).getAttribute('href')).toContain('https://accounts.example.test/'));
  expect(names).toEqual(['integrations_oauth_start']);
  await act(async () => host.advance({ ms: 60000 }));
  expect(service.queryByRole('link', { name: 'Continue to Sample OAuth service' })).toBeNull();
  view.unmount(); expect(host.pending()).toBe(0);
});

/** An unknown start may already have reached the provider; status reads must keep the same identity. */
it.each(['cancelled', 'interrupted', 'completed'] as const)('blocks another OAuth start while unknown, until reconciled as %s', async terminal => {
  const host = testRuntime(); const sample = createSampleStudioApi({ runtime: host.runtime });
  await sample.addons!.setOAuthClient({ request: { pluginId: 'sample-oauth-service', client: { clientId: 'fixture-client' } } });
  let operationId = ''; let starts = 0; let reconciled = false; const reads: string[] = [];
  const api: StudioApiPort = { ...sample,
    async tool(input) { if (input.call.name === 'om_message_connections' || input.call.name === 'om_measure_grants_list') return { ok: true, value: { status: 'completed', output: { items: [] } } }; starts++; operationId = input.call.operationId; return { ok: true, value: { status: 'pending', operationId, cardId: 'oauth-card' } }; },
    async approvalCard() { return { ok: true, value: oauthCard({ operationId }) }; },
    async operation(input) {
      reads.push(input.operationId);
      if (!reconciled) return { ok: true, value: { status: 'unknown', operationId, error: { code: 'unavailable', message: 'Fixture outcome unknown', retryable: false } } };
      if (terminal === 'completed') return { ok: true, value: { status: 'completed', operationId, output: { transactionId: 'reconciled-transaction', authorizationUrl: 'https://accounts.example.test/reconciled', expiresAt: 1000000 } } };
      return { ok: true, value: { status: terminal, operationId } };
    },
  };
  const view = render(createElement(IntegrationsPage, { api, runtime: host.runtime }));
  await openIntegrationForms();
  const service = within(await screen.findByRole('listitem', { name: 'Sample OAuth service' }));
  const signIn = await service.findByRole('button', { name: 'Sign in with Sample OAuth service' }) as HTMLButtonElement;
  await waitFor(() => expect(signIn.disabled).toBe(false));
  fireEvent.click(signIn);
  await waitFor(() => expect(service.getByRole('article', { name: 'Review tool call' })).toBeDefined());
  const originalId = operationId;
  fireEvent.click(service.getByRole('button', { name: 'Check Sample OAuth service sign-in status' }));
  await waitFor(() => expect(service.getByText('Sign-in outcome unresolved. Check status again before starting another sign-in.')).toBeDefined());
  expect(service.queryByRole('article', { name: 'Review tool call' })).toBeNull();
  await act(async () => host.advance({ ms: 300001 }));
  expect(signIn.disabled).toBe(true); fireEvent.click(signIn); expect(starts).toBe(1);
  fireEvent.click(service.getByRole('button', { name: 'Check Sample OAuth service sign-in status' }));
  await waitFor(() => expect(reads).toHaveLength(2));
  expect(reads).toEqual([originalId, originalId]); expect(signIn.disabled).toBe(true);
  reconciled = true;
  await waitFor(() => expect((service.getByRole('button', { name: 'Check Sample OAuth service sign-in status' }) as HTMLButtonElement).disabled).toBe(false));
  fireEvent.click(service.getByRole('button', { name: 'Check Sample OAuth service sign-in status' }));
  if (terminal === 'completed') {
    await waitFor(() => expect(service.getByRole('link', { name: 'Continue to Sample OAuth service' }).getAttribute('href')).toBe('https://accounts.example.test/reconciled'));
    expect(signIn.disabled).toBe(true);
  } else {
    await waitFor(() => expect(signIn.disabled).toBe(false));
  }
  expect(starts).toBe(1); expect(reads).toEqual([originalId, originalId, originalId]);
  view.unmount(); expect(host.pending()).toBe(0);
});

/** Pending receipt/card identity checks apply equally to the first load and recovery loads. */
it.each(['valid', 'wrong-operation', 'wrong-card'] as const)('recovers a failed OAuth approval read and rejects %s recovery evidence', async evidence => {
  const host = testRuntime(); const sample = createSampleStudioApi({ runtime: host.runtime });
  await sample.addons!.setOAuthClient({ request: { pluginId: 'sample-oauth-service', client: { clientId: 'fixture-client' } } });
  let operationId = ''; let starts = 0; let repaired = false; const cards: string[] = []; const operations: string[] = [];
  const api: StudioApiPort = { ...sample,
    async tool(input) { if (input.call.name === 'om_message_connections' || input.call.name === 'om_measure_grants_list') return { ok: true, value: { status: 'completed', output: { items: [] } } }; starts++; operationId = input.call.operationId; return { ok: true, value: { status: 'pending', operationId, cardId: 'oauth-card' } }; },
    async operation(input) { operations.push(input.operationId); return { ok: true, value: { status: 'pending', operationId, cardId: 'oauth-card' } }; },
    async approvalCard(input) {
      cards.push(input.cardId);
      if (cards.length === 1) return { ok: false, error: { code: 'unavailable', message: 'Fixture read failed', retryable: true } };
      const card = oauthCard({ operationId });
      if (!repaired && evidence === 'wrong-operation') return { ok: true, value: { ...card, operationId: 'foreign-operation' } };
      if (!repaired && evidence === 'wrong-card') return { ok: true, value: { ...card, cardId: 'foreign-card' } };
      return { ok: true, value: card };
    },
  };
  const view = render(createElement(IntegrationsPage, { api, runtime: host.runtime }));
  await openIntegrationForms();
  const service = within(await screen.findByRole('listitem', { name: 'Sample OAuth service' }));
  const signIn = await service.findByRole('button', { name: 'Sign in with Sample OAuth service' }) as HTMLButtonElement;
  await waitFor(() => expect(signIn.disabled).toBe(false)); fireEvent.click(signIn);
  await waitFor(() => expect(service.getByRole('alert').textContent).toContain('Sign-in approval unavailable.'));
  expect(signIn.disabled).toBe(true); expect(service.queryByRole('button', { name: /^Allow$/ })).toBeNull();
  fireEvent.click(service.getByRole('button', { name: 'Check Sample OAuth service sign-in status' }));
  if (evidence !== 'valid') {
    await waitFor(() => expect(service.getByRole('alert').textContent).toBe('Sign-in approval identity mismatch.'));
    expect(service.queryByRole('button', { name: /^Allow$/ })).toBeNull(); expect(signIn.disabled).toBe(true);
    repaired = true; fireEvent.click(service.getByRole('button', { name: 'Check Sample OAuth service sign-in status' }));
  }
  await waitFor(() => expect(service.getByRole('button', { name: /^Allow$/ })).toBeDefined());
  expect(starts).toBe(1); expect(cards).toEqual(Array(evidence === 'valid' ? 2 : 3).fill('oauth-card'));
  expect(operations).toEqual(Array(evidence === 'valid' ? 1 : 2).fill(operationId));
  view.unmount(); expect(host.pending()).toBe(0);
});

function oauthCard(required: { operationId: string }): import('@open-marketing/contracts').ConfirmationCard {
  return { cardId: 'oauth-card', operationId: required.operationId, argumentsDigest: 'a'.repeat(64), arguments: { tool: 'integrations_oauth_start', input: { pluginId: 'sample-oauth-service' } }, classification: 'write', allowedChoices: ['allow', 'cancel'], expiresAt: 301000 };
}

it('shows boolean plugin-secret status and clears private inputs before the save resolves', async () => {
  const host = testRuntime(); const sample = createSampleStudioApi({ runtime: host.runtime });
  const pending = Promise.withResolvers<Awaited<ReturnType<NonNullable<StudioApiPort['addons']>['setPluginSecret']>>>();
  let request: Parameters<NonNullable<StudioApiPort['addons']>['setPluginSecret']>[0]['request'] | undefined;
  let reads = 0; let saves = 0;
  const api: StudioApiPort = { ...sample, addons: { ...sample.addons!,
    async pluginSecretStatus(input) { if (++reads === 1) return { ok: false, error: { code: 'unavailable', message: 'Fixture unavailable', retryable: false } }; return sample.addons!.pluginSecretStatus(input); },
    setPluginSecret(input) { request = input.request; if (++saves === 1) return pending.promise; if (saves === 2) throw new Error('Fixture save failed'); return sample.addons!.setPluginSecret(input); },
  } };
  const view = render(createElement(IntegrationsPage, { api, runtime: host.runtime }));
  await openIntegrationForms();
  const service = within(await screen.findByRole('listitem', { name: 'Sample key service' }));
  await waitFor(() => expect(reads).toBe(1)); expect(service.getByText('Status unavailable')).toBeDefined();
  await waitFor(() => expect((service.getByRole('button', { name: 'Refresh secret status' }) as HTMLButtonElement).disabled).toBe(false));
  fireEvent.click(service.getByRole('button', { name: 'Refresh secret status' }));
  await service.findByText('Secret not configured');
  const secret = service.getByLabelText('Service key') as HTMLInputElement;
  fireEvent.change(secret, { target: { value: 'fixture-plugin-secret-sentinel' } });
  expect(secret.type).toBe('password'); expect(secret.dataset.private).toBe('true'); expect(secret.hasAttribute('data-agent-private')).toBe(true);
  expect(secret.form?.dataset.private).toBe('true'); expect(secret.form?.dataset.agentPrivate).toBe('true');
  fireEvent.click(service.getByRole('button', { name: 'Save secret' }));
  expect(secret.value).toBe('');
  expect(request).toEqual({ pluginId: 'sample-key-service', values: { serviceKey: 'fixture-plugin-secret-sentinel' } });
  await act(async () => { pending.resolve(await sample.addons!.setPluginSecret({ request: request! })); });
  await service.findByText('Secret configured');
  expect(await sample.addons!.pluginSecretStatus({ pluginId: 'sample-key-service' })).toEqual({ ok: true, value: { configured: true } });
  expect(view.container.innerHTML).not.toContain('fixture-plugin-secret-sentinel');
  expect(view.container.textContent).not.toContain('fixture-plugin-secret-sentinel');
  expect(screen.queryByText('Connection verified')).toBeNull();
  fireEvent.change(secret, { target: { value: 'fixture-failed-secret' } });
  fireEvent.click(service.getByRole('button', { name: 'Save secret' }));
  expect(secret.value).toBe('');
  await service.findByText('Save unconfirmed. Refresh before resubmitting.');
  fireEvent.change(secret, { target: { value: 'fixture-unsaved-secret' } });
  fireEvent.click(service.getByRole('button', { name: 'Show Service key' }));
  fireEvent.click(service.getByRole('button', { name: 'Clear secret' }));
  expect(secret.value).toBe('');
  expect(secret.type).toBe('password');
  await service.findByText('Secret not configured');
});
it('rejects malformed owner configuration before HTTP and rejects tainted status replies', async () => {
  const host = testRuntime(); let calls = 0;
  const api = createHttpStudioApi({ runtime: host.runtime, baseUrl: 'http://fixture.test', observer: { observe() {} }, fetch: async () => { calls++; return Response.json({ ok: true, value: { configured: true, clientId: 'fixture', clientSecret: 'must-not-arrive' } }); } });
  expect((await api.addons!.setOAuthClient({ request: { pluginId: 'sample-oauth-service', client: { tenantId: 'fixture' } } as never })).ok).toBe(false);
  expect(calls).toBe(0);
  expect((await api.addons!.oauthStatus({ query: { pluginId: 'sample-oauth-service' } })).ok).toBe(false);
  expect(calls).toBe(1);
});


it.each(['sample', 'http'] as const)('%s conversion settings read is empty in sample mode and writes are unavailable', async adapter => {
  const host = testRuntime(); const sample = createSampleStudioApi({ runtime: host.runtime });
  const calls: { path: string; init?: RequestInit }[] = [];
  const api = adapter === 'sample' ? sample : createHttpStudioApi({ runtime: host.runtime, baseUrl: 'http://fixture.test', observer: { observe() {} }, fetch: transport({ api: sample, calls }) });
  expect(await api.addons!.conversionSettings({ pluginId: 'fixture' })).toEqual({ ok: true, value: { pluginId: 'fixture', declaration: null, values: null } });
  expect(await addonCall({ api: api, name: 'integrations_conversion_settings_set', input: { pluginId: 'fixture', values: {} } })).toMatchObject({ ok: false, error: { code: 'unavailable' } });
  expect(host.pending()).toBe(0);
});

it('loads non-secret declared conversion fields and parses textarea mappings as exact string values on save', async () => {
  const host = testRuntime(); const sample = createSampleStudioApi({ runtime: host.runtime }); const requests: unknown[] = [];
  const pluginId = 'sample-key-service';
  const declaration = { fields: [{ name: 'targets', label: 'Definition targets', hint: 'One key=value per line', kind: 'string-map' as const, format: 'decimal-id' as const },
    { name: 'code', label: 'Source code', kind: 'string' as const, format: 'code' as const }] };
  const api: StudioApiPort = { ...sample, addons: { ...sample.addons!,
    async conversionSettings(input) { return { ok: true, value: { pluginId: input.pluginId, declaration: input.pluginId === pluginId ? declaration : null, values: input.pluginId === pluginId ? { targets: { signup: '123' }, code: 'old' } : null } }; },
  }, async tool(input) {
    if (input.call.name !== 'integrations_conversion_settings_set') return sample.tool!(input);
    const request = setConversionSettingsSchema.parse(input.call.input);
    requests.push(request); return completedTool({ output: { pluginId, declaration, values: request.values } });
  } };
  const model = renderHook(() => useConversionSettings({ api, runtime: host.runtime, pluginId }));
  await waitFor(() => expect(model.result.current.fields).toHaveLength(2));
  const [targets, code] = model.result.current.fields;
  expect(targets!.defaultValue).toBe('signup=123'); expect(code!.defaultValue).toBe('old');
  expect(targets!.nonSecret).toBe(true); expect(code!.nonSecret).toBe(true);
  const submit = (values: Record<string, string>): void => {
    const form = document.createElement('form');
    for (const [name, value] of Object.entries(values)) {
      const input = document.createElement(name === 'targets' ? 'textarea' : 'input');
      input.name = name; input.value = value; form.append(input);
    }
    model.result.current.submit({ preventDefault() {}, currentTarget: form } as FormEvent<HTMLFormElement>);
  };
  act(() => submit({ targets: ' signup = 1234567890123456789 \n trial=456 ', code: 'source_code' }));
  await waitFor(() => expect(model.result.current.status).toBe('Saved'));
  expect(requests).toEqual([{ pluginId, values: { targets: { signup: '1234567890123456789', trial: '456' }, code: 'source_code' } }]);
  act(() => submit({ targets: 'signup=123\nsignup=456', code: 'source_code' }));
  expect(model.result.current.status).toBe('Enter valid settings; mappings use one unique key=value pair per line.');
  expect(requests).toHaveLength(1);
  model.unmount(); expect(host.pending()).toBe(0);

  // The public UI now opens the assistant; declared settings are no longer edited inline.
  await sample.addons!.connect({ request: { pluginId, connectionId: 'sample-token', plaintext: 'fixture-secret' } });
  const onOpenChat = vi.fn();
  const view = render(createElement(IntegrationsPage, { api, runtime: host.runtime, onOpenChat }));
  await openIntegrationForms();
  fireEvent.click(await screen.findByRole('tab', { name: 'Advanced' }));
  const service = within(await screen.findByRole('region', { name: 'Sample key service conversion sharing' }));
  fireEvent.click(service.getByRole('button', { name: 'Ask the assistant to configure conversions' }));
  expect(onOpenChat).toHaveBeenCalledTimes(1);
  expect(service.queryByRole('textbox', { name: /^Definition targets/ })).toBeNull();
  expect(requests).toHaveLength(1);
  view.unmount(); expect(host.pending()).toBe(0);
});

it('keeps the confirmed switch state after refusal and exposes pending state', async () => {
  const host = testRuntime(); const sample = createSampleStudioApi({ runtime: host.runtime });
  await installFixture({ api: sample, input: upload });
  const pending = Promise.withResolvers<Awaited<ReturnType<NonNullable<StudioApiPort['tool']>>>>();
  const requests: unknown[] = [];
  const api: StudioApiPort = { ...sample, tool(input) { requests.push(input.call.input); return pending.promise; } };
  render(createElement(PluginsPage, { api, runtime: host.runtime }));
  const toggle = await screen.findByRole('switch', { checked: true }) as HTMLButtonElement;
  await waitFor(() => expect(toggle.disabled).toBe(false));
  fireEvent.click(toggle);
  expect(toggle.getAttribute('aria-busy')).toBe('true'); expect(toggle.disabled).toBe(true);
  await act(async () => { pending.resolve({ ok: false, error: { code: 'conflict', message: 'Change could not be saved.', retryable: true } }); });
  expect(await screen.findByRole('alert')).toHaveProperty('textContent', 'Change could not be saved.');
  expect(toggle.getAttribute('aria-checked')).toBe('true'); expect(requests).toEqual([expect.objectContaining({ enabled: false })]);
});

it('opens a read-only package listing, selects binary files, closes and restores focus', async () => {
  const host = testRuntime(); const sample = createSampleStudioApi({ runtime: host.runtime });
  await installFixture({ api: sample, input: upload });
  const api = { ...sample, addons: { ...sample.addons!, async packageFiles() { return { ok: true as const, value: { files: [
    { relativePath: 'README.md', sizeBytes: 5, content: 'Hello', omitted: null },
    { relativePath: 'asset.bin', sizeBytes: 2, content: null, omitted: 'binary' as const },
  ], truncated: true } }; } } };
  render(createElement(PluginsPage, { api, runtime: host.runtime }));
  const eye = await screen.findByRole('button', { name: /^Inspect package files — / });
  eye.focus(); fireEvent.click(eye);
  const modal = await screen.findByRole('dialog');
  expect(await within(modal).findByText('Hello')).toBeDefined();
  expect(within(modal).getByRole('note').textContent).toContain('inspection limit');
  fireEvent.click(within(modal).getByRole('button', { name: 'asset.bin' }));
  expect(within(modal).getByRole('status').textContent).toBe('Content unavailable: binary.');
  expect(within(modal).queryByRole('textbox')).toBeNull();
  expect(Array.from(modal.querySelectorAll('button')).every(button => button.dataset.agentElement)).toBe(true);
  fireEvent.click(within(modal).getByRole('button', { name: 'Close' }));
  expect(screen.queryByRole('dialog')).toBeNull(); expect(document.activeElement).toBe(eye);
});

it('uses the jump button label as the tooltip of the icon-only button', async () => {
  function Tooltips() { useStudioTooltips(); return createElement(TooltipLayer); }
  const view = render(createElement(Tooltips));
  try {
    const wrapper = document.createElement('div');
    wrapper.innerHTML = '<button type="button" class="jini-message-list__jump-btn">Jump to latest</button>';
    document.body.append(wrapper);
    const button = screen.getByRole('button', { name: 'Jump to latest' });
    await waitFor(() => expect(button.dataset.tooltip).toBe('Jump to latest'));
    expect(button.classList.contains('jini-tooltip')).toBe(true);
    wrapper.remove();
  } finally { view.unmount(); }
});

it('keeps tooltips off chat history rows', async () => {
  function Tooltips() { useStudioTooltips(); return createElement(TooltipLayer); }
  const view = render(createElement(Tooltips));
  const list = document.createElement('div');
  try {
    list.className = 'jini-conv-list';
    list.innerHTML = '<button type="button" title="Double-click to rename">Spring plan</button>';
    document.body.append(list);
    const row = screen.getByRole('button', { name: 'Spring plan' });
    await waitFor(() => expect(row.hasAttribute('title')).toBe(false));
    expect(row.classList.contains('jini-tooltip')).toBe(false);
  } finally { list.remove(); view.unmount(); }
});

it('keeps tooltips out of the chat input area and keeps the accessible name', async () => {
  function Tooltips() { useStudioTooltips(); return createElement(TooltipLayer); }
  const view = render(createElement(Tooltips));
  const area = document.createElement('div');
  try {
    area.className = 'jini-chat-pane__controls';
    area.innerHTML = '<button type="button" title="Send" aria-label="Send"></button>';
    document.body.append(area);
    const button = screen.getByRole('button', { name: 'Send' });
    await waitFor(() => expect(button.hasAttribute('title')).toBe(false));
    expect(button.classList.contains('jini-tooltip')).toBe(false);
    button.title = 'Add a message first';
    await waitFor(() => expect(button.hasAttribute('title')).toBe(false));
    expect(button.dataset.tooltip).toBeUndefined();
    expect(screen.getByRole('button', { name: 'Send' })).toBe(button);
    const trigger = document.createElement('button');
    trigger.className = 'jini-runtime-dropup-trigger'; trigger.setAttribute('aria-label', 'Model: Long name');
    area.append(trigger); trigger.focus();
    const bubble = document.createElement('span'); bubble.className = 'info-tip-bubble';
    document.body.append(bubble);
    await waitFor(() => expect(bubble.style.display).toBe('none'));
    bubble.remove();
  } finally { area.remove(); view.unmount(); }
});

it('drops the bubble when a collapsed-sidebar link loses its tooltip on expand', async () => {
  function Tooltips() { useStudioTooltips(); return createElement(TooltipLayer); }
  const view = render(createElement(Tooltips));
  const link = document.createElement('a'); link.className = 'nav-link'; link.setAttribute('aria-label', 'Calendar'); link.dataset.tooltip = 'Calendar';
  document.body.append(link);
  try {
    await waitFor(() => expect(link.classList.contains('jini-tooltip')).toBe(true));
    link.removeAttribute('data-tooltip');
    await waitFor(() => expect(link.classList.contains('jini-tooltip')).toBe(false));
  } finally { link.remove(); view.unmount(); }
});

it('closes a titled tooltip when the pointer leaves and shows it again on the next hover', async () => {
  function Tooltips() { useStudioTooltips(); return createElement(TooltipLayer); }
  const view = render(createElement(Tooltips));
  const button = document.createElement('button'); button.title = 'Chat settings'; button.setAttribute('aria-label', 'Chat settings');
  document.body.append(button);
  try {
    await waitFor(() => expect(button.classList.contains('jini-tooltip')).toBe(true));
    for (const round of [1, 2]) {
      fireEvent.pointerOver(button, { pointerType: 'mouse' });
      expect((await screen.findByRole('tooltip')).textContent, 'hover ' + round).toBe('Chat settings');
      fireEvent.pointerOut(button, { pointerType: 'mouse' });
      await waitFor(() => expect(screen.queryByRole('tooltip')).toBeNull());
      await waitFor(() => expect(button.getAttribute('title')).toBe('Chat settings'));
    }
  } finally { button.remove(); view.unmount(); }
});

it('opens the chat header tooltips below the header and leaves other tooltips alone', async () => {
  function Tooltips() { useStudioTooltips(); return createElement(TooltipLayer); }
  const view = render(createElement(Tooltips));
  const area = document.createElement('div');
  try {
    area.innerHTML = '<aside id="om-chat"><div class="jini-chat-pane__header"><h2 class="jini-chat-pane__title" title="Campaign review"></h2><span class="om-chat-header-actions"><button title="API keys"></button></span><div class="jini-conv-menu"><button title="New chat"></button></div></div></aside><button title="Elsewhere"></button>';
    document.body.append(area);
    const tooltip = ({ title }: { title: string }) => area.querySelector<HTMLElement>('[data-tooltip="' + title + '"]');
    await waitFor(() => expect(tooltip({ title: 'Elsewhere' })).not.toBeNull());
    for (const title of ['Campaign review', 'API keys']) expect(tooltip({ title })?.dataset.tooltipPlacement).toBe('bottom');
    for (const title of ['New chat', 'Elsewhere']) expect(tooltip({ title })?.dataset.tooltipPlacement).toBeUndefined();
  } finally { area.remove(); view.unmount(); }
});

it('adapts lazy title controls to Jini tooltips and updates changed titles', async () => {
  function Tooltips() { useStudioTooltips(); return createElement(TooltipLayer); }
  render(createElement(Tooltips));
  const button = document.createElement('button'); button.title = 'Inspect package files'; button.textContent = 'Eye';
  document.body.append(button);
  try {
    await waitFor(() => expect(button.classList.contains('jini-tooltip')).toBe(true));
    expect(button.dataset.tooltip).toBe('Inspect package files');
    fireEvent.pointerOver(button, { pointerType: 'mouse' });
    expect((await screen.findByRole('tooltip')).textContent).toBe('Inspect package files');
    fireEvent.pointerOut(button, { pointerType: 'mouse' });
    button.title = 'Updated inspection';
    await waitFor(() => expect(button.dataset.tooltip).toBe('Updated inspection'));
    fireEvent.keyDown(document, { key: 'Tab' }); fireEvent.focusIn(button);
    expect((await screen.findByRole('tooltip')).textContent).toBe('Updated inspection');
    fireEvent.keyDown(button, { key: 'Escape' });
    await waitFor(() => expect(screen.queryByRole('tooltip')).toBeNull());
  } finally { button.remove(); }
});

/** Follow the public service controls before asserting the unchanged private forms. */
async function openIntegrationForms() {
  fireEvent.click(screen.getByRole('tab', { name: 'Installed' }));
  await screen.findByRole('button', { name: 'Connect Sample key service' });
  for (const button of screen.getAllByRole('button', { name: /^Connect Sample / })) {
    if (button.getAttribute('aria-expanded') === 'false') fireEvent.click(button);
  }
}
