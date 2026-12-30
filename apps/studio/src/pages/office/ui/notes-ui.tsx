import { type ComponentProps, type ReactNode } from 'react';
import { RichTextEditor } from '@jini-ai/canvas/document-editor';
import '@jini-ai/canvas/document-editor/style.css';
import type { NotesUi } from '@jini-ai/office/notes/react';
import { useConfirmOnce, useDraftChange } from '../model/notes-ui.hooks.js';
import { IconButton } from './PdfUiSlots.js';

/** Toolbar edits make no input event, so the editor's own change marks the draft unsaved too.
 * The editor's `imageSource` does not accept an explicit undefined, so the prop is left out. */
export function NoteBodyEditor({ imageSource, onChange, ...props }: ComponentProps<NotesUi['RichTextEditor']>) {
    const changed = useDraftChange({ onChange });
    const editor = { ...props, onChange: changed.onChange };
    return <div ref={changed.ref}>{imageSource ? <RichTextEditor {...editor} imageSource={imageSource} /> : <RichTextEditor {...editor} />}</div>;
}

/** Moving a note to Trash already asks with OM's approval card, so Jini's own question is answered at once. */
export function NoteConfirmation({ onConfirm }: { onConfirm(): Promise<void> }) {
    useConfirmOnce({ onConfirm });
    return null;
}

export function NoteIconButton(props: ComponentProps<NotesUi['IconButton']>) {
    return <IconButton {...props} className="jini-office-icon-button" />;
}

/** The shared PDF heading draws the title alone. Notes has its only "New note" and "Back to notes" buttons here. */
export function NotesPageHeading({ title, actions }: { title: string; actions?: ReactNode }) {
    return <header className="om-office__controls"><h2>{title}</h2>{actions}</header>;
}
