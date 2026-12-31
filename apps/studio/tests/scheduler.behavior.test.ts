/** @vitest-environment jsdom */
import { expect, it, vi } from 'vitest';
import { createBrowserSchedulerHost } from '../src/pages/automations/model/browser.js';
import { schedulerInvoke, schedulerWrites } from '../src/pages/automations/model/scheduler.js';
import { createSampleStudioApi, createStudioToolOperations } from '../src/shared/api/index.js';
import { testRuntime } from './support/runtime.js';

it('resolves the scheduler module against the server and requires its mount function', async () => {
  const { runtime } = testRuntime();
  const mountScheduler = vi.fn();
  const importModule = vi.fn().mockResolvedValueOnce(null).mockResolvedValue({ mountScheduler });
  const host = createBrowserSchedulerHost({ document, runtime, baseUrl: 'https://host.invalid', importModule });
  await expect(host.importModule({ path: '/ui.js' })).rejects.toThrow('mountScheduler');
  expect(await host.importModule({ path: '/ui.js' })).toEqual({ mountScheduler });
  expect(importModule).toHaveBeenCalledWith({ url: 'https://host.invalid/ui.js' });
  const container = document.createElement('main');
  expect(host.render({ container, html: '<section class="jini-scheduler">Schedules</section>' })?.textContent).toBe('Schedules');
});

it('dispatches only catalogued scheduler calls with distinct targets and forwards typed failures', async () => {
  const { runtime } = testRuntime();
  const signal = runtime.abort().signal;
  const run = vi.fn().mockResolvedValueOnce({ ok: true, value: ['task'] })
    .mockResolvedValue({ ok: false, error: { code: 'forbidden', message: 'Denied' } });
  const api = { ...createSampleStudioApi({ runtime }), toolOperations: { ...createStudioToolOperations(), run } };
  const invoke = schedulerInvoke({ api, runtime, signal });
  expect(await invoke('scheduler_delete', {})).toMatchObject({ error: 'SCHEDULER_UNAVAILABLE' });
  expect(await invoke('scheduler_list', {})).toEqual(['task']);
  expect(await invoke('scheduler_pause', { id: 'task' })).toEqual({ error: 'forbidden', message: 'Denied' });
  expect(run).toHaveBeenCalledTimes(2);
  expect(run.mock.calls[1]![0]).toMatchObject({ name: 'om_scheduler_pause', signal, input: { id: 'task' } });
  expect(run.mock.calls[0]![0].target).not.toBe(run.mock.calls[1]![0].target);
  expect(schedulerWrites.test('tools__om_scheduler_pause')).toBe(true);
  expect(schedulerWrites.test('om_scheduler_list')).toBe(false);
});

