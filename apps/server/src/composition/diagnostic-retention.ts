import * as fs from 'node:fs/promises';
import { join } from 'node:path';
import { createRetentionRunner, type RetentionPolicy } from '@jini-ai/platform/retention';
import { defaultRecordTableLimitMb, defaultRecordTotalLimitMb, diagnosticRetentionSettingsSchema, type DiagnosticRetentionSettings, type DiagnosticRetentionView, type Outcome } from '@open-marketing/contracts';
import { recordLimits } from '../storage/record-storage-size.js';
import { localFailure } from './local-auth.js';
import { pruneCaches, pruneDumps, pruneLogs, pruneScratch, type DesktopDiagnosticPaths } from './diagnostic-files.js';
import { bindRecordRetention, sweepRecordBatches, type RecordRetentionInput } from './record-retention.js';
import { intervalScheduler, storagePreference, type Schedule } from './storage-preference.js';

const dayMs = 24 * 60 * 60 * 1000;
const defaults = { enabled: true, days: 60, recordsEnabled: true, recordsDays: 60,
    recordTableLimitMb: defaultRecordTableLimitMb, recordTotalLimitMb: defaultRecordTotalLimitMb, failureNotices: true };

type Input = { stateRoot: string; now(): number; desktop?: DesktopDiagnosticPaths; schedule: Schedule; records?: RecordRetentionInput;
    reportError?(input: { policyId?: string }): void };

export async function createDiagnosticRetention(required: Input) {
    const { stateRoot, desktop, now } = required;
    const preference = storagePreference<DiagnosticRetentionSettings>({ fs, filePath: join(stateRoot, 'diagnostic-retention.json'),
        schema: diagnosticRetentionSettingsSchema, defaults });
    // Invalid or unreadable preferences pause deletion rather than resetting an owner's policy.
    const applied = await preference.read().catch(() => ({ ...defaults, enabled: false }));
    const maxAge = applied.enabled ? applied.days * dayMs : null;

    function policy({ id, sweep }: { id: string; sweep(input: { before: number; now: number }): Promise<number> }): RetentionPolicy {
        return { id, kind: 'cache', measure: async () => ({ bytes: null }), sweep: ({ now: time }) =>
            preference.exclusive({ run: async () => {
                const { enabled, days } = await preference.read();
                const removed = enabled ? await sweep({ before: time - days * dayMs, now: time }) : 0;
                return { removed, freedBytes: null };
            } }) };
    }

    const records = required.records && bindRecordRetention(required.records);
    let stopped = false;
    function recordPolicy(): RetentionPolicy[] {
        if (!records) return [];
        return [{
            id: 'internal-records', kind: 'derived', measure: records.measure,
            async sweep({ now: time }) {
                const started = await preference.exclusive({ run: async () => {
                    const settings = await preference.read();
                    return settings.recordsEnabled !== false && records.begin({ now: time, days: settings.recordsDays ?? 60, limits: recordLimits({ settings }) });
                } });
                if (!started) return { removed: 0, freedBytes: null };
                return sweepRecordBatches({ stopped: () => stopped, runBatch: () => preference.exclusive({ run: async () => {
                    const settings = await preference.read();
                    return settings.recordsEnabled === false ? 0 : records.batch({ now: time, days: settings.recordsDays ?? 60, limits: recordLimits({ settings }) });
                } }) });
            },
        }];
    }

    const files = createRetentionRunner({ clock: { now }, scheduler: intervalScheduler(required),
        reportError: (_error, context) => required.reportError?.(context),
        policies: [
            policy({ id: 'logs', sweep: input => pruneLogs({ ...input, logs: desktop?.logs }) }),
            policy({ id: 'crash-dumps', sweep: input => pruneDumps({ ...input, stateRoot, crashDumps: desktop?.crashDumps }) }),
            policy({ id: 'scratch', sweep: input => pruneScratch({ ...input, stateRoot }) }),
            ...recordPolicy(),
        ],
    }, { scheduledDryRun: false });
    const cache = policy({ id: 'browser-cache', sweep: input => pruneCaches({ ...input, cacheRoots: desktop?.cacheRoots ?? [] }) });

    async function read(): Promise<Outcome<DiagnosticRetentionView>> {
        try {
            const settings = await preference.read();
            const traceRestartRequired = (settings.enabled ? settings.days * dayMs : null) !== maxAge;
            const recordsApproval = await records?.approvalStatus({ now: now() });
            const recordStorage = await records?.storage({ now: now(), limits: recordLimits({ settings }) });
            return { ok: true as const, value: { ...defaults, ...settings, traceRestartRequired, recordsApproval, recordStorage } };
        } catch { return localFailure<never>({ message: 'Cleanup settings could not be read' }); }
    }

    async function set({ settings: value, preserveRetention }: { settings: DiagnosticRetentionSettings; preserveRetention?: true }): Promise<Outcome<DiagnosticRetentionView>> {
        const saved = await preference.write({ value }, {
            ...(preserveRetention && { permits: ({ previous, next }) => !diagnosticRetentionDrops({ previous, next }) }),
            async merge({ previous }) {
            if (!preserveRetention && previous?.recordsEnabled === false && value.recordsEnabled === true) await records?.resetDeclined();
            return { ...priorSettings({ previous }), ...value };
        } });
        return saved.ok ? read() : saved;
    }

    async function failureNoticesEnabled() {
        return (await preference.read().catch(() => /* Unreadable preferences do not authorize failure notices. */ ({ failureNotices: false }))).failureNotices !== false;
    }
    return { read, set, failureNoticesEnabled, traceMaxAgeMs: maxAge,
        start: files.start, stop: () => { stopped = true; return files.stop(); }, runOnce: () => files.runOnce({ dryRun: false }),
        // Chromium owns its live caches. Apply the age policy before the paired desktop opens its sessions.
        prepareCache: () => cache.sweep({ now: now() }).catch(() => required.reportError?.({ policyId: cache.id })),
    };
}

function priorSettings({ previous }: { previous?: DiagnosticRetentionSettings }) {
    if (!previous) return {};
    const { failureNotices, recordsEnabled, recordsDays, recordTableLimitMb, recordTotalLimitMb } = previous;
    return { failureNotices, recordsEnabled, recordsDays, recordTableLimitMb, recordTotalLimitMb };
}

function recordRetentionDrops({ previous, next }: { previous: DiagnosticRetentionSettings; next: DiagnosticRetentionSettings }) {
    if (next.recordsEnabled === false) return false;
    const before = recordLimits({ settings: previous });
    const after = recordLimits({ settings: next });
    return previous.recordsEnabled === false || (next.recordsDays ?? 60) < (previous.recordsDays ?? 60)
        || after.tableBytes < before.tableBytes || after.totalBytes < before.totalBytes;
}

export function diagnosticRetentionDrops({ previous, next }: { previous: DiagnosticRetentionSettings; next: DiagnosticRetentionSettings }) {
    const merged = { ...previous, ...next };
    return (merged.enabled && (!previous.enabled || merged.days < previous.days)) || recordRetentionDrops({ previous, next: merged });
}

export type DiagnosticRetention = Pick<Awaited<ReturnType<typeof createDiagnosticRetention>>, 'read' | 'set'>;
