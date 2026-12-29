import type { TabStrip } from '@jini-ai/ui/tab-strip';
import { useEffect, useState, type ComponentProps, type KeyboardEvent } from 'react';
import { z } from 'zod';
import type { OfficeHeader } from './office-header.js';
import { openOfficeRecord, type OfficePiece } from './office-piece.js';

const openFile = z.object({ piece: z.enum(['docs', 'spreadsheet', 'pdf']), ref: z.string(), title: z.string() });
export type OpenOfficeFile = z.infer<typeof openFile>;
const storageKey = 'om.office.open-files';
const most = 8;

export const officeFileKey = ({ piece, ref }: Pick<OpenOfficeFile, 'piece' | 'ref'>) => piece + ':' + ref;

const allFiles = 'all';

/** Jini's tab callbacks take ids by position. */
type TabEvents = Required<Pick<ComponentProps<typeof TabStrip>, 'onActivate' | 'onClose' | 'onReorder'>>;

/** The tab row's state. The files opened in this browser tab share one row: documents, spreadsheets and PDFs together. */
export function useOfficeFileBar({ piece, file, header }: { piece: OfficePiece; file: string; header: OfficeHeader | null }) {
    const [, setClosed] = useState(0);
    const [renaming, setRenaming] = useState(false);
    const files = withOpenFile({ files: readOpenFiles(), piece, ref: file, title: header?.title || undefined });
    useEffect(() => { storeOpenFiles({ files }); });
    const open = (next: OpenOfficeFile | undefined) => openOfficeRecord(next ? { piece: next.piece, ref: next.ref } : { piece });
    const redraw = () => setClosed(count => count + 1);
    const stopRename = () => setRenaming(false);
    const tabEvents: TabEvents = {
        onActivate: key => open(files.find(item => officeFileKey(item) === key)),
        onClose: key => {
            const index = files.findIndex(item => officeFileKey(item) === key);
            const rest = storeOpenFiles({ files: files.filter(item => officeFileKey(item) !== key) });
            if (key === officeFileKey({ piece, ref: file })) open(rest[Math.min(index, rest.length - 1)]);
            else redraw();
        },
        onReorder: (from, to) => {
            const moved = files.find(item => officeFileKey(item) === from);
            const target = files.findIndex(item => officeFileKey(item) === to);
            if (!moved || target < 0) return;
            const rest = files.filter(item => item !== moved);
            rest.splice(target, 0, moved);
            storeOpenFiles({ files: rest });
            redraw();
        },
    };
    return {
        files,
        allFiles,
        active: officeFileKey({ piece, ref: file }),
        renaming,
        startRename: () => setRenaming(true),
        stopRename,
        /** Enter saves a changed name; Escape or leaving the field keeps the old one. */
        renameKey: (event: KeyboardEvent<HTMLInputElement>) => {
            if (event.key === 'Escape') stopRename();
            if (event.key !== 'Enter') return;
            const next = event.currentTarget.value.trim();
            if (next && next !== header?.title) header?.rename?.({ title: next });
            stopRename();
        },
        ...tabEvents,
    };
}

/** A file keeps its place and last known name while its editor is still loading. */
export function withOpenFile({ files, piece, ref, title }: { files: OpenOfficeFile[]; piece: OfficePiece; ref: string; title?: string }) {
    const key = officeFileKey({ piece, ref });
    if (files.some(item => officeFileKey(item) === key)) {
        return title === undefined ? files : files.map(item => officeFileKey(item) === key ? { piece, ref, title } : item);
    }
    return [...files, { piece, ref, title: title ?? '' }].slice(-most);
}

function readOpenFiles(): OpenOfficeFile[] {
    try {
        return z.array(openFile).parse(JSON.parse(window.sessionStorage.getItem(storageKey) ?? '[]'));
    } catch {
        // Blocked or unreadable storage only costs the remembered tabs.
        return [];
    }
}

/** A trashed file has nothing to open, so its tab goes with it. */
export function forgetOpenFile({ piece, ref }: Pick<OpenOfficeFile, 'piece' | 'ref'>) {
    storeOpenFiles({ files: readOpenFiles().filter(item => officeFileKey(item) !== officeFileKey({ piece, ref })) });
}

function storeOpenFiles({ files }: { files: OpenOfficeFile[] }) {
    try {
        window.sessionStorage.setItem(storageKey, JSON.stringify(files));
    } catch {
        // The tabs still work until the page closes.
    }
    return files;
}
