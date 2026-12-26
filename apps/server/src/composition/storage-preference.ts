import { createTimeoutScheduler } from '@jini-ai/daemon/scheduler';
import type { RetentionScheduler } from '@jini-ai/platform/retention';
import { withFileLock, writeJsonFileAtomicAsync } from '@jini-ai/platform/fs';
import type { z } from 'zod';
import { localFailure, readLocalFile, type LocalFilesystem } from './local-auth.js';

export function storagePreference<T>(required: {
    fs: LocalFilesystem; filePath: string; schema: z.ZodType<T>; defaults: T;
}) {
    const { fs, filePath, schema, defaults } = required;
    return {
        async read(): Promise<T> {
            try {
                const bytes = await readLocalFile({ fs, path: filePath, maxBytes: 512, private: true });
                return schema.parse(JSON.parse(bytes.toString('utf8')));
            } catch (error) {
                if ((error as NodeJS.ErrnoException).code === 'ENOENT') return defaults;
                throw error;
            }
        },
        async write({ value }: { value: T }) {
            try {
                await withFileLock({ lockPath: filePath + '.lock', run: () =>
                    writeJsonFileAtomicAsync({ filePath, data: schema.parse(value) }, {
                        mode: 0o600, refuseSymlink: true, verifyOwnerOnly: true,
                    }) });
                return { ok: true as const, value };
            } catch { return localFailure<never>({ message: 'Local storage setting could not be saved' }); }
        },
        exclusive<T>({ run }: { run: () => Promise<T> }) {
            return withFileLock({ lockPath: filePath + '.lock', run });
        },
    };
}

// The retention runner owns the interval lifecycle; the daemon owns native timer behavior.
function scheduleInterval({ callback, delayMs }: { callback(): void; delayMs: number }) {
    const { schedule } = createTimeoutScheduler({});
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

export const storageScheduler: RetentionScheduler = {
    setInterval: (callback, delayMs) => scheduleInterval({ callback, delayMs }),
    clearInterval: handle => stopInterval({ handle }),
};
