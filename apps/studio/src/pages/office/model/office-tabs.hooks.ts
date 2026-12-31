import { revealActiveTab, type TabStrip } from '@jini-ai/ui/tab-strip';
import { useCallback, useEffect, useRef, useState, type ComponentProps, type RefCallback, type KeyboardEvent, type WheelEvent } from 'react';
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
    const barRef = useRevealedTab();
    const open = (next: OpenOfficeFile | undefined) => openOfficeRecord(next ? { piece: next.piece, ref: next.ref } : { piece });
    const redraw = () => setClosed(count => count + 1);
    const restoreRenameFocus = useRef(false);
    const renameButton = useCallback<RefCallback<HTMLButtonElement>>(button => {
        if (!button || !restoreRenameFocus.current) return;
        restoreRenameFocus.current = false;
        button.focus();
    }, []);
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
        barRef,
        scrollTabs,
        files,
        allFiles,
        active: officeFileKey({ piece, ref: file }),
        renaming,
        renameButton,
        startRename: () => setRenaming(true),
        stopRename,
        /** Enter saves a changed name; Escape or leaving the field keeps the old one. */
        renameKey: (event: KeyboardEvent<HTMLInputElement>) => {
            if (event.key !== 'Escape' && event.key !== 'Enter') return;
            // Enter would otherwise activate the newly focused Rename button again.
            event.preventDefault();
            restoreRenameFocus.current = true;
            stopRename();
            if (event.key === 'Escape') return;
            const next = event.currentTarget.value.trim();
            if (next && next !== header?.title) header?.rename?.({ title: next });
        },
        ...tabEvents,
    };
}

/** The tabs stay on one line and scroll. The selected one is brought back into view when it, the tabs or the space change. */
function useRevealedTab() {
    const barRef = useRef<HTMLDivElement>(null);
    useEffect(() => {
        const strip = barRef.current?.querySelector<HTMLElement>('[role="tablist"]');
        // Measuring needs a browser that lays the page out; without one there is nothing to scroll.
        if (!strip || typeof ResizeObserver === 'undefined') return undefined;
        const reveal = () => revealActiveTab({ strip });
        const space = new ResizeObserver(reveal);
        const tabs = new MutationObserver(reveal);
        space.observe(strip);
        tabs.observe(strip, { subtree: true, childList: true, characterData: true, attributeFilter: ['aria-selected'] });
        return () => { space.disconnect(); tabs.disconnect(); };
    }, []);
    return barRef;
}

/** A mouse wheel has no sideways turn, so turning it over the tabs moves them sideways. */
function scrollTabs(event: WheelEvent<HTMLElement>) {
    const strip = event.currentTarget.querySelector('[role="tablist"]');
    if (strip && Math.abs(event.deltaY) > Math.abs(event.deltaX)) strip.scrollLeft += event.deltaY;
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
