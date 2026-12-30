/** @vitest-environment jsdom */
import { createElement } from 'react';
import { cleanup, fireEvent, screen, waitFor } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { AdSpendCapSettings } from '../src/pages/workspace-settings/index.js';
import type { StudioApiPort, StudioToolOperations } from '../src/shared/api/types.js';
import { renderWithStudioUi } from './support/render.js';
import { testRuntime } from './support/runtime.js';

afterEach(cleanup);

it('reads and clears the weekly cap using the revisioned cap approval command', async () => {
    const daily = { currency: 'USD', minorUnits: 2000 };
    const monthly = { currency: 'USD', minorUnits: 50000 };
    const tool = vi.fn<NonNullable<StudioApiPort['tool']>>();
    const run: StudioToolOperations['run'] = async ({ name, input, schema }) => {
        if (name === 'om_ad_spend_cap_get') return { ok: true, value: schema.parse({
            cap: { daily, weekly: { currency: 'USD', minorUnits: 10000 }, monthly, revision: 2 },
        }) };
        expect(name).toBe('om_ad_spend_cap_set');
        expect(input).toEqual({ daily, weekly: null, monthly, revision: 2 });
        return { ok: true, value: schema.parse({ daily, monthly, revision: 3 }) };
    };
    const toolOperations = { run } as StudioToolOperations;
    const api = { tool, toolOperations } as unknown as StudioApiPort;
    renderWithStudioUi(createElement(AdSpendCapSettings, { api, runtime: testRuntime().runtime }));
    const weekly = await screen.findByRole<HTMLInputElement>('textbox', { name: 'Weekly limit' });
    expect(weekly.value).toBe('100.00');
    fireEvent.change(weekly, { target: { value: '' } });
    fireEvent.click(screen.getByRole('button', { name: 'Review ad spend caps' }));
    await waitFor(() => expect(screen.getByText('Ad spend caps saved.')).toBeDefined());
    expect(weekly.value).toBe('');
    expect(tool).not.toHaveBeenCalled();
});
