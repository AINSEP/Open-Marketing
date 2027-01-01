import { join } from 'node:path';
import type { LocalFilesystem } from './local-auth.js';

async function present({ fs, path }: { fs: LocalFilesystem; path: string }): Promise<boolean> {
    try {
        await fs.realpath(path);
        return true;
    } catch (error) {
        if (error instanceof Error && 'code' in error && error.code === 'ENOENT') return false;
        throw error;
    }
}

/** A launch can provision an owner before creating the database. A remembered port
 * can also be preconfigured. Neither alone establishes that the workspace was saved. */
export async function profileDatabase({ fs, appDb, stateRoot }: {
    fs: LocalFilesystem; appDb: string; stateRoot: string;
}) {
    if (await present({ fs, path: appDb })) return 'existing';
    const has = ({ name }: { name: string }) => present({ fs, path: join(stateRoot, name) });
    const markers = ['om.sqlite-wal', 'om.sqlite-shm', 'om.sqlite-journal', 'addons', 'database-backups',
        'product-usage.sqlite', 'routines.sqlite'];
    for (const marker of markers) {
        if (await has({ name: marker })) return 'missing';
    }
    return await has({ name: 'owner.json' }) && await has({ name: 'server.json' }) ? 'missing' : 'fresh';
}
