import { createHash } from 'node:crypto';
import { pathToFileURL } from 'node:url';
import { join } from 'node:path';
import { z } from 'zod';
import { type CallContext, type Outcome } from '@open-marketing/contracts';
import { serviceDefinition } from '../om-tools/service-definition.js';
import type { OmToolDefinition } from '../om-tool-types.js';
import type { ChatMedia } from './catalog.js';
import { localFailure } from './local-auth.js';

/** The add-on catalog keys its trust verdict for the bundled Spreadsheets agent plugin by this name. */
export const spreadsheetsPluginId = 'spreadsheets';
type PluginResult = { ok: true; value: unknown } | { ok: false; code: string; message: string };
type Engine = { tables(required: Record<string, never>): unknown[] };
type ToolDescriptor = { name: string; description: string; searchKeywords: string[]; inputSchema: OmToolDefinition['inputSchema']; needsAttachment: boolean };
type AttachmentRequest = { attachmentId?: string; attachmentName?: string };

/** The bundled plugin's bundle (content/agent-plugins/spreadsheets .../dist/index.mjs) as Open Marketing consumes it. */
export type SpreadsheetsPlugin = {
    createSpreadsheetEngine(required: { limits?: Record<string, number> }): Engine;
    tools: readonly ToolDescriptor[];
    invokeTool(required: { engine: Engine; name: string; input: unknown; readAttachment(required: AttachmentRequest): Promise<PluginResult> }): Promise<PluginResult>;
};
/** Read one CSV or TSV the current chat turn accepted: bytes decoded to text, size capped, nothing else reachable. */
export type SpreadsheetFileReader = (required: { context: CallContext; attachmentId?: string; attachmentName?: string; signal?: AbortSignal }) => Promise<Outcome<{ name: string; text: string }>>;

const enginesMax = 64;
const fileMaxBytes = 10_000_000;
const delimitedName = /\.(csv|tsv)$/i;
const inputMaxBytes = 65_536;
const inputSchema = z.record(z.string(), z.unknown()).refine(value => Buffer.byteLength(JSON.stringify(value)) <= inputMaxBytes, 'Spreadsheet input exceeds 64 KiB');
const failureCodes: Readonly<Record<string, 'invalid_input' | 'limit_exceeded'>> = { too_many_rows: 'limit_exceeded', too_many_columns: 'limit_exceeded', too_large: 'limit_exceeded', too_many_tables: 'limit_exceeded' };

/** One engine, so one set of in-memory tables, per authenticated owner and workspace. */
function scopeKey(required: { context: CallContext }): string {
    return createHash('sha256').update(JSON.stringify([required.context.scope.ownerId, required.context.scope.workspaceId])).digest('hex');
}

function toOutcome(required: { result: PluginResult }): Outcome<unknown> {
    const { result } = required;
    return result.ok ? { ok: true, value: result.value } : localFailure({ code: failureCodes[result.code] ?? 'invalid_input', message: result.message });
}

/** Bind the three spreadsheet tools. Tables live in server memory only, per workspace, capped by the plugin's limits.
 * @example bindSpreadsheetTools({ plugin, readFile });
 * @complexity O(tools) construction; each call costs the plugin's own query over at most its row cap.
 */
export function bindSpreadsheetTools(required: { plugin: SpreadsheetsPlugin; readFile: SpreadsheetFileReader }): readonly OmToolDefinition[] {
    const engines = new Map<string, Engine>();
    const engineFor = ({ context }: { context: CallContext }) => {
        const key = scopeKey({ context });
        const engine = engines.get(key) ?? required.plugin.createSpreadsheetEngine({});
        engines.delete(key);
        engines.set(key, engine);
        const oldest = engines.keys().next().value;
        if (engines.size > enginesMax && oldest !== undefined) engines.delete(oldest);
        return engine;
    };
    return required.plugin.tools.map(entry => {
        const base = serviceDefinition({ name: 'om_' + entry.name, capability: entry.description.replace(/\.$/, ''), schema: inputSchema, policy: 'read',
            searchKeywords: entry.searchKeywords, preservePrincipal: entry.needsAttachment ? true : undefined,
            invoke: async input => toOutcome({ result: await required.plugin.invokeTool({ engine: engineFor(input), name: entry.name, input: input.value,
                readAttachment: async request => {
                    const file = await required.readFile({ context: input.context, ...request, signal: input.signal });
                    return file.ok ? { ok: true, value: file.value } : { ok: false, code: file.error.code, message: file.error.message };
                } }) }) });
        return { ...base, inputSchema: entry.inputSchema };
    });
}

type ReaderDeps = {
    read: ChatMedia['readAttachment'];
    canRead(required: { context: CallContext; attachmentId: string }): Promise<boolean>;
    resolveName(required: { context: CallContext; name: string }): Promise<string | undefined>;
};

function decode(required: { bytes: Uint8Array }): string {
    try { return new TextDecoder('utf-8', { fatal: true }).decode(required.bytes); }
    catch { return new TextDecoder('windows-1252').decode(required.bytes); }
}

/** Compose the chat-attachment ports that lead import already uses: the frozen turn must list the file,
 * the media scope must match, only .csv/.tsv documents under 10 MB are returned, and access is re-checked after the read.
 * @complexity One attachment lookup, one bounded read, one text decode.
 */
export function spreadsheetFileReader(required: ReaderDeps): SpreadsheetFileReader {
    return async ({ context, attachmentId, attachmentName, signal }) => {
        const id = attachmentId ?? (attachmentName ? await required.resolveName({ context, name: attachmentName }) : undefined);
        if (!id) return localFailure({ code: 'invalid_input', message: 'No CSV or TSV named "' + (attachmentName ?? '') + '" is attached to this chat turn. Ask the owner to attach it again.' });
        if (!await required.canRead({ context, attachmentId: id })) return localFailure({ code: 'forbidden', message: 'That file is not attached to this request.' });
        const loaded = await required.read({ context, assetId: id, maxBytes: fileMaxBytes }, { signal });
        if (!loaded.ok) return loaded;
        const name = loaded.value.asset.record.originalFilename ?? '';
        if (!delimitedName.test(name) || loaded.value.asset.record.kind !== 'document') return localFailure({ code: 'invalid_input', message: 'Attach a .csv or .tsv file. Excel files must be saved as CSV first.' });
        if (loaded.value.bytes.byteLength > fileMaxBytes) return localFailure({ code: 'limit_exceeded', message: 'Spreadsheet files must be 10 MB or smaller.' });
        if (!await required.canRead({ context, attachmentId: id })) return localFailure({ code: 'forbidden', message: 'Attachment access expired.' });
        return { ok: true, value: { name, text: decode({ bytes: loaded.value.bytes }) } };
    };
}

function isPlugin(value: Record<string, unknown>): value is SpreadsheetsPlugin {
    return typeof value.createSpreadsheetEngine === 'function' && typeof value.invokeTool === 'function' && Array.isArray(value.tools);
}

/** Load the plugin bundle when it has been built; absent otherwise, so the tools simply do not appear.
 * `exists` and `load` are injected: only serve.ts may import a module by URL.
 */
export async function loadBundledSpreadsheets(required: { projectRoot: string; exists(required: { path: string }): Promise<boolean>; load(required: { moduleUrl: string }): Promise<Record<string, unknown>> }): Promise<SpreadsheetsPlugin | undefined> {
    const path = join(required.projectRoot, 'content', 'agent-plugins', 'spreadsheets', 'io.github.ainsep.openmarketing', 'dist', 'index.mjs');
    if (!await required.exists({ path })) return undefined;
    const loaded = await required.load({ moduleUrl: pathToFileURL(path).href });
    return isPlugin(loaded) ? loaded : undefined;
}
