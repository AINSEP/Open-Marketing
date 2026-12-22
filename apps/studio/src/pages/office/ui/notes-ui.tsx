import { type ComponentProps, type ReactNode } from 'react';
import { RichTextEditor } from '@jini-ai/canvas/document-editor';
import '@jini-ai/canvas/document-editor/style.css';
import type { NotesOperations, NotesUi } from '@jini-ai/office/notes/react';
import type { Locale } from '@open-marketing/contracts';
import { sourceReference } from '@jini-ai/office/notes/wire';
import { studioAdminKit } from '../../../shared/ui/admin-kit.js';
import { goToRoute } from '../../../shared/ui/route-location.js';
import { notesI18n } from '../notes-i18n.js';
import { noteErrorText, useNotesRead } from '../model/notes-ui.hooks.js';
import type { PieceScope } from '../model/office-piece.js';
import { IconButton, pdfUiSlots } from './PdfUiSlots.js';

const linkRoutes: Record<string, string> = { note: '#/notes', document: '#/docs', pdf: '#/pdf' };

/** The editor's `imageSource` does not accept an explicit undefined, so the prop is left out. */
function NoteBodyEditor({ imageSource, ...props }: ComponentProps<NotesUi['RichTextEditor']>) {
    return imageSource ? <RichTextEditor {...props} imageSource={imageSource} /> : <RichTextEditor {...props} />;
}

function NoteConfirmation({ title, body, cancelLabel, confirmLabel, pending, onCancel, onConfirm }: {
    title: string; body: ReactNode; cancelLabel: string; confirmLabel: string; pending: boolean; onCancel(): void; onConfirm(): Promise<void>;
}) {
    const { ConfirmDialog } = studioAdminKit.components;
    return <ConfirmDialog open title={title} body={body} confirmLabel={confirmLabel} cancelLabel={cancelLabel} disabled={pending}
        actionAccessibleNames={{ confirm: confirmLabel, cancel: cancelLabel }} agentMayConfirm={false} onConfirm={onConfirm} onCancel={onCancel} />;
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
    const { Glyph, EmptyState, PageHeading, PageDialog, useT } = pdfUiSlots({ ...scope, t: (key: string) => copy?.[key] ?? scope.t(key) });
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
        mutateNote: bridge.mutate,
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
