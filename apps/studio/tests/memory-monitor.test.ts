/** @vitest-environment jsdom */
import { createElement } from 'react';
import { cleanup, screen, waitFor, within } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import type { MemorySnapshot } from '@open-marketing/contracts';
import { afterEach, expect, it } from 'vitest';
import { MemoryMonitor } from '../src/widgets/memory-monitor/index.js';
import { Shell } from '../src/app/shell/Shell.js';
import { renderWithStudioUi as render } from './support/render.js';
import { stubStudioDialogs, testStudio } from './support/studio.js';

afterEach(cleanup);

const total = { rssBytes: 700_000_000, memoryMetric: 'rss' as const, cpuPercent: 12, memoryWarning: false, cpuWarning: false };
const snapshot: MemorySnapshot = { status: 'available', sampledAt: 1, pollIntervalMs: 5000, total, groups: [
  { id: 'app', ...total, rssBytes: 400_000_000, memoryWarning: false, processes: [
    { pid: 10, name: 'Electron', role: 'app', rssBytes: 300_000_000, memoryMetric: 'rss', cpuPercent: 3, cpuWarning: false },
    { pid: 11, name: 'Electron Helper (Renderer)', role: 'process', rssBytes: 100_000_000, memoryMetric: 'rss', cpuPercent: null, cpuWarning: false }] },
  { id: 'server', ...total, rssBytes: 1_600_000_000, memoryWarning: true, processes: [
    { pid: 20, name: 'node', role: 'server', rssBytes: null, memoryMetric: 'rss', cpuPercent: 1, cpuWarning: false }] },
  { id: 'agent', ...total, rssBytes: 200_000_000, cpuWarning: true, processes: [
    { pid: 30, name: 'node', role: 'agent', rssBytes: 200_000_000, memoryMetric: 'rss', cpuPercent: 90, cpuWarning: true }] },
] };

function hostWith(memory: MemorySnapshot) {
  const host = testStudio({ hashRoutes: true });
  const calls: boolean[] = [];
  const api = { ...host.props.api, memory: async (input: { panelOpen: boolean }) => { calls.push(input.panelOpen); return { ok: true as const, value: memory }; } };
  return { host, calls, props: { ...host.props, api } };
}

it('shows a memory chip and opens a breakdown by App, Server and Agent with warnings and unavailable values', async () => {
  const restore = stubStudioDialogs();
  const { host, calls, props } = hostWith(snapshot);
  try {
    render(createElement(MemoryMonitor, { api: props.api, active: true }));
    const chip = await screen.findByRole('menuitem', { name: /Memory: ~0.7 GB/ });
    expect(chip.textContent).toContain('~0.7 GB');
    await userEvent.setup().click(chip);
    const dialog = await screen.findByRole('dialog');
    for (const title of ['Desktop app', 'Local server', 'Assistant runtime']) expect(within(dialog).getByText(title)).toBeTruthy();
    expect(within(dialog).getByText('Electron Helper (Renderer)')).toBeTruthy();
    expect(within(dialog).getAllByText(/High memory use/).length).toBeGreaterThan(0);
    expect(within(dialog).getAllByText(/Sustained high CPU use/).length).toBeGreaterThan(0);
    expect(within(dialog).getAllByText('Not available').length).toBeGreaterThanOrEqual(2);
    expect(within(dialog).getByText('90% of one core')).toBeTruthy();
    await waitFor(() => expect(calls).toContain(true));
  } finally { host.dispose(); restore(); }
});

it('omits memory diagnostics from the settings menu when sampling is unavailable', async () => {
  const { host, props } = hostWith({ status: 'unavailable', sampledAt: 1, pollIntervalMs: 60_000, groups: [],
    total: { rssBytes: null, memoryMetric: 'rss', cpuPercent: null, memoryWarning: false, cpuWarning: false } });
  try {
    render(createElement(Shell, props));
    await userEvent.setup().click(screen.getByRole('button', { name: 'Settings' }));
    expect(screen.getByRole('menuitem', { name: 'Go to settings' })).toBeTruthy();
    expect(screen.queryByRole('menuitem', { name: /Memory/ })).toBeNull();
  } finally { host.dispose(); }
});

it('reads memory only once the settings menu is open', async () => {
  const { host, calls, props } = hostWith(snapshot);
  try {
    render(createElement(Shell, props));
    const settings = await screen.findByRole('button', { name: 'Settings' });
    expect(calls).toEqual([]);
    await userEvent.setup().click(settings);
    expect(await screen.findByRole('menuitem', { name: /Memory: ~0.7 GB/ })).toBeTruthy();
    expect(calls).toEqual([false]);
  } finally { host.dispose(); }
});

it('has no chip when the connected API cannot report memory', () => {
  const host = testStudio({ hashRoutes: true });
  try {
    render(createElement(Shell, host.props));
    expect(screen.queryByRole('menuitem', { name: /Memory/, hidden: true })).toBeNull();
  } finally { host.dispose(); }
});
