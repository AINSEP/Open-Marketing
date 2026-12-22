import { type ComponentProps, type ReactNode } from 'react';
import { RemixIcon } from '@jini-ai/ui';
import { pdfUiBindings } from '../model/pdf-ui.hooks.js';
import type { PieceScope } from '../model/office-piece.js';

function Glyph({ name, size, className }: { name: string; size?: number; className?: string }) {
    return <RemixIcon name={name} size={size} className={className} />;
}

export function IconButton({ label, icon, ...props }: Omit<ComponentProps<'button'>, 'type'> & { label: string; icon: string }) {
    return <button {...props} type="button" aria-label={label} title={label}><Glyph name={icon} size={16} /></button>;
}

function PageHeading({ title, description, actions }: { title: string; description?: string; actions?: ReactNode }) {
    return <header className="om-office__controls"><h2>{title}</h2>{description && <p>{description}</p>}{actions}</header>;
}

function EmptyState({ title, hint, action }: { title: string; hint?: string; action?: ReactNode }) {
    return <div role="status"><strong>{title}</strong>{hint && <p>{hint}</p>}{action}</div>;
}

function PageDialog({ title, close, children }: { title: string; close(): void; children: ReactNode }) {
    return <dialog open aria-label={title}><h2>{title}</h2><IconButton label="Close" icon="close-line" onClick={close} />{children}</dialog>;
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
