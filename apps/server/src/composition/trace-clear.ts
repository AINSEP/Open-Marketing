/** Clearing recorded diagnostics. The deletion itself is Jini's: the provider port OM records through has no
 * `clear`, so the same file is opened with Jini's local store for the length of one clear. */
import { rm } from 'node:fs/promises';
import { dirname } from 'node:path';
import type { TraceClearRequest, TraceClearResult } from '@jini-ai/core/contracts/observability';
import { openDefaultLocalTrace } from '@jini-ai/provider-plugins/observability-sqlite-trace/default';
import type { OpenTraceReadConnection } from '@jini-ai/provider-plugins/observability-sqlite-trace/reader';
import Database from 'better-sqlite3';
import type { traceOpener } from '../storage/trace-database.js';

export type ClearTrace = (request: TraceClearRequest) => Promise<TraceClearResult>;

type Input = { path: string; scenario: string; commit: string; open: ReturnType<typeof traceOpener>;
    /** Writes what the recording provider still holds, so it is cleared with the rest. */
    flush(): Promise<void>; onFailure(input: { error: unknown }): void };

const openReader: OpenTraceReadConnection = ({ path }) => {
    const native = new Database(path, { readonly: true, fileMustExist: true });
    return { exec: sql => native.exec(sql), prepare: sql => native.prepare<unknown[], unknown>(sql), close: () => native.close() };
};

export function bindTraceClear(required: Input): ClearTrace {
    return async request => {
        await required.flush();
        const { path, scenario, commit, open, onFailure } = required;
        const store = openDefaultLocalTrace({ appName: 'open-marketing', dataDir: dirname(path) },
            { path, scenario, commit, retention: false, open, openReader, onFailure });
        if (!store) throw new Error('The local trace could not be opened');
        try { return await store.clear(request); }
        finally { await store.close(); }
    };
}

/** Every store that holds recorded data, and OM's own crash notes. A partial clear (`before`) keeps the
 * notes: each holds only the latest crash. */
export function bindRecordClear(required: { stores: readonly (ClearTrace | undefined)[]; crashFiles: readonly string[] }): ClearTrace {
    return async request => {
        let removed = 0;
        for (const clear of required.stores) removed += (await clear?.(request))?.removed ?? 0;
        if (request.before === undefined) await Promise.all(required.crashFiles.map(file => rm(file, { force: true })));
        return { removed };
    };
}
