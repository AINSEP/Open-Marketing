import { createHash } from 'node:crypto';
import type { WorkbookPort, WorkbookRef, WorkbookSnapshot } from '@jini-ai/office/spreadsheets';
import { sheetPatchSchema } from '@jini-ai/office/spreadsheets/tools';
import { OfficeError } from '@jini-ai/office/storage';
import { boundedJsonSchema, idSchema, officePayloadMaxBytes } from '@open-marketing/contracts';
import { z } from 'zod';

const partSchema = boundedJsonSchema.pipe(z.strictObject({
    id: idSchema, revision: z.number().int().positive(), saveId: idSchema,
    index: z.number().int().nonnegative(), last: z.boolean(), text: z.string().min(1),
}));
type Part = z.infer<typeof partSchema>;
type StoredPart = { text?: string; digest: string; last: boolean };
type Save = {
    revision: number; parts: StoredPart[]; bytes: number; timer: NodeJS.Timeout;
    committing?: Promise<WorkbookSnapshot>; savedRevision?: number;
};
const saveIdleMs = 5 * 60_000;

function invalidPart({ message }: { message: string }): never {
    throw new OfficeError('invalid-data', message);
}

function appendPart({ save, part }: { save: Save; part: Part }) {
    const digest = createHash('sha256').update(JSON.stringify(part.text)).digest('hex');
    const previous = save.parts[part.index];
    if (previous?.digest === digest && previous.last === part.last) return;
    if (save.parts.length !== part.index || save.parts.at(-1)?.last) {
        invalidPart({ message: 'Spreadsheet save parts arrived out of order.' });
    }
    const bytes = save.bytes + Buffer.byteLength(part.text);
    if (bytes > officePayloadMaxBytes) invalidPart({ message: 'The spreadsheet save exceeds the transfer size.' });
    save.parts.push({ text: part.text, digest, last: part.last });
    save.bytes = bytes;
}

function editorPatch({ parts }: Pick<Save, 'parts'>) {
    let value: unknown;
    try { value = JSON.parse(parts.map(({ text }) => text).join('')); }
    catch { invalidPart({ message: 'The spreadsheet change contains invalid JSON.' }); }
    const patch = sheetPatchSchema.safeParse(value);
    if (!patch.success) invalidPart({ message: patch.error.issues[0]!.message });
    if (patch.data.op !== 'sheet.grid' && patch.data.op !== 'sheet.capture') {
        invalidPart({ message: 'The spreadsheet editor sent an invalid patch.' });
    }
    return patch.data;
}

async function committedSnapshot({ port, ref, revision }: { port: WorkbookPort; ref: WorkbookRef; revision: number }) {
    const snapshot = await port.open({ ref });
    if (snapshot.revision !== revision) throw new OfficeError('stale-revision', 'The spreadsheet changed after the save. Reopen its current revision.');
    return snapshot;
}

/** Stage an editor patch in order and apply it through one revision check and one undo entry. */
export function createSheetPatchParts() {
    const pending = new Map<string, Save>();

    function remove({ key }: { key: string }) {
        clearTimeout(pending.get(key)?.timer);
        pending.delete(key);
    }

    function getSave({ key, part }: { key: string; part: Part }) {
        const existing = pending.get(key);
        if (existing?.revision === part.revision) return existing;
        if (existing || part.index !== 0) invalidPart({ message: 'Restart the spreadsheet save from its first part.' });
        // Incomplete saves and replay receipts are temporary. Neither creates a workbook revision.
        const timer = setTimeout(() => { if (!pending.get(key)?.committing) remove({ key }); }, saveIdleMs).unref();
        const save: Save = { revision: part.revision, parts: [], bytes: 0, timer };
        pending.set(key, save);
        return save;
    }

    async function commit({ save, port, ref, key }: { save: Save; port: WorkbookPort; ref: WorkbookRef; key: string }) {
        try {
            const patch = editorPatch(save);
            const saved = await port.edit({ ref, expectedRevision: save.revision, patch });
            save.savedRevision = saved.revision;
            // Keep only fingerprints so a retry can acknowledge the original commit.
            for (const part of save.parts) delete part.text;
            return saved;
        } catch (error) {
            remove({ key });
            throw error;
        }
    }

    return async ({ port, scope, value }: { port: WorkbookPort; scope: string; value: unknown }) => {
        const parsed = partSchema.safeParse(value);
        if (!parsed.success) invalidPart({ message: parsed.error.issues[0]!.message });
        const part = parsed.data;
        const ref = part.id as WorkbookRef;
        const key = JSON.stringify([scope, ref, part.saveId]);
        const save = getSave({ key, part });
        appendPart({ save, part });
        save.timer.refresh();
        if (!part.last) return null;
        if (save.savedRevision !== undefined) return committedSnapshot({ port, ref, revision: save.savedRevision });
        save.committing ??= commit({ save, port, ref, key }).finally(() => {
            delete save.committing;
            if (pending.get(key) === save) save.timer.refresh();
        });
        return save.committing;
    };
}
