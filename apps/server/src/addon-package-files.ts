import type { realpath } from 'node:fs/promises';
import { relative, resolve, sep } from 'node:path';
import type { readPluginPackageFiles } from '@jini-ai/plugins/host/node';
import { z } from 'zod';
import { addonPackageFilesSchema, addonPackageFilesQuerySchema } from '@open-marketing/contracts';
import type { AddonPackageFiles, CallContext, Outcome } from '@open-marketing/contracts';
import { addonFailure } from './addons.js';

export type PackageDirectory = (input: { context: CallContext; query: z.infer<typeof addonPackageFilesQuerySchema> }) =>
    Promise<{ rootDir: string; containerDir: string }>;

/** Scoped read: bounded Jini traversal, then conservative path/content privacy filtering.
 * @complexity <=1024 entries, 256 files, 256 KiB/file and 2 MiB total; no executable imports.
 */
export function createPackageInspection(deps: { packageDirectory: PackageDirectory; realpath: typeof realpath; readFiles: typeof readPluginPackageFiles }) {
    return async (input: Parameters<PackageDirectory>[0]): Promise<Outcome<AddonPackageFiles>> => {
        try {
            return await inspectPackage({ ...deps, directory: await deps.packageDirectory(input) });
        } catch { return addonFailure({ code: 'unavailable' }); }
    };
}

async function inspectPackage(required: { directory: Awaited<ReturnType<PackageDirectory>>; realpath: typeof realpath; readFiles: typeof readPluginPackageFiles }): Promise<Outcome<AddonPackageFiles>> {
    const directory = required.directory;
    const root = await required.realpath(directory.rootDir);
    const listing = await required.readFiles({ input: directory }, { limits: { maxFiles: 256, maxEntries: 1024, maxFileBytes: 262144, maxTotalBytes: 2097152 } });
    const files = [];
    for (const file of listing.files) {
        if (await visiblePackageFile({ root, file, realpath: required.realpath })) files.push(file);
    }
    const value = addonPackageFilesSchema.parse({ files, truncated: listing.truncated });
    return { ok: true, value };
}

/** Never publish credential stores, private material, linked files, or secret-shaped content.
 * A second realpath check also rejects parent directories linked outside the package.
 */
async function visiblePackageFile(required: { root: string; realpath: typeof realpath; file: { relativePath: string; content: string | null; omitted: string | null } }): Promise<boolean> {
    const path = required.file.relativePath;
    if (/(^|[/\\])(?:\.[^/\\]+|node_modules|data|memory|private|credentials?|secrets?|tokens?|auth|oauth)(?:[/\\.]|$)/i.test(path)) return false;
    if (/(?:secret|credential|password|token|private[-_]?key|\.(?:pem|key|p12|pfx|sqlite3?|db|keystore|jks|kdbx)$)/i.test(path)) return false;
    if (required.file.omitted === 'symlink') return false;
    if (secretContent({ content: required.file.content })) return false;
    try {
        const real = await required.realpath(resolve(required.root, path));
        const local = relative(required.root, real);
        return local !== '..' && !local.startsWith('..' + sep) && !local.startsWith(sep);
    } catch { return false; }
}

function secretContent(required: { content: string | null }): boolean {
    if (required.content === null) return false;
    return /-----BEGIN [A-Z ]*PRIVATE KEY-----|(?:api[_-]?key|access[_-]?token|refresh[_-]?token|client[_-]?secret|secret|password|authorization)["'\s]*[:=]\s*["']?[^\s"',}]{4,}|(?:sk-|ghp_|github_pat_|xox[baprs]-)[A-Za-z0-9_-]{12,}|AKIA[A-Z0-9]{16}|https?:\/\/[^\s/:]+:[^\s/@]+@/i.test(required.content);
}

const file = addonPackageFilesSchema.shape.files.element;
const cursor = z.number().int().min(0).max(262144);
export const packageFilesInput = z.union([
    addonPackageFilesQuerySchema.extend({ offset: cursor.max(256).optional() }),
    addonPackageFilesQuerySchema.extend({ path: file.shape.relativePath, offset: cursor.optional() }),
]);
export const packageFilesOutput = z.strictObject({
    files: z.array(file).max(256), truncated: z.boolean(), nextOffset: cursor.nullable(),
});

/** Page the already-filtered listing. Text offsets count UTF-16 units and respect surrogate pairs. */
export function pagePackageFiles(required: { listing: AddonPackageFiles; query: z.infer<typeof packageFilesInput> }): Outcome<z.infer<typeof packageFilesOutput>> {
    const { listing, query } = required;
    const offset = query.offset ?? 0;
    const page = { files: [] as AddonPackageFiles['files'], truncated: listing.truncated, nextOffset: null as number | null };
    if ('path' in query) return packageFileText({ listing, path: query.path, offset });
    let bytes = 128;
    for (const item of listing.files.slice(offset)) {
        const metadata = { ...item, content: null };
        bytes += Buffer.byteLength(JSON.stringify(metadata)) + 1;
        if (bytes > 56 * 1024) { page.nextOffset = offset + page.files.length; break; }
        page.files.push(metadata);
    }
    return { ok: true, value: packageFilesOutput.parse(page) };
}

function packageFileText(required: { listing: AddonPackageFiles; path: string; offset: number }): Outcome<z.infer<typeof packageFilesOutput>> {
    const { listing, path, offset } = required;
    const match = listing.files.find(item => item.relativePath === path);
    if (!match) return addonFailure({ code: 'unavailable' });
    const overhead = Buffer.byteLength(JSON.stringify({ ...match, content: '' })) + 128;
    const length = Math.min(8192, Math.floor((56 * 1024 - overhead) / 6));
    const content = match.content?.slice(offset, offset + length).replace(/[\uD800-\uDBFF]$/, '') ?? null;
    const nextOffset = content && offset + content.length < match.content!.length ? offset + content.length : null;
    return { ok: true, value: packageFilesOutput.parse({ files: [{ ...match, content }], truncated: listing.truncated, nextOffset }) };
}
