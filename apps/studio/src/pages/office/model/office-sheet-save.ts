import type { SheetPatch } from '@jini-ai/office/spreadsheets';
import { boundedJsonSchema, officePayloadMaxBytes } from '@open-marketing/contracts';
import { failure, readOfficePiece, type PieceConnection } from './office-piece.js';

type SaveTarget = { id: string; revision: number };
type Save = SaveTarget & { text: string; saveId: string };
type Part = SaveTarget & { text: string; saveId: string; index: number; last: boolean };

function* splitPatch({ id, revision, saveId, text }: Save): Generator<Part> {
    for (let offset = 0, index = 0; offset < text.length; index++) {
        let end = Math.min(text.length, offset + 64 * 1024);
        const part = () => ({ id, revision, saveId, index, last: end === text.length, text: text.slice(offset, end) });
        // Measure the full serialized request, including escaping and UTF-8, before sending it.
        while (!boundedJsonSchema.safeParse(part()).success) {
            if (end - offset === 1) throw failure({ code: 'invalid-data', message: 'The spreadsheet save metadata exceeds the request size.' });
            end = offset + Math.floor((end - offset) / 2);
        }
        yield part();
        offset = end;
    }
}

function wirePatch({ patch, whole }: { patch: SheetPatch; whole?: () => SheetPatch }) {
    const text = JSON.stringify(patch);
    // A wide style change can repeat the same style in every delta entry. The native capture
    // shares styles and fits within the workbook's existing storage budget.
    if (whole && text.length * 3 > officePayloadMaxBytes && new TextEncoder().encode(text).length > officePayloadMaxBytes) {
        return JSON.stringify(whole());
    }
    return text;
}

function saveError({ error }: { error: unknown }) {
    const code = (error as { code?: unknown } | null)?.code;
    if (code !== 'conflict' && code !== 'invalid_input') return error;
    return failure({ code: code === 'conflict' ? 'stale-revision' : 'invalid-data', message: (error as Error).message });
}

/** A grid capture is immutable after the grid closes. Only its final part changes the workbook. */
export function createSheetSave(connection: Pick<PieceConnection, 'api' | 'runtime' | 'signal'>) {
    let attempt: Save | undefined;
    return async ({ id, revision, patch, whole }: SaveTarget & { patch: SheetPatch; whole?: () => SheetPatch }) => {
        const text = wirePatch({ patch, whole });
        // Reuse the operation ID after an interrupted response, including after the final part.
        if (attempt?.id !== id || attempt.revision !== revision || attempt.text !== text) {
            attempt = { id, revision, text, saveId: connection.runtime.ids.next({}) };
        }
        try {
            let saved: unknown;
            for (const input of splitPatch(attempt)) saved = await readOfficePiece({ ...connection, name: 'sheet.patch_part', input });
            attempt = undefined;
            return saved;
        } catch (error) {
            throw saveError({ error });
        }
    };
}
