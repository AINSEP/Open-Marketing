/** @vitest-environment jsdom */
import { createElement } from 'react';
import { afterEach, expect, it, vi } from 'vitest';
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import type { ToolCall } from '@open-marketing/contracts';
type JSONType = string | number | boolean | null | JSONType[] | { [key: string]: JSONType };
import { NewGeneration } from '../src/widgets/workspace-canvas/ui/NewGeneration.js';
import { newImageHref } from '../src/widgets/workspace-canvas/ui/NewGeneration.hooks.js';
import { JobControls } from '../src/widgets/workspace-canvas/ui/JobControls.js';
import { WorkspaceCanvas } from '../src/widgets/workspace-canvas/ui/WorkspaceCanvas.js';
import { createSampleStudioApi } from '../src/shared/api/index.js';
import type { StudioApiPort } from '../src/shared/api/index.js';
import { testRuntime } from './support/runtime.js';

afterEach(() => { cleanup(); window.location.hash = ''; });

type Reply = (input: { call: ToolCall }) => JSONType | Error;
/** Every hand control goes through the same owner tool call as chat; replies are scripted per tool name. */
function fixture(required: { replies: Record<string, Reply> }) {
  const { runtime } = testRuntime();
  const tool = vi.fn<NonNullable<StudioApiPort['tool']>>(async ({ call }) => {
    const reply = required.replies[call.name];
    if (!reply) return { ok: false, error: { code: 'invalid_input', message: 'Unexpected tool ' + call.name, retryable: false } };
    const output = reply({ call });
    if (output instanceof Error) return { ok: false, error: { code: 'invalid_input', message: output.message, retryable: false } };
    return { ok: true, value: { status: 'completed', output } };
  });
  const api: StudioApiPort = { ...createSampleStudioApi({ runtime }), tool, toolOperations: undefined };
  const calls = () => tool.mock.calls.map(([input]) => input.call);
  return { api, runtime, tool, calls };
}
const status = ({ state }: { state: string }) => ({ generationId: 'generation-1', state, quotedCost: { minorUnits: 0, currency: 'USD' }, actualCost: null });

it('New image calls the same generation tool as chat, then shows its status and quote', async () => {
  const f = fixture({ replies: {
    om_creative_generate: () => ({ generationId: 'generation-1', operationId: 'op', asyncOperationId: null, status: 'pending', source: 'sandbox_preview', label: 'Sandbox preview' }),
    om_creative_status: () => status({ state: 'queued' }),
  } });
  const user = userEvent.setup();
  render(createElement(NewGeneration, { api: f.api, runtime: f.runtime, sample: false }));
  expect(screen.getByRole('button', { name: 'Generate' }).hasAttribute('disabled')).toBe(true);
  await user.type(screen.getByRole('textbox', { name: 'Describe the image' }), 'A red hat on a beach');
  await user.click(screen.getByRole('button', { name: 'Generate' }));
  await screen.findByText('Generation status: queued');
  expect(screen.getByText('Quote: $0.00')).toBeDefined();
  const [generate, read] = f.calls();
  expect(generate).toMatchObject({ name: 'om_creative_generate', input: { prompt: 'A red hat on a beach', surface: 'image', model: 'sandbox' } });
  expect(read).toMatchObject({ name: 'om_creative_status', input: { generationId: 'generation-1' } });
  expect(screen.getByRole('button', { name: 'Cancel generation' })).toBeDefined();
  expect(screen.queryByRole('button', { name: 'Try again' })).toBeNull();
});

it('cancels a pending generation and retries it as a new operation with the same prompt', async () => {
  const f = fixture({ replies: {
    om_creative_generate: () => ({ generationId: 'generation-1', operationId: 'op', asyncOperationId: null, status: 'pending' }),
    om_creative_status: () => status({ state: 'queued' }),
    om_creative_cancel: () => status({ state: 'cancelled' }),
  } });
  const user = userEvent.setup();
  render(createElement(NewGeneration, { api: f.api, runtime: f.runtime, sample: false }));
  await user.type(screen.getByRole('textbox', { name: 'Describe the image' }), 'Summer sale banner');
  await user.click(screen.getByRole('button', { name: 'Generate' }));
  await user.click(await screen.findByRole('button', { name: 'Cancel generation' }));
  await screen.findByText('Generation status: cancelled');
  expect(f.calls().at(-1)).toMatchObject({ name: 'om_creative_cancel', input: { generationId: 'generation-1' } });
  await user.click(screen.getByRole('button', { name: 'Try again' }));
  await screen.findByText('Generation status: queued');
  const generations = f.calls().filter(call => call.name === 'om_creative_generate');
  expect(generations).toHaveLength(2);
  expect(generations[1]!.input).toMatchObject({ prompt: 'Summer sale banner' });
  expect(generations[1]!.operationId).not.toBe(generations[0]!.operationId);
});

it('keeps the form inert in the preview workspace', () => {
  const f = fixture({ replies: {} });
  render(createElement(NewGeneration, { api: f.api, runtime: f.runtime, sample: true }));
  expect(screen.getByText('Connect to your workspace server to create images.')).toBeDefined();
  expect(screen.getByRole('button', { name: 'Generate' }).hasAttribute('disabled')).toBe(true);
  expect(f.tool).not.toHaveBeenCalled();
});

it('focuses the form when the Dashboard tile deep link opens Creative -> Generations', () => {
  const f = fixture({ replies: {} });
  window.location.hash = newImageHref.slice(1);
  render(createElement(NewGeneration, { api: f.api, runtime: f.runtime, sample: false }));
  expect(document.activeElement).toBe(screen.getByRole('textbox', { name: 'Describe the image' }));
});

it('lists background jobs and cancels only work that has not started', async () => {
  let cancelled = false;
  const f = fixture({ replies: {
    om_jobs_list: () => ({ cursor: null, items: [
      { jobId: 'job-1', operationId: 'op-1', handler: 'creative.generate', state: cancelled ? 'cancelled' : 'pending', attempts: 0, availableAt: 1, createdAt: 1 },
      { jobId: 'job-2', operationId: 'op-2', handler: 'audience.sync', state: 'dispatching', attempts: 1, availableAt: 1, createdAt: 1 }] }),
    om_jobs_cancel: () => { cancelled = true; return { cancelled: true }; },
  } });
  const user = userEvent.setup();
  render(createElement(JobControls, { api: f.api, runtime: f.runtime }));
  await screen.findByText('Image generation');
  expect(screen.getAllByRole('button', { name: 'Cancel job' })).toHaveLength(1);
  await user.click(screen.getByRole('button', { name: 'Cancel job' }));
  await screen.findByText('Job cancelled.');
  expect(f.calls().find(call => call.name === 'om_jobs_cancel')).toMatchObject({ input: { jobId: 'job-1' } });
  await waitFor(() => expect(screen.queryByRole('button', { name: 'Cancel job' })).toBeNull());
});

// Root: the row printed job.jobId, so connected Activity showed raw UUIDs that the e2e visual sweep (36/37) refuses.
it('keeps the internal job ID out of the visible row', async () => {
  const jobId = '5621dbeb-4378-4d86-83f0-bbb881ce7189';
  const f = fixture({ replies: {
    om_jobs_list: () => ({ cursor: null, items: [{ jobId, operationId: 'op-1', handler: 'alerts.evaluate', state: 'pending', attempts: 0, availableAt: 1, createdAt: 1 }] }),
  } });
  render(createElement(JobControls, { api: f.api, runtime: f.runtime }));
  const row = (await screen.findByText('Alert check')).closest('li')!;
  expect(row.getAttribute('data-agent-selection-id')).toBe(jobId);
  expect(row.textContent).not.toContain(jobId);
});

// Root: rows printed the server handler ("alerts.evaluate") and the raw state ("dispatching"), internal
// dispatch wording on every fresh workspace's Activity that the e2e sweep (36/37) did not recognise.
it('names each job and its state in owner words, never the handler or raw state', async () => {
  const f = fixture({ replies: {
    om_jobs_list: () => ({ cursor: null, items: [
      { jobId: 'job-1', operationId: 'op-1', handler: 'alerts.evaluate', state: 'pending', attempts: 0, availableAt: 1, createdAt: 1 },
      { jobId: 'job-2', operationId: 'op-2', handler: 'media.share.publish', state: 'dispatching', attempts: 1, availableAt: 1, createdAt: 1 },
      { jobId: 'job-3', operationId: 'op-3', handler: 'audience.sync', state: 'reconcile', attempts: 1, availableAt: 1, createdAt: 1 },
      { jobId: 'job-4', operationId: 'op-4', handler: 'alerts.new_lead', state: 'succeeded', attempts: 1, availableAt: 1, createdAt: 1 }] }),
  } });
  render(createElement(JobControls, { api: f.api, runtime: f.runtime }));
  await screen.findByText('Alert check');
  const rows = screen.getAllByRole('listitem').map(row => row.textContent);
  expect(rows).toStrictEqual(['Alert check Waiting to startCancel job', 'Media sharing In progress', 'Background task Confirming the outcome', 'New lead Finished']);
  expect(rows.join(' ')).not.toMatch(/alerts\.|media\.share|audience\.|dispatch|reconcile|pending/);
});

it('explains a job that already started and retries a failed list on request', async () => {
  let reads = 0;
  const f = fixture({ replies: {
    om_jobs_list: () => (reads++ === 0 ? new Error('Jobs unavailable')
      : { cursor: null, items: [{ jobId: 'job-1', operationId: 'op-1', handler: 'creative.generate', state: 'pending', attempts: 0, availableAt: 1, createdAt: 1 }] }),
    om_jobs_cancel: () => ({ cancelled: false }),
  } });
  const user = userEvent.setup();
  render(createElement(JobControls, { api: f.api, runtime: f.runtime }));
  await screen.findByText('Jobs unavailable');
  await user.click(screen.getByRole('button', { name: 'Try again' }));
  await user.click(await screen.findByRole('button', { name: 'Cancel job' }));
  await screen.findByText('This job already started or finished, so it cannot be cancelled here.');
  expect(f.calls().filter(call => call.name === 'om_jobs_list')).toHaveLength(3);
});

it('mounts New image on Creative -> Generations and Background jobs on connected Activity', async () => {
  const f = fixture({ replies: { om_jobs_list: () => ({ cursor: null, items: [] }) } });
  const snapshot = await f.api.snapshot({});
  if (!snapshot.ok) throw new Error('Fixture snapshot failed');
  window.location.hash = 'creative?tab=generations';
  const view = render(createElement(WorkspaceCanvas, { target: 'creative', snapshot: snapshot.value, api: f.api, runtime: f.runtime, onOpenChat: vi.fn() }));
  const generation = await screen.findByRole('region', { name: 'New image' });
  expect(generation).toBeDefined();
  expect(generation.getAttribute('data-agent-element')).toBe('creative-new-image');
  expect(generation.getAttribute('data-agent-private')).toBe('');
  expect(screen.getByRole('textbox', { name: 'Describe the image' }).closest('[data-agent-private]')).toBe(generation);
  view.unmount();
  render(createElement(WorkspaceCanvas, { target: 'activity', snapshot: { ...snapshot.value, mode: 'connected' }, api: f.api, runtime: f.runtime, onOpenChat: vi.fn() }));
  expect(await screen.findByText('No background jobs right now.')).toBeDefined();
});
