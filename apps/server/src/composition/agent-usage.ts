/** The agent's part of the memory view, for the half-minute process samples. The OS is asked only while it runs. */
import { listProcessUsage, sampleProcessPrivateMemory } from '@jini-ai/platform/process';
import { createMemoryMonitor } from '../diagnostics-memory.js';
import type { AgentUsage } from '../observability/process-samples.js';

export function bindAgentUsage({ agentPid, appPid }: { agentPid(): number | null; appPid: number | null }): AgentUsage {
    const monitor = createMemoryMonitor({ ports: { appPid, serverPid: process.pid, agentPid, platform: process.platform, now: () => Date.now(),
        listUsage: () => listProcessUsage({}), samplePrivateMemory: input => sampleProcessPrivateMemory({ pids: input.pids, platform: process.platform }) } });
    return async () => {
        const pid = agentPid();
        if (pid === null) return undefined;
        const group = (await monitor.get({ panelOpen: false })).groups.find(item => item.id === 'agent');
        return group && group.rssBytes !== null ? { pid, rssBytes: group.rssBytes, cpuPercent: group.cpuPercent } : undefined;
    };
}
