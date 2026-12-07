import { memorySnapshotSchema } from '@open-marketing/contracts';
import { expect, it } from 'vitest';
import { createMemoryMonitor } from '../src/diagnostics-memory.js';

const MB = 1_000_000;
type Row = { pid: number; ppid: number; name: string; rssBytes: number; cpuSeconds: number };
const proc = ({ pid, ppid, name, rssBytes, cpuSeconds = 0 }: { pid: number; ppid: number; name: string; rssBytes: number; cpuSeconds?: number }): Row => ({ pid, ppid, name, rssBytes, cpuSeconds });

/** Electron main 10 with renderer and GPU; server 20 under it; agent 30 with one CLI child; 99 belongs to somebody else. */
function fleet(overrides: { serverRss?: number; cpu?: number } = {}): Row[] {
  const cpu = overrides.cpu ?? 0;
  return [proc({ pid: 10, ppid: 1, name: 'Electron', rssBytes: 300 * MB, cpuSeconds: cpu }), proc({ pid: 11, ppid: 10, name: 'Electron Helper (Renderer)', rssBytes: 200 * MB }), proc({ pid: 12, ppid: 10, name: 'Electron Helper (GPU)', rssBytes: 100 * MB }),
    proc({ pid: 20, ppid: 10, name: 'node', rssBytes: overrides.serverRss ?? 150 * MB, cpuSeconds: cpu }), proc({ pid: 30, ppid: 20, name: 'node', rssBytes: 80 * MB }), proc({ pid: 31, ppid: 30, name: 'codex', rssBytes: 120 * MB }),
    proc({ pid: 40, ppid: 20, name: 'ps', rssBytes: 1 * MB }), proc({ pid: 99, ppid: 1, name: 'Slack', rssBytes: 900 * MB })];
}

function monitor(required: { rows: () => Row[]; clock: { at: number }; agentPid?: number | null; fail?: boolean }) {
  return createMemoryMonitor({ ports: { appPid: 10, serverPid: 20, agentPid: () => required.agentPid === undefined ? 30 : required.agentPid, platform: 'linux',
    listUsage: async () => { if (required.fail) throw new Error('ps failed'); return required.rows(); }, now: () => required.clock.at } });
}

it('groups only OM processes into App, Server and Agent, leaves other apps and the sampling probe out', async () => {
  const snapshot = await monitor({ rows: fleet, clock: { at: 1000 } }).get({ panelOpen: true });
  expect(memorySnapshotSchema.parse(snapshot)).toEqual(snapshot);
  expect(snapshot.status).toBe('available');
  expect(snapshot.groups.map(group => [group.id, group.processes.map(item => item.pid)])).toEqual([['app', [10, 11, 12]], ['server', [20]], ['agent', [30, 31]]]);
  expect(snapshot.groups.map(group => group.rssBytes)).toEqual([600 * MB, 150 * MB, 200 * MB]);
  expect(snapshot.total.rssBytes).toBe(950 * MB);
  expect(snapshot.groups[0]!.processes.map(item => item.role)).toEqual(['app', 'process', 'process']);
});

it('reports CPU as unavailable (null, never 0) until a second sample exists', async () => {
  const clock = { at: 1000 };
  const view = monitor({ rows: fleet, clock });
  const first = await view.get({ panelOpen: true });
  expect(first.total.cpuPercent).toBeNull();
  expect(first.groups[1]!.processes[0]!.cpuPercent).toBeNull();
});

it('warns at 1.5 GB per group, inclusive, and not below', async () => {
  const below = await monitor({ rows: () => fleet({ serverRss: 1_499 * MB }), clock: { at: 1 } }).get({ panelOpen: true });
  expect(below.groups[1]!.memoryWarning).toBe(false);
  const at = await monitor({ rows: () => fleet({ serverRss: 1_500 * MB }), clock: { at: 1 } }).get({ panelOpen: true });
  expect(at.groups[1]!.memoryWarning).toBe(true);
  expect(at.groups[0]!.memoryWarning).toBe(false);
});

it('warns on CPU only after two consecutive samples at or above 80 percent', async () => {
  const clock = { at: 0 };
  let seconds = 0;
  const view = monitor({ rows: () => fleet({ cpu: seconds }), clock });
  await view.get({ panelOpen: true });
  clock.at = 5_000; seconds = 4; // 80 percent of one core over five seconds
  const once = await view.get({ panelOpen: true });
  expect(once.groups[1]!.processes[0]!.cpuPercent).toBe(80);
  expect(once.groups[1]!.cpuWarning).toBe(false);
  clock.at = 10_000; seconds = 8;
  const twice = await view.get({ panelOpen: true });
  expect(twice.groups[1]!.cpuWarning).toBe(true);
  clock.at = 15_000; seconds = 8;
  expect((await view.get({ panelOpen: true })).groups[1]!.cpuWarning).toBe(false);
});

it('omits the Agent group while no agent runs, and says unavailable when the process list cannot be read', async () => {
  const idle = await monitor({ rows: fleet, clock: { at: 1 }, agentPid: null }).get({ panelOpen: true });
  expect(idle.groups.map(group => group.id)).toEqual(['app', 'server']);
  const failed = await monitor({ rows: fleet, clock: { at: 1 }, fail: true }).get({ panelOpen: true });
  expect(failed.status).toBe('unavailable');
  expect(failed.total.rssBytes).toBeNull();
  expect(failed.groups).toEqual([]);
});

it('in web mode (no desktop app) the App group is absent and the server tree is the whole total', async () => {
  const view = createMemoryMonitor({ ports: { appPid: null, serverPid: 20, agentPid: () => 30, platform: 'linux', listUsage: async () => fleet(), now: () => 1 } });
  const snapshot = await view.get({ panelOpen: false });
  expect(snapshot.groups.map(group => group.id)).toEqual(['server', 'agent']);
  expect(snapshot.total.rssBytes).toBe(350 * MB);
  expect(snapshot.pollIntervalMs).toBe(60_000);
});
