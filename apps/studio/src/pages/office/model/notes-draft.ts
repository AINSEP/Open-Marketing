import type { NotesOperations } from '@jini-ai/office/notes/wire';

/** Counts of edits: how many were made, how many a running save carries, and how many are saved. */
/** Reads leave notes as they are; every other completed om_note_* call changes one.
 * Kept here, away from the editor, because the Trash list is in the first load. */
export const noteWrites = /^(?:.*__)?om_note_(?!(?:list|get|links|backlinks)$)[a-z_]{1,40}$/;

export type NotesDraft = { readonly edits: number; readonly sent: number; readonly saved: number };
export type DraftEvent = 'edit' | 'saving' | 'saved' | 'discard';
export const cleanDraft: NotesDraft = { edits: 0, sent: 0, saved: 0 };
export const draftEvents = ['edit', 'saving', 'saved'] as const;

/** A save clears only the edits made before it started, so typing during a save stays unsaved. */
export function nextDraft({ draft, event }: { draft: NotesDraft; event: DraftEvent }): NotesDraft {
    if (event === 'edit') return { ...draft, edits: draft.edits + 1 };
    if (event === 'saving') return { ...draft, sent: draft.edits };
    return { ...draft, saved: event === 'saved' ? draft.sent : draft.edits };
}

export function unsavedDraft({ draft }: { draft: NotesDraft }): boolean {
    return draft.edits !== draft.saved;
}

/** Whether a DOM event changes the open note. The link search box only filters, so typing there does not. */
export function isNoteEdit({ type, target }: { type: string; target: EventTarget | null }): boolean {
    if (!(target instanceof Element)) return false;
    if (type === 'click') return target.closest('.jini-office-note-links li button') !== null;
    return target.closest('.jini-office-note-editor') !== null && target.closest('input[type="search"]') === null;
}

/** The Notes page runs in its own React root, so it tells Studio about its draft with DOM events. */
export function announceDraft({ target, event }: { target: Element; event: Exclude<DraftEvent, 'discard'> }): void {
    target.dispatchEvent(new CustomEvent('om-note-' + event, { bubbles: true }));
}

const discardedMark = 'data-om-note-discarded';

/** Jini's Notes page saves a changed draft as its editor closes. After the person chose to discard, that save
 * must be dropped. Jini's root is some element inside the container and has left it by the time of that save,
 * so every element gets the mark. */
export function markDiscarded({ container }: { container: Element }): void {
    for (const element of container.querySelectorAll('*')) element.setAttribute(discardedMark, '');
}

/** True once for a discarded draft. A new edit also clears the mark, so only the left draft is dropped. */
export function takeDiscarded({ target }: { target: Element }): boolean {
    let found = false;
    for (let marked = target.closest('[' + discardedMark + ']'); marked; marked = target.closest('[' + discardedMark + ']')) {
        marked.removeAttribute(discardedMark);
        found = true;
    }
    return found;
}

/** Save through the page's bridge and report a save that worked. */
export async function mutateDraft({ root, bridge, mutation }: {
    root: Element; bridge: NotesOperations; mutation: Parameters<NotesOperations['mutate']>[0];
}) {
    if (takeDiscarded({ target: root })) return null;
    announceDraft({ target: root, event: 'saving' });
    const result = await bridge.mutate(mutation);
    announceDraft({ target: root, event: 'saved' });
    return result;
}
