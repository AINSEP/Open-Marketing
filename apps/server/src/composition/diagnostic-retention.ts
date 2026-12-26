import * as fs from 'node:fs/promises';
import { join } from 'node:path';
import { createRetentionRunner, type RetentionPolicy } from '@jini-ai/platform/retention';
import { diagnosticRetentionSettingsSchema, type DiagnosticRetentionSettings } from '@open-marketing/contracts';
import { localFailure } from './local-auth.js';
import { pruneCaches, pruneDumps, pruneLogs, pruneScratch, type DesktopDiagnosticPaths } from './diagnostic-files.js';
import { intervalScheduler, storagePreference, type Schedule } from './storage-preference.js';

const dayMs = 24 * 60 * 60 * 1000;
const defaults = { enabled: true, days: 60 };

type Input = { stateRoot: string; now(): number; desktop?: DesktopDiagnosticPaths; schedule: Schedule;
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

    const files = createRetentionRunner({ clock: { now }, scheduler: intervalScheduler(required),
        reportError: (_error, context) => required.reportError?.(context),
        policies: [
            policy({ id: 'logs', sweep: input => pruneLogs({ ...input, logs: desktop?.logs }) }),
            policy({ id: 'crash-dumps', sweep: input => pruneDumps({ ...input, stateRoot, crashDumps: desktop?.crashDumps }) }),
            policy({ id: 'scratch', sweep: input => pruneScratch({ ...input, stateRoot }) }),
        ],
    }, { scheduledDryRun: false });
    const cache = policy({ id: 'browser-cache', sweep: input => pruneCaches({ ...input, cacheRoots: desktop?.cacheRoots ?? [] }) });

    async function read() {
        try {
            const settings = await preference.read();
            const traceRestartRequired = (settings.enabled ? settings.days * dayMs : null) !== maxAge;
            return { ok: true as const, value: { ...settings, traceRestartRequired } };
        } catch { return localFailure<never>({ message: 'Cleanup settings could not be read' }); }
    }

    async function set({ settings: value }: { settings: DiagnosticRetentionSettings }) {
        const previous = await read();
        const failureNotices = value.failureNotices ?? (previous.ok ? previous.value.failureNotices : undefined);
        const saved = await preference.write({ value: { ...value, failureNotices } });
        return saved.ok ? read() : saved;
    }

    return { read, set, traceMaxAgeMs: maxAge,
        start: files.start, stop: files.stop, runOnce: () => files.runOnce({ dryRun: false }),
        // Chromium owns its live caches. Apply the age policy before the paired desktop opens its sessions.
        prepareCache: () => cache.sweep({ now: now() }).catch(() => required.reportError?.({ policyId: cache.id })),
    };
}

export type DiagnosticRetention = Pick<Awaited<ReturnType<typeof createDiagnosticRetention>>, 'read' | 'set'>;
