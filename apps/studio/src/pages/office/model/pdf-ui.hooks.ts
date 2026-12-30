import { z } from 'zod';
import { describeError, useLibraryAction } from './office-library.hooks.js';
import type { PieceScope } from './office-piece.js';

const noop = () => undefined;
const emptyAttributes = () => ({});
/** Jini's drop area is shown as this page's upload button, so it is named like one. */
const copy: Record<string, string> = { 'Drop PDFs here': 'Upload PDFs' };

/** The translator these slots hand out. It is a plain function, for code that is not a component. */
export function slotTranslate({ t }: Pick<PieceScope, 't'>) {
    return z.function({ input: [z.string(), z.record(z.string(), z.union([z.string(), z.number()])).optional()] })
        .implement((key, values) => t(copy[key] ?? key).replace(/\{([^}]+)\}/gu, (match, name: string) => String(values?.[name] ?? match)));
}

export function pdfUiBindings({ root, t }: PieceScope) {
    const locale = root.ownerDocument.documentElement.lang || 'en';
    const translate = slotTranslate({ t });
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
