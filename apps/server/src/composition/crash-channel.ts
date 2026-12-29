/** Window and helper process crashes seen by the desktop app, sent over the private IPC channel. */
import { recordFinishedOperation, type ObservabilityPort } from '@jini-ai/core/contracts/observability';
import { createNodeAtomicFilesystem, writeJsonFileAtomic } from '@jini-ai/platform/fs';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import type { ClockPort } from '@open-marketing/contracts';
import { z } from 'zod';
import { keepError } from '../observability/errors.js';
import type { DesktopChannel } from './desktop-bridge.js';

const crashSchema = z.strictObject({ om: z.literal('crash'), t: z.enum(['renderer', 'child']),
    reason: z.string().regex(/^[a-z-]{1,40}$/), exitCode: z.number().int(),
    process: z.string().regex(/^[A-Za-z ]{1,40}$/).optional() });

/** Returns the unsubscribe, which lets the process exit again.
 * @example const stop = keepDesktopCrashes({ channel, port: server.observability }); */
export function keepDesktopCrashes({ channel, port }: { channel: DesktopChannel; port: ObservabilityPort }): () => void {
    return channel.onMessage({ listener: ({ message }) => {
        const crash = crashSchema.safeParse(message);
        if (!crash.success) return;
        const { t, reason, exitCode, process: helper } = crash.data;
        const error = Object.assign(new Error('ProcessGoneError'), { name: 'ProcessGoneError', stack: undefined });
        keepError({ port, operation: 'desktop.crash', error }, { label: t,
            attributes: { 'om.code': reason, 'om.exit_code': exitCode, ...(helper ? { 'om.process': helper } : {}) } });
    } });
}

export type AgentCrash = { reason: 'unexpected-exit' | 'nonzero-exit' | 'spawn-error' | NodeJS.Signals; exitCode: number | null };

const agentCrashFile = 'agent-crash.json';
const serverCrashFile = 'server-crash.json';
/** The crash notes OM writes itself, so clearing recorded data can remove them. */
export function crashFilesIn({ stateRoot }: { stateRoot: string }): string[] {
    return [agentCrashFile, serverCrashFile].map(name => join(stateRoot, name));
}

function localCrashFile({ stateRoot, name }: { stateRoot: string; name: string }) {
    const fs = createNodeAtomicFilesystem({});
    const filePath = join(stateRoot, name);
    return ({ data }: { data: Record<string, unknown> }) => {
        try {
            mkdirSync(stateRoot, { recursive: true, mode: 0o700 });
            writeJsonFileAtomic({ fs, filePath, data }, { mode: 0o600, refuseSymlink: true });
        } catch { /* Diagnostics cannot delay or alter process supervision. */ }
    };
}

export function createAgentCrashRecorder({ stateRoot, clock, local }: {
    stateRoot: string; clock: ClockPort; local?: ObservabilityPort;
}) {
    const write = localCrashFile({ stateRoot, name: agentCrashFile });
    return ({ reason, exitCode }: AgentCrash) => {
        write({ data: { at: clock.now({}), reason, exitCode } });
        if (!local) return;
        const error = Object.assign(new Error('ProcessGoneError'), { name: 'ProcessGoneError', stack: undefined });
        keepError({ port: local, operation: 'agent.crash', error }, { label: 'child',
            attributes: { 'om.code': reason, ...(exitCode === null ? {} : { 'om.exit_code': exitCode }) } });
    };
}

type CrashOrigin = NodeJS.UncaughtExceptionOrigin | 'startup_exception';
type MonitorCrashes = (input: { listener(input: { origin: NodeJS.UncaughtExceptionOrigin }): void }) => () => void;

/** Node's monitor ABI observes a fatal exit without installing an exception recovery handler. */
export function nodeCrashMonitor({ process }: { process: NodeJS.Process }): MonitorCrashes {
    return ({ listener }) => {
        const crashed: NodeJS.UncaughtExceptionListener = (_error, origin) => listener({ origin });
        process.on('uncaughtExceptionMonitor', crashed);
        return () => { process.off('uncaughtExceptionMonitor', crashed); };
    };
}

/** The fatal path can only count on synchronous I/O. Retain one small record of the latest crash.
 * The exception itself is ignored because even its name and stack can carry private input. */
export function installServerCrashRecorder({ monitor, stateRoot, clock, uptimeMs }: {
    monitor: MonitorCrashes; stateRoot: string; clock: ClockPort; uptimeMs(): number;
}) {
    const write = localCrashFile({ stateRoot, name: serverCrashFile });
    function record({ origin }: { origin: CrashOrigin }): void {
        write({ data: { at: clock.now({}), uptimeMs: uptimeMs(), origin } });
    }
    const dispose = monitor({ listener: record });
    return { record, dispose };
}

/** The desktop app forces a server that is still stopping after 5 s. Closing the trace records the clean
 * stop, so it happens before that: a slow but normal quit is then not listed as a crash. */
export async function recordStopBy<T>(required: { trace?: { dispose(): Promise<void> }; work(): Promise<T> }, { afterMs = 4000 } = {}): Promise<T> {
    const deadline = setTimeout(() => { void required.trace?.dispose().catch(() => { /* The normal shutdown path reports the failure. */ }); }, afterMs);
    deadline.unref();
    try { return await required.work(); }
    finally { clearTimeout(deadline); }
}

const startupWindowMs = 40_000;

/** Retain one launch window with the process's own start time even when the sink opened later. */
export function recordStartupWindow({ clock, port, startedAt, schedule }: {
    clock: ClockPort; port: ObservabilityPort; startedAt: number;
    schedule(input: { afterMs: number; run(): void }): () => void;
}) {
    let recorded = false;
    function finish(): void {
        if (recorded) return;
        recorded = true;
        const durationMs = Math.min(startupWindowMs, Math.max(0, clock.now({}) - startedAt));
        try {
            recordFinishedOperation({ port, operation: { kind: 'operation', name: 'server.startup',
                startedAt, durationMs, outcome: durationMs === startupWindowMs ? 'complete' : 'stopped', failed: false } });
        } catch { /* Startup timing is best effort. */ }
    }
    const afterMs = Math.max(0, startedAt + startupWindowMs - clock.now({}));
    const cancel = schedule({ afterMs, run: finish });
    return () => { cancel(); finish(); };
}
