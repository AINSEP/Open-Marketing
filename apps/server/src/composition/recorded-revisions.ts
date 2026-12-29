import { basename, relative, sep } from 'node:path';
import type { listBundledAgentPluginServers } from '@jini-ai/agent-plugins/connect/new-site-agent-plugin-tokens';

/** The two calls of Jini's file system this view touches. `readdir` borrows Jini's declared listing call:
 * Node's own overloads cannot type a wrapper. */
type ListingFilesystem = Pick<typeof import('node:fs/promises'), 'realpath'> & {
    readdir: Parameters<typeof listBundledAgentPluginServers>[0]['readdir'];
};

/** A file system that lists only the recorded revision under `<package>/package/sha256`.
 *
 * Jini's install refuses a taken plugin id by re-reading the manifest of every stored revision of every package.
 * Boot keeps superseded revisions, so each update added one more per package and made every later install slower.
 * Boot seeding installs through this view; a package with no recorded revision on disk still lists all of them.
 * Removable once Jini's check reads one revision per package.
 * @example recordedRevisionFilesystem({ filesystem, workspaceRoot, digests })
 */
export function recordedRevisionFilesystem<F extends object>(required: { filesystem: F; workspaceRoot: string; digests: ReadonlyMap<string, string> }): F {
    const filesystem = required.filesystem as F & ListingFilesystem;
    const readdir: ListingFilesystem['readdir'] = async (path, options) => {
        const entries = await filesystem.readdir(path, options);
        if (basename(path) !== 'sha256') return entries;
        const [packageId, folder, algorithm, ...deeper] = relative(await filesystem.realpath(required.workspaceRoot), path).split(sep);
        if (folder !== 'package' || algorithm !== 'sha256' || deeper.length) return entries;
        const recorded = entries.filter(entry => entry.name === required.digests.get(packageId!));
        return recorded.length ? recorded : entries;
    };
    return { ...required.filesystem, readdir };
}
