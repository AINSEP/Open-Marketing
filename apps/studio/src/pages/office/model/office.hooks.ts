import { useEffect, useRef, useState } from 'react';
import type { Outcome } from '@open-marketing/contracts';
import type { StudioApiPort, StudioRuntime } from '../../../shared/api/index.js';
import { watchChatWrites } from '../../../shared/api/plugin-page.js';
import type { PluginPageChat } from '../../../shared/api/plugin-page.js';
import { currentRoute } from '../../../shared/ui/route-location.js';
import { mountSlidesPage } from './browser.js';
import type { MountedOffice, StudioOfficeHost } from './browser.js';
import { deckDeletion, deckWrites, officeBroken, officeFailure, officeInvoke, officeRoute, officeUnavailable, type OfficeView } from './office.js';

export interface OfficePageProps {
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
    const { api, runtime, session, host, revision, locale } = props;
    useEffect(() => {
        const element = container.current;
        if (!element) return;
        const controller = runtime.abort();
        const release: (() => void)[] = [];
        let mounted: MountedOffice | undefined;
        setView({ kind: 'loading' });
        void openOffice({ api, runtime, session, locale, host, container: element, signal: controller.signal, release })
            .catch((error: unknown) => officeBroken({ message: error instanceof Error ? error.message : String(error) }))
            .then(result => {
                if (controller.signal.aborted) { if (result.ok) result.value.destroy(); return; }
                if (!result.ok) { setView(officeFailure({ error: result.error })); return; }
                mounted = result.value;
                setView({ kind: 'ready' });
            });
        return () => { controller.abort(); mounted?.destroy(); for (const remove of release) remove(); element.replaceChildren(); };
    }, [api, runtime, session, host, revision, locale]);
    return { container, view };
}

async function openOffice(input: OpenInput): Promise<Outcome<MountedOffice>> {
    const { api, host, runtime, session, signal } = input;
    if (!host || !api.officePage || !api.officeCommand) return officeUnavailable({ message: 'This Studio has no Office page connection' });
    const page = await api.officePage({ signal });
    if (!page.ok) return page;
    const { assets, html } = page.value;
    const entry = assets.find(path => path.endsWith('/ui/office.mjs'));
    const slides = assets.find(path => path.endsWith('/slides/page.mjs'));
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
