import { type ComponentProps } from 'react';
import { RichTextEditor } from '@jini-ai/canvas/document-editor';
import '@jini-ai/canvas/document-editor/style.css';
import type { NotesOperations, NotesUi } from '@jini-ai/office/notes/react';
import type { Locale } from '@open-marketing/contracts';
import { sourceReference } from '@jini-ai/office/notes/wire';
import { goToRoute } from '../../../shared/ui/route-location.js';
import { notesI18n } from '../notes-i18n.js';
import { mutateDraft } from '../model/notes-draft.js';
import { noteErrorText, useConfirmOnce, useDraftChange, useNotesRead } from '../model/notes-ui.hooks.js';
import type { PieceScope } from '../model/office-piece.js';
import { IconButton, pdfUiSlots } from './PdfUiSlots.js';

const linkRoutes: Record<string, string> = { note: '#/notes', document: '#/docs', pdf: '#/pdf' };

/** Toolbar edits make no input event, so the editor's own change marks the draft unsaved too.
 * The editor's `imageSource` does not accept an explicit undefined, so the prop is left out. */
function NoteBodyEditor({ imageSource, onChange, ...props }: ComponentProps<NotesUi['RichTextEditor']>) {
    const changed = useDraftChange({ onChange });
    const editor = { ...props, onChange: changed.onChange };
    return <div ref={changed.ref}>{imageSource ? <RichTextEditor {...editor} imageSource={imageSource} /> : <RichTextEditor {...editor} />}</div>;
}

/** Moving a note to Trash already asks with OM's approval card, so Jini's own question is answered at once. */
function NoteConfirmation({ onConfirm }: { onConfirm(): Promise<void> }) {
    useConfirmOnce({ onConfirm });
    return null;
}

function NoteIconButton(props: ComponentProps<NotesUi['IconButton']>) {
    return <IconButton {...props} className="jini-office-icon-button" />;
}

/** Jini's Notes page runs in its own React root, so everything it needs from Studio comes through here. */
export function notesUi({ scope, bridge }: { scope: PieceScope; bridge: NotesOperations }): NotesUi {
    const document = scope.root.ownerDocument;
    const locale = document.documentElement.lang || 'en';
    const copy = notesI18n[locale as Locale];
    // Jini's Office translator knows none of the Notes text, so look there only for what this file lacks.
    const { Glyph, EmptyState, PageHeading, PageDialog, useT } = pdfUiSlots({ ...scope, t: (key: string) => {
        // Notes link only to notes for now, so the link box does not offer tasks or Library items.
        const shown = key === 'Find a note, task, or Library item' ? 'Search notes' : key;
        return copy?.[shown] ?? scope.t(shown);
    } });
    const translate = useT();
    return {
        Glyph, EmptyState, PageHeading, PageDialog,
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
