/** @vitest-environment jsdom */
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { createElement } from 'react';
import { afterEach, expect, it, vi } from 'vitest';
import { AccountLink } from '../src/entities/integrations/AccountLink.js';
import { useAccountLink } from '../src/entities/integrations/account-link.hooks.js';
import { useAdChoices, type AdChoices } from '../src/entities/integrations/ad-choices.hooks.js';
import type { StudioApiPort, StudioRuntime } from '../src/shared/api/index.js';
import { testRuntime } from './support/runtime.js';

afterEach(cleanup);

const connection = { pluginId: 'fixture-ads', connectionId: 'main' };
const accounts: AdChoices = { status: 'ready', items: [{ id: '42', label: 'Main account' }], hasMore: false };
const unchecked: AdChoices = { status: 'idle', items: [], hasMore: false };
type Tool = NonNullable<StudioApiPort['tool']>;
const done = ({ output }: { output: object | null }) => ({ ok: true as const, value: { status: 'completed' as const, output: output as never } });

function fixtureApi({ binding = null, bind }: { binding?: unknown; bind?: Awaited<ReturnType<Tool>> } = {}) {
  const tool = vi.fn(async ({ call }: Parameters<Tool>[0]) => {
    if (call.name === 'om_account_binding_get') return done({ output: binding as object | null });
    if (call.name === 'om_account_bind') return bind ?? done({ output: { connectionId: 'main', externalAccountId: '42' } });
    return done({ output: { items: [{ id: '7', label: 'Buyers' }], hasMore: false } });
  });
  return { tool, api: { tool } as Partial<StudioApiPort> as StudioApiPort };
}

function Picker({ api, runtime }: { api: StudioApiPort; runtime: StudioRuntime }) {
  const link = useAccountLink({ api, runtime, connection, accounts, accountCheck: unchecked, accountId: '42' });
  useAdChoices({ api, runtime, query: { ...connection, accountId: '42', kind: 'audience' } });
  return createElement(AccountLink, { link, translate: (key: string) => key, agentHandle: 'link-account' });
}

async function show(api: StudioApiPort) {
  const host = testRuntime();
  await act(async () => { render(createElement(Picker, { api, runtime: host.runtime })); });
  return host;
}
const names = ({ tool }: ReturnType<typeof fixtureApi>) => tool.mock.calls.map(([input]) => input.call.name);

it('offers nothing for an account that is already linked', async () => {
  await show(fixtureApi({ binding: { connectionId: 'main', externalAccountId: '42' } }).api);
  expect(screen.queryByRole('button')).toBeNull();
});

it('links a found account through om_account_bind, then reads the lists again', async () => {
  const { api, tool } = fixtureApi();
  const host = await show(api);
  await act(async () => { host.advance({ ms: 400 }); });
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Use this account' })); });
  expect(tool.mock.calls.find(([input]) => input.call.name === 'om_account_bind')?.[0].call.input).toEqual({ ...connection, accountId: '42' });
  expect(screen.getByRole('status').textContent).toBe('Account linked.');
  expect(screen.queryByRole('button')).toBeNull();
  await act(async () => { host.advance({ ms: 400 }); });
  expect(names({ tool, api }).filter(name => name === 'om_ad_choices')).toHaveLength(2);
});

it('says why a link was refused and offers another try', async () => {
  const { api, tool } = fixtureApi({ bind: { ok: false, error: { code: 'conflict', message: 'developer text', retryable: false } } });
  await show(api);
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Use this account' })); });
  expect(screen.getByRole('alert').textContent).toBe('This account is already linked through another sign-in.');
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Try again' })); });
  expect(names({ tool, api }).filter(name => name === 'om_account_bind')).toHaveLength(2);
});
