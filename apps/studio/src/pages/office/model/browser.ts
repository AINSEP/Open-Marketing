import { captureOfficeSave } from './office-save-guard.js';
/** Browser effects for the Slides page; main.ts injects the document, the API origin and the module loader. */
import type { slidesLibrary } from './office-slides-library.js';
import type { renderDeck } from '@jini-ai/office/slides/react';
import { createPluginPageHost } from '../../../shared/api/plugin-page.js';
import type { PluginPageBrowser } from '../../../shared/api/plugin-page.js';
import { officeDeclaredPieces } from './office-assets.js';
import { exported, type StudioOfficeHost } from './office-module.js';
import { officeFileNavigation } from './office-piece.js';
import { slidesUiSlots } from '../ui/SlidesUiSlots.js';
import type { OfficeRoute, OfficeSaveFailure, officeInvoke } from './office.js';

interface SlidesOptions { deleteDeck(required: { deckId: string; expectedRevision: number }): Promise<void>; onChanged(required: { listener: () => void }): () => void }
/** The adapter `loadSlidesPage` from `@jini-ai/agent-plugins/office/slides/page.mjs` resolves to. */
interface SlidesAdapter { mount(context: Readonly<Record<string, unknown>> & Parameters<typeof captureOfficeSave>[0]): Promise<(() => void) | undefined> }
export type OnSaveFailed = (failure: OfficeSaveFailure) => void;
interface MountedOffice { readonly ready: Promise<unknown>; destroy(): void }
/** The surface `mountOffice` from `@jini-ai/agent-plugins/office/ui/office.mjs` returns. */
type MountOffice = (target: { root: HTMLElement; invoke: ReturnType<typeof officeInvoke> }, options: {
    locale?: string; loaders: { slides(): Promise<SlidesAdapter> }; disabledPieces: readonly string[]; initial: OfficeRoute; onSaveFailed?: OnSaveFailed;
}) => MountedOffice;
/** Jini leaves the PowerPoint, PDF and PNG renderer to the app. It loads on the first export, because it is large. */
const renderStructured: typeof renderDeck = async (...request) => (await import('@jini-ai/office/slides/react')).renderDeck(...request);
type LoadSlidesPage = () => Promise<SlidesAdapter>;
const openFile = officeFileNavigation({ route: '/slides' });
export type { MountedOffice, SlidesOptions };
export type { StudioOfficeHost };

/** @example createBrowserOfficeHost({ document, runtime, baseUrl: location.origin, importModule: ({ url }) => import(url) }); */
export function createBrowserOfficeHost(browser: PluginPageBrowser): StudioOfficeHost {
    return createPluginPageHost(browser, { label: 'Office', section: 'section.jini-office', parse: ({ value }) => value });
}

/** Every Office piece the plugin ships except Slides, the only one OM has connected so far.
 * Jini leaves a disabled piece out of the page altogether, and serves each `.mjs` file under a `.js` address. */
function unconnectedPieces({ assets }: { assets: readonly string[] }): string[] {
    const pieces = officeDeclaredPieces({ assets });
    return pieces.filter(piece => piece !== 'slides');
}

/** Mount Jini's Office with its own Slides page, adding the approved delete and the refresh signal. */
export async function mountSlidesPage(required: SlidesOptions & {
    host: StudioOfficeHost; assets: readonly string[]; entry: string; slides: string; root: HTMLElement; invoke: ReturnType<typeof officeInvoke>; route: OfficeRoute; files: ReturnType<typeof slidesLibrary>; locale?: string; onSaveFailed?: OnSaveFailed;
}): Promise<MountedOffice> {
    const { host, deleteDeck, onChanged, files } = required;
    const mountOffice = exported<MountOffice>({ module: await host.importModule({ path: required.entry }), name: 'mountOffice' });
    const loadSlidesPage = exported<LoadSlidesPage>({ module: await host.importModule({ path: required.slides }), name: 'loadSlidesPage' });
    return mountOffice({ root: required.root, invoke: required.invoke }, {
        ...(required.locale ? { locale: required.locale } : {}),
        disabledPieces: unconnectedPieces(required),
        initial: required.route,
        onSaveFailed: required.onSaveFailed,
        loaders: { slides: async () => {
            const page = await loadSlidesPage();
            return { mount: context => page.mount({ ...context, ...captureOfficeSave(context), openFile, deleteDeck, onChanged, library: files.library, ui: { renderStructured, ...slidesUiSlots, ...files.ui } }) };
        } },
    });
}
