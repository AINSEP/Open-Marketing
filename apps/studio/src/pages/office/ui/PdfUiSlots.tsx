import { type ComponentProps, type ReactNode } from 'react';
import { RemixIcon } from '@jini-ai/ui';
import { useNativeDialog } from '@jini-ai/ui-kit/react/native';
import { DialogClose } from '../../../shared/ui/index.js';
import { pdfUiBindings } from '../model/pdf-ui.hooks.js';
import type { PieceScope } from '../model/office-piece.js';

function Glyph({ name, size, className }: { name: string; size?: number; className?: string }) {
    return <RemixIcon name={name} size={size} className={className} />;
}

/**
 * Jini's page always draws a toggle for sharing a PDF with the assistant and offers no way to leave it out.
 * The assistant already reads every Library PDF, so this slot omits that one control, known by its icon.
 */
export function IconButton({ label, icon, ...props }: Omit<ComponentProps<'button'>, 'type'> & { label: string; icon: string }) {
    if (icon.startsWith('sparkling-2-')) return null;
    return <button {...props} className={['om-icon-button', props.className].filter(Boolean).join(' ')} type="button" aria-label={label} title={label}><Glyph name={icon} size={16} /></button>;
}

/**
 * Jini's drop area is shown as the upload button beside the search box (office-lists.css).
 * Jini's description and its add button only repeat that, so this slot draws the title alone.
 */
function PageHeading({ title }: { title: string; description?: string; actions?: ReactNode }) {
    return <header className="om-office__controls"><h2>{title}</h2></header>;
}

function EmptyState({ title, hint, action }: { title: string; hint?: string; action?: ReactNode }) {
    return <div role="status"><strong>{title}</strong>{hint && <p>{hint}</p>}{action}</div>;
}

function PageDialog({ title, close, children }: { title: string; close(): void; children: ReactNode }) {
    const modal = useNativeDialog({ open: true, title, className: 'om-office__dialog', onClose: close });
    return <dialog {...modal.props}><h2 id={modal.titleId}>{title}</h2><DialogClose onClose={close} />{children}</dialog>;
}

/** Jini also passes a `summary` of signing progress with its own buttons. It is ignored until signing is turned on.
 * TODO: replace with Jini's "signing off" setting (planned for 0.7.47). */
function ViewerSheet({ children, open, onOpen, onClose, content }: {
    children: ReactNode; open: boolean; onOpen(): void; onClose(): void; content?: ReactNode;
}) {
    return <div className="om-office__pdf-sheet">
        {children}
        <aside><button aria-expanded={open} type="button" onClick={open ? onClose : onOpen}>PDF fields</button>
            {open && content}</aside>
    </div>;
}

export function pdfUiSlots(scope: PieceScope) {
    return { Glyph, IconButton, PageHeading, EmptyState, PageDialog, ViewerSheet, ...pdfUiBindings(scope) };
}
