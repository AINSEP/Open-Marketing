import type { OfficeCommand, OfficePage, Outcome } from '@open-marketing/contracts';
import { boundedJsonSchema } from '@open-marketing/contracts';
import { z } from 'zod';
import type { StudioApiPort, StudioRuntime } from '../../../shared/api/index.js';
import { currentRoute, goToRoute } from '../../../shared/ui/route-location.js';
import { exported, type MountedOffice, type StudioOfficeHost } from './browser.js';
import { officeValue } from './office.js';

const officePaths = { docs: '/docs', spreadsheet: '/spreadsheets', pdf: '/pdf' } as const;
export type OfficePiece = keyof typeof officePaths;
export type PieceRoute = { piece: string; view: 'list' | 'editor' | 'viewer' | 'signing'; params?: { ref: string } };
export type PieceScope = { root: HTMLElement; route: PieceRoute; signal: AbortSignal; t(key: string): string };
export type PieceAdapter = { mount(input: PieceScope & Record<string, unknown>): Promise<(() => void) | void> | (() => void) | void };
export type PieceConnection = { host: StudioOfficeHost; api: StudioApiPort; runtime: StudioRuntime; signal: AbortSignal; page: OfficePage };
type MountPiece = (target: { root: HTMLElement; invoke(name: string): Promise<unknown> }, options: {
    locale?: string; initial: PieceRoute; disabledPieces: string[]; loaders: Record<string, () => Promise<PieceAdapter>>;
}) => MountedOffice;

export function officePageAsset({ assets, module }: { assets: readonly string[]; module: string }) {
    return assets.find(path => path.endsWith('/' + module + '.js') || path.endsWith('/' + module + '.mjs'));
}

export function officePieceRoute({ piece, hash }: { piece: OfficePiece; hash: string }): PieceRoute {
    const [route, ref, action] = hash.replace(/^#\/?/u, '').split('?')[0]!.split('/');
    const declaredPiece = officePaths[piece].slice(1);
    if (route !== declaredPiece || !ref) return { piece: declaredPiece, view: 'list' };
    return { piece: declaredPiece, view: piece === 'pdf' ? (action === 'sign' ? 'signing' : 'viewer') : 'editor', params: { ref: decodeURIComponent(ref) } };
}

export function openOfficeRecord({ piece, ref, view }: { piece: OfficePiece; ref?: string; view?: string }) {
    goToRoute({ route: '#' + officePaths[piece] + (ref ? '/' + encodeURIComponent(ref) : '') + (view === 'signing' ? '/sign' : '') });
}

export async function mountOfficePiece(input: PieceConnection & { root: HTMLElement; piece: OfficePiece; locale?: string }) {
    const entry = officePageAsset({ assets: input.page.assets, module: 'ui/office' });
    if (!entry) throw new Error('The Office fragment does not declare its entry module.');
    const mount = exported<MountPiece>({ module: await input.host.importModule({ path: entry }), name: 'mountOffice' });
    const { piece } = input;
    const adapter = await loadPiece(input);
    const initial = officePieceRoute({ piece, hash: currentRoute() });
    const declaredPieces = input.page.assets.flatMap(path => /\/([a-z-]+)\/page\.(?:js|mjs)$/u.exec(path)?.[1] ?? []);
    return mount({ root: input.root, invoke: adapter.invoke }, {
        locale: input.locale, initial, disabledPieces: declaredPieces.filter(name => name !== initial.piece),
        loaders: { [initial.piece]: async () => adapter },
    });
}

async function loadPiece(input: PieceConnection & { piece: OfficePiece }) {
    if (input.piece === 'pdf') {
        const { connectPdf } = await import('./office-pdf.js');
        return connectPdf(input);
    }
    if (input.piece === 'spreadsheet') {
        const { connectSpreadsheets } = await import('./office-spreadsheets.js');
        return connectSpreadsheets(input);
    }
    const { connectDocs } = await import('./office-docs.js');
    return connectDocs(input);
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

export async function runOfficeTool({ api, runtime, signal, name, input }: Pick<PieceConnection, 'api' | 'runtime' | 'signal'> & { name: string; input: unknown }) {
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

export function officeField({ root, label, name }: { root: HTMLElement; label: string; name: string }) {
    const wrapper = root.ownerDocument.createElement('label');
    const input = root.ownerDocument.createElement('input');
    input.name = name;
    input.maxLength = 200;
    input.required = true;
    wrapper.append(label, input);
    return { wrapper, input };
}

export function officeAction({ root, label, run }: { root: HTMLElement; label: string; run(): void }) {
    const button = root.ownerDocument.createElement('button');
    button.type = 'button';
    button.textContent = label;
    button.addEventListener('click', run);
    return button;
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
