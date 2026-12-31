import type { RetentionScheduler } from '@jini-ai/platform/retention';
import { withFileLock, writeJsonFileAtomicAsync } from '@jini-ai/platform/fs';
import type { z } from 'zod';
import { localFailure, readLocalFile, type LocalFilesystem } from './local-auth.js';

export function storagePreference<T>(required: {
    fs: LocalFilesystem; filePath: string; schema: z.ZodType<T>; defaults: T;
}) {
    const { fs, filePath, schema, defaults } = required;
    async function read(): Promise<T> {
        try {
            const bytes = await readLocalFile({ fs, path: filePath, maxBytes: 512, private: true });
            return schema.parse(JSON.parse(bytes.toString('utf8')));
        } catch (error) {
            if ((error as NodeJS.ErrnoException).code === 'ENOENT') return defaults;
            throw error;
        }
    }
    return {
        read,
        async write({ value }: { value: T }, optional?: { merge?(input: { previous?: T }): Promise<T>; permits?(input: { previous: T; next: T }): boolean }) {
            try {
                const saved = await withFileLock({ lockPath: filePath + '.lock', run: async () => {
                    const previous = await readForWrite({ read, required: Boolean(optional?.permits), merge: Boolean(optional?.merge) });
                    const next = optional?.merge ? await optional.merge({ previous }) : value;
                    const data = schema.parse(next);
                    if (optional?.permits && !optional.permits({ previous: previous!, next: data })) return retentionChanged;
                    await writeJsonFileAtomicAsync({ filePath, data }, {
                        mode: 0o600, refuseSymlink: true, verifyOwnerOnly: true,
                    });
                    return data;
                } });
                return saved === retentionChanged ? localFailure<never>({ code: 'conflict', message: 'Retention changed. Read it again before saving.' })
                    : { ok: true as const, value: saved };
            } catch { return localFailure<never>({ message: 'Local storage setting could not be saved' }); }
        },
        exclusive<T>({ run }: { run: () => Promise<T> }) {
            return withFileLock({ lockPath: filePath + '.lock', run });
        },
    };
}

const retentionChanged = Symbol('retention changed');

function readForWrite<T>({ read, required, merge }: { read(): Promise<T>; required: boolean; merge: boolean }) {
    if (required) return read();
    return merge ? read().catch(() => /* Only optional merges may proceed without previous settings. */ undefined) : undefined;
}

export type Schedule = (input: { delayMs: number; callback(): void }) => () => void;

// The retention runner owns the interval lifecycle; the injected host timer owns native timer behavior.
function scheduleInterval({ schedule, callback, delayMs }: { schedule: Schedule; callback(): void; delayMs: number }) {
    let cancel = schedule({ delayMs, callback: tick });
    function tick() {
        cancel = schedule({ delayMs, callback: tick });
        callback();
    }
    return () => cancel();
}

function stopInterval({ handle }: { handle: unknown }) {
    if (typeof handle === 'function') handle();
}

export function intervalScheduler({ schedule }: { schedule: Schedule }): RetentionScheduler {
    return {
        setInterval: (callback, delayMs) => scheduleInterval({ schedule, callback, delayMs }),
        clearInterval: handle => stopInterval({ handle }),
    };
}
