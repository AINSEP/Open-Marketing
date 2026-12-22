import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import type { Outcome } from '@open-marketing/contracts';
import type { StudioApiPort, StudioRuntime } from '../../../shared/api/index.js';
import { watchChatWrites } from '../../../shared/api/plugin-page.js';
import type { PluginPageChat } from '../../../shared/api/plugin-page.js';
import { currentRoute } from '../../../shared/ui/route-location.js';
import type { OfficePiece } from './office-piece.js';
import { mountOfficePiece } from './office-mount.js';
import { officePageAsset } from './office-assets.js';
import { mountSlidesPage } from './browser.js';
import type { MountedOffice, StudioOfficeHost } from './browser.js';
import { deckDeletion, deckWrites, officeBroken, officeFailure, officeInvoke, officeRoute, officeUnavailable, type OfficeView } from './office.js';

export interface OfficePageProps {
    readonly piece?: OfficePiece;
    readonly api: StudioApiPort;
    readonly runtime: StudioRuntime;
    readonly session: PluginPageChat;
    readonly host?: StudioOfficeHost;
    /** Changes when add-ons change, so switching the plugin on reopens the page without a reload. */
    readonly revision?: number;
    readonly locale?: string;
}
type OpenInput = Omit<OfficePageProps, 'revision'> & { container: HTMLElement; signal: AbortSignal; release: (() => void)[] };

/** Mount the plugin fragment once per page visit. Jini's page follows the deck address in the URL by itself. */
export function useOfficePage(props: OfficePageProps) {
    const container = useRef<HTMLDivElement>(null);
    const [view, setView] = useState<OfficeView>({ kind: 'loading' });
    const { api, runtime, session, host, revision, locale, piece } = props;
    const address = useSyncExternalStore(piece ? watchOfficeAddress : ignoreOfficeAddress, piece ? currentRoute : emptyOfficeAddress);
    useEffect(() => {
        const element = container.current;
        if (!element) return;
        const controller = runtime.abort();
        const release: (() => void)[] = [];
        let mounted: MountedOffice | undefined;
        setView({ kind: 'loading' });
        void openOffice({ api, runtime, session, locale, host, piece, container: element, signal: controller.signal, release })
            .catch((error: unknown) => officeBroken({ message: error instanceof Error ? error.message : String(error) }))
            .then(result => {
                if (controller.signal.aborted) { if (result.ok) result.value.destroy(); return; }
                if (!result.ok) { setView(officeFailure({ error: result.error })); return; }
                mounted = result.value;
                setView({ kind: 'ready' });
            });
        return () => { controller.abort(); mounted?.destroy(); for (const remove of release) remove(); element.replaceChildren(); };
    }, [api, runtime, session, host, revision, locale, piece, address]);
    return { container, view };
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
    if (!page.ok) return page;
    if (input.piece) {
        const stylesheet = page.value.assets.find(path => path.endsWith('/ui/styles.css'));
        if (stylesheet) input.release.push(await host.loadStylesheet({ path: stylesheet, signal }));
        const root = host.render({ container: input.container, html: page.value.html });
        if (!root) return officeBroken({ message: 'The Office fragment has no Office section' });
        const mounted = await mountOfficePiece({ ...input, host, root, page: page.value, piece: input.piece });
        await mounted.ready;
        return { ok: true, value: mounted };
    }
    const { assets, html } = page.value;
    const entry = officePageAsset({ assets, module: 'ui/office' });
    const slides = officePageAsset({ assets, module: 'slides/page' });
    if (!entry || !slides) return officeBroken({ message: 'The Office page declares no Slides page' });
    for (const path of assets.filter(asset => asset.endsWith('.css'))) input.release.push(await host.loadStylesheet({ path, signal }));
    const root = host.render({ container: input.container, html });
    if (!root) return officeBroken({ message: 'The Office fragment has no Office section' });
    const mounted = await mountSlidesPage({
        host, assets, entry, slides, root, locale: input.locale, route: officeRoute({ hash: currentRoute() }),
        invoke: officeInvoke({ api, runtime, officeCommand: api.officeCommand, signal }),
        library: { deleteDeck: deckDeletion({ api, runtime, signal }) },
        onChanged: ({ listener }) => watchChatWrites({ session, changes: deckWrites, refresh: listener }),
    });
    await mounted.ready;
    return { ok: true, value: mounted };
}
