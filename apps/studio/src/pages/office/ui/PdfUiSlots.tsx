import { useState, type ComponentProps, type ReactNode } from 'react';
import { RemixIcon } from '@jini-ai/ui';
import type { PieceScope } from '../model/office-piece.js';

function Glyph({ name, size, className }: { name: string; size?: number; className?: string }) {
    return <RemixIcon name={name} size={size} className={className} />;
}

function IconButton({ label, icon, ...props }: Omit<ComponentProps<'button'>, 'type'> & { label: string; icon: string }) {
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

function ViewerSheet({ children, open, onOpen, onClose, content, summary }: {
    children: ReactNode; open: boolean; onOpen(): void; onClose(): void; content?: ReactNode; summary?: ReactNode;
}) {
    return <div className="om-office__pdf-sheet">
        {children}
        <aside><button aria-expanded={open} type="button" onClick={open ? onClose : onOpen}>{summary ?? 'PDF fields'}</button>
            {open && content}</aside>
    </div>;
}

function describeError({ error }: { error: unknown }) {
    return error instanceof Error ? error.message : String(error);
}

function useLibraryAction() {
    const [busy, setBusy] = useState(false);
    const [status, setStatus] = useState('');
    const [error, setError] = useState('');
    const run = async ({ work }: { work(): Promise<string | void> }) => {
        setBusy(true);
        setError('');
        setStatus('');
        try { setStatus(await work() ?? ''); }
        catch (reason) { setError(describeError({ error: reason })); }
        finally { setBusy(false); }
    };
    return { busy, status, error, run };
}

const noop = () => undefined;
const emptyAttributes = () => ({});

export function pdfUiSlots({ root, t }: PieceScope) {
    const locale = root.ownerDocument.documentElement.lang || 'en';
    const translate = (key: string, values?: Record<string, string | number>) => t(key).replace(/\{([^}]+)\}/gu, (match, name: string) => String(values?.[name] ?? match));
    return {
        Glyph, IconButton, PageHeading, EmptyState, PageDialog, ViewerSheet,
        useT: () => translate, useFormats: () => ({
            t: translate, locale, number: (value: number, options?: Intl.NumberFormatOptions) => new Intl.NumberFormat(locale, options).format(value),
            date: (value: number | Date, options?: Intl.DateTimeFormatOptions) => new Intl.DateTimeFormat(locale, options).format(value),
            list: (values: string[]) => new Intl.ListFormat(locale).format(values),
        }),
        useLibraryAction, libraryError: describeError, diagnostic: (message: string) => message,
        formatSize: ({ size }: { size: number }) => new Intl.NumberFormat(locale, { style: 'unit', unit: 'kilobyte', maximumFractionDigits: 1 }).format(size / 1000),
        importMessage: ({ imported }: { imported: number }) => translate('Imported {count} PDFs.', { count: imported }),
        pageEntity: emptyAttributes, pageTab: emptyAttributes, selectAssistantObject: noop, clearAssistantObject: noop,
        composeForAssistant: noop, RecordBacklinks: () => null,
    };
}
