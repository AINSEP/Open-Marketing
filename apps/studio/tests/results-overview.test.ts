/** @vitest-environment jsdom */
import { createElement } from 'react';
import { cleanup, fireEvent, screen, within } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { ResultsOverview } from '../src/pages/measure/index.js';
import { createSampleStudioApi, type StudioApiPort } from '../src/shared/api/index.js';
import { renderWithStudioUi as render } from './support/render.js';
import { testRuntime } from './support/runtime.js';

afterEach(cleanup);

it('loads a period and shows first-party counts separately from a connected sales report', async () => {
  const { runtime } = testRuntime();
  const tool = vi.fn<NonNullable<StudioApiPort['tool']>>().mockResolvedValue({ ok: true, value: { status: 'completed', output: {
    window: { start: Date.parse('2026-01-01'), end: Date.parse('2026-01-02') },
    rows: [{ channel: 'Direct', visitors: 12 }], newLeads: 0, notices: [],
    providers: [{ kind: 'sales.summary.v1', name: 'Fixture reports', accountId: 'account', connectionId: 'connection', summary: {
      complete: false, timezone: 'UTC', observedAt: 0, totals: [{ currency: 'USD', grossMicros: '1000000', refundsMicros: '2250000',
        netMicros: '-1250000', orders: 1 }],
    } }],
  } } });
  render(createElement(ResultsOverview, { api: { ...createSampleStudioApi({ runtime }), tool }, runtime }));
  expect(tool).not.toHaveBeenCalled();
  fireEvent.change(screen.getByLabelText('Start date'), { target: { value: '2026-01-01' } });
  fireEvent.change(screen.getByLabelText('End date (exclusive)'), { target: { value: '2026-01-02' } });
  fireEvent.click(screen.getByRole('button', { name: 'Load' }));
  const provider = (await screen.findByRole('heading', { name: 'Fixture reports' })).closest('section')!;
  expect(within(provider).getByText(/−1.25 USD/)).toBeDefined();
  expect(within(provider).getByText('This report has partial coverage.')).toBeDefined();
  expect(screen.getByText('Direct: 12')).toBeDefined();
  expect(screen.getByText('New leads: 0')).toBeDefined();
});
