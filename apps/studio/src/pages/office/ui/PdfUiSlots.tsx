import { type ComponentProps, type ReactNode } from 'react';
import { RemixIcon } from '@jini-ai/ui';
import { pdfUiBindings } from '../model/pdf-ui.hooks.js';
import type { PieceScope } from '../model/office-piece.js';

function Glyph({ name, size, className }: { name: string; size?: number; className?: string }) {
    return <RemixIcon name={name} size={size} className={className} />;
}

/**
 * Jini's page always draws a toggle for sharing a PDF with the assistant and offers no way to leave it out.
 * The assistant already reads every Library PDF, so this slot omits that one control, known by its icon.
 */
function IconButton({ label, icon, ...props }: Omit<ComponentProps<'button'>, 'type'> & { label: string; icon: string }) {
    if (icon.startsWith('sparkling-2-')) return null;
    return <button {...props} type="button" aria-label={label} title={label}><Glyph name={icon} size={16} /></button>;
}

/**
 * The drop area under the heading says what the page is for and opens the file chooser.
 * Jini's description and its add button only repeat it, so this slot draws the title alone.
 */
function PageHeading({ title }: { title: string; description?: string; actions?: ReactNode }) {
    return <header className="om-office__controls"><h2>{title}</h2></header>;
}

function EmptyState({ title, hint, action }: { title: string; hint?: string; action?: ReactNode }) {
    return <div role="status"><strong>{title}</strong>{hint && <p>{hint}</p>}{action}</div>;
}

function PageDialog({ title, close, children }: { title: string; close(): void; children: ReactNode }) {
    return <dialog open aria-label={title}><h2>{title}</h2><IconButton label="Close" icon="close-line" onClick={close} />{children}</dialog>;
}

function ViewerSheet({ children, open, onOpen, onClose, content, summary }: {
    children: ReactNode; open: boolean; onOpen(): void; onClose(): void; content?: ReactNode; summary?: ReactNode;
}) {
    return <div className="om-office__pdf-sheet">
        {children}
        <aside><button aria-expanded={open} type="button" onClick={open ? onClose : onOpen}>{summary ?? 'PDF fields'}</button>
            {open && content}</aside>
    </div>;
}

export function pdfUiSlots(scope: PieceScope) {
    return { Glyph, IconButton, PageHeading, EmptyState, PageDialog, ViewerSheet, ...pdfUiBindings(scope) };
}
