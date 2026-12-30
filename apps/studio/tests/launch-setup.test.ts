/** @vitest-environment jsdom */
import { createElement } from 'react';
import { cleanup, fireEvent, screen } from '@testing-library/react';
import { afterEach, expect, it } from 'vitest';
import { LaunchSetup } from '../src/widgets/workspace-canvas/ui/LaunchSetup.js';
import type { ToolResult } from '@open-marketing/contracts';
import { createSampleStudioApi, type StudioApiPort } from '../src/shared/api/index.js';
import { renderWithStudioUi } from './support/render.js';
import { testRuntime } from './support/runtime.js';

afterEach(cleanup);

it('shows only unfinished setup checks and clears them when a fresh read passes', async () => {
    let resolved = false;
    const runtime = testRuntime().runtime;
    const api = { ...createSampleStudioApi({ runtime }), async tool({ call }) {
        expect(call.name).toBe('om_campaign_setup_check');
        const output: Extract<ToolResult, { status: 'completed' }>['output'] = Object.keys(call.input as object).length === 0
            ? { items: [{ pluginId: 'fixture', label: 'Example platform', connectionId: 'connection', accountId: '123' }], hasMore: false }
            : { checks: [{ id: 'payment', status: resolved ? 'pass' : 'blocked', fix: resolved ? '' : 'Add a payment method' },
                { id: 'account', status: 'pass', fix: '' }] };
        return { ok: true, value: { status: 'completed', output } };
    } } satisfies StudioApiPort;
    renderWithStudioUi(createElement(LaunchSetup, { api, runtime }));
    fireEvent.click(screen.getByRole('button', { name: 'Launch setup' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Check launch setup' }));
    expect(await screen.findByText('Not ready to launch')).toBeDefined();
    expect(screen.getByRole('heading', { name: 'Add a payment method' })).toBeDefined();
    expect(screen.getAllByRole('article')).toHaveLength(1);
    resolved = true;
    fireEvent.click(screen.getByRole('button', { name: 'Check launch setup' }));
    expect(await screen.findByText('Ready to launch')).toBeDefined();
    expect(screen.queryByRole('article')).toBeNull();
});
