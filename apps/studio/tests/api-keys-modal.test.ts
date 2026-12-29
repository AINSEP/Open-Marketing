/** @vitest-environment jsdom */
import { act, cleanup, fireEvent, screen, within } from '@testing-library/react';
import { createElement } from 'react';
import { afterEach, expect, it, vi } from 'vitest';
import type { AddonSummary, CredentialCard, IntegrationSummary } from '@open-marketing/contracts';
import type { StudioApiPort } from '../src/shared/api/index.js';
import { OMChatPane } from '../src/widgets/om-chat/OMChatPane.js';
import { testStudio } from './support/studio.js';
import { renderWithStudioUi as render } from './support/render.js';

afterEach(() => {
  cleanup();
  for (const method of ['showModal', 'close']) Reflect.deleteProperty(HTMLDialogElement.prototype, method);
});

function plugin(required: { id: string; name: string; enabled?: boolean }): AddonSummary {
  return { ...required, enabled: required.enabled ?? true, kind: 'agent-plugin', version: '1', revision: '1', description: '' };
}
function card(required: { id: string; kind: CredentialCard['saveKind'] }): CredentialCard {
  const key = required.kind === 'api-key';
  return { pluginId: required.id, target: required.id, title: 'Connect account', label: key ? 'Account credential' : 'Account sign-in',
    category: 'Testing', intro: 'Account setup', usedFor: [], helpUrl: 'https://example.test/setup', helpLabel: 'Get credentials',
    baseUrl: 'https://example.test', actionSupported: true, saveKind: required.kind,
    ...(key ? { tokenPattern: '^fixture-[a-z]+$', secretFields: [{ name: 'token', label: 'Access key', required: true }] } : {}) };
}

function stubNativeDialog() {
  const opener = { element: null as HTMLElement | null };
  Object.defineProperties(HTMLDialogElement.prototype, {
    showModal: { configurable: true, value(this: HTMLDialogElement) {
      opener.element = document.activeElement as HTMLElement;
      this.open = true;
      this.querySelector('button')?.focus();
    } },
    close: { configurable: true, value(this: HTMLDialogElement) {
      this.open = false;
      opener.element?.focus();
    } },
  });
}

it('shows a ready API key card without waiting for other plugins', async () => {
  const host = testStudio();
  stubNativeDialog();
  const slow = Promise.withResolvers<void>();
  const addons = host.props.api.addons!;
  const api: StudioApiPort = { ...host.props.api, addons: { ...addons,
    async list() {
      return { ok: true, value: { cursor: null, items: [plugin({ id: 'fast-key', name: 'Ready account' }), plugin({ id: 'slow-key', name: 'Later account' })] } };
    },
    async oauthStatus({ query }) {
      const id = 'pluginId' in query ? query.pluginId : 'fast-key';
      if (id === 'slow-key') await slow.promise;
      return { ok: true, value: { configured: false, connectionsCursor: null, connections: [], credentialCards: [card({ id, kind: 'api-key' })] } };
    },
  } };
  try {
    render(createElement(OMChatPane, { ...host.props, api, sample: true, available: true, open: true, toggle: vi.fn() }));
    fireEvent.click(screen.getByRole('button', { name: 'API keys' }));
    const dialog = within(screen.getByRole('dialog', { name: 'API keys' }));
    const began = performance.now();
    await dialog.findByRole('heading', { name: 'Ready account' });
    console.info('speed-1208 first key card %d ms while second status was blocked', Math.round(performance.now() - began));
    const pending = dialog.getByRole('heading', { name: 'Later account' }).closest('li');
    expect(pending?.getAttribute('aria-busy')).toBe('true');
    expect(dialog.getAllByLabelText('Access key')).toHaveLength(1);
    await act(async () => slow.resolve());
    await vi.waitFor(() => expect(dialog.getByRole('heading', { name: 'Later account' }).closest('li')?.hasAttribute('aria-busy')).toBe(false));
  } finally { slow.resolve(); host.dispose(); }
});

it('names catalog credentials on cold open before their status reads finish', async () => {
  const host = testStudio();
  stubNativeDialog();
  const addons = host.props.api.addons!;
  const pluginId = 'apple-search-ads';
  const status = Promise.withResolvers<void>();
  const api: StudioApiPort = { ...host.props.api, addons: { ...addons,
    list: async () => ({ ok: true, value: { cursor: null, items: [plugin({ id: pluginId, name: pluginId })] } }),
    async oauthStatus() {
      await status.promise;
      return { ok: true, value: { configured: false, connectionsCursor: null, connections: [],
        credentialCards: [{ ...card({ id: pluginId, kind: 'api-key' }), title: 'Apple Ads' }] } };
    },
  } };
  try {
    render(createElement(OMChatPane, { ...host.props, api, sample: true, available: true, open: true, toggle: vi.fn() }));
    fireEvent.click(screen.getByRole('button', { name: 'API keys' }));
    const dialog = within(screen.getByRole('dialog', { name: 'API keys' }));
    const named = await dialog.findByRole('heading', { level: 3 });
    expect(named.textContent).not.toBe(pluginId);
    expect(named.closest('li')?.getAttribute('aria-busy')).toBe('true');
    expect(dialog.queryByLabelText('Access key')).toBeNull();
    await act(async () => status.resolve());
    await vi.waitFor(() => expect(dialog.getByRole('heading', { name: 'Apple Ads' }).closest('li')?.hasAttribute('aria-busy')).toBe(false));
    expect(await dialog.findByLabelText('Access key')).toBeTruthy();
  } finally { status.resolve(); host.dispose(); }
});

it('opens from chat, lists enabled credentials, validates and saves through tokenPaste, and never renders the secret', { timeout: 15_000 }, async () => {
  const host = testStudio();
  stubNativeDialog();
  const secret = 'fixture-privatekey';
  const plugins = [
    plugin({ id: 'oauth-fixture', name: 'Alpha account' }),
    plugin({ id: 'key-fixture', name: 'Zulu account' }),
    plugin({ id: 'disabled-fixture', name: 'Disabled account', enabled: false }),
    { ...plugin({ id: 'no-credentials', name: 'No credentials' }), hasCredentialCards: false },
  ];
  const connections: IntegrationSummary[] = [{ pluginId: 'oauth-fixture', connectionId: 'oauth-transaction', status: 'saved' }];
  const addons = host.props.api.addons!;
  const list: typeof addons.list = async () => ({ ok: true, value: { items: plugins, cursor: null } });
  const integrations = vi.fn<typeof addons.integrations>(async () => ({ ok: true, value: { items: connections, cursor: null } }));
  const oauthStatus = vi.fn<typeof addons.oauthStatus>(async ({ query }) => ({ ok: true, value: {
    configured: false, connectionsCursor: null,
    credentialCards: 'pluginId' in query && query.pluginId !== 'no-credentials'
      ? [card({ id: query.pluginId, kind: query.pluginId === 'oauth-fixture' ? 'oauth' : 'api-key' })] : [],
    connections: connections.filter(row => 'pluginId' in query && query.pluginId === row.pluginId),
  } }));
  const tokenPaste = vi.fn<NonNullable<StudioApiPort['tokenPaste']>>(async () => {
    connections.push({ pluginId: 'key-fixture', connectionId: 'key-fixture', status: 'saved' });
    return { ok: true, value: { status: 'saved', pluginId: 'key-fixture', target: 'key-fixture', title: secret, text: secret } };
  });
  const api: StudioApiPort = { ...host.props.api, tokenPaste, addons: { ...addons, list, integrations, oauthStatus } };
  try {
    render(createElement(OMChatPane, { ...host.props, api, sample: true, available: true, open: true, toggle: vi.fn() }));
    // One click from the chat header, with no settings dialog in between.
    const trigger = screen.getByRole('button', { name: 'API keys' });
    expect(screen.queryByRole('dialog', { name: 'Chat settings' })).toBeNull();
    expect(trigger.closest('.jini-chat-pane__header')).not.toBeNull();
    trigger.focus();
    fireEvent.click(trigger);
    const dialog = screen.getByRole('dialog', { name: 'API keys' });
    expect(screen.queryByRole('dialog', { name: 'Chat settings' })).toBeNull();
    const modal = within(dialog);
    await modal.findByRole('heading', { name: 'Zulu account' });
    expect(modal.getAllByRole('heading', { level: 3 }).map(heading => heading.textContent)).toEqual(['Zulu account', 'Alpha account']);
    expect(dialog.getAttribute('data-agent-private')).toBe('true');
    expect(dialog.querySelector('[data-agent-element="tab-api-keys"]')?.closest('[data-agent-private="true"]')).toBe(dialog);
    expect(dialog.textContent).not.toContain('key-fixture');
    expect(modal.queryByText('Disabled account')).toBeNull();
    expect(modal.queryByText('No credentials')).toBeNull();
    expect(oauthStatus).not.toHaveBeenCalledWith(expect.objectContaining({ query: { pluginId: 'no-credentials' } }));
    expect(integrations).not.toHaveBeenCalled();
    expect(modal.getByText('Sign-in saved, not verified')).toBeTruthy();
    expect(modal.getByRole('link', { name: 'Open Plugins' }).getAttribute('href')).toBe('#/addons/agent-plugins');

    const input = modal.getByLabelText<HTMLInputElement>('Access key');
    const save = modal.getByRole<HTMLButtonElement>('button', { name: 'Save' });
    expect(save.disabled).toBe(true);
    expect(input.type).toBe('password');
    const reveal = modal.getByRole('button', { name: 'Show Access key' });
    expect(reveal.parentElement).toBe(input.parentElement);
    expect(input.hasAttribute('data-agent-private')).toBe(true);
    expect(reveal.hasAttribute('data-agent-private')).toBe(true);
    fireEvent.change(input, { target: { value: 'wrong-format' } });
    fireEvent.click(reveal);
    expect(input.type).toBe('text');
    fireEvent.click(save);
    expect(input.type).toBe('password');
    expect(modal.getByText('The key does not match the required format.').closest('[role="status"]')?.classList.contains('is-error')).toBe(true);
    expect(tokenPaste).not.toHaveBeenCalled();

    tokenPaste.mockResolvedValueOnce({ ok: false, error: { code: 'unavailable', message: secret, retryable: false } });
    fireEvent.change(input, { target: { value: secret } });
    fireEvent.click(save);
    await modal.findByText('Save could not be confirmed. Reopen API keys to check status.');
    expect(dialog.outerHTML).not.toContain(secret);

    fireEvent.change(input, { target: { value: secret } });
    fireEvent.click(save);
    const receipt = await modal.findByText('Credential saved.');
    expect(receipt.closest('[role="status"]')?.classList.contains('jini-is-success')).toBe(true);
    expect(tokenPaste).toHaveBeenCalledWith({ request: { text: secret }, signal: expect.any(AbortSignal) });
    expect(input.value).toBe('');
    expect(modal.getByText('Saved')).toBeTruthy();
    expect(modal.getAllByRole('heading', { level: 3 }).map(heading => heading.textContent)).toEqual(['Alpha account', 'Zulu account']);
    expect(dialog.outerHTML).not.toContain(secret);
    expect(oauthStatus.mock.calls.filter(([input]) => 'pluginId' in input.query && input.query.pluginId === 'key-fixture')).toHaveLength(2);

    const pluginsLink = modal.getByRole('link', { name: 'Open Plugins' });
    pluginsLink.focus();
    fireEvent.keyDown(pluginsLink, { key: 'Tab' });
    const close = modal.getByRole('button', { name: 'Close API keys' });
    expect(document.activeElement).toBe(close);
    fireEvent.keyDown(close, { key: 'Tab', shiftKey: true });
    expect(document.activeElement).toBe(pluginsLink);
    fireEvent(dialog, new Event('cancel', { cancelable: true }));
    expect(screen.queryByRole('dialog', { name: 'API keys' })).toBeNull();
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'API keys' }));
  } finally { host.dispose(); }
});

it('saves declared plugin fields and uses the existing browser sign-in flow', { timeout: 15_000 }, async () => {
  const host = testStudio();
  stubNativeDialog();
  const { api: sample, runtime } = host.props;
  const addons = sample.addons!;
  const pluginId = 'mixed-fixture', transactionId = 'sign-in-fixture';
  const plugins = [plugin({ id: pluginId, name: 'Partner account' })];
  const secretCard: CredentialCard = { ...card({ id: pluginId, kind: 'plugin-secret' }), target: 'settings',
    label: 'Partner settings', secretFields: [{ name: 'access', label: 'Partner access key', required: true }] };
  let configured = false;
  const pluginSecretStatus = vi.fn<typeof addons.pluginSecretStatus>(async () => configured
    ? { ok: false, error: { code: 'unavailable', message: 'fixture-value', retryable: false } }
    : { ok: true, value: { configured: false } });
  const setPluginSecret = vi.fn<typeof addons.setPluginSecret>(async () => {
    configured = true;
    return { ok: true, value: { configured } };
  });
  const tool = vi.fn<NonNullable<StudioApiPort['tool']>>(async () => ({
    ok: true, value: { status: 'completed', output: { transactionId, authorizationUrl: 'https://example.test/sign-in', expiresAt: runtime.clock.now({}) + 1000 } },
  }));
  const oauthStatus: typeof addons.oauthStatus = async ({ query }) => 'pluginId' in query
    ? { ok: true, value: { configured: false, credentialCards: [secretCard, card({ id: pluginId, kind: 'oauth' })], connections: [], connectionsCursor: null } }
    : { ok: true, value: { status: 'complete', connection: { pluginId, connectionId: transactionId, status: 'saved' } } };
  const api: StudioApiPort = { ...sample, tool, addons: { ...addons, oauthStatus, setPluginSecret, pluginSecretStatus,
    list: async () => ({ ok: true, value: { items: plugins, cursor: null } }) } };
  try {
    render(createElement(OMChatPane, { ...host.props, api, sample: true, available: true, open: true, toggle: vi.fn() }));
    fireEvent.click(screen.getByRole('button', { name: 'API keys' }));
    const modal = within(screen.getByRole('dialog', { name: 'API keys' }));
    const input = await modal.findByLabelText<HTMLInputElement>('Partner access key');
    fireEvent.change(input, { target: { value: 'fixture-value' } });
    fireEvent.click(modal.getByRole('button', { name: 'Save' }));
    await modal.findByText('Credential saved. Status could not be confirmed.');
    expect(modal.getByText('Status unavailable')).toBeTruthy();
    expect(modal.getByRole('region', { name: 'Partner settings' }).outerHTML).not.toContain('fixture-value');
    expect(setPluginSecret).toHaveBeenCalledWith({ request: { pluginId, values: { access: 'fixture-value' } }, signal: expect.any(AbortSignal) });
    expect(pluginSecretStatus).toHaveBeenCalledTimes(2);
    expect(input.value).toBe('');

    fireEvent.click(modal.getByRole('button', { name: 'Connect' }));
    expect(tool).toHaveBeenCalledWith({ call: { name: 'integrations_oauth_start', operationId: expect.any(String), input: { pluginId } }, signal: expect.any(AbortSignal) });
    expect((await modal.findByRole('link', { name: 'Continue to Partner account' })).getAttribute('href')).toBe('https://example.test/sign-in');
    fireEvent.click(modal.getByRole('button', { name: 'Check sign-in status' }));
    expect(await modal.findByText('Sign-in saved, not verified')).toBeTruthy();
  } finally { host.dispose(); }
});

it('loads later plugin and connection pages before showing which credentials are saved', { timeout: 15_000 }, async () => {
  const host = testStudio();
  stubNativeDialog();
  const addons = host.props.api.addons!;
  const pluginId = 'later-plugin';
  const list = vi.fn<typeof addons.list>(async ({ query }) => ({
    ok: true, value: query.cursor
      ? { items: [plugin({ id: pluginId, name: pluginId })], cursor: null }
      : { items: [plugin({ id: 'disabled', name: 'Disabled account', enabled: false })], cursor: 'next-plugin' },
  }));
  const integrations = vi.fn<typeof addons.integrations>(async ({ query }) => ({
    ok: true, value: query.cursor
      ? { items: [{ pluginId, connectionId: pluginId, status: 'saved' }], cursor: null }
      : { items: [], cursor: 'next-connection' },
  }));
  const oauthStatus = vi.fn<typeof addons.oauthStatus>(async () => ({ ok: true, value: {
    configured: false, connections: [], connectionsCursor: 'more-for-plugin', credentialCards: [{ ...card({ id: pluginId, kind: 'api-key' }), title: 'Later account' }],
  } }));
  const api = { ...host.props.api, addons: { ...addons, list, integrations, oauthStatus } };
  try {
    render(createElement(OMChatPane, { ...host.props, api, sample: true, available: true, open: true, toggle: vi.fn() }));
    fireEvent.click(screen.getByRole('button', { name: 'API keys' }));
    const modal = within(screen.getByRole('dialog', { name: 'API keys' }));
    expect(await modal.findByRole('heading', { name: 'Later account' })).toBeTruthy();
    expect(modal.getByText('Saved')).toBeTruthy();
    expect(list).toHaveBeenCalledWith(expect.objectContaining({ query: expect.objectContaining({ cursor: 'next-plugin' }) }));
    expect(integrations).toHaveBeenCalledWith(expect.objectContaining({ query: expect.objectContaining({ cursor: 'next-connection' }) }));
    expect(oauthStatus.mock.calls.map(([input]) => input.query)).toEqual([{ pluginId }]);
  } finally { host.dispose(); }
});

it('saves a replacement for a disconnected patternless key under a fresh connection ID', { timeout: 15_000 }, async () => {
  const host = testStudio();
  stubNativeDialog();
  const addons = host.props.api.addons!;
  const pluginId = 'manual-fixture';
  const declaration: CredentialCard = { ...card({ id: pluginId, kind: 'api-key' }), tokenPattern: undefined };
  const connections: IntegrationSummary[] = [{ pluginId, connectionId: pluginId, status: 'reconnect_required' }];
  const connect = vi.fn<typeof addons.connect>(async ({ request }) => {
    const saved = { pluginId, connectionId: request.connectionId, status: 'saved' as const };
    connections.push(saved);
    return { ok: true, value: saved };
  });
  const oauthStatus: typeof addons.oauthStatus = async () => ({ ok: true, value: {
    configured: false, connections, connectionsCursor: null, credentialCards: [declaration],
  } });
  const api: StudioApiPort = { ...host.props.api, tokenPaste: vi.fn(), addons: {
    ...addons, connect, oauthStatus,
    list: async () => ({ ok: true, value: { items: [plugin({ id: pluginId, name: 'Manual account' })], cursor: null } }),
    integrations: async () => ({ ok: true, value: { items: connections, cursor: null } }),
  } };
  try {
    render(createElement(OMChatPane, { ...host.props, api, sample: true, available: true, open: true, toggle: vi.fn() }));
    fireEvent.click(screen.getByRole('button', { name: 'API keys' }));
    const modal = within(screen.getByRole('dialog', { name: 'API keys' }));
    const input = await modal.findByLabelText<HTMLInputElement>('Access key');
    fireEvent.change(input, { target: { value: 'fixture-replacement' } });
    fireEvent.click(modal.getByRole('button', { name: 'Save' }));
    expect(await modal.findByText('Credential saved.')).toBeTruthy();
    expect(connect).toHaveBeenCalledExactlyOnceWith({ request: {
      pluginId, connectionId: expect.stringMatching(/^manual-fixture\..+/), plaintext: 'fixture-replacement', replace: true,
    }, signal: expect.any(AbortSignal) });
    expect(api.tokenPaste).not.toHaveBeenCalled();
    expect(input.value).toBe('');
  } finally { host.dispose(); }
});

it('treats a paste receipt for another credential target as unconfirmed', { timeout: 15_000 }, async () => {
  const host = testStudio();
  stubNativeDialog();
  const addons = host.props.api.addons!;
  const pluginId = 'multi-fixture';
  const oauthStatus = vi.fn<typeof addons.oauthStatus>(async () => ({ ok: true, value: {
    configured: false, connections: [], connectionsCursor: null, credentialCards: [card({ id: pluginId, kind: 'api-key' })],
  } }));
  const secret = 'fixture-othertarget';
  const tokenPaste = vi.fn<NonNullable<StudioApiPort['tokenPaste']>>(async () => ({
    ok: true, value: { status: 'saved', pluginId, target: 'other-target', title: secret, text: secret },
  }));
  const api = { ...host.props.api, tokenPaste, addons: {
    ...addons, oauthStatus, list: async () => ({ ok: true as const, value: {
      items: [plugin({ id: pluginId, name: 'Fixture credential' })], cursor: null,
    } }),
  } };
  try {
    render(createElement(OMChatPane, { ...host.props, api, sample: true, available: true, open: true, toggle: vi.fn() }));
    fireEvent.click(screen.getByRole('button', { name: 'API keys' }));
    const dialog = screen.getByRole('dialog', { name: 'API keys' });
    const modal = within(dialog);
    const input = await modal.findByLabelText<HTMLInputElement>('Access key');
    fireEvent.change(input, { target: { value: secret } });
    fireEvent.click(modal.getByRole('button', { name: 'Save' }));
    expect(await modal.findByText('Save could not be confirmed. Reopen API keys to check status.')).toBeTruthy();
    expect(oauthStatus).toHaveBeenCalledTimes(1);
    expect(modal.queryByText('Saved')).toBeNull();
    expect(dialog.textContent).not.toContain(secret);
    expect(input.value).toBe('');
  } finally { host.dispose(); }
});

it('closes dashboard API setup without opening chat settings', async () => {
  const host = testStudio();
  stubNativeDialog();
  try {
    render(createElement(OMChatPane, { ...host.props, sample: true, available: true, open: true, setupRequest: 1, toggle: vi.fn() }));
    const keys = await screen.findByRole('dialog', { name: 'API keys' });
    expect(screen.queryByRole('dialog', { name: 'Chat settings' })).toBeNull();
    fireEvent.click(within(keys).getByRole('button', { name: 'Close API keys' }));
    expect(screen.queryByRole('dialog', { name: 'API keys' })).toBeNull();
    expect(screen.queryByRole('dialog', { name: 'Chat settings' })).toBeNull();
  } finally { host.dispose(); }
});

it('shows a plain failure for a named plugin while its sibling status is still loading', async () => {
  const host = testStudio();
  stubNativeDialog();
  const addons = host.props.api.addons!;
  const slow = Promise.withResolvers<void>();
  const oauthStatus: typeof addons.oauthStatus = async ({ query }) => {
    const id = 'pluginId' in query ? query.pluginId : 'slow-key';
    if (id === 'failed-key') return { ok: false, error: { code: 'forbidden', message: 'Internal fixture details', retryable: false } };
    await slow.promise;
    return { ok: true, value: { configured: false, connections: [], connectionsCursor: null,
      credentialCards: [card({ id, kind: 'api-key' })] } };
  };
  const api: StudioApiPort = { ...host.props.api, addons: { ...addons, oauthStatus,
    list: async () => ({ ok: true, value: { cursor: null, items: [
      plugin({ id: 'failed-key', name: 'Failed account' }),
      plugin({ id: 'slow-key', name: 'Later account' }),
    ] } }),
  } };
  try {
    render(createElement(OMChatPane, { ...host.props, api, sample: true, available: true, open: true, setupRequest: 1, toggle: vi.fn() }));
    const dialog = within(await screen.findByRole('dialog', { name: 'API keys' }));
    await dialog.findByText('Credential status could not be loaded.');
    const failedRow = dialog.getByRole('heading', { name: 'Failed account' }).closest('li')!;
    expect(within(failedRow).getByText('Credential status could not be loaded.')).toBeTruthy();
    expect(within(failedRow).queryByText('forbidden')).toBeNull();
    expect(failedRow.hasAttribute('aria-busy')).toBe(false);
    expect(failedRow.textContent).not.toContain('Internal fixture details');
    expect(dialog.getByRole('heading', { name: 'Later account' }).closest('li')?.getAttribute('aria-busy')).toBe('true');

    await act(async () => slow.resolve());
    const key = await dialog.findByLabelText('Access key');
    expect(key.closest('li')?.textContent).toContain('Later account');
    // Save waits only for something typed, never for the sibling that failed.
    fireEvent.change(key, { target: { value: 'fixture-key' } });
    expect(dialog.getByRole<HTMLButtonElement>('button', { name: 'Save' }).matches(':disabled')).toBe(false);
    expect(dialog.getByRole('heading', { name: 'Failed account' }).closest('li')).toBe(failedRow);
    expect(dialog.queryByText('API keys could not be loaded.')).toBeNull();
  } finally { slow.resolve(); host.dispose(); }
});

it('shows the catalog error when listing plugins fails before any status read', async () => {
  const host = testStudio();
  stubNativeDialog();
  const addons = host.props.api.addons!;
  const oauthStatus = vi.fn<typeof addons.oauthStatus>();
  const api: StudioApiPort = { ...host.props.api, addons: { ...addons, oauthStatus,
    list: async () => ({ ok: false, error: { code: 'unavailable', message: 'Internal fixture details', retryable: false } }),
  } };
  try {
    render(createElement(OMChatPane, { ...host.props, api, sample: true, available: true, open: true, setupRequest: 1, toggle: vi.fn() }));
    const dialog = within(await screen.findByRole('dialog', { name: 'API keys' }));
    expect(await dialog.findByText('API keys could not be loaded.')).toBeTruthy();
    expect(dialog.queryByRole('heading', { level: 3 })).toBeNull();
    expect(dialog.queryByText('Internal fixture details')).toBeNull();
    expect(oauthStatus).not.toHaveBeenCalled();
  } finally { host.dispose(); }
});

it('aborts an outstanding status when closing and keeps its late failure out of the reopened dialog', async () => {
  const host = testStudio();
  stubNativeDialog();
  const addons = host.props.api.addons!;
  const late = Promise.withResolvers<Awaited<ReturnType<typeof addons.oauthStatus>>>();
  const oauthStatus = vi.fn<typeof addons.oauthStatus>().mockReturnValueOnce(late.promise).mockResolvedValue({
    ok: true, value: { configured: false, connections: [], connectionsCursor: null,
      credentialCards: [card({ id: 'pending-key', kind: 'api-key' })] },
  });
  const api: StudioApiPort = { ...host.props.api, addons: { ...addons, oauthStatus,
    list: async () => ({ ok: true, value: { cursor: null, items: [plugin({ id: 'pending-key', name: 'Pending account' })] } }),
  } };
  try {
    render(createElement(OMChatPane, { ...host.props, api, sample: true, available: true, open: true, toggle: vi.fn() }));
    fireEvent.click(screen.getByRole('button', { name: 'API keys' }));
    const dialog = within(screen.getByRole('dialog', { name: 'API keys' }));
    expect((await dialog.findByRole('heading', { name: 'Pending account' })).closest('li')?.getAttribute('aria-busy')).toBe('true');
    const signal = oauthStatus.mock.calls[0][0].signal;
    fireEvent.click(dialog.getByRole('button', { name: 'Close API keys' }));
    expect(signal?.aborted).toBe(true);
    fireEvent.click(screen.getByRole('button', { name: 'API keys' }));
    const reopened = within(screen.getByRole('dialog', { name: 'API keys' }));
    expect(await reopened.findByLabelText('Access key')).toBeTruthy();
    await act(async () => late.resolve({ ok: false, error: { code: 'unavailable', message: 'Late status', retryable: false } }));
    expect(reopened.getByLabelText('Access key')).toBeTruthy();
    expect(reopened.queryByText('Credential status could not be loaded.')).toBeNull();
    expect(reopened.queryByText('API keys could not be loaded.')).toBeNull();
  } finally {
    late.resolve({ ok: false, error: { code: 'unavailable', message: 'Late status', retryable: false } });
    host.dispose();
  }
});
