/** @vitest-environment jsdom */
import { createElement } from 'react';
import { readFileSync } from 'node:fs';
import { URL as FileUrl } from 'node:url';
import type { ToolCall } from '@open-marketing/contracts';
import type { ConnectorListing, ConnectorInstaller, ConnectResult } from '@jini-ai/connectors/ports';
import { cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { WorkspaceConnectorsPage } from '../src/pages/addons/index.js';
import { renderWithStudioUi as render } from './support/render.js';
import { testRuntime } from "./support/runtime.js";
import { createSampleStudioApi } from "../src/shared/api/index.js";

const listing = {
  id: 'example.org/mail', name: 'example.org/mail', publisher: 'example.org',
  title: 'Fixture mail', description: '', version: '1.0.0', transport: 'remote',
  remoteUrl: 'https://example.org/mcp', auth: 'oauth', requiredHeaders: [],
  verifiedPublisher: true, source: 'registry',
} satisfies ConnectorListing;

function renderConnectors({ listings, connect }: { listings: ConnectorListing[]; connect: ConnectorInstaller['connect'] }) {
  return render(createElement(WorkspaceConnectorsPage, {
    ports: {
      catalog: { list: async () => ({ listings, nextCursor: null, dropped: 0, stale: false }), find: async () => undefined },
      installer: { list: async () => [], disconnect: async () => undefined, connect },
    },
  }));
}

async function openAddConnector() {
  fireEvent.click(await screen.findByRole('button', { name: 'Add connector' }));
}

afterEach(cleanup);

function applyConnectorStyles() {
  const style = document.createElement('style');
  style.textContent = readFileSync(new FileUrl('../src/pages/addons/connector-dialog.css', import.meta.url), 'utf8');
  document.head.append(style);
  return style;
}

it('shows an icon-only close button that keeps its accessible name and closes the dialog', async () => {
  const style = applyConnectorStyles();
  try {
    renderConnectors({ listings: [], connect: vi.fn() });
    await openAddConnector();
    const dialog = screen.getByRole('dialog', { name: 'Add connector' });
    const close = within(dialog).getByRole('button', { name: 'Close' });
    expect(getComputedStyle(close).fontSize).toBe('0px');
    fireEvent.click(close);
    expect(screen.queryByRole('dialog', { name: 'Add connector' })).toBeNull();
  } finally { style.remove(); }
});

it('presents the connector sign-in link as a control and keeps its navigation semantics', async () => {
  const style = applyConnectorStyles();
  try {
    const authUrl = 'https://example.org/sign-in';
    renderConnectors({ listings: [listing], connect: async () => ({ status: 'needs_auth', serverId: 'mail', authUrl }) });
    await openAddConnector();
    const card = await screen.findByRole('article');
    fireEvent.click(within(card).getByRole('button', { name: 'Connect' }));
    const link = await within(card).findByRole('link', { name: 'Sign in' });
    expect(getComputedStyle(link).display).toBe('inline-flex');
    expect(link.getAttribute('href')).toBe(authUrl);
  } finally { style.remove(); }
});


it('shows the empty catalog', async () => {
  renderConnectors({ listings: [], connect: vi.fn() });
  expect(await screen.findByText('No connectors added yet')).toBeDefined();
  expect(screen.getByRole('heading', { name: 'Connector catalog' })).toBeDefined();
  await openAddConnector();
  expect(await screen.findByText('No connectors found.')).toBeDefined();
  expect(screen.getByLabelText('Add a connector by web address')).toBeDefined();
});

it.each([
  { result: { status: 'needs_auth', serverId: 'mail', authUrl: 'https://example.org/sign-in' }, label: 'Sign in' },
  { result: { status: 'connected', serverId: 'mail' }, label: 'Connected' },
] satisfies { result: ConnectResult; label: string }[])('shows installation in progress and then $label', async ({ result, label }) => {
  const pending = Promise.withResolvers<ConnectResult>();
  const connect = vi.fn(() => pending.promise);
  renderConnectors({ listings: [listing], connect });
  await openAddConnector();
  const card = await screen.findByRole('article');
  fireEvent.click(within(card).getByRole('button', { name: 'Connect' }));
  const installing = await screen.findByRole<HTMLButtonElement>('button', { name: 'Connecting…' });
  expect(installing.disabled).toBe(true);
  expect(connect).toHaveBeenCalledWith({ listing });
  pending.resolve(result);
  expect(await screen.findByText(label)).toBeDefined();
  if (result.status === 'needs_auth') expect(screen.getByRole('link', { name: label }).getAttribute('href')).toBe(result.authUrl);
});

it('shows a specific action and error code when installation fails', async () => {
  renderConnectors({ listings: [listing], connect: async () => { throw new Error('Connection refused'); } });
  await openAddConnector();
  const card = await screen.findByRole('article');
  fireEvent.click(within(card).getByRole('button', { name: 'Connect' }));
  expect(await screen.findByText('CONNECTOR_CONNECT_FAILED')).toBeDefined();
  expect(screen.getByText('Could not connect this connector.')).toBeDefined();
});

it('loads the catalog through the Studio tool API and shows a server error without its code', async () => {
  const { runtime } = testRuntime();
  const tool = vi.fn<NonNullable<import('../src/shared/api/index.js').StudioApiPort['tool']>>(async ({ call }) => call.name === 'om_connectors_list'
    ? { ok: true, value: { status: 'completed', output: [] } } : ({
    ok: false as const,
    error: { code: 'unavailable' as const, retryable: true, message: 'CONNECTOR_REGISTRY_TIMEOUT: Registry did not respond.' },
  }));
  const api = { ...createSampleStudioApi({ runtime }), tool };
  render(createElement(WorkspaceConnectorsPage, { host: { api, runtime } }));
  await openAddConnector();
  expect(await screen.findByText('Registry did not respond.')).toBeDefined();
  expect(screen.getByRole('button', { name: 'Retry' })).toBeDefined();
  expect(tool).toHaveBeenCalledWith(expect.objectContaining({ call: expect.objectContaining({ name: 'om_connector_catalog' }) }));
});


it('shows a catalog failure that arrives without a connector code in plain words', async () => {
  const { runtime } = testRuntime();
  const tool: NonNullable<import('../src/shared/api/index.js').StudioApiPort['tool']> = async ({ call }) => call.name === 'om_connectors_list'
    ? { ok: true, value: { status: 'completed', output: [] } }
    : { ok: false, error: { code: 'unavailable', retryable: false, message: 'The registry rejected the request.' } };
  const api = { ...createSampleStudioApi({ runtime }), tool };
  render(createElement(WorkspaceConnectorsPage, { host: { api, runtime } }));
  await openAddConnector();
  expect(await screen.findByText('The registry rejected the request.')).toBeDefined();
});

it('lists a saved connector that waits for sign-in, with a way to sign in again and to remove it', async () => {
  const { runtime } = testRuntime();
  const installed = { id: 'mail', title: 'Fixture mail', listingId: listing.id, url: listing.remoteUrl, transport: 'remote', auth: 'oauth', status: 'needs_auth' };
  let removed = false;
  const writes: unknown[] = [];
  const tool: NonNullable<import('../src/shared/api/index.js').StudioApiPort['tool']> = async ({ call }) => {
    if (call.name === 'om_connector_disconnect') removed = true;
    if (!['om_connector_catalog', 'om_connectors_list'].includes(call.name)) writes.push({ name: call.name, input: call.input });
    const output: ToolCall['input'] = call.name === 'om_connectors_list' ? (removed ? [] : [installed])
      : call.name === 'om_connector_catalog' ? { listings: [listing], nextCursor: null, dropped: 0, stale: false }
      : { status: 'connected', serverId: 'mail' };
    return { ok: true, value: { status: 'completed', output } };
  };
  const api = { ...createSampleStudioApi({ runtime }), tool };
  render(createElement(WorkspaceConnectorsPage, { host: { api, runtime } }));
  const row = await screen.findByRole('article');
  fireEvent.click(await within(row).findByRole('button', { name: 'Sign in' }));
  await waitFor(() => expect(writes).toEqual([{ name: 'connect_connector', input: { id: listing.id } }]));
  await waitFor(() => expect(screen.getByRole<HTMLButtonElement>('button', { name: 'Disconnect' }).disabled).toBe(false));
  fireEvent.click(screen.getByRole('button', { name: 'Disconnect' }));
  await screen.findByText('No connectors added yet');
  expect(screen.queryByRole('article')).toBeNull();
  expect(writes).toEqual([{ name: 'connect_connector', input: { id: listing.id } }, { name: 'om_connector_disconnect', input: { id: 'mail' } }]);
});

it('opens the grant panel and refreshes it after revocation', async () => {
  const { runtime } = testRuntime();
  const item = { operationId: 'approval-operation', connector: 'Fixture connector', tool: 'save_draft',
    choice: 'always_allow' as const, expiresAt: 301000 };
  let revoked = false;
  const grants = {
    list: vi.fn(async () => ({ ok: true as const, value: revoked ? [] : [item] })),
    revoke: vi.fn(async () => { revoked = true; return { ok: true as const, value: { revoked: true as const } }; }),
  };
  const api = { ...createSampleStudioApi({ runtime }), connectorGrants: grants };
  render(createElement(WorkspaceConnectorsPage, { host: { api, runtime } }));
  fireEvent.click(screen.getByRole('tab', { name: 'Connector grants' }));
  expect(await screen.findByText(item.connector)).toBeDefined();
  fireEvent.click(screen.getByRole('button', { name: 'Revoke save_draft' }));
  expect(await screen.findByText('No active connector grants.')).toBeDefined();
  expect(grants.revoke).toHaveBeenCalledWith(expect.objectContaining({ operationId: item.operationId }));
});

it('adds a connector by its HTTPS address', async () => {
  const { runtime } = testRuntime();
  const url = 'https://custom.example.test/mcp';
  const tool = vi.fn<NonNullable<import('../src/shared/api/index.js').StudioApiPort['tool']>>(async ({ call }) => {
    const output: ToolCall['input'] = call.name === 'om_connectors_list' ? [] : call.name === 'om_connector_catalog'
      ? { listings: [], nextCursor: null, dropped: 0, stale: false } : { status: 'connected', serverId: 'custom' };
    return { ok: true, value: { status: 'completed', output } };
  });
  const api = { ...createSampleStudioApi({ runtime }), tool };
  render(createElement(WorkspaceConnectorsPage, { host: { api, runtime } }));
  await openAddConnector();
  fireEvent.change(await screen.findByLabelText('Add a connector by web address'), { target: { value: url } });
  fireEvent.click(screen.getByRole('button', { name: 'Connect' }));
  await waitFor(() => expect(tool).toHaveBeenCalledWith(expect.objectContaining({
    call: { name: 'connect_connector', input: { url }, operationId: expect.any(String) },
  })));
});
