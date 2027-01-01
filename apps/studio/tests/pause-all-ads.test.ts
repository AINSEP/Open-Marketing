/** @vitest-environment jsdom */
import { afterEach, expect, it } from 'vitest';
import { createElement } from 'react';
import { cleanup, screen } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import { renderWithStudioUi as render } from './support/render.js';
import { testStudio } from './support/studio.js';
import { PauseAllAds, PauseAllAdsMenu } from '../src/widgets/workspace-canvas/index.js';
import { adAddons } from './support/ad-addons.js';
import type { ToolCall } from '@open-marketing/contracts';
import type { StudioApiPort } from '../src/shared/api/index.js';

afterEach(cleanup);

function host({ tool }: { tool: NonNullable<StudioApiPort['tool']> }) {
  const studio = testStudio();
  return { api: { ...studio.props.api, tool }, runtime: studio.props.runtime, dispose: studio.dispose };
}

function completed({ output }: { output: ToolCall['input'] }) {
  return { ok: true, value: { status: 'completed', output } } as const;
}

it('pauses ads through the same halt tool as the assistant', async () => {
  const calls: unknown[] = [];
  const f = host({ tool: async ({ call }) => { if (call.name === 'om_safety_status') return completed({ output: { halted: false } });
    calls.push(call);
    return completed({ output: { haltId: 'halt', adAccountId: '123', epoch: 1, remoteStatus: 'pending' } });
  } });
  try {
    render(createElement(PauseAllAds, { api: f.api, runtime: f.runtime }));
    await userEvent.type(screen.getByRole('textbox', { name: 'Ad account ID' }), '123');
    await userEvent.click(screen.getByRole('button', { name: 'Pause all ads' }));
    expect(await screen.findByText('Local halt recorded. Remote ads are paused when the ad platform confirms.')).toBeDefined();
    expect(calls).toEqual([expect.objectContaining({ name: 'om_halt_account', input: { accountId: '123' } })]);
  } finally { f.dispose(); }
});

it('keeps the button disabled without a valid account and reports an unconfirmed halt', async () => {
  const f = host({ tool: async () => ({ ok: false, error: { code: 'unavailable', message: 'Halt unavailable', retryable: false } }) });
  try {
    render(createElement(PauseAllAds, { api: f.api, runtime: f.runtime }));
    const button = screen.getByRole('button', { name: 'Pause all ads' }) as HTMLButtonElement;
    expect(button.disabled).toBe(true);
    await userEvent.type(screen.getByRole('textbox', { name: 'Ad account ID' }), '123');
    expect(button.disabled).toBe(false);
    await userEvent.click(button);
    expect(await screen.findByText('The halt could not be confirmed. Read the account status before trying again.')).toBeDefined();
  } finally { f.dispose(); }
});

it('shows the current halt and resumes its exact epoch through the shared tool', async () => {
  const calls: unknown[] = [];
  let halted = true;
  const f = host({ tool: async ({ call }) => {
    calls.push(call);
    if (call.name === 'om_resume_account') {
      halted = false;
      return completed({ output: { accountId: '123', status: 'resumed' } });
    }
    return completed({ output: { halted, ...(halted ? { halt: { epoch: 3, at: 1000 } } : {}) } });
  } });
  try {
    render(createElement(PauseAllAds, { api: f.api, runtime: f.runtime }));
    await userEvent.type(screen.getByRole('textbox', { name: 'Ad account ID' }), '123');
    expect(await screen.findByText('Halted')).toBeDefined();
    expect(screen.getByText('You paused all ads for this account. Nothing new is sent until you resume them.')).toBeDefined();
    expect((screen.getByRole('button', { name: 'Pause all ads' }) as HTMLButtonElement).disabled).toBe(true);
    await userEvent.click(screen.getByRole('button', { name: 'Resume ads' }));
    expect(await screen.findByText('Account resumed. Paused campaigns stay paused until you turn them on.')).toBeDefined();
    expect(calls).toContainEqual(expect.objectContaining({ name: 'om_resume_account', input: { accountId: '123', haltEpoch: 3 } }));
  } finally { f.dispose(); }
});

it('keeps the stop behind a menu and pauses the account picked by name', async () => {
  const calls: unknown[] = [];
  const f = host({ tool: async ({ call }) => {
    if (call.name === 'om_safety_status') return completed({ output: { halted: false } });
    if (call.name === 'om_measure_account_default') return completed({ output: { account: null } });
    if (call.name === 'om_ad_choices') return completed({ output: { items: [{ id: '123', label: 'Glow Cosmetics' }], hasMore: false } });
    calls.push(call);
    return completed({ output: { haltId: 'halt', adAccountId: '123', epoch: 1, remoteStatus: 'pending' } });
  } });
  const addons = adAddons({ addons: f.api.addons!, connections: [{ pluginId: 'fixture-ads', name: 'Fixture Ads', connectionId: 'connection-1' }] });
  try {
    const user = userEvent.setup();
    render(createElement(PauseAllAdsMenu, { api: { ...f.api, addons }, runtime: f.runtime }));
    expect(screen.queryByRole('button', { name: 'Pause all ads' })).toBeNull();
    await user.click(screen.getByRole('button', { name: 'Account actions' }));
    await user.click(screen.getByRole('menuitem', { name: 'Pause all ads…' }));
    await user.click(await screen.findByRole('combobox', { name: 'Ad account to pause' }));
    await user.click(await screen.findByRole('option', { name: 'Glow Cosmetics' }));
    await user.click(screen.getByRole('button', { name: 'Pause all ads' }));
    expect(calls).toEqual([expect.objectContaining({ name: 'om_halt_account', input: { accountId: '123' } })]);
  } finally { f.dispose(); }
});
