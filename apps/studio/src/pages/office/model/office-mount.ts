import { currentRoute } from '../../../shared/ui/route-location.js';
import type { MountedOffice, OnSaveFailed } from './browser.js';
import { exported } from './office-module.js';
import { officeDeclaredPieces, officePageAsset } from './office-assets.js';
import { officePieceRoute, type pieceInvoke, type OfficePiece, type PieceAdapter, type PieceConnection, type PieceRoute } from './office-piece.js';

type MountPiece = (target: { root: HTMLElement; invoke: ReturnType<typeof pieceInvoke.implementAsync> }, options: {
    locale?: string; initial: PieceRoute; disabledPieces: string[]; loaders: Record<string, () => Promise<PieceAdapter>>; onSaveFailed?: OnSaveFailed;
}) => MountedOffice;

export async function mountOfficePiece(input: PieceConnection & { root: HTMLElement; piece: OfficePiece; locale?: string; onSaveFailed?: OnSaveFailed }) {
    const entry = officePageAsset({ assets: input.page.assets, module: 'ui/office' });
    if (!entry) throw new Error('The Office fragment does not declare its entry module.');
    const mount = exported<MountPiece>({ module: await input.host.importModule({ path: entry }), name: 'mountOffice' });
    const { piece } = input;
    const adapter = await loadPiece(input);
    const initial = officePieceRoute({ piece, hash: currentRoute() });
    const declaredPieces = officeDeclaredPieces({ assets: input.page.assets });
    return mount({ root: input.root, invoke: adapter.invoke }, {
        locale: input.locale, onSaveFailed: input.onSaveFailed, initial, disabledPieces: declaredPieces.filter(name => name !== initial.piece),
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
    if (input.piece === 'notes') {
        const { connectNotes } = await import('./office-notes.js');
        return connectNotes(input);
    }
    const { connectDocs } = await import('./office-docs.js');
    return connectDocs(input);
}

