import { useLayoutEffect, useRef, useState } from 'react';
import { pageTabHandle } from '../../../shared/ui/index.js';
import type { ShareDialogInput } from './media-share.hooks.js';

type Item = ShareDialogInput['item'];
export type ShareTarget = { item: Item; element: HTMLElement };
const panelHandle = ({ id }: { id: 'library' | 'trash' }) =>
    '[data-agent-element="' + pageTabHandle({ page: 'media-library', kind: 'panel', id }) + '"]:not([hidden])';
const library = panelHandle({ id: 'library' });
const trash = panelHandle({ id: 'trash' });
const card = '[data-jini-part="media.card"][data-media-id]';
const lightbox = '[data-jini-part="media.lightbox"]';
const mediaContent = '[src^="/api/media/"], a[href^="/api/media/"]';

function cardTarget({ element, active }: { element: HTMLElement; active: boolean }): ShareTarget | undefined {
    const row = element.closest<HTMLElement>(card);
    const id = row?.dataset.mediaId;
    return id ? { item: { id, active, title: row?.querySelector('h3')?.textContent ?? '' }, element } : undefined;
}
function lightboxTarget({ element, active }: { element: HTMLElement; active: boolean }): ShareTarget | undefined {
    const preview = element.querySelector(mediaContent);
    const url = preview?.getAttribute('src') ?? preview?.getAttribute('href') ?? '';
    const match = /^\/api\/media\/([^/]+)\/content$/.exec(url);
    if (match) return { item: { id: decodeURIComponent(match[1]), active, title: element.querySelector('h2')?.textContent ?? '' }, element };
}
function targets({ node }: { node: HTMLElement }): ShareTarget[] {
    const activePanel = node.querySelector(library);
    const panel = activePanel ?? node.querySelector(trash);
    if (!panel) return [];
    const active = activePanel !== null;
    const cards = Array.from(panel.querySelectorAll<HTMLElement>(card + ' .jini-media-card-meta'));
    const result = cards.flatMap(element => cardTarget({ element, active }) ?? []);
    const preview = panel.querySelector<HTMLElement>(lightbox + '[open]');
    const action = preview && lightboxTarget({ element: preview, active });
    if (action) result.push(action);
    return result;
}
function sameTargets({ previous, next }: { previous: ShareTarget[]; next: ShareTarget[] }): boolean {
    return previous.length === next.length && previous.every((entry, index) => entry.element === next[index].element
        && entry.item.id === next[index].item.id && entry.item.title === next[index].item.title && entry.item.active === next[index].item.active);
}

/** Admin Media 0.7.5 has no host action prop. Anchor Share to the visible gallery and its lightbox. */
export function useMediaSharing({ enabled }: { enabled: boolean }) {
    const host = useRef<HTMLDivElement>(null);
    const [actions, setActions] = useState<ShareTarget[]>([]);
    const [active, setActive] = useState<Item>();
    useLayoutEffect(() => {
        const node = host.current;
        if (!node || !enabled) return;
        const sync = () => {
            const next = targets({ node });
            setActions(previous => sameTargets({ previous, next }) ? previous : next);
        };
        const Observer = node.ownerDocument.defaultView?.MutationObserver;
        const observer = Observer && new Observer(sync);
        observer?.observe(node, { subtree: true, childList: true, characterData: true,
            attributes: true, attributeFilter: ['open', 'hidden', 'src', 'href'] });
        sync();
        return () => observer?.disconnect();
    }, [enabled]);
    return { host, actions: enabled ? actions : [], active: enabled ? active : undefined, open: setActive, close: () => setActive(undefined) };
}
