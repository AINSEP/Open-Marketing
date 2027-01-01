/** Where a deleted Library file's ID can still be in use. The blob collector asks before it removes bytes.
 * IDs are stored in free-form places (kits, drafts, decks, notes), so every stored value is searched instead of
 * naming tables and columns: a new place is covered without a change here. A hit only means the bytes are kept.
 */
import type { NoteStoreFilesystemPort } from '@jini-ai/memory';
import { join } from 'node:path';
import { z } from 'zod';

export type MediaUseSource = { mentions(required: { ids: readonly string[] }): Promise<boolean> };
type Query = (statement: { text: string; values?: unknown[] }) => Promise<{ rows: readonly unknown[] }>;
type Files = Pick<NoteStoreFilesystemPort, 'readdir' | 'readFile'>;

/** These record that something happened and never read the file. Each purge writes its own ID to the audit log and the
 * collector's own list; a crop or an import writes the ID to the media evidence. */
const historyTables = new Set(['audit_entry', 'server_media_purged_asset', 'om_media_evidence']);
const names = z.array(z.object({ name: z.string().min(1) }));
const quoted = ({ name }: { name: string }) => '"' + name.replaceAll('"', '""') + '"';

// Removal cards and operation receipts describe the deletion itself. Archived operations retain
// the call name and result. Missing tool names and all other actions still count as possible uses.
function excludeRemovalHistory({ table }: { table: string }): string {
    let path: string;
    switch (table) {
        case 'safety_confirmations': path = '$.card.arguments.tool'; break;
        case 'server_tool_operations':
        case 'om_retired_tool_operation': path = '$.call.name'; break;
        default: return '';
    }
    return ` AND coalesce(json_extract(payload,'${path}'),'') NOT IN
        ('om_media_trash','om_media_trash_batch','om_media_purge','om_media_empty_trash')`;
}

async function tableMentions({ query, table, ids }: { query: Query; table: string; ids: readonly string[] }): Promise<boolean> {
    const columns = names.parse((await query({ text: 'SELECT name FROM pragma_table_info($1)', values: [table] })).rows);
    const holds = columns.map(column => `instr(CAST(${quoted(column)} AS TEXT),$1)>0`).join(' OR ');
    for (const id of ids) {
        const found = await query({ text: `SELECT 1 FROM ${quoted({ name: table })} WHERE (${holds})${excludeRemovalHistory({ table })} LIMIT 1`, values: [id] });
        if (found.rows.length) return true;
    }
    return false;
}

/** Search every row of one SQLite database. An unreadable table throws, so the caller keeps the bytes.
 * @complexity One scan per table and ID.
 */
export function databaseUses({ query }: { query: Query }): MediaUseSource {
    return { async mentions({ ids }) {
        const tables = names.parse((await query({ text: "SELECT name FROM sqlite_master WHERE type='table'" })).rows);
        for (const { name } of tables) {
            if (!historyTables.has(name) && await tableMentions({ query, table: name, ids })) return true;
        }
        return false;
    } };
}

async function entries({ filesystem, path }: { filesystem: Files; path: string }) {
    try { return await filesystem.readdir(path, { withFileTypes: true }); }
    catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') return [];
        throw error;
    }
}

async function folderMentions({ filesystem, path, ids }: { filesystem: Files; path: string; ids: readonly string[] }): Promise<boolean> {
    for (const entry of await entries({ filesystem, path })) {
        const child = join(path, entry.name);
        if (entry.isDirectory() && await folderMentions({ filesystem, path: child, ids })) return true;
        if (entry.isFile() && await fileMentions({ filesystem, path: child, ids })) return true;
    }
    return false;
}

async function fileMentions({ filesystem, path, ids }: { filesystem: Files; path: string; ids: readonly string[] }): Promise<boolean> {
    const text = String(await filesystem.readFile(path, 'utf8'));
    return ids.some(id => text.includes(id));
}

/** The assistant's saved business facts are note files, outside the database. */
export function workspaceNoteUses({ stateRoot, filesystem }: { stateRoot: string; filesystem: Files }): MediaUseSource {
    return { mentions: ({ ids }) => folderMentions({ filesystem, path: join(stateRoot, 'workspace-memory'), ids }) };
}

/** Skills the owner or the assistant added are text files that can name a Library file. */
export function addedSkillUses({ stateRoot, filesystem }: { stateRoot: string; filesystem: Files }): MediaUseSource {
    const addons = join(stateRoot, 'addons');
    return { async mentions({ ids }) {
        for (const scope of await entries({ filesystem, path: addons })) {
            if (scope.isDirectory() && await folderMentions({ filesystem, path: join(addons, scope.name, 'skills'), ids })) return true;
        }
        return false;
    } };
}

/** Every store outside the app database that can name a Library file. Routines open later in boot than the
 * collector is built; routines that should be open but are not count as a use, so their files are kept.
 */
export function outsideMediaUses(required: { stateRoot: string; filesystem: Files | undefined; routinesExpected: boolean;
    routines(): MediaUseSource | undefined }): MediaUseSource[] {
    const { stateRoot, filesystem, routines, routinesExpected } = required;
    const files = filesystem ? [workspaceNoteUses({ stateRoot, filesystem }), addedSkillUses({ stateRoot, filesystem })] : [];
    return [...files, { mentions: async input => routines()?.mentions(input) ?? routinesExpected }];
}
