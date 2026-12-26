/** One assembly of where timing goes: the local store (on by default), an optional export, or neither. */
import { createNoopObservabilityPort, type ObservabilityPort } from '@jini-ai/core/contracts/observability';
import { createConsoleLogger } from '@jini-ai/core/primitives';
import type { Tracker } from '@jini-ai/core/contracts/site/diagnostics-observability';
import { createTraceObservabilityReader, type OpenTraceReadConnection } from '@jini-ai/provider-plugins/observability-sqlite-trace/reader';
import Database from 'better-sqlite3';
import { bindDiagnosticReads } from '../observability/read-routes.js';
import { createTracker } from '@jini-ai/observability/node';
import { createOutboundTiming, type OutboundTiming } from '../observability/outbound.js';
import { createTraceReader, storeBytes } from '../observability/reader.js';
import { createTiming } from '../observability/timing.js';
import { createObservabilityService } from '../observability/service.js';
import { bindOtelTrace } from './otel-trace.js';
import { bindSqliteTrace, fanOut } from './sqlite-trace.js';

type Input = Omit<Parameters<typeof bindSqliteTrace>[0], 'fanOut'> & { outbound?: OutboundTiming };

const openDiagnosticFile: OpenTraceReadConnection = ({ path }) => {
    const native = new Database(path, { readonly: true, fileMustExist: true });
    return {
        exec: sql => native.exec(sql),
        prepare: sql => native.prepare<unknown[], unknown>(sql),
        close: () => native.close(),
    };
};

/** `tracker` is the caller's own when given (tests); request and job spans then go only there.
 * @example const observability = await bindObservability({ config, ...io }); */
export async function bindObservability(required: Input, optional: { tracker?: Tracker } = {}) {
    const exporter = await bindOtelTrace(required);
    const others = exporter ? [exporter.port] : [];
    const trace = await bindSqliteTrace({ ...required, fanOut: others });
    const port: ObservabilityPort = trace ? fanOut({ local: trace.local.port, others })
        : others[0] ?? createNoopObservabilityPort({});
    const tracker = optional.tracker ?? trace?.tracker ?? createTracker({ observability: port });
    const timing = createTiming({ tracker, port, local: trace?.local });
    required.outbound?.bind({ port });
    const reader = trace ? createTraceReader({ now: () => required.clock.now({}),
        open: () => required.openSqlite({ path: trace.local.path }) }, {
        warn: ({ error }) => createConsoleLogger({ prefix: '[sqlite trace]' }).warn({ message: 'The local trace log could not be read' }, { error }),
        fileBytes: () => storeBytes({ path: trace.local.path }),
        failedAt: trace.local.failedAt,
        exporting: exporter !== undefined,
    }) : undefined;
    const readDiagnostics = trace && bindDiagnosticReads({ reader: createTraceObservabilityReader({
        path: trace.local.path, now: () => required.clock.now({}), open: openDiagnosticFile,
    }) });
    const service = createObservabilityService({ timing, now: () => required.clock.now({}) }, { reader, exporting: exporter !== undefined, readDiagnostics });
    return { tracker, timing, service, failureCounts: reader?.failureCounts, assistant: trace?.assistant, port, localPort: trace?.local.port,
        async dispose(): Promise<void> {
            reader?.close();
            await trace?.dispose();
            await exporter?.dispose();
        } };
}
export type Observability = Awaited<ReturnType<typeof bindObservability>>;
