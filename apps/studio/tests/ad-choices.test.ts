import { cleanup, render, screen } from '@testing-library/react';
import { createElement } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AccountCheck, AdChoiceField } from '../src/shared/integrations/AdChoiceField.js';
import { readAdChoices, type AdChoices } from '../src/shared/integrations/ad-choices.hooks.js';
import { connectionFor, type AdConnections } from '../src/shared/integrations/ad-connections.hooks.js';
import { withChoice } from '../src/pages/tracking/model/tracking.hooks.js';
import type { StudioApiPort } from '../src/shared/api/index.js';
import { testRuntime } from './support/runtime.js';

afterEach(cleanup);

const query = { pluginId: 'fixture-ads', connectionId: 'main', accountId: null, kind: 'account' as const };
const list = { items: [{ id: '42', label: 'Main account' }], hasMore: false };
const completed = { ok: true as const, value: { status: 'completed' as const, output: list } };
const text = { label: 'Audience', numberLabel: 'Audience number', choose: 'Choose an audience', loading: 'Loading…',
  failed: 'The list could not be loaded. Type the number instead.', empty: 'The list is empty. Type the number instead.',
  shortened: 'The list is shortened. If yours is missing, type its number.' };

function apiWith(tool: NonNullable<StudioApiPort['tool']>): StudioApiPort {
  return { tool } as Partial<StudioApiPort> as StudioApiPort;
}

function show(choices: AdChoices) {
  return render(createElement(AdChoiceField, { choices, value: '', change: vi.fn(), text, hint: 'Look in the audience list.',
    hintId: 'help', agentHandle: 'audience', translate: (key: string) => key }));
}

describe('reading ad choices', () => {
  it('keeps a list for a few minutes, then reads it again', async () => {
    const host = testRuntime();
    const tool = vi.fn(async () => completed);
    const api = apiWith(tool);
    expect(await readAdChoices({ api, runtime: host.runtime, query })).toEqual(list);
    expect(await readAdChoices({ api, runtime: host.runtime, query })).toEqual(list);
    expect(tool).toHaveBeenCalledTimes(1);
    host.advance({ ms: 5 * 60000 });
    await readAdChoices({ api, runtime: host.runtime, query });
    expect(tool).toHaveBeenCalledTimes(2);
  });
  it('does not keep a failure and gives up after the time limit', async () => {
    const host = testRuntime();
    const tool = vi.fn<NonNullable<StudioApiPort['tool']>>()
      .mockRejectedValueOnce(new Error('offline'))
      .mockImplementationOnce(() => new Promise(() => {}));
    const api = apiWith(tool);
    expect(await readAdChoices({ api, runtime: host.runtime, query })).toBeNull();
    const slow = readAdChoices({ api, runtime: host.runtime, query });
    host.advance({ ms: 15000 });
    expect(await slow).toBeNull();
    expect(tool).toHaveBeenCalledTimes(2);
  });
});

describe('choosing by name', () => {
  it('falls back to the typed number with one plain sentence, never an empty select', () => {
    show({ status: 'failed', items: [], hasMore: false });
    expect(screen.getByLabelText('Audience number')).toBeTruthy();
    expect(screen.getByText(text.failed)).toBeTruthy();
    expect(screen.queryByRole('combobox')).toBeNull();
    cleanup();
    show({ status: 'ready', items: [], hasMore: false });
    expect(screen.getByText(text.empty)).toBeTruthy();
    expect(screen.queryByRole('combobox')).toBeNull();
  });
  it('lists names and keeps the typed number for a shortened list', () => {
    show({ status: 'ready', items: list.items, hasMore: true });
    expect(screen.getByRole('combobox', { name: 'Audience' })).toBeTruthy();
    expect(screen.getByLabelText('Audience number')).toBeTruthy();
    expect(screen.getByText(text.shortened)).toBeTruthy();
  });
  it('uses the only saved connection and clears a campaign when the account changes', () => {
    const row = (connectionId: string) => ({ connectionId, pluginId: 'fixture-ads', name: 'Fixture Ads', status: 'saved' as const });
    const ads = (ids: string[]): AdConnections => ({ loading: false, failed: false, connections: ids.map(row), account: null });
    expect(connectionFor({ ads: ads(['main']), pluginId: 'fixture-ads' })).toBe('main');
    expect(connectionFor({ ads: ads(['main', 'second']), pluginId: 'fixture-ads' })).toBe('');
    const key = { pluginId: 'fixture-ads', accountId: '42', vendorCampaignId: '7' };
    expect(withChoice({ key, field: 'accountId', value: '43' })).toEqual({ ...key, accountId: '43', vendorCampaignId: '' });
    expect(withChoice({ key, field: 'vendorCampaignId', value: '8' }).vendorCampaignId).toBe('8');
  });
});

describe('checking a typed account ID', () => {
  const check = (state: AdChoices, accountId: string) => render(createElement(AccountCheck, { check: state, accountId,
    translate: (key: string, params?: Record<string, string>) => key.replace('{name}', params?.name ?? '') }));
  const refused = (code: 'invalid_input' | 'unavailable') => apiWith(vi.fn(async () => ({ ok: false as const,
    error: { code, message: 'Enter the advertiser ID.', retryable: false } })));
  const asked = { ...query, accountId: '9' };

  it('names the account for a right ID', () => {
    check({ status: 'ready', items: list.items, hasMore: false }, '42');
    expect(screen.getByRole('status').textContent).toBe('Account found: Main account');
  });
  it('says a wrong ID is not found', () => {
    check({ status: 'ready', items: [], hasMore: false }, '9');
    expect(screen.getByRole('status').textContent).toBe('This sign-in cannot find that account. Check the number.');
  });
  it('shows the instruction from account discovery above the field', async () => {
    expect(await readAdChoices({ api: refused('invalid_input'), runtime: testRuntime().runtime, query: asked }))
      .toEqual({ reason: 'Enter the advertiser ID.' });
    show({ status: 'failed', items: [], hasMore: false, reason: 'Enter the advertiser ID.' });
    expect(screen.getByText('Enter the advertiser ID.')).toBeTruthy();
    expect(screen.queryByText(text.failed)).toBeNull();
  });
  it('keeps any other failure message to itself and uses the translated sentence', async () => {
    expect(await readAdChoices({ api: refused('unavailable'), runtime: testRuntime().runtime, query: asked })).toBeNull();
    check({ status: 'failed', items: [], hasMore: false }, '9');
    expect(screen.getByRole('status').textContent).toBe('The account could not be checked.');
  });
  it('says nothing when the platform lists the account', () => {
    check({ status: 'idle', items: [], hasMore: false }, '42');
    expect(screen.queryByRole('status')).toBeNull();
  });
});
