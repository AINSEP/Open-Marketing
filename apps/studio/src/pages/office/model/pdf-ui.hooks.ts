import { useState } from 'react';
import { z } from 'zod';
import type { PieceScope } from './office-piece.js';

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

export function pdfUiBindings({ root, t }: PieceScope) {
    const locale = root.ownerDocument.documentElement.lang || 'en';
    const translate = z.function({ input: [z.string(), z.record(z.string(), z.union([z.string(), z.number()])).optional()] })
        .implement((key, values) => t(key).replace(/\{([^}]+)\}/gu, (match, name: string) => String(values?.[name] ?? match)));
    return {
        useT: () => translate, useFormats: () => ({
            t: translate, locale, number: z.function({ input: [z.number(), z.custom<Intl.NumberFormatOptions>().optional()] })
                .implement((value, options) => new Intl.NumberFormat(locale, options).format(value)),
            date: z.function({ input: [z.union([z.number(), z.date()]), z.custom<Intl.DateTimeFormatOptions>().optional()] })
                .implement((value, options) => new Intl.DateTimeFormat(locale, options).format(value)),
            list: z.function({ input: [z.array(z.string())] }).implement(values => new Intl.ListFormat(locale).format(values)),
        }),
        useLibraryAction, libraryError: describeError, diagnostic: z.function({ input: [z.string(), z.unknown(), z.unknown().optional()] }).implement(message => message),
        formatSize: ({ size }: { size: number }) => new Intl.NumberFormat(locale, { style: 'unit', unit: 'kilobyte', maximumFractionDigits: 1 }).format(size / 1000),
        importMessage: ({ imported }: { imported: number }) => translate('Imported {count} PDFs.', { count: imported }),
        pageEntity: emptyAttributes, pageTab: emptyAttributes, selectAssistantObject: noop, clearAssistantObject: noop,
        composeForAssistant: noop, RecordBacklinks: () => null,
    };
}
