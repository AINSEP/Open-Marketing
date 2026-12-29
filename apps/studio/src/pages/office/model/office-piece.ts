import type { OfficeCommand, OfficePage, Outcome } from '@open-marketing/contracts';
import { boundedJsonSchema } from '@open-marketing/contracts';
import { z } from 'zod';
import type { StudioApiPort, StudioRuntime } from '../../../shared/api/index.js';
import { goToRoute } from '../../../shared/ui/route-location.js';
import type { PluginPageChat } from '../../../shared/api/plugin-page.js';
import { exported, type OfficeTranslation, type StudioOfficeHost } from './office-module.js';
import { officePageAsset } from './office-assets.js';
import { officeValue } from './office.js';
import type { SheetChartSource } from './office-sheet-charts.js';
import type { PublishHeader } from './office-header.js';

const officePaths = { docs: '/docs', spreadsheet: '/spreadsheets', pdf: '/pdf', notes: '/notes' } as const;
export type OfficePiece = keyof typeof officePaths;
/** The pieces whose open files share the tab row. */
export type FilePiece = Exclude<OfficePiece, 'notes'>;
export type PieceRoute = { piece: string; view: 'list' | 'editor' | 'viewer' | 'signing'; params?: { ref: string; id?: string } };
export type PieceScope = { root: HTMLElement; route: PieceRoute; signal: AbortSignal; t: ReturnType<typeof import('@jini-ai/ui').useT> };
export type PieceAdapter = { mount(input: PieceScope & Record<string, unknown>): Promise<(() => void) | void> | (() => void) | void };
export type PieceConnection = { host: StudioOfficeHost; api: StudioApiPort; runtime: StudioRuntime; signal: AbortSignal; page: OfficePage; session: PluginPageChat;
    /** Spreadsheets only: chart plugins, the chat box and the current translation. */
    charts?: SheetChartSource; onAsk?: (input: { text: string }) => void; translate?: OfficeTranslation;
    /** Shows the open file's name and commands in the tab row above its editor. */
    onHeader?: PublishHeader };
export function officePieceRoute({ piece, hash }: { piece: OfficePiece; hash: string }): PieceRoute {
    const [route, ref, action] = hash.replace(/^#\/?/u, '').split('?')[0]!.split('/');
    const declaredPiece = officePaths[piece].slice(1);
    if (route !== declaredPiece || !ref) return { piece: declaredPiece, view: 'list' };
    const record = decodeURIComponent(ref);
    // Jini's Notes page reads its record from `id`, the other pages from `ref`.
    const params = piece === 'notes' ? { ref: record, id: record } : { ref: record };
    return { piece: declaredPiece, view: piece === 'pdf' ? (action === 'sign' ? 'signing' : 'viewer') : 'editor', params };
}

export function openOfficeRecord({ piece, ref, view }: { piece: OfficePiece; ref?: string; view?: string }) {
    goToRoute({ route: '#' + officePaths[piece] + (ref ? '/' + encodeURIComponent(ref) : '') + (view === 'signing' ? '/sign' : '') });
}

/** Both Office list callbacks must update the Studio URL before the editor mounts. */
export function officeListNavigation({ piece }: { piece: 'docs' | 'spreadsheet' }) {
    const open = z.function({ input: [z.string(), z.string(), z.object({ ref: z.string().optional() }).optional()] })
        .implement((_piece, _view, params) => openOfficeRecord({ piece, ref: params?.ref }));
    return { open, openFile: officeFileNavigation({ route: officePaths[piece] }) };
}

/** The fragment opens a named file through the same address a reload reads. */
export function officeFileNavigation({ route }: { route: '/docs' | '/spreadsheets' | '/slides' }) {
    return z.function({ input: [z.object({ ref: z.string() })] })
        .implement(({ ref }) => goToRoute({ route: '#' + route + '/' + encodeURIComponent(ref) }));
}

export async function importOfficePage<T>({ host, page, piece, name }: Pick<PieceConnection, 'host' | 'page'> & { piece: OfficePiece; name: string }) {
    const path = officePageAsset({ assets: page.assets, module: officePaths[piece].slice(1) + '/page' });
    if (!path) throw new Error('The Office fragment does not declare the ' + piece + ' page.');
    return exported<T>({ module: await host.importModule({ path }), name });
}

export async function readOfficePiece({ api, signal, name, input = {} }: Pick<PieceConnection, 'api' | 'signal'> & { name: OfficeCommand['name']; input?: Record<string, unknown> }) {
    if (!api.officeCommand) throw failure({ code: 'missing-capability', message: 'This Studio has no connection for opening Office files.' });
    return officeValue({ reply: requireValue({ result: await api.officeCommand({ name, input, signal }) }) });
}

const fileList = z.object({ items: z.array(z.object({ id: z.string(), title: z.string(), revision: z.number(), trashed: z.boolean(), updatedAt: z.number().optional() })) });
export async function listOfficeFiles({ connection, name, query }: { connection: Pick<PieceConnection, 'api' | 'signal'>; name: 'doc.list' | 'sheet.list'; query: unknown }) {
    return fileList.parse(await readOfficePiece({ ...connection, name, input: z.record(z.string(), z.unknown()).parse(query) })).items;
}

/** Leaving a page must not cancel a save, so writes get a signal that the page's own cleanup never aborts. */
export function lastingSignal({ runtime }: Pick<PieceConnection, 'runtime'>): AbortSignal {
    return runtime.abort().signal;
}

/** Jini's pages call invoke(name, input, options) positionally. */
export const pieceInvoke = z.function({ input: [z.string(), z.unknown(), z.unknown().optional()], output: z.unknown() });

type OfficeToolName =
    | 'om_doc_accept' | 'om_doc_create' | 'om_doc_duplicate' | 'om_doc_edit' | 'om_doc_export' | 'om_doc_import_files'
    | 'om_doc_rename' | 'om_doc_restore' | 'om_doc_trash' | 'om_doc_undo'
    | 'om_sheet_accept' | 'om_sheet_create' | 'om_sheet_export' | 'om_sheet_import'
    | 'om_sheet_undo' | 'om_sheet_write_cells' | 'om_sheet_rename' | 'om_sheet_duplicate' | 'om_sheet_trash' | 'om_sheet_restore'
    | 'om_pdf_fill' | 'om_pdf_reorder_pages' | 'om_pdf_rotate_pages' | 'om_media_trash' | 'om_media_update_details'
    | 'om_note_create' | 'om_note_update' | 'om_note_trash' | 'om_note_restore';

export async function runOfficeTool({ api, runtime, signal, name, input }: Pick<PieceConnection, 'api' | 'runtime' | 'signal'> & { name: OfficeToolName; input: unknown }) {
    const operations = api.toolOperations;
    if (!operations) throw failure({ code: 'missing-capability', message: 'This Studio has no connection for changing Office files.' });
    const json = boundedJsonSchema.safeParse(JSON.parse(JSON.stringify(input)));
    if (!json.success) throw failure({ code: 'invalid-data', message: json.error.issues[0]!.message });
    return requireValue({ result: await operations.run({ api, runtime, signal, name, input: json.data, schema: z.unknown(), target: runtime.ids.next({}) }) });
}

export function requireValue<T>({ result }: { result: Outcome<T> }): T {
    if (!result.ok) throw failure(result.error);
    return result.value;
}

export function failure({ code, message }: { code: string; message: string }) {
    return Object.assign(new Error(message), { code });
}

export function downloadOfficeFile({ file, root }: { file: unknown; root: HTMLElement }) {
    const { path, name } = z.object({ path: z.string().regex(/^\/api\/media\/[A-Za-z0-9_-]+\/content$/u), name: z.string() }).parse(file);
    const link = root.ownerDocument.createElement('a');
    link.href = path;
    link.download = name;
    link.click();
}

export function officeAction({ root, label, run }: { root: HTMLElement; label: string; run(): void }) {
    const button = root.ownerDocument.createElement('button');
    button.type = 'button';
    button.textContent = label;
    button.addEventListener('click', run);
    return button;
}

/** With nothing in the Library, an empty list and a dead button only look broken: leave both out. */
export function officeImport({ root, source, label, run }: {
    root: HTMLElement; source: { wrapper: HTMLElement; select: HTMLSelectElement }; label: string; run(): void;
}) {
    if (source.select.options.length === 0) return [];
    const group = root.ownerDocument.createElement('div');
    group.className = 'om-office__import';
    group.append(source.wrapper, officeAction({ root, label, run }));
    return [group];
}

export async function officeLibraryPicker({ root, label, connection, kind }: {
    root: HTMLElement; label: string; connection: Pick<PieceConnection, 'api' | 'signal'>; kind: 'word' | 'sheet' | 'pdf';
}) {
    const wrapper = root.ownerDocument.createElement('label');
    const select = root.ownerDocument.createElement('select');
    const page = z.object({ items: z.array(z.object({ id: z.string(), name: z.string() })), cursor: z.string().nullable() });
    let cursor: string | undefined;
    do {
        const listing = page.parse(await readOfficePiece({ ...connection, name: 'office.library', input: { kind, cursor } }));
        for (const { id, name } of listing.items) {
            const option = root.ownerDocument.createElement('option');
            option.value = id;
            option.textContent = name;
            select.append(option);
        }
        cursor = listing.cursor ?? undefined;
    } while (cursor && !connection.signal.aborted);
    wrapper.append(label, select);
    return { wrapper, select };
}
