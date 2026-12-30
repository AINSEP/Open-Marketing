import { notesI18n } from '@jini-ai/office/notes';
import type { NotesOperations, NotesUi } from '@jini-ai/office/notes/react';
import { sourceReference } from '@jini-ai/office/notes/wire';
import type { Locale } from '@open-marketing/contracts';
import { goToRoute } from '../../../shared/ui/route-location.js';
import { NoteBodyEditor, NoteConfirmation, NoteIconButton, NotesPageHeading } from '../ui/notes-ui.js';
import { pdfUiSlots } from '../ui/PdfUiSlots.js';
import { mutateDraft } from './notes-draft.js';
import { noteErrorText, useNotesRead } from './notes-ui.hooks.js';
import type { PieceScope } from './office-piece.js';
import { slotTranslate } from './pdf-ui.hooks.js';

const linkRoutes: Record<string, string> = { note: '#/notes', document: '#/docs', pdf: '#/pdf' };

/** Jini's Notes page runs in its own React root, so everything it needs from Studio comes through here. */
export function notesUi({ scope, bridge }: { scope: PieceScope; bridge: NotesOperations }): NotesUi {
    const document = scope.root.ownerDocument;
    const locale = document.documentElement.lang || 'en';
    const copy: Readonly<Record<string, string>> | undefined = notesI18n[locale as Locale];
    // Jini's Office translator knows none of the Notes text, so look there only for what this file lacks.
    const words: PieceScope = { ...scope, t: key => {
        // Notes link only to notes for now, so the link box does not offer tasks or Library items.
        const shown = key === 'Find a note, task, or Library item' ? 'Search notes' : key;
        return copy?.[shown] ?? scope.t(shown);
    } };
    const slots = pdfUiSlots(words);
    const { Glyph, EmptyState, PageDialog, useT } = slots;
    const translate = slotTranslate(words);
    return {
        Glyph, EmptyState, PageHeading: NotesPageHeading, PageDialog,
        IconButton: NoteIconButton,
        WorkspaceConfirmation: NoteConfirmation,
        RichTextEditor: NoteBodyEditor,
        useT, useI18n: () => ({ locale, t: translate }), useNotesRead,
        useImageSource: () => undefined,
        // The page module supplies the record id from the route.
        useRecordId: () => undefined,
        mutateNote: mutation => mutateDraft({ root: scope.root, bridge, mutation }),
        editTaskDraft: bridge.editTaskDraft,
        notesError: noteErrorText,
        copySource: async ({ source }) => {
            const reference = sourceReference(source);
            const copied = await document.defaultView!.navigator.clipboard.writeText(reference).then(() => true, () => false);
            return { copied, reference };
        },
        linkHref: ({ kind, id }) => (linkRoutes[kind] ?? '#/notes') + (linkRoutes[kind] ? '/' + encodeURIComponent(id) : ''),
        navigate: href => goToRoute({ route: href }),
        pageEntity: () => ({}),
    };
}
