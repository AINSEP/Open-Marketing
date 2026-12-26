/** One bounded binary ingress for executable plugins, agent plugins and standalone skills. */
import { createHash } from 'node:crypto';
import { addonPackageMaxBytes, addonUploadSchema, parseBoundary } from '@open-marketing/contracts';
import type { AddonKind, AddonUpload, CallOptions, Outcome } from '@open-marketing/contracts';
import { SkillInputError, validateSkillPath } from '@jini-ai/agentic/skills/install';
import type { ArchiveEntry, ArchiveReaderPort } from '@jini-ai/agentic/skills/install';
import type { AgentPluginArchiveReaderPort } from '@jini-ai/agent-plugins/lifecycle';

export type AddonFiles = ReadonlyMap<string, Uint8Array>;
export type DecodedAddon = { kind: AddonKind; files: AddonFiles; revision: string };

/** Decode once, detect exactly one package root, and retain binary bytes unchanged.
 * The injected Jini reader owns ZIP parsing; this pass rejects duplicates, links and expansion bombs.
 * @example await decodeAddonUpload({ upload, archiveReader });
 * @complexity O(bytes + paths log paths), <=32 MiB expanded, <=4096 files, <=16 MiB/file.
 */
export async function decodeAddonUpload(required: { upload: AddonUpload; archiveReader: ArchiveReaderPort }, optional?: CallOptions): Promise<Outcome<DecodedAddon>> {
    const parsed = parseBoundary({ schema: addonUploadSchema, input: required.upload });
    if (!parsed.ok) return parsed;
    if (optional?.signal?.aborted) return uploadFailure({ code: 'cancelled', message: 'Add-on upload cancelled' });
    try {
        const files = parsed.value.kind === 'files' ? decodeFiles({ upload: parsed.value })
            : await decodeArchive({ bytes: Buffer.from(parsed.value.base64, 'base64'), archiveReader: required.archiveReader }, optional);
        if (optional?.signal?.aborted) return uploadFailure({ code: 'cancelled', message: 'Add-on upload cancelled' });
        return detectAddonRoot({ files });
    } catch (error) {
        if (optional?.signal?.aborted) return uploadFailure({ code: 'cancelled', message: 'Add-on upload cancelled' });
        return uploadFailure({ code: 'invalid_input', message: refusalMessage({ error, kind: parsed.value.kind }) });
    }
}

/** A refusal whose message tells the uploader what to change. */
class AddonRefusal extends Error {}

const tooLarge = 'A file is larger than 16 MiB, or the add-on is larger than 32 MiB when unpacked.';

/** Errors other than our own come from the ZIP reader; their text is library detail. */
function refusalMessage(required: { error: unknown; kind: AddonUpload['kind'] }): string {
    if (required.error instanceof AddonRefusal) return required.error.message;
    return required.kind === 'zip'
        ? 'Could not read the ZIP. It may be damaged, password-protected, or contain an unsafe file name.'
        : 'Check the uploaded file paths and size limits.';
}

function checkPath(required: { path: string }): void {
    try {
        validateSkillPath({ filePath: required.path });
    } catch (error) {
        if (!(error instanceof SkillInputError)) throw error;
        throw new AddonRefusal(`File path not allowed: "${required.path.slice(0, 120)}". Remove hidden files such as .DS_Store, and use short relative paths without "..".`);
    }
}

function decodeFiles(required: { upload: Extract<AddonUpload, { kind: 'files' }> }): Map<string, Uint8Array> {
    const files = new Map<string, Uint8Array>();
    for (const file of required.upload.files) appendFile({ files, path: file.path, bytes: Buffer.from(file.base64, 'base64') });
    return files;
}

/** Always close the ZIP, including early size/path refusals. Directory entries count toward the cap. */
async function decodeArchive(required: { bytes: Uint8Array; archiveReader: ArchiveReaderPort }, optional?: CallOptions): Promise<Map<string, Uint8Array>> {
    const archive = await required.archiveReader.open({ bytes: required.bytes });
    const files = new Map<string, Uint8Array>();
    let entries = 0;
    let total = 0;
    const seen = new Set<string>();
    try {
        for await (const entry of archive.entries) {
            if (++entries > 4096) throw new AddonRefusal('The add-on has more than 4096 files and folders.');
            if (optional?.signal?.aborted) throw new AddonRefusal('Add-on upload cancelled');
            const path = checkEntry({ entry, seen });
            seen.add(path);
            if (entry.kind === 'directory') continue;
            const bytes = await readEntry({ entry, remaining: addonPackageMaxBytes - total }, optional);
            total += bytes.byteLength;
            appendFile({ files, path, bytes });
        }
        return files;
    } finally { archive.close({}); }
}

function checkEntry(required: { entry: ArchiveEntry; seen: ReadonlySet<string> }): string {
    const { entry } = required;
    const path = entry.kind === 'directory' ? entry.path.replace(/\/$/, '') : entry.path;
    checkPath({ path });
    if (entry.kind === 'other') throw new AddonRefusal('The add-on contains a link or special file. Use regular files only.');
    if (required.seen.has(path)) throw new AddonRefusal('The add-on has the same file path twice.');
    return path;
}

/** Observed bytes and chunk counts, rather than ZIP metadata, bound retained memory. */
async function readEntry(required: { entry: ArchiveEntry; remaining: number }, optional?: CallOptions): Promise<Buffer> {
    if (!Number.isSafeInteger(required.entry.size) || required.entry.size > Math.min(16777216, required.remaining)) throw new AddonRefusal(tooLarge);
    const chunks: Uint8Array[] = [];
    let size = 0;
    for await (const chunk of required.entry.read({})) {
        size += chunk.byteLength;
        if (size > Math.min(16777216, required.remaining) || chunks.length >= 65536 || optional?.signal?.aborted) throw new AddonRefusal(tooLarge);
        chunks.push(Uint8Array.from(chunk));
    }
    if (size !== required.entry.size) throw new AddonRefusal('The ZIP is damaged: a file does not match its recorded size.');
    return Buffer.concat(chunks, size);
}

function appendFile(required: { files: Map<string, Uint8Array>; path: string; bytes: Uint8Array }): void {
    checkPath({ path: required.path });
    if (required.files.has(required.path)) throw new AddonRefusal('The add-on has the same file path twice.');
    if (required.bytes.byteLength > 16777216) throw new AddonRefusal(tooLarge);
    required.files.set(required.path, required.bytes);
}

/** A containing folder is accepted; nested skills inside an agent plugin are not separate roots.
 * Ambiguous executable/agent markers and unrelated sibling files are refused before publication.
 */
function detectAddonRoot(required: { files: Map<string, Uint8Array> }): Outcome<DecodedAddon> {
    const markers = [...required.files.keys()].filter(path => /(^|\/)(jini\.plugin\.json|plugin\.json)$/.test(path));
    const candidates = markers.length ? markers : [...required.files.keys()].filter(path => /(^|\/)SKILL\.md$/.test(path));
    if (candidates.length !== 1) return uploadFailure({ code: 'invalid_input', message: 'Include exactly one add-on package root.' });
    const marker = candidates[0];
    const prefix = marker.slice(0, marker.lastIndexOf('/') + 1);
    if ([...required.files.keys()].some(path => !path.startsWith(prefix))) return uploadFailure({ code: 'invalid_input', message: 'Keep all uploaded files inside the add-on package root.' });
    const files = new Map([...required.files].map(([path, bytes]) => [path.slice(prefix.length), bytes]));
    const kind = marker.endsWith('jini.plugin.json') ? 'plugin' : marker.endsWith('plugin.json') ? 'agent-plugin' : 'skill';
    const hash = createHash('sha256');
    for (const path of [...files.keys()].sort()) {
        hash.update(JSON.stringify([path, files.get(path)!.byteLength]));
        hash.update(files.get(path)!);
    }
    return { ok: true, value: { kind, files, revision: hash.digest('hex') } };
}

/** Narrow Jini archive ABI wrapper over already validated bytes; no second ZIP implementation.
 * Agentic's reader is used once for all formats; Jini agent install can iterate this snapshot twice.
 * @example const reader = addonAgentArchiveReader({ files });
 */
export function addonAgentArchiveReader(required: { files: AddonFiles }): AgentPluginArchiveReaderPort {
    return { async *entries() {
        for (const [entryPath, bytes] of required.files) yield { kind: 'file' as const, entryPath, declaredSize: bytes.byteLength,
            async *openReadStream() { yield bytes; } };
    } };
}

function uploadFailure(required: { code: 'invalid_input' | 'cancelled'; message: string }): Outcome<never> {
    return { ok: false, error: { ...required, retryable: false } };
}
