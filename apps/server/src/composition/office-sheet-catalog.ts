import type { WorkbookRef, WorkbookRow } from '@jini-ai/office/spreadsheets';
import { buildSpreadsheetTools, type SpreadsheetToolHost } from '@jini-ai/office/spreadsheets/tools';
import { OfficeError, type RevisionedStore, type Versioned } from '@jini-ai/office/storage';
import { idSchema, type CallContext, type IdPort } from '@open-marketing/contracts';
import { z } from 'zod';
import { serviceDefinition, workspaceItemReview } from '../om-tools/service-definition.js';
import type { OmToolDefinition } from '../om-tool-types.js';
import { officeToolAttempt } from './office-doc-tools.js';

/** Jini's spreadsheet rename refuses longer names, so creating and copying stop there too. */
export const sheetTitle = z.string().trim().min(1).max(120);
const copySuffix = ' copy';

export type SheetRow = WorkbookRow & { updatedAt?: number };
type Saved = Versioned<SheetRow, WorkbookRef> | undefined;
type Change = { ref: WorkbookRef; expectedRevision: number };

/** Rename, copy and trash saved spreadsheets. Jini's workbook port edits contents only and leaves these to its host. */
export function sheetFiles({ store }: { store: RevisionedStore<SheetRow, WorkbookRef> }) {
    const reply = ({ saved: { ref, row, revision, trashed } }: { saved: NonNullable<Saved> }) => ({ id: ref, title: row.title, revision, trashed });
    return {
        rename: ({ ref, expectedRevision, title }: Change & { title: string }) => store.transact(async tx => {
            const { row } = liveSheet({ saved: await tx.read(ref) });
            return reply({ saved: await tx.compareAndSwap(ref, expectedRevision, { ...row, title }) });
        }),
        /** The copy takes the cells on screen. Waiting suggestions become part of it, and it starts with no history. */
        duplicate: ({ ref, expectedRevision, copy }: Change & { copy: WorkbookRef }) => store.transact(async tx => {
            const { row, revision } = liveSheet({ saved: await tx.read(ref) });
            if (revision !== expectedRevision) throw new OfficeError('stale-revision', 'The spreadsheet changed. Read the latest revision and try again.');
            const baseTitle = row.title.slice(0, sheetTitle.maxLength! - copySuffix.length).replace(/[\uD800-\uDBFF]$/, '');
            const title = baseTitle + copySuffix;
            return reply({ saved: await tx.create(copy, { title, accepted: row.draft, draft: row.draft, pending: 0, canUndo: false, original: row.original }) });
        }),
        setTrash: ({ ref, expectedRevision, trashed }: Change & { trashed: boolean }) => store.transact(async tx => {
            if (!await tx.read(ref)) throw new OfficeError('not-found', 'The spreadsheet does not exist.');
            return reply({ saved: await tx.setTrash(ref, expectedRevision, trashed) });
        }),
    };
}

function liveSheet({ saved }: { saved: Saved }) {
    if (!saved || saved.trashed) throw new OfficeError('not-found', 'The spreadsheet does not exist.');
    return saved;
}

type SheetAccess = (input: { context: CallContext }) => Promise<{
    files: ReturnType<typeof sheetFiles>;
    port: { open(target: { ref: WorkbookRef }): Promise<{ title: string }> };
}>;

const revisionShape = { id: idSchema.describe('Spreadsheet ID from om_sheet_list.'),
    revision: z.number().int().positive().describe('Current spreadsheet revision from om_sheet_list.') };
const target = z.strictObject(revisionShape);
const renaming = z.strictObject({ ...revisionShape, title: sheetTitle.describe('New name.') });
const catalogInput = z.object({ id: idSchema, revision: z.number(), title: z.string().default(''), trashed: z.boolean().default(false) });

type JiniCatalog = SpreadsheetToolHost['catalog'];
type Call = { context: CallContext; value: object; signal?: AbortSignal };

/** Run one of Jini's own spreadsheet file tools against this workspace's sheets. */
function jiniSheetCommand({ sheets, ids, id }: { sheets: SheetAccess; ids: IdPort; id: 'sheet.rename' | 'sheet.duplicate' | 'sheet.trash' }) {
    return ({ context, value, signal = new AbortController().signal }: Call) => officeToolAttempt({ work: async () => {
        const { files } = await sheets({ context });
        const catalog: JiniCatalog = async (action, input) => {
            const { id, revision, title, trashed } = catalogInput.parse(input);
            const change = { ref: id as WorkbookRef, expectedRevision: revision };
            if (action === 'rename') return files.rename({ ...change, title });
            if (action === 'duplicate') return files.duplicate({ ...change, copy: ids.next({}) as WorkbookRef });
            return files.setTrash({ ...change, trashed });
        };
        // The file tools use only the catalog member of Jini's host.
        const tool = buildSpreadsheetTools({ catalog } as unknown as SpreadsheetToolHost).find(candidate => candidate.id === id)!;
        return tool.execute(value, { runId: context.runId ?? context.correlationId, signal });
    } });
}

export function sheetCatalogTools({ sheets, ids }: { sheets: SheetAccess; ids: IdPort }): OmToolDefinition[] {
    const rename = jiniSheetCommand({ sheets, ids, id: 'sheet.rename' });
    const duplicate = jiniSheetCommand({ sheets, ids, id: 'sheet.duplicate' });
    const trash = jiniSheetCommand({ sheets, ids, id: 'sheet.trash' });
    return [
        serviceDefinition({ name: 'om_sheet_rename', policy: 'write', schema: renaming, invoke: rename,
            capability: `Rename a saved spreadsheet.
Use when: The user asks to give a spreadsheet another name.
Returns: The spreadsheet's ID, new title and revision.
Fails when: The spreadsheet does not exist, is in Trash, or changed after the given revision` }),
        serviceDefinition({ name: 'om_sheet_duplicate', policy: 'write', schema: target, invoke: duplicate,
            capability: `Copy a saved spreadsheet.
Use when: The user asks for a copy to change without touching the original.
Returns: The copy's ID, title ending in "copy" and revision.
Fails when: The spreadsheet does not exist, is in Trash, or changed after the given revision` }),
        serviceDefinition({ name: 'om_sheet_trash', policy: 'destructive', schema: target,
            capability: `Move a saved spreadsheet to Trash after owner approval.
Use when: The user asks to delete or throw away a spreadsheet.
Returns: The spreadsheet's ID and new revision. om_sheet_restore brings it back.
Fails when: The spreadsheet does not exist, is already in Trash, or changed after the given revision`,
            prepareReview: async ({ context, value }) => {
                const result = await officeToolAttempt({ work: async () => (await sheets({ context })).port.open({ ref: value.id as WorkbookRef }) });
                return result.ok ? workspaceItemReview({ title: 'Move this spreadsheet to Trash?', name: result.value.title, kind: 'Spreadsheet' }) : result;
            },
            invoke: input => trash({ ...input, value: { ...input.value, trashed: true } }) }),
        serviceDefinition({ name: 'om_sheet_restore', policy: 'write', schema: target,
            capability: `Restore a spreadsheet from Trash.
Use when: The user asks to bring back a deleted spreadsheet.
Returns: The spreadsheet's ID, title and new revision.
Fails when: The spreadsheet does not exist or changed after the given revision`,
            invoke: input => trash({ ...input, value: { ...input.value, trashed: false } }) }),
    ];
}
