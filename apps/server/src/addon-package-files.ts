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
    let secretFile: string | null = null;
    for (const file of listing.files) {
        if (!await visiblePackageFile({ root, file, realpath: required.realpath })) continue;
        if (!secretContent({ content: file.content })) { files.push(file); continue; }
        secretFile ??= file.relativePath;
        files.push({ ...file, content: null, omitted: 'secret' as const });
    }
    const value = addonPackageFilesSchema.parse({ files, truncated: listing.truncated, secretFile });
    return { ok: true, value };
}

/** Plugins never hold secrets, so every package file is listed. Only tool junk, linked files and paths that
 * resolve outside the package are left out; a second realpath check also rejects linked parent directories.
 */
async function visiblePackageFile(required: { root: string; realpath: typeof realpath; file: { relativePath: string; content: string | null; omitted: string | null } }): Promise<boolean> {
    const path = required.file.relativePath;
    if (/(^|[/\\])(?:node_modules|\.git|\.cache|\.turbo|\.next|\.parcel-cache|__pycache__|\.DS_Store)(?:[/\\]|$)/.test(path)) return false;
    if (required.file.omitted === 'symlink') return false;
    try {
        const real = await required.realpath(resolve(required.root, path));
        const local = relative(required.root, real);
        return local !== '..' && !local.startsWith('..' + sep) && !local.startsWith(sep);
    } catch { /* Reject paths whose containment cannot be verified. */ return false; }
}

const placeholder = /^(?:\$\{|<|\{\{|process\.|import\.meta|os\.|env\b|config\.|this\.|input\.|args\.|your|example|placeholder|changeme|x{4}|\*{3})/i;
const assignment = /(?:api[_-]?key|access[_-]?token|refresh[_-]?token|client[_-]?secret|secret|password|authorization)["'\s]*[:=]\s*["']?([^\s"',}]{8,})/gi;

/** Secret-shaped values: private key blocks, vendor token literals, URL credentials and password-style assignments. */
export function secretContent(required: { content: string | null }): boolean {
    const text = required.content;
    if (text === null) return false;
    if (/-----BEGIN [A-Z ]*PRIVATE KEY-----|(?:sk-|ghp_|github_pat_|xox[baprs]-)[A-Za-z0-9_-]{12,}|AKIA[A-Z0-9]{16}|https?:\/\/[^\s/:]+:[^\s/@]+@/i.test(text)) return true;
    return [...text.matchAll(assignment)].some(match => !placeholder.test(match[1]));
}

const file = addonPackageFilesSchema.shape.files.element;
const cursor = z.number().int().min(0).max(262144);
export const packageFilesInput = z.union([
    addonPackageFilesQuerySchema.extend({ offset: cursor.max(256).optional().describe('File-list index returned by nextOffset in the previous page.') }),
    addonPackageFilesQuerySchema.extend({ path: file.shape.relativePath.describe('Exact relative package file path from the visible listing.'), offset: cursor.optional().describe('Text continuation from nextOffset in UTF-16 units.') }),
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
