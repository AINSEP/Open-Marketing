import { pagePluginOff } from '../../../shared/api/installed-addons.hooks.js';
import officePlugin from '@jini-ai/agent-plugins/office' with { type: 'json' };
import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { useT } from '@jini-ai/ui';
import type { Outcome } from '@open-marketing/contracts';
import type { StudioApiPort, StudioRuntime } from '../../../shared/api/index.js';
import { watchChatWrites } from '../../../shared/api/plugin-page.js';
import type { PluginPageChat } from '../../../shared/api/plugin-page.js';
import { currentRoute } from '../../../shared/ui/route-location.js';
import type { OfficePiece } from './office-piece.js';
import type { OfficeHeader, PublishHeader } from './office-header.js';
import type { SheetChartSource } from './office-sheet-charts.js';
import { defaultSiteChartProvider, type StudioChartHost } from '../../../features/chart-providers/index.js';
import { mountOfficePiece } from './office-mount.js';
import { officePageAsset } from './office-assets.js';
import type { OfficeTranslation } from './office-module.js';
import { mountSlidesPage } from './browser.js';
import { openImportedFiles, slidesLibrary, slidesNotice } from './office-slides-library.js';
import type { MountedOffice, OnSaveFailed, StudioOfficeHost } from './browser.js';
import { deckDeletion, deckWrites, saveFailureText, officeBroken, officeFailure, officeInvoke, officeRoute, officeUnavailable, type OfficeSaveFailure, type OfficeView } from './office.js';

export interface OfficePageProps {
    readonly piece?: OfficePiece;
    readonly api: StudioApiPort;
    readonly runtime: StudioRuntime;
    readonly session: PluginPageChat;
    readonly host?: StudioOfficeHost;
    /** Changes when add-ons change, so switching the plugin on reopens the page without a reload. */
    readonly revision?: number;
    /** Chart plugins and the person's chart renderer choice, for charts in a spreadsheet. */
    readonly chartHost?: StudioChartHost;
    readonly siteProvider?: string;
    /** Puts text in the chat box and opens the chat. Keep it stable or wrap it: it must not reopen the page. */
    readonly onAsk?: (input: { text: string }) => void;
    readonly locale?: string;
    /** Reports edits that failed to save after the owner left the page. Keep it stable: a new function reopens the page. */
    readonly onSaveFailed?: OnSaveFailed;
}
type OpenInput = Omit<OfficePageProps, 'revision'> & { container: HTMLElement; signal: AbortSignal; release: (() => void)[]; translate: OfficeTranslation; charts?: SheetChartSource; onHeader: PublishHeader };

/** Mount the plugin fragment once per page visit. Jini's page follows the deck address in the URL by itself. */
export function useOfficePage(props: OfficePageProps) {
    const container = useRef<HTMLDivElement>(null);
    const [view, setView] = useState<OfficeView>({ kind: 'loading' });
    // Kept with its address, so one file's commands are never shown on the next one while it loads.
    const [shown, setShown] = useState<{ address: string; header: OfficeHeader } | null>(null);
    const { api, runtime, session, host, revision, locale, piece, onSaveFailed, chartHost, siteProvider } = props;
    const ask = useRef(props.onAsk);
    ask.current = props.onAsk;
    const [attempt, setAttempt] = useState(0);
    const retry = useCallback(() => setAttempt(count => count + 1), []);
    const t = useT();
    const translate = useRef(t);
    translate.current = t;
    const address = useSyncExternalStore(piece ? watchOfficeAddress : ignoreOfficeAddress, piece ? currentRoute : emptyOfficeAddress);
    const addressNow = useRef(address);
    addressNow.current = address;
    useEffect(() => {
        const element = container.current;
        if (!element) return;
        const shownAt = addressNow.current;
        const controller = runtime.abort();
        const release: (() => void)[] = [];
        setView({ kind: 'loading' });
        setShown(null);
        void openOffice({ api, runtime, session, locale, host, piece, onSaveFailed, container: element, signal: controller.signal, release, translate,
            onHeader: header => { if (!controller.signal.aborted) setShown({ address: shownAt, header }); },
            charts: chartHost ? { host: chartHost, siteProvider: siteProvider || defaultSiteChartProvider } : undefined,
            onAsk: ask.current && (input => ask.current?.(input)) })
            .catch((error: unknown) => officeBroken({ message: error instanceof Error ? error.message : String(error) }))
            .then(async result => {
                if (controller.signal.aborted) return;
                if (!result.ok) {
                    const off = await pagePluginOff({ api, signal: controller.signal, id: officePlugin.name, error: result.error });
                    if (controller.signal.aborted) return;
                    setView(officeFailure({ error: result.error, off }));
                    return;
                }
                setView({ kind: 'ready' });
            });
        return () => { controller.abort(); for (const remove of release.reverse()) remove(); element.replaceChildren(); };
    }, [api, runtime, session, host, revision, locale, piece, address, onSaveFailed, chartHost, siteProvider, attempt]);
    return { container, view, address, header: shown?.address === address ? shown.header : null, retry };
}

/** The app shows this notice, because the Office page is gone by the time a save made on leaving can fail. */
export function useOfficeSaveNotice() {
    const t = useT();
    const [failure, setFailure] = useState<OfficeSaveFailure | null>(null);
    const notice = failure && { message: saveFailureText({ failure, t }), dismiss: () => setFailure(null) };
    return { notice, onSaveFailed: setFailure };
}

const watchOfficeAddress: Parameters<typeof useSyncExternalStore>[0] = listener => {
    window.addEventListener('hashchange', listener);
    return () => window.removeEventListener('hashchange', listener);
};
const ignoreOfficeAddress = () => () => undefined;
const emptyOfficeAddress = () => '';

async function openOffice(input: OpenInput): Promise<Outcome<MountedOffice>> {
    const { api, host, runtime, session, signal } = input;
    if (!host || !api.officePage || !api.officeCommand) return officeUnavailable({ message: 'This Studio has no Office page connection' });
    const page = await api.officePage({ signal });
    signal.throwIfAborted();
    if (!page.ok) return page;
    const loadStylesheet = async ({ path }: { path: string }) => {
        const remove = await host.loadStylesheet({ path, signal });
        if (signal.aborted) remove();
        else input.release.push(remove);
        signal.throwIfAborted();
    };
    if (input.piece) {
        const stylesheet = page.value.assets.find(path => path.endsWith('/ui/styles.css'));
        if (stylesheet) await loadStylesheet({ path: stylesheet });
        signal.throwIfAborted();
        const root = host.render({ container: input.container, html: page.value.html });
        if (!root) return officeBroken({ message: 'The Office fragment has no Office section' });
        const mounted = await mountOfficePiece({ ...input, host, root, page: page.value, piece: input.piece });
        return readyOffice({ ...input, mounted });
    }
    const { assets, html } = page.value;
    const entry = officePageAsset({ assets, module: 'ui/office' });
    const slides = officePageAsset({ assets, module: 'slides/page' });
    if (!entry || !slides) return officeBroken({ message: 'The Office page declares no Slides page' });
    for (const path of assets.filter(asset => asset.endsWith('.css'))) await loadStylesheet({ path });
    signal.throwIfAborted();
    const root = host.render({ container: input.container, html });
    if (!root) return officeBroken({ message: 'The Office fragment has no Office section' });
    input.release.push(openImportedFiles({ root }));
    const mounted = await mountSlidesPage({
        files: slidesLibrary({ connection: { api, signal, session }, translate: input.translate,
            report: slidesNotice({ container: input.container }) }),
        host, assets, entry, slides, root, locale: input.locale, onSaveFailed: input.onSaveFailed, route: officeRoute({ hash: currentRoute() }),
        invoke: officeInvoke({ api, runtime, officeCommand: api.officeCommand, signal }),
        deleteDeck: deckDeletion({ api, runtime, signal }),
        onChanged: ({ listener }) => watchChatWrites({ session, changes: deckWrites, refresh: listener }),
    });
    return readyOffice({ ...input, mounted });
}

async function readyOffice({ mounted, signal, release }: Pick<OpenInput, 'signal' | 'release'> & { mounted: MountedOffice }): Promise<Outcome<MountedOffice>> {
    let destroyed = false;
    const destroy = () => {
        if (destroyed) return;
        destroyed = true;
        mounted.destroy();
    };
    if (signal.aborted) destroy();
    else release.push(destroy);
    try {
        await mounted.ready;
        signal.throwIfAborted();
        return { ok: true, value: mounted };
    } catch (error) {
        destroy();
        throw error;
    }
}
