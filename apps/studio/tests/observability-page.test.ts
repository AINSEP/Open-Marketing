// @vitest-environment jsdom
import { createElement } from 'react';
import { cleanup, screen } from '@testing-library/react';
import { afterEach, expect, it } from 'vitest';
import type { ObservabilitySummary } from '@open-marketing/contracts';
import { ObservabilityPage } from '../src/pages/observability/index.js';
import { renderWithStudioUi as render } from './support/render.js';
import { testStudio } from './support/studio.js';

afterEach(cleanup);

const summary = (status: Partial<ObservabilitySummary['status']> = {}): ObservabilitySummary => ({
  window: '24h', from: 0, to: 1, recording: true, truncated: false, groups: [],
  status: { lastRecordAt: null, records: 3, fileBytes: null, saveFailed: false, exporting: false, ...status } });

function open(value: ObservabilitySummary) {
  const { props } = testStudio();
  const observability = { summary: async () => ({ ok: true as const, value }), trace: async () => new Promise<never>(() => {}) };
  return render(createElement(ObservabilityPage, { api: { ...props.api, observability }, runtime: props.runtime }));
}

it('shows one quiet status line under the table, on a page without a card outline', async () => {
  const { container } = open(summary());
  const line = (await screen.findByText('Recording on')).parentElement!;
  expect(line.textContent).toBe('Recording onRecords kept 3');
  expect(line).toBe(container.querySelector('.observability-page')!.lastElementChild);
  expect(container.querySelector('.settings-card, dl')).toBeNull();
});

it('says loudly when saving fails, and names an outside service only when one is on', async () => {
  open(summary({ saveFailed: true, exporting: true }));
  expect(await screen.findByText('Problem saving')).toBeTruthy();
  expect(screen.getByText('Sending to an outside service')).toBeTruthy();
  expect(screen.queryByText('Recording on')).toBeNull();
});

it('offers the views as page tabs and the time range as a select beside Refresh', async () => {
  open(summary());
  expect(await screen.findByRole('tab', { name: 'Assistant runs' })).toBeTruthy();
  const range = screen.getByRole<HTMLSelectElement>('combobox', { name: 'Time range' });
  expect(range.value).toBe('24h');
  expect(range.closest('.observability-controls')!.contains(screen.getByRole('button', { name: 'Refresh' }))).toBe(true);
});
