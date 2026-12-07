/** OM's own memory and CPU, from one process-list sample. Jini reads and classifies the memory; this file groups and warns. */
import { collectProcessTreePids } from '@jini-ai/core/contracts/runtime';
import type { MemoryMetric, ResourceProcess } from '@jini-ai/core/contracts/site/contracts-resources';
import type { ProcessPrivateMemory, ProcessUsage } from '@jini-ai/core/contracts/site/platform-process';
import { groupMemoryMetric, readDesktopMemory, type MemoryUsage, type PrivateMemorySampler } from '@jini-ai/desktop-host/electron/memory-sampler';
import type { MemoryGroup, MemoryMetrics, MemoryProcess, MemorySnapshot } from '@open-marketing/contracts';

export const memoryWarnBytes = 1_500_000_000;
export const cpuWarnPercent = 80;
const privateMemoryMaxAgeMs = 60_000;
const probeNames = new Set(['ps', 'top', 'footprint', 'powershell', 'powershell.exe', 'wmic.exe']);

export type MemoryPorts = {
  /** Electron main pid in the desktop app; null in web mode. */
  appPid: number | null;
  serverPid: number;
  /** The agent runtime's pid while it runs, else null. */
  agentPid(): number | null;
  platform: NodeJS.Platform;
  listUsage(): Promise<readonly ProcessUsage[]>;
  samplePrivateMemory?: PrivateMemorySampler;
  now(): number;
};
type GroupId = MemoryGroup['id'];
type Seen = { cpuSeconds: number; at: number };
type Reading = MemoryUsage & { cpuPercent: number | null; hot: boolean };

/** One memory view per process. Each call samples the OS once; CPU needs a previous call to exist. */
export function createMemoryMonitor({ ports }: { ports: MemoryPorts }) {
  const seen = new Map<number, Seen>();
  const streak = new Map<number, number>();
  const privateCache = cachePrivateMemory({ sampler: ports.samplePrivateMemory, now: ports.now });
  return {
    async get({ panelOpen }: { panelOpen: boolean }): Promise<MemorySnapshot> {
      const pollIntervalMs = pollInterval({ panelOpen, platform: ports.platform });
      const sampledAt = ports.now();
      try {
        const usages = await ports.listUsage();
        const memory = await readDesktopMemory({ usages, platform: ports.platform, electronMetrics: [], samplePrivateMemory: privateCache });
        const readings = withCpu({ memory, seen, streak, at: sampledAt });
        return snapshot({ groups: groupReadings({ readings, ports }), sampledAt, pollIntervalMs });
      } catch {
        return unavailable({ sampledAt, pollIntervalMs });
      }
    },
  };
}

/** Panel open polls fast (slower on Windows, where the probe is costly); collapsed polls once a minute. */
export function pollInterval({ panelOpen, platform }: { panelOpen: boolean; platform: NodeJS.Platform }): number {
  if (!panelOpen) return 60_000;
  return platform === 'win32' ? 10_000 : 5_000;
}

function cachePrivateMemory({ sampler, now }: { sampler: PrivateMemorySampler | undefined; now(): number }): PrivateMemorySampler | undefined {
  if (!sampler) return undefined;
  let last: { at: number; value: ProcessPrivateMemory } | null = null;
  return async required => {
    if (last && now() - last.at < privateMemoryMaxAgeMs) return last.value;
    const value = await sampler(required);
    last = { at: now(), value };
    return value;
  };
}

/** CPU is cumulative seconds; percent of one core needs two observations of the same pid. A hot streak needs two consecutive hot samples. */
function withCpu({ memory, seen, streak, at }: { memory: readonly MemoryUsage[]; seen: Map<number, Seen>; streak: Map<number, number>; at: number }): Reading[] {
  const live = new Set(memory.map(row => row.pid));
  for (const pid of [...seen.keys()]) if (!live.has(pid)) { seen.delete(pid); streak.delete(pid); }
  return memory.map(row => {
    const cpuPercent = cpuSince({ before: seen.get(row.pid), cpuSeconds: row.cpuSeconds, at });
    seen.set(row.pid, { cpuSeconds: row.cpuSeconds, at });
    const count = cpuPercent !== null && cpuPercent >= cpuWarnPercent ? (streak.get(row.pid) ?? 0) + 1 : 0;
    streak.set(row.pid, count);
    return { ...row, cpuPercent, hot: count >= 2 };
  });
}

function cpuSince({ before, cpuSeconds, at }: { before: Seen | undefined; cpuSeconds: number; at: number }): number | null {
  if (!before || at <= before.at) return null;
  return Math.max(0, Math.round(((cpuSeconds - before.cpuSeconds) / ((at - before.at) / 1000)) * 100));
}

/** Server tree minus the agent tree, app tree minus the server tree; the sampling probe is not OM's own load. */
function groupReadings({ readings, ports }: { readings: readonly Reading[]; ports: MemoryPorts }): MemoryGroup[] {
  const snapshots = readings.map(row => ({ pid: row.pid, ppid: row.ppid, command: row.name }));
  const tree = ({ root }: { root: number | null }) => root === null ? new Set<number>() : new Set(collectProcessTreePids({ processes: snapshots, rootPids: [root] }));
  const agentPid = ports.agentPid();
  const agent = tree({ root: agentPid });
  const server = tree({ root: ports.serverPid });
  const app = tree({ root: ports.appPid });
  const probes = new Set(readings.filter(row => probeNames.has(row.name.toLowerCase()) && server.has(row.ppid)).map(row => row.pid));
  const pick = ({ members, exclude }: { members: Set<number>; exclude: Set<number> }) => readings.filter(row => members.has(row.pid) && !exclude.has(row.pid) && !probes.has(row.pid));
  const groups: { id: GroupId; root: number | null; rows: Reading[] }[] = [
    { id: 'app', root: ports.appPid, rows: ports.appPid === null ? [] : pick({ members: app, exclude: server }) },
    { id: 'server', root: ports.serverPid, rows: pick({ members: server, exclude: agent }) },
    { id: 'agent', root: agentPid, rows: agentPid === null ? [] : pick({ members: agent, exclude: new Set() }) },
  ];
  return groups.filter(group => group.rows.length > 0).map(group => buildGroup({ id: group.id, root: group.root, rows: group.rows }));
}

function buildGroup({ id, root, rows }: { id: GroupId; root: number | null; rows: readonly Reading[] }): MemoryGroup {
  const processes: MemoryProcess[] = rows.map(row => ({ pid: row.pid, name: row.name, role: row.pid === root ? (id === 'app' ? 'app' : id) : 'process',
    rssBytes: row.rssBytes, memoryMetric: row.memoryMetric, cpuPercent: row.cpuPercent, cpuWarning: row.hot }));
  return { id, processes, ...subtotal({ rows }) };
}

function subtotal({ rows }: { rows: readonly Reading[] }): MemoryMetrics {
  const rssBytes = rows.reduce((sum, row) => sum + row.rssBytes, 0);
  const known = rows.filter(row => row.cpuPercent !== null);
  return { rssBytes, memoryMetric: metricOf({ rows }), cpuPercent: known.length === 0 ? null : known.reduce((sum, row) => sum + (row.cpuPercent ?? 0), 0),
    memoryWarning: rssBytes >= memoryWarnBytes, cpuWarning: rows.some(row => row.hot) };
}

function metricOf({ rows }: { rows: readonly Reading[] }): MemoryMetric {
  const processes: ResourceProcess[] = rows.map(row => ({ pid: row.pid, ppid: row.ppid, name: row.name, role: 'process', rssBytes: row.rssBytes,
    memoryMetric: row.memoryMetric, rawRssBytes: row.rawRssBytes, cpuPercent: row.cpuPercent, cpuWarning: row.hot }));
  return groupMemoryMetric({ processes });
}

function snapshot({ groups, sampledAt, pollIntervalMs }: { groups: MemoryGroup[]; sampledAt: number; pollIntervalMs: number }): MemorySnapshot {
  const total = {
    rssBytes: groups.reduce((sum, group) => sum + (group.rssBytes ?? 0), 0),
    memoryMetric: groups.length === 0 ? 'rss' as const : mixedMetric({ groups }),
    cpuPercent: groups.some(group => group.cpuPercent !== null) ? groups.reduce((sum, group) => sum + (group.cpuPercent ?? 0), 0) : null,
    memoryWarning: groups.some(group => group.memoryWarning), cpuWarning: groups.some(group => group.cpuWarning),
  };
  return { status: 'available', sampledAt, pollIntervalMs, total, groups };
}

function mixedMetric({ groups }: { groups: readonly MemoryGroup[] }): MemoryMetric {
  const metrics = new Set(groups.map(group => group.memoryMetric));
  return metrics.size === 1 ? [...metrics][0]! : 'mixed';
}

function unavailable({ sampledAt, pollIntervalMs }: { sampledAt: number; pollIntervalMs: number }): MemorySnapshot {
  return { status: 'unavailable', sampledAt, pollIntervalMs, groups: [],
    total: { rssBytes: null, memoryMetric: 'rss', cpuPercent: null, memoryWarning: false, cpuWarning: false } };
}
