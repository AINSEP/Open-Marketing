import { evidence } from '../observability/evidence.js';
/** One assembly of where timing goes: the local store (on by default), an optional export, or neither. */
import { randomUUID } from 'node:crypto';
import { createNoopObservabilityPort, type ObservabilityPort } from '@jini-ai/core/contracts/observability';
import { createConsoleLogger } from '@jini-ai/core/primitives';
import type { Tracker } from '@jini-ai/core/contracts/site/diagnostics-observability';
import { createTraceObservabilityReader, type OpenTraceReadConnection } from '@jini-ai/provider-plugins/observability-sqlite-trace/reader';
import Database from 'better-sqlite3';
import { bindDiagnosticReads } from '../observability/read-routes.js';
import { createTracker } from '@jini-ai/observability/node';
import type { ObservabilityReader } from '@jini-ai/core/contracts/observability-module';
import type { OutboundTiming } from '../observability/outbound.js';
import { createTraceReader, storeBytes, type TraceReader } from '../observability/reader.js';
import { createTiming } from '../observability/timing.js';
import { createObservabilityService } from '../observability/service.js';
import { bindDiagnosticExport } from '../observability/export-settings.js';
import { serverFailureSecrets } from '../failure-detail.js';
import type { DiagnosticServices } from './diagnostic-services.js';
import { bindOtelTrace } from './otel-trace.js';
import { bindSqliteTrace, fanOut } from './sqlite-trace.js';
import { bindRecordClear, type ClearTrace } from './trace-clear.js';
import { appVersionFrom } from './app-version.js';
import { bindProcessCrashes } from './crash-channel.js';
import { desktopStartup } from '../observability/signals.js';
import { namedSteps } from '../observability/named-reads.js';
import { startProcessSamples, type AgentUsage } from '../observability/process-samples.js';

type ExportInput = Omit<Parameters<typeof bindDiagnosticExport>[0], 'exactSecrets' | 'environmentConfigured' | 'stopEnvironmentExport'>;
type Input = Omit<Parameters<typeof bindSqliteTrace>[0], 'fanOut' | 'aiSink'> & { outbound?: OutboundTiming; exportSettings?: ExportInput;
    /** Saved usage events, read from their own store. */
    readProductUsage?: ObservabilityReader['readProductUsage'];
    /** The agent's memory and processor use while it runs. */
    agentUsage?: AgentUsage;
    /** Clears saved usage events, and the crash notes a full clear removes with them. */
    clearProductUsage?: ClearTrace; crashFiles?: readonly string[];
    /** Services the owner connects while the app runs. */
    connected?: Pick<DiagnosticServices, 'port' | 'aiSink' | 'exporting'> };

const openDiagnosticFile: OpenTraceReadConnection = ({ path }) => {
    const native = new Database(path, { readonly: true, fileMustExist: true });
    return {
        exec: sql => native.exec(sql),
        prepare: sql => native.prepare<unknown[], unknown>(sql),
        close: () => native.close(),
    };
};

function localReads({ stored, reader, clear, readProductUsage }: {
    stored: ObservabilityReader; reader: TraceReader; clear?: ClearTrace; readProductUsage?: Input['readProductUsage'];
}) {
    return bindDiagnosticReads({ reader: { ...stored, readPagePaintTotals: reader.pageTotals,
        ...(stored.readAiRuns && { readAiRuns: reader.aiRuns({ read: stored.readAiRuns }) }),
        ...(stored.readStartupSteps && { readStartupSteps: reader.startup({ read: stored.readStartupSteps }) }),
        ...(stored.readTraceSpans && { readTraceSpans: namedSteps({ read: stored.readTraceSpans, trace: reader.trace }) }),
        ...(readProductUsage && { readProductUsage: readProductUsage }) } }, { clear, commits: reader.commits });
}

/** `tracker` is the caller's own when given (tests); request and job spans then go only there.
 * @example const observability = await bindObservability({ config, ...io }); */
export async function bindObservability(required: Input, optional: { tracker?: Tracker } = {}) {
    const { managed, stopEnvironmentExport, others, exporting } = await bindExportPorts(required);
    const trace = await bindSqliteTrace({ ...required, fanOut: others, aiSink: required.connected?.aiSink });
    const port: ObservabilityPort = trace ? fanOut({ local: trace.local.port, others })
        : fanOut({ local: createNoopObservabilityPort({}), others });
    const pagePort = trace && others.length ? fanOut({ local: createNoopObservabilityPort({}), others }) : port;
    const tracker = optional.tracker ?? trace?.tracker ?? createTracker({ observability: port });
    const timing = createTiming({ tracker, port, local: trace?.local });
    required.outbound?.bind({ port });
    const reader = trace ? createTraceReader({ now: () => required.clock.now({}),
        open: () => required.openSqlite({ path: trace.local.path }) }, {
        warn: ({ error }) => createConsoleLogger({ prefix: '[sqlite trace]' }).warn({ message: 'The local trace log could not be read' }, { error }),
        fileBytes: () => storeBytes({ path: trace.local.path }),
        failedAt: trace.local.failedAt,
        exporting,
    }) : undefined;
    const clear = trace && bindRecordClear({ stores: [trace.local.clear, required.clearProductUsage], crashFiles: required.crashFiles ?? [] });
    const stored = trace && createTraceObservabilityReader({ path: trace.local.path, now: () => required.clock.now({}), open: openDiagnosticFile });
    const readDiagnostics = stored && reader && localReads({ stored, reader, clear, readProductUsage: required.readProductUsage });
    const signals = trace?.local.signals;
    if (signals) desktopStartup({ sink: signals, timing: required.env.OM_DESKTOP_STARTUP, now: required.clock.now({}) });
    const crashes = signals && bindProcessCrashes({ sink: signals, appVersion: appVersionFrom(required), now: () => required.clock.now({}), id: randomUUID });
    const stopSamples = signals && startProcessSamples({ sink: signals, agentUsage: required.agentUsage });
    const service = createObservabilityService({ timing, now: () => required.clock.now({}) }, { reader, exporting, readDiagnostics, exportSettings: managed, clear });
    let closed: Promise<void> | undefined;
    async function close(): Promise<void> {
        stopSamples?.();
        reader?.close();
        await trace?.dispose();
        await managed?.close();
        await stopEnvironmentExport();
    }
    return { reporter: evidence({ port }), pagePort, tracker, timing, service, failureCounts: reader?.failureCounts, assistant: trace?.assistant, port, localPort: trace?.local.port, crashes,
        dispose: (): Promise<void> => closed ??= close() };
}
/** A saved choice supersedes the launch environment, keeping one active exporter. */
async function bindExportPorts(required: Input) {
    let legacy: Awaited<ReturnType<typeof bindOtelTrace>>;
    async function stopEnvironmentExport() {
        const closing = legacy;
        legacy = undefined;
        await closing?.dispose();
    }
    const managed = required.exportSettings && await bindDiagnosticExport({ ...required.exportSettings,
        exactSecrets: serverFailureSecrets(required), stopEnvironmentExport, environmentConfigured: () => legacy !== undefined });
    if (!managed?.hasSettings()) legacy = await bindOtelTrace(required);
    const others = [managed?.port, legacy?.port, required.connected?.port].filter(port => port !== undefined);
    return { managed, stopEnvironmentExport, others,
        exporting: () => (managed?.exporting() ?? legacy !== undefined) || (required.connected?.exporting() ?? false) };
}
export type Observability = Awaited<ReturnType<typeof bindObservability>>;
