/** What the owner API and the assistant tool read, and where the browser's spans are recorded. */
import type { BrowserSpanBatch, BrowserSpanReceipt, ObservabilitySummary, ObservabilitySummaryQuery, TraceDetail } from '@open-marketing/contracts';
import type { TraceReader } from './reader.js';
import type { bindDiagnosticReads } from './read-routes.js';
import type { TraceClearRequest, TraceClearResult } from '@jini-ai/core/contracts/observability';
import type { DiagnosticExport } from './export-settings.js';
import type { Timing } from './timing.js';

type ClearTrace = (request: TraceClearRequest) => Promise<TraceClearResult>;

export type DiagnosticExportPreferences = Pick<DiagnosticExport, 'get' | 'set' | 'validate' | 'storeCredential'>;

export interface ObservabilityService {
    readonly exportSettings?: DiagnosticExportPreferences;
    readonly readDiagnostics?: ReturnType<typeof bindDiagnosticReads>;
    /** Deletes recorded data. Absent without a local store. */
    readonly clear?: ClearTrace;
    summary(required: ObservabilitySummaryQuery): Promise<ObservabilitySummary>;
    trace(required: { traceId: string }): TraceDetail;
    record(required: BrowserSpanBatch): BrowserSpanReceipt;
}

/** With no local store the answers say `recording: false` and carry nothing. */
export function createObservabilityService(required: { timing: Timing; now: () => number }, optional: { reader?: TraceReader; exporting?: () => boolean; exportSettings?: DiagnosticExportPreferences; readDiagnostics?: ReturnType<typeof bindDiagnosticReads>; clear?: ClearTrace } = {}): ObservabilityService {
    const { reader, exporting = () => false } = optional;
    return {
        exportSettings: optional.exportSettings,
        readDiagnostics: optional.readDiagnostics,
        clear: optional.clear,
        summary: async query => reader ? reader.summary(query)
            : { window: query.window, from: required.now(), to: required.now(), recording: false, truncated: false, groups: [],
                status: { lastRecordAt: null, records: 0, fileBytes: null, saveFailed: false, exporting: exporting() } },
        trace: ({ traceId }) => reader ? reader.trace({ traceId }) : { traceId, truncated: false, spans: [] },
        record: ({ spans }) => ({ accepted: required.timing.browser({ spans }) }),
    };
}
