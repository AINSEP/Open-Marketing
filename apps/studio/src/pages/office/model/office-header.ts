import type { IconName } from '@jini-ai/ui';
import type { OfficeProblem } from './office-problem.hooks.js';

/** Jini has no undo icon, so the tab row draws that one itself. */
export type OfficeIcon = IconName | 'undo';
export type OfficeHeaderAction = { id: string; label: string; icon: OfficeIcon; disabled?: boolean; run(): void };
/** What the open file puts in the tab row above its editor. */
export type OfficeHeader = {
    title: string;
    icons: OfficeHeaderAction[];
    menu: OfficeHeaderAction[];
    /** Present when this editor can rename the open file. */
    rename?: (required: { title: string }) => void;
    message?: string;
    /** A tab-row command that failed. The app shows it in a toast. */
    problem?: OfficeProblem;
};
export type PublishHeader = (header: OfficeHeader) => void;

type PageButton = { id: string; icon: OfficeIcon; selector: string; group: 'icons' | 'menu' };

/** Shows the page's own buttons in the tab row, so each keeps the page's wording, state and behaviour. */
export function mirrorPageButtons({ root, signal, title, buttons, publish }: {
    root: HTMLElement; signal: AbortSignal; title: () => string; buttons: readonly PageButton[]; publish: PublishHeader;
}) {
    let shown = '';
    const update = () => {
        const present = buttons.flatMap(button => pageButton({ root, ...button }));
        const state = JSON.stringify([title(), present.map(({ id, label, disabled }) => [id, label, disabled])]);
        if (state === shown || signal.aborted) return;
        shown = state;
        publish({ title: title(), icons: present.filter(item => item.group === 'icons'), menu: present.filter(item => item.group === 'menu') });
    };
    const view = root.ownerDocument.defaultView;
    if (!view) return () => undefined;
    const observer = new view.MutationObserver(update);
    observer.observe(root, { subtree: true, childList: true, attributes: true, attributeFilter: ['hidden', 'disabled', 'aria-label'] });
    update();
    return () => observer.disconnect();
}

/** A button the page hides cannot be used now, so it is left out of the row. */
function pageButton({ root, id, icon, selector, group }: PageButton & { root: HTMLElement }) {
    const button = root.querySelector<HTMLButtonElement>(selector);
    if (!button || button.closest('[hidden]')) return [];
    return [{ id, icon, group, label: button.textContent?.trim() || (button.getAttribute('aria-label') ?? ''), disabled: button.disabled, run: () => button.click() }];
}
