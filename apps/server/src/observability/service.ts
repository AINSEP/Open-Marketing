/** What the owner API and the assistant tool read, and where the browser's spans are recorded. */
import type { BrowserSpanBatch, BrowserSpanReceipt, ObservabilitySummary, ObservabilityWindow, TraceDetail } from '@open-marketing/contracts';
import type { TraceReader } from './reader.js';
import type { bindDiagnosticReads } from './read-routes.js';
import type { DiagnosticExport } from './export-settings.js';
import type { Timing } from './timing.js';

export type DiagnosticExportPreferences = Pick<DiagnosticExport, 'get' | 'set' | 'validate' | 'storeCredential'>;

export interface ObservabilityService {
    readonly exportSettings?: DiagnosticExportPreferences;
    readonly readDiagnostics?: ReturnType<typeof bindDiagnosticReads>;
    summary(required: { window: ObservabilityWindow }): Promise<ObservabilitySummary>;
    trace(required: { traceId: string }): TraceDetail;
    record(required: BrowserSpanBatch): BrowserSpanReceipt;
}

/** With no local store the answers say `recording: false` and carry nothing. */
export function createObservabilityService(required: { timing: Timing; now: () => number }, optional: { reader?: TraceReader; exporting?: () => boolean; exportSettings?: DiagnosticExportPreferences; readDiagnostics?: ReturnType<typeof bindDiagnosticReads> } = {}): ObservabilityService {
    const { reader, exporting = () => false } = optional;
    return {
        exportSettings: optional.exportSettings,
        readDiagnostics: optional.readDiagnostics,
        summary: async ({ window }) => reader ? reader.summary({ window })
            : { window, from: required.now(), to: required.now(), recording: false, truncated: false, groups: [],
                status: { lastRecordAt: null, records: 0, fileBytes: null, saveFailed: false, exporting: exporting() } },
        trace: ({ traceId }) => reader ? reader.trace({ traceId }) : { traceId, truncated: false, spans: [] },
        record: ({ spans }) => ({ accepted: required.timing.browser({ spans }) }),
    };
}
