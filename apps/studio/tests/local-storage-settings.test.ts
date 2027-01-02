/** @vitest-environment jsdom */
import { cleanup, fireEvent, screen, waitFor } from '@testing-library/react';
import type { Outcome } from '@open-marketing/contracts';
import { createElement } from 'react';
import { afterEach, expect, it, vi } from 'vitest';
import { DatabaseBackupSettings } from '../src/app/shell/DatabaseBackupSettings.js';
import { DiagnosticRetentionSettings } from '../src/app/shell/DiagnosticRetentionSettings.js';
import { renderWithStudioUi as render } from './support/render.js';
import { testRuntime } from './support/runtime.js';

afterEach(cleanup);

const signedOut = { ok: false, error: { code: 'unauthenticated', message: 'Sign in required', retryable: false } } as const;
const broken = { ok: false, error: { code: 'unavailable', message: 'Server response unavailable', retryable: true } } as const;
const cleanup30 = { enabled: true, days: 30, traceRestartRequired: false };
const backup7 = { enabled: true, keep: 7, status: 'waiting', lastBackupDay: null } as const;

/** Both screens save through the same owner-signed server gate. */
const screens = [
  { name: 'Local cleanup', save: 'Save cleanup settings', mount({ answer }: { answer: () => Outcome<never> }) {
    const api = { read: async () => ({ ok: true as const, value: cleanup30 }), write: async () => answer() };
    render(createElement(DiagnosticRetentionSettings, { api, runtime: testRuntime().runtime }));
  } },
  { name: 'Database backups', save: 'Save backup settings', mount({ answer }: { answer: () => Outcome<never> }) {
    const api = { read: async () => ({ ok: true as const, value: backup7 }), write: async () => answer() };
    render(createElement(DatabaseBackupSettings, { api, runtime: testRuntime().runtime }));
  } },
];

it.each(screens)('$name says the browser is not signed in and offers the sign-in link', async ({ save, mount }) => {
  mount({ answer: () => signedOut });
  fireEvent.click(await screen.findByRole('button', { name: save }));

  const link = await screen.findByRole('link', { name: 'Sign in' });
  expect(link.getAttribute('href')).toBe('/signin');
  expect(screen.getByRole('alert').textContent).toBe("Not saved. This browser isn't signed in. Sign in");
  expect(screen.queryByText('Not saved. Try again.')).toBeNull();
});

it.each(screens)('$name keeps the plain retry line for any other failed save, without a sign-in link', async ({ save, mount }) => {
  let answer: Outcome<never> = signedOut;
  mount({ answer: () => answer });
  fireEvent.click(await screen.findByRole('button', { name: save }));
  await screen.findByRole('link', { name: 'Sign in' });

  answer = broken;
  fireEvent.click(screen.getByRole('button', { name: save }));

  await waitFor(() => expect(screen.getByRole('alert').textContent).toBe('Not saved. Try again.'));
  expect(screen.queryByRole('link', { name: 'Sign in' })).toBeNull();
});

it('shows protected storage overages with the matching table and refreshes unavailable estimates', async () => {
  const recordStorage = { databaseBytes: 2000000, reusableBytes: 2000, recordsBytes: 1500000,
    tables: [{ name: 'job', bytes: 1500000 }], protectedTablesOverLimit: ['job'], protectedTotalOverLimit: true };
  const read = vi.fn().mockResolvedValueOnce({ ok: true, value: { ...cleanup30, recordStorage, recordsApproval: 'pending' } })
    .mockResolvedValue({ ok: true, value: { ...cleanup30, recordStorage: { ...recordStorage, tables: null, recordsBytes: null } } });
  render(createElement(DiagnosticRetentionSettings, { api: { read, write: vi.fn() }, runtime: testRuntime().runtime }));
  const row = await screen.findByRole('row', { name: /Jobs/ });
  expect(row.textContent).toMatch(/1.5 MB.*Protected records exceed this limit/);
  expect(screen.getByText(/Protected records keep/)).toBeTruthy();
  expect(screen.getByRole('link', { name: 'Activity' }).getAttribute('href')).toBe('#activity?tab=alerts');
  fireEvent.click(screen.getByText('Refresh status'));
  await screen.findByText(/Table sizes are unavailable/);
  expect(screen.queryByRole('table')).toBeNull();
  expect(screen.queryByText('Internal tables combined')).toBeNull();
});

it('submits backup changes and displays the saved policy', async () => {
  const initial = backup7;
  const write = vi.fn().mockResolvedValue({ ok: true, value: { ...initial, keep: 12 } });
  const api = { read: async () => ({ ok: true as const, value: initial }), write };
  render(createElement(DatabaseBackupSettings, { api, runtime: testRuntime().runtime }));
  const toggle = 'Create a local database backup each day';
  const count = 'Daily copies to keep';
  fireEvent.click(await screen.findByLabelText(toggle));
  fireEvent.change(screen.getByLabelText(count), { target: { value: '15' } });
  fireEvent.click(screen.getByRole('button', { name: 'Save backup settings' }));
  await waitFor(() => expect((screen.getByLabelText(count) as HTMLInputElement).value).toBe('12'));
  expect((screen.getByLabelText(toggle) as HTMLInputElement).checked).toBe(true);
  expect(write.mock.calls).toEqual([[{ enabled: false, keep: 15 }]]);
});

it('submits cleanup changes and displays the saved policy', async () => {
  const initial = cleanup30;
  const write = vi.fn().mockResolvedValue({ ok: true, value: { ...initial, days: 12 } });
  const api = { read: async () => ({ ok: true as const, value: initial }), write };
  render(createElement(DiagnosticRetentionSettings, { api, runtime: testRuntime().runtime }));
  const toggle = 'Clear old local diagnostics automatically';
  const count = 'Days to keep';
  fireEvent.click(await screen.findByLabelText(toggle));
  fireEvent.change(screen.getByLabelText(count), { target: { value: '15' } });
  fireEvent.click(screen.getByRole('button', { name: 'Save cleanup settings' }));
  await waitFor(() => expect((screen.getByLabelText(count) as HTMLInputElement).value).toBe('12'));
  expect((screen.getByLabelText(toggle) as HTMLInputElement).checked).toBe(true);
  expect(write.mock.calls).toEqual([[{ enabled: false, days: 15, failureNotices: true, recordsEnabled: true,
    recordsDays: 60, recordTableLimitMb: 50, recordTotalLimitMb: 250 }]]);
});
