/** Processor share and machine load for this server and the agent. The trace provider's own sampler records
 * memory of its own process only; replace this once it, or an exported Jini process watch, records both. */
import { loadavg } from 'node:os';
import type { ObservabilitySignalSink } from '@jini-ai/core/contracts/observability-module';

export type AgentUsage = () => Promise<{ pid: number; rssBytes: number; cpuPercent: number | null } | undefined>;
const intervalMs = 30_000;

/** Windows has no load average. */
export function machineLoad1(): number | undefined {
    return process.platform === 'win32' ? undefined : loadavg()[0];
}

/** Returns the stop function. One reading each half minute; each processor share is of one core since the last. */
export function startProcessSamples({ sink, agentUsage }: { sink: ObservabilitySignalSink; agentUsage?: AgentUsage | undefined }): () => void {
    let stopped = false;
    let timer: ReturnType<typeof setTimeout>;
    let cpu = process.cpuUsage();
    let readAt = process.hrtime.bigint();
    function record(reading: { role: string; pid: number; rss: number; heapUsed: number | null; external: number | null; arrayBuffers: number | null; cpuCores: number | null }) {
        const load = machineLoad1();
        sink.record({ kind: 'resource_sample', at: Date.now(), ...reading, ...(load === undefined ? {} : { machineLoad1: load }) });
    }
    async function sample(): Promise<void> {
        const spent = process.cpuUsage(cpu);
        const elapsedMicros = Number(process.hrtime.bigint() - readAt) / 1000;
        cpu = process.cpuUsage();
        readAt = process.hrtime.bigint();
        const memory = process.memoryUsage();
        record({ role: 'daemon', pid: process.pid, rss: memory.rss, heapUsed: memory.heapUsed, external: memory.external,
            arrayBuffers: memory.arrayBuffers, cpuCores: elapsedMicros > 0 ? (spent.user + spent.system) / elapsedMicros : null });
        const agent = await agentUsage?.();
        if (agent && !stopped) record({ role: 'agent', pid: agent.pid, rss: agent.rssBytes, heapUsed: null, external: null, arrayBuffers: null,
            cpuCores: agent.cpuPercent === null ? null : agent.cpuPercent / 100 });
    }
    function next(): void {
        timer = setTimeout(() => {
            void sample().catch(() => { /* A failed reading is skipped; the next one still runs. */ })
                .finally(() => { if (!stopped) next(); });
        }, intervalMs);
        timer.unref?.();
    }
    next();
    return () => { stopped = true; clearTimeout(timer); };
}
