/** @vitest-environment jsdom */
/** Settings lists the diagnostic services and saves each key through the sealed credential route. */
import { cleanup, fireEvent, screen, within } from '@testing-library/react';
import { createElement } from 'react';
import { afterEach, expect, it, vi } from 'vitest';
import type { AddonSummary, CredentialCard, IntegrationSummary } from '@open-marketing/contracts';
import type { StudioApiPort } from '../src/shared/api/index.js';
import { DiagnosticServices } from '../src/app/shell/DiagnosticServices.js';
import { testStudio } from './support/studio.js';
import { renderWithStudioUi as render } from './support/render.js';

afterEach(() => {
  cleanup();
  for (const method of ['showModal', 'close']) Reflect.deleteProperty(HTMLDialogElement.prototype, method);
});

const plugin = ({ id, provides }: { id: string; provides?: string[] }): AddonSummary => ({ id, name: id, enabled: true,
  kind: 'agent-plugin', version: '1', revision: '1', description: '', ...(provides ? { provides } : {}) });
const card: CredentialCard = { pluginId: 'errors', target: 'errors', title: 'Connect Errors', label: 'Errors', category: 'ops', intro: 'Sends error kinds.',
  usedFor: [], helpUrl: 'https://example.test/setup', helpLabel: 'Get a key', baseUrl: 'https://example.test', actionSupported: true,
  saveKind: 'app-credentials', fields: [{ name: 'environment', label: 'Environment', required: false, type: 'string' }],
  secretFields: [{ name: 'dsn', label: 'DSN', required: true }] };

it('saves a service key from Jini’s settings card and turns the service off again', async () => {
  Object.defineProperties(HTMLDialogElement.prototype, {
    showModal: { configurable: true, value(this: HTMLDialogElement) { this.open = true; } },
    close: { configurable: true, value(this: HTMLDialogElement) { this.open = false; } },
  });
  const host = testStudio();
  const connections: IntegrationSummary[] = [];
  const oauthStatus = vi.fn(async () => ({ ok: true as const, value: { configured: false, connectionsCursor: null, connections: [...connections], credentialCards: [card] } }));
  const connect = vi.fn(async ({ request }: Parameters<NonNullable<StudioApiPort['addons']>['connect']>[0]) => {
    const row = { connectionId: request.connectionId, pluginId: request.pluginId, status: 'saved' as const } as IntegrationSummary;
    connections.push(row);
    return { ok: true as const, value: row };
  });
  const tool = vi.fn<NonNullable<StudioApiPort['tool']>>(async () => {
    const row = { ...connections.pop()!, status: 'disconnected' as const };
    return { ok: true, value: { status: 'completed', output: row } };
  });
  const api: StudioApiPort = { ...host.props.api, tool, addons: { ...host.props.api.addons!, oauthStatus, connect,
    list: async () => ({ ok: true, value: { cursor: null, items: [plugin({ id: 'errors', provides: ['observability'] }), plugin({ id: 'other' })] } }) } };
  try {
    render(createElement(DiagnosticServices, { api, runtime: host.props.runtime }));
    const row = await screen.findByRole('listitem', { name: /errors/i });
    expect(within(row).getByText('Not set')).toBeTruthy();
    expect(within(row).queryByRole('button', { name: 'Turn off' })).toBeNull();
    expect(oauthStatus).toHaveBeenCalledTimes(1);
    fireEvent.click(within(row).getByRole('button', { name: 'Set up' }));
    const secret = await screen.findByLabelText(/^DSN/, { selector: 'input' });
    expect(secret.getAttribute('type')).toBe('password');
    fireEvent.change(secret, { target: { value: 'private-dsn' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await vi.waitFor(() => expect(connect).toHaveBeenCalledTimes(1));
    expect(connect.mock.calls[0]?.[0].request).toEqual({ pluginId: 'errors', connectionId: 'errors', plaintext: '{"dsn":"private-dsn"}', replace: true });
    const saved = await screen.findByRole('button', { name: 'Turn off' });
    expect(document.body.innerHTML).not.toContain('private-dsn');
    fireEvent.click(saved);
    await vi.waitFor(() => expect(tool.mock.calls[0]?.[0].call).toMatchObject({ name: 'integrations_disconnect', input: { connectionId: 'errors' } }));
    await vi.waitFor(() => expect(screen.queryByRole('button', { name: 'Turn off' })).toBeNull());
  } finally { host.dispose(); }
});

it('offers a declared choice as a list and marks what that choice requires', async () => {
  Object.defineProperties(HTMLDialogElement.prototype, {
    showModal: { configurable: true, value(this: HTMLDialogElement) { this.open = true; } },
    close: { configurable: true, value(this: HTMLDialogElement) { this.open = false; } },
  });
  const host = testStudio();
  const collector: CredentialCard = { ...card, fields: [
    { name: 'auth', label: 'Authentication', required: true, type: 'string', default: 'password',
      options: [{ value: 'password', label: 'Name and password' }, { value: 'none', label: 'No authentication' }] },
    { name: 'username', label: 'Username', type: 'string', requiredWhen: { field: 'auth', in: ['password'] } },
  ], secretFields: [{ name: 'token', label: 'Password', required: true, requiredUnless: { field: 'auth', equals: 'none' } }] };
  const connect = vi.fn(async ({ request }: Parameters<NonNullable<StudioApiPort['addons']>['connect']>[0]) =>
    ({ ok: true as const, value: { connectionId: request.connectionId, pluginId: request.pluginId, status: 'saved' as const } as IntegrationSummary }));
  const api: StudioApiPort = { ...host.props.api, addons: { ...host.props.api.addons!, connect,
    oauthStatus: async () => ({ ok: true, value: { configured: false, connectionsCursor: null, connections: [], credentialCards: [collector] } }),
    list: async () => ({ ok: true, value: { cursor: null, items: [plugin({ id: 'errors', provides: ['observability'] })] } }) } };
  try {
    render(createElement(DiagnosticServices, { api, runtime: host.props.runtime }));
    fireEvent.click(await screen.findByRole('button', { name: 'Set up' }));
    const choice = await screen.findByRole<HTMLSelectElement>('combobox', { name: 'Authentication' });
    expect(choice.value).toBe('password');
    const required = () => ['Username', 'Password'].map(name => screen.getByLabelText(name, { selector: 'input' }).getAttribute('aria-required'));
    expect(required()).toEqual(['true', 'true']);
    fireEvent.change(choice, { target: { value: 'none' } });
    expect(required()).toEqual(['false', 'false']);
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await vi.waitFor(() => expect(connect).toHaveBeenCalledTimes(1));
    expect(connect.mock.calls[0]?.[0].request.plaintext).toBe('{"auth":"none"}');
  } finally { host.dispose(); }
});
