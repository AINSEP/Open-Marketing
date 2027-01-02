/** @vitest-environment jsdom */
import { useBudgetAlertSettings } from '../src/pages/workspace-settings/budget-alert-settings.hooks.js';
import { useUsageSharingSettings } from '../src/app/shell/UsageSharingSettings.hooks.js';
import { createElement } from 'react';
import { act, cleanup, fireEvent, renderHook, screen, waitFor } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { BudgetAlertSettings } from '../src/pages/workspace-settings/BudgetAlertSettings.js';
import { DiagnosticExportSettings } from '../src/app/shell/DiagnosticExportSettings.js';
import { useDiagnosticExportSettings } from '../src/app/shell/DiagnosticExportSettings.hooks.js';
import { UsageSharingSettings } from '../src/app/shell/UsageSharingSettings.js';
import { createSampleStudioApi } from '../src/shared/api/index.js';
import { renderWithStudioUi as render } from './support/render.js';
import { testRuntime } from './support/runtime.js';

afterEach(cleanup);
const failed = { ok: false, error: { code: 'invalid_input', message: 'Invalid setting', retryable: false } } as const;
const budget = { pauseOnAlert: false, linkConfigured: false };
const endpoint = 'https://collector.invalid';
const view = { environmentConfigured: true, settings: { enabled: true as const, kinds: ['span' as const],
  target: { endpoint, credentialRef: null }, aiFields: { model: false, toolNames: false, tokens: false } } };

it('retries loading, trims the new notification link, clears it on success and removes it explicitly', async () => {
  const { runtime } = testRuntime();
  const read = vi.fn().mockRejectedValueOnce(new Error()).mockResolvedValue({ ok: true, value: budget });
  const setLink = vi.fn().mockResolvedValueOnce(failed).mockResolvedValueOnce({ ok: true, value: { ...budget, linkConfigured: true } })
    .mockResolvedValue({ ok: true, value: budget });
  const setSwitch = vi.fn().mockResolvedValue({ ok: true, value: { ...budget, pauseOnAlert: true } });
  const api = { ...createSampleStudioApi({ runtime }), budgetAlerts: { read, setLink, setSwitch } };
  const mounted = render(createElement(BudgetAlertSettings, { api, runtime }));
  fireEvent.click(await screen.findByText('Try again'));
  const field = await screen.findByLabelText<HTMLInputElement>('Notification link');
  expect(read.mock.calls[0]![0].signal.aborted).toBe(true);
  const save = screen.getByRole<HTMLButtonElement>('button', { name: 'Save link' });
  expect(save.disabled).toBe(true);
  fireEvent.change(field, { target: { value: ' https://notify.invalid/path ' } });
  fireEvent.click(save);
  await screen.findByText(/Use a public HTTPS/);
  expect(setLink).toHaveBeenCalledWith({ request: { notificationLink: 'https://notify.invalid/path' } });
  expect(field.value).not.toBe('');
  fireEvent.click(save);
  fireEvent.click(await screen.findByText('Remove link'));
  expect(field.value).toBe('');
  await waitFor(() => expect(screen.queryByText('A link is saved.')).toBeNull());
  expect(setLink).toHaveBeenLastCalledWith({ request: { notificationLink: null } });
  fireEvent.click(screen.getByRole('checkbox'));
  await waitFor(() => expect(setSwitch).toHaveBeenCalledWith({ request: { pauseOnAlert: true } }));
  mounted.unmount();
  expect(read.mock.calls[1]![0].signal.aborted).toBe(true);
});

it('keeps usage sharing unchanged after a failed save and retries the same choice', async () => {
  const { runtime } = testRuntime();
  const read = vi.fn().mockResolvedValueOnce(failed).mockResolvedValue({ ok: true, value: { enabled: false } });
  const write = vi.fn().mockRejectedValueOnce(new Error()).mockResolvedValue({ ok: true, value: { enabled: true } });
  const api = { ...createSampleStudioApi({ runtime }), usageSharing: { read, write } };
  render(createElement(UsageSharingSettings, { api, runtime }));
  fireEvent.click(await screen.findByText('Try again'));
  const toggle = await screen.findByRole<HTMLInputElement>('checkbox');
  fireEvent.click(toggle);
  await screen.findByText('Not saved. Try again.');
  expect(toggle.checked).toBe(false);
  fireEvent.click(toggle);
  await waitFor(() => expect(toggle.checked).toBe(true));
  expect(write.mock.calls).toEqual([[{ enabled: true }], [{ enabled: true }]]);
  expect(screen.queryByText('Not saved. Try again.')).toBeNull();
});

it('clears the credential before storage settles and reports both failure and recovery', async () => {
  const { runtime } = testRuntime();
  const read = vi.fn().mockResolvedValueOnce(failed).mockResolvedValue({ ok: true, value: view });
  const storeCredential = vi.fn().mockRejectedValueOnce(new Error()).mockResolvedValue({ ok: true, value: { stored: true } });
  render(createElement(DiagnosticExportSettings, { api: { read, write: vi.fn(), storeCredential }, runtime }));
  fireEvent.click(await screen.findByText('Try again'));
  fireEvent.click(await screen.findByText('Store an export credential'));
  expect(screen.getByText(/launch settings/)).toBeTruthy();
  const secret = screen.getByLabelText<HTMLInputElement>('Credential value');
  fireEvent.change(screen.getByLabelText('Name of the stored secret', { selector: '[name=ref]' }), { target: { value: 'events' } });
  fireEvent.change(secret, { target: { value: 'fixture' } });
  fireEvent.submit(secret.form!);
  expect(secret.value).toBe('');
  fireEvent.submit(secret.form!);
  expect(storeCredential).toHaveBeenCalledOnce();
  expect(storeCredential).toHaveBeenCalledWith({ endpoint, ref: 'events', value: 'fixture' });
  await screen.findByText('Could not save the export credential.');
  fireEvent.change(secret, { target: { value: 'replacement' } });
  fireEvent.submit(secret.form!);
  await screen.findByText('Export credential saved.');
  expect(secret.value).toBe('');
});

it('updates the export destination only after a successful write', async () => {
  const { runtime } = testRuntime();
  const write = vi.fn().mockResolvedValueOnce(failed).mockResolvedValue({ ok: true, value: { settings: { enabled: false }, environmentConfigured: false } });
  const api = { read: vi.fn().mockResolvedValue({ ok: true, value: view }), write, storeCredential: vi.fn() };
  const { result } = renderHook(() => useDiagnosticExportSettings({ api, runtime }));
  await waitFor(() => expect(result.current.endpoint).toBe(endpoint));
  await expect(result.current.onSave({ enabled: false })).rejects.toThrow('Invalid setting');
  expect(result.current.endpoint).toBe(endpoint);
  await act(async () => result.current.onSave({ enabled: false }));
  expect(write).toHaveBeenCalledWith({ enabled: false });
  expect(result.current.endpoint).toBe('');
});

it('unlocks budget after rejection and suppresses simultaneous saves', async () => {
  const { runtime } = testRuntime();
  const setSwitch = vi.fn().mockRejectedValueOnce(new Error()).mockResolvedValue({ ok: true, value: budget });
  const api = { ...createSampleStudioApi({ runtime }), budgetAlerts: {
    read: vi.fn().mockResolvedValue({ ok: true, value: budget }), setLink: vi.fn(), setSwitch } };
  const { result } = renderHook(() => useBudgetAlertSettings({ api, runtime }));
  await act(async () => result.current.changeSwitch({ checked: true }));
  expect.soft(result.current.busy).toBe(false);
  expect.soft(result.current.error).toBe('Could not save that change. Try again.');
  await act(async () => {
    result.current.changeSwitch({ checked: false });
    result.current.changeSwitch({ checked: false });
  });
  expect(setSwitch.mock.calls).toEqual([[{ request: { pauseOnAlert: true } }], [{ request: { pauseOnAlert: false } }]]);
  expect(result.current.error).toBe('');
});

it('serializes usage and export saves separately through rejection and retry', async () => {
  const { runtime } = testRuntime();
  const write = vi.fn().mockRejectedValue(new Error());
  const usage = vi.fn().mockRejectedValue(new Error());
  const api = { ...createSampleStudioApi({ runtime }), usageSharing: {
    read: vi.fn().mockResolvedValue({ ok: true, value: { enabled: false } }), write: usage } };
  const port = { read: vi.fn().mockResolvedValue({ ok: true, value: view }), write, storeCredential: vi.fn() };
  const { result } = renderHook(() => ({
    sharing: useUsageSharingSettings({ api, runtime }),
    exporting: useDiagnosticExportSettings({ api: port, runtime }),
  }));
  await waitFor(() => expect(result.current.sharing.enabled).toBe(false));
  function save() {
    return [result.current.sharing.toggle(), result.current.exporting.onSave({ enabled: false })];
  }
  await act(async () => { await Promise.allSettled([...save(), ...save()]); });
  expect.soft(write).toHaveBeenCalledOnce();
  expect.soft(usage).toHaveBeenCalledOnce();
  write.mockResolvedValue({ ok: true, value: view });
  usage.mockResolvedValue({ ok: true, value: { enabled: true } });
  await act(async () => { await Promise.all(save()); });
  expect(result.current.sharing.enabled).toBe(true);
  expect(write).toHaveBeenCalledTimes(2);
});
