import { join } from 'node:path';
import { localFailure, provisionLocalOwner, type LocalCredentials, type LocalFilesystem } from './local-auth.js';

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

/** The saved-workspace check runs before an owner is provisioned, so a lost database is never silently recreated.
 * `databaseMustExist` sits beside the owner: the credentials themselves are hashed and must stay unchanged. */
export async function provisionProfileOwner(required: Parameters<typeof provisionLocalOwner>[0] & { appDb: string }) {
    const profile = await profileDatabase(required);
    const owner = profile === 'missing'
        ? localFailure<LocalCredentials>({ message: 'This workspace has saved data, but its database file om.sqlite is missing.' })
        : await provisionLocalOwner(required);
    return owner.ok ? { ...owner, databaseMustExist: profile === 'existing' } : owner;
}
