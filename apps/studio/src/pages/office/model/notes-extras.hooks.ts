import { useCallback, useEffect, useRef, useState, type RefObject } from 'react';
import { useT } from '@jini-ai/ui';
import { z } from 'zod';
import { studioAdminKit } from '../../../shared/ui/admin-kit.js';
import { useDiscardGuard } from '../../../shared/ui/discard-guard.hooks.js';
import { currentRoute, goToRoute } from '../../../shared/ui/route-location.js';
import { watchChatWrites } from '../../../shared/api/plugin-page.js';
import { cleanDraft, draftEvents, isNoteEdit, markDiscarded, nextDraft, noteWrites, takeDiscarded, unsavedDraft, type DraftEvent } from './notes-draft.js';
import { noteErrorText } from './notes-ui.hooks.js';
import { readOfficePiece, runOfficeTool } from './office-piece.js';
import type { OfficePageProps } from './office.hooks.js';

const edits = ['input', 'change', 'click'];

/** Listen on the plugin's container, ahead of the page's own handlers, which may remove the target. */
export function watchDraft({ element, apply }: { element: Element; apply(input: { event: DraftEvent }): void }): () => void {
    const edited = ({ target }: { target: EventTarget | null }) => {
        if (target instanceof Element) takeDiscarded({ target });
        apply({ event: 'edit' });
    };
    const typed = (event: Event) => { if (isNoteEdit({ type: event.type, target: event.target })) edited(event); };
    const told = (event: Event) => {
        const name = event.type.slice('om-note-'.length) as DraftEvent;
        if (name === 'edit') edited(event);
        else apply({ event: name });
    };
    for (const type of edits) element.addEventListener(type, typed, true);
    for (const event of draftEvents) element.addEventListener('om-note-' + event, told);
    return () => {
        for (const type of edits) element.removeEventListener(type, typed, true);
        for (const event of draftEvents) element.removeEventListener('om-note-' + event, told);
    };
}

/** Ask before unsaved note typing is left behind, by a link, a route change or closing the tab. */
export function useNotesLeaveGuard({ container }: { container: RefObject<Element | null> }) {
    const t = useT();
    const draft = useRef(cleanDraft);
    const [dirty, setDirty] = useState(false);
    const apply = useCallback(({ event }: { event: DraftEvent }) => {
        draft.current = nextDraft({ draft: draft.current, event });
        setDirty(unsavedDraft({ draft: draft.current }));
    }, []);
    useEffect(() => {
        const element = container.current;
        return element ? watchDraft({ element, apply }) : undefined;
    }, [container, apply]);
    studioAdminKit.hooks.useDirtyGuard({ current: { dirty }, original: { dirty: false } }, { translate: t });
    const close = useCallback(() => {
        if (container.current) markDiscarded({ container: container.current });
        apply({ event: 'discard' });
    }, [apply, container]);
    const stillDirty = useCallback(() => unsavedDraft({ draft: draft.current }), []);
    return useDiscardGuard({ dirty, busy: false, here: currentRoute(), fallback: '#/notes', close, stillDirty, askSamePage: true });
}

const trashed = z.object({ notes: z.array(z.object({ id: z.string(), title: z.string() })) });
type TrashInput = Pick<OfficePageProps, 'api' | 'runtime' | 'session'>;

/** The trashed notes, read while the list is open and again after a route change or a chat change. */
export function useNotesTrash({ api, runtime, session }: TrashInput) {
    const [open, setOpen] = useState(false);
    const [notes, setNotes] = useState<z.infer<typeof trashed>['notes']>();
    const [error, setError] = useState<string>();
    const load = useCallback(() => {
        readOfficePiece({ api, signal: runtime.abort().signal, name: 'note.list', input: { trash: true } })
            .then(value => { setNotes(trashed.parse(value).notes); setError(undefined); })
            .catch((failed: unknown) => setError(noteErrorText({ error: failed })));
    }, [api, runtime]);
    useEffect(() => {
        if (!open) return;
        load();
        window.addEventListener('hashchange', load);
        const unwatch = watchChatWrites({ session, changes: noteWrites, refresh: load });
        return () => { window.removeEventListener('hashchange', load); unwatch(); };
    }, [open, load, session]);
    const toggle = useCallback(() => setOpen(value => !value), []);
    // Opening the restored note reloads the page, which shows it in the list again.
    const restore = useCallback(({ id }: { id: string }) => {
        runOfficeTool({ api, runtime, signal: runtime.abort().signal, name: 'om_note_restore', input: { id } })
            .then(() => { goToRoute({ route: '#/notes/' + encodeURIComponent(id) }); load(); })
            .catch((failed: unknown) => setError(noteErrorText({ error: failed })));
    }, [api, runtime, load]);
    const rows = notes?.map(note => ({ ...note, restore }));
    return { open, rows, error, toggle };
}
