import { plannedNavigationTargetSchema, studioScreenSchema, type StudioScreen } from '@open-marketing/contracts';
import { frontmostModal, renderedOnPage } from '../../../shared/ui/page-visibility.js';

const marker = '[data-agent-selection], [data-jini-part="media.card"][data-media-id]';
const privateArea = '[data-agent-private], [data-agent-personalized], #om-chat, [data-a2ui-surface-id]';

/** Keep one canvas focus reference across a send, and resolve its publication again at capture. */
export function createScreenContext({ root }: { root: HTMLElement }) {
  const doc = root.ownerDocument;
  let focused: { element: Element; control: Element; page: string | null } | undefined;
  function publicOnCanvas({ element, canvas }: { element: Element; canvas: Element }): boolean {
    return element.closest('[data-agent-page]') === canvas && !element.closest(privateArea) && renderedOnPage({ element });
  }
  function onFocus(event: FocusEvent): void {
    const control = event.target as Element;
    const canvas = control.closest?.('[data-agent-page]');
    // The assistant is inside the canvas but its controls do not change the workspace selection.
    if (!canvas || !root.contains(canvas) || control.closest('.topbar, #om-chat')) return;
    const element = control.closest(marker);
    focused = element && publicOnCanvas({ element: control, canvas }) ? { element, control, page: canvas.getAttribute('data-agent-page') } : undefined;
  }
  doc.addEventListener('focusin', onFocus);
  /** The dock stays usable while Media's preview is open modelessly. */
  function mediaPreview({ canvas }: { canvas: Element }): Element | undefined {
    const lightboxes = Array.from(canvas.querySelectorAll('dialog[data-jini-part="media.lightbox"][open]'))
      .filter(element => publicOnCanvas({ element, canvas }));
    return lightboxes.length === 1 ? lightboxes[0] : undefined;
  }
  function selection({ canvas, page }: { canvas: Element; page: string | null }): Element | undefined {
    const dialog = frontmostModal({ doc }) ?? mediaPreview({ canvas });
    if (dialog) return dialog.closest(privateArea) ? undefined : dialog.closest('[data-agent-selection="dialog"], [data-agent-selection="lightbox"], [data-jini-part="media.lightbox"]') ?? undefined;
    const retained = focused && focused.page === page && focused.element.contains(focused.control) && publicOnCanvas({ element: focused.control, canvas }) ? focused.element : undefined;
    const addons = Array.from(canvas.querySelectorAll('[data-agent-selection="addon"]')).filter(element => publicOnCanvas({ element, canvas }));
    if (addons.length === 1) return addons[0];
    if (addons.length > 1) return addons.find(addon => addon === retained);
    const selected = canvas.querySelector('[data-selected-campaign][data-agent-selection-id]');
    if (selected && publicOnCanvas({ element: selected, canvas })) return selected;
    if (retained?.matches('[data-agent-selection="row"], [data-jini-part="media.card"]')) return retained;
  }
  return {
    read(): StudioScreen | undefined {
      const canvas = root.querySelector('[data-agent-page]');
      if (!canvas) return;
      const page = canvas.getAttribute('data-agent-page');
      // A placeholder has no work surface. Omit its optional hint so older servers can still accept the turn.
      if (plannedNavigationTargetSchema.safeParse(page).success) return;
      const tab = Array.from(canvas.querySelectorAll('[role="tab"][aria-selected="true"][data-tab-id]')).find(element => publicOnCanvas({ element, canvas }));
      const activeTab = studioScreenSchema.shape.activeTab.safeParse(tab?.getAttribute('data-tab-id')).data;
      const element = selection({ canvas, page });
      const selected = element && publicOnCanvas({ element, canvas }) ? studioScreenSchema.shape.selection.safeParse(selectionValue({ element })).data : undefined;
      return studioScreenSchema.safeParse({ page, activeTab, tab: activeTab, selection: selected }).data;
    },
    visibleItems(): { id: string; position: number }[] {
      const canvas = root.querySelector('[data-agent-page]');
      if (!canvas || frontmostModal({ doc })) return [];
      const items = new Set<string>();
      for (const element of Array.from(canvas.querySelectorAll('[data-agent-selection="row"], [data-jini-part="media.card"][data-media-id]'))) {
        if (items.size >= 100) break;
        const candidate = studioScreenSchema.shape.selection.safeParse(selectionValue({ element }));
        if (candidate.success && candidate.data && publicOnCanvas({ element, canvas })) items.add(candidate.data.id);
      }
      return [...items].map((id, position) => ({ id, position }));
    },
    dispose() { doc.removeEventListener('focusin', onFocus); focused = undefined; },
  };
}

function selectionValue({ element }: { element: Element }) {
  if (element.matches('[data-jini-part="media.lightbox"]')) {
    const src = element.querySelector('img,video')?.getAttribute('src') ?? '';
    const match = /^\/api\/media\/([^/]+)\/content$/.exec(src);
    try { return { kind: 'lightbox', id: match ? decodeURIComponent(match[1]) : undefined }; }
    catch { /* Malformed media escapes cannot identify the current lightbox. */ return undefined; }
  }
  if (element.matches('[data-jini-part="media.card"]')) return { kind: 'row', id: element.getAttribute('data-media-id') };
  return { kind: element.getAttribute('data-agent-selection'), id: element.getAttribute('data-agent-selection-id') };
}
