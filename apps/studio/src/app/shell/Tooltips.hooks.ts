import { useEffect } from 'react';

/** Jini 0.6 requires explicit tooltip hooks; adapt titled controls, including lazy portals.
 * Mutation work visits only added subtrees or changed tooltip attributes.
 */
export function useStudioTooltips(): void {
  useEffect(() => {
    decorateTooltips({ root: document.body });
    const observer = new MutationObserver(records => {
      for (const record of records) updateTooltips({ record });
    });
    observer.observe(document.body, { subtree: true, childList: true, attributes: true, attributeFilter: ['title', 'data-tooltip', 'tooltip'] });
    return () => observer.disconnect();
  }, []);
}

function updateTooltips(required: { record: MutationRecord }): void {
  if (required.record.type === 'attributes') {
    if (required.record.target instanceof HTMLElement) refreshTooltip({ element: required.record.target, attribute: required.record.attributeName });
    return;
  }
  required.record.addedNodes.forEach(node => {
    if (node instanceof HTMLElement) decorateTooltips({ root: node });
  });
}

function decorateTooltips(required: { root: HTMLElement }): void {
  decorateTooltip({ element: required.root });
  required.root.querySelectorAll<HTMLElement>('[title], [data-tooltip], [tooltip]').forEach(element => decorateTooltip({ element }));
  required.root.querySelectorAll<HTMLElement>('.jini-message-list__jump-btn').forEach(element => labelIconButton({ element }));
}

/** chat.css shows Jini's jump button as an icon only, so its own label becomes the tooltip. */
function labelIconButton(required: { element: HTMLElement }): void {
  const text = required.element.textContent?.trim();
  if (!text) return;
  required.element.classList.add('jini-tooltip');
  required.element.dataset.tooltip = text;
}

function decorateTooltip(required: { element: HTMLElement }): void {
  const element = required.element;
  const title = element.getAttribute('title')?.trim();
  // A button's tooltip must not repeat the words already on it.
  if (title && element.tagName === 'BUTTON' && element.textContent?.trim() === title) {
    element.removeAttribute('title');
    element.classList.remove('jini-tooltip');
    delete element.dataset.tooltip;
    return;
  }
  const text = element.dataset.tooltip || element.getAttribute('tooltip') || title;
  if (!text) return;
  element.classList.add('jini-tooltip');
  if (element.dataset.tooltip !== text) element.dataset.tooltip = text;
}

function refreshTooltip(required: { element: HTMLElement; attribute: string | null }): void {
  const title = required.element.getAttribute('title');
  if (required.attribute === 'title' && !title) {
    required.element.classList.remove('jini-tooltip');
    delete required.element.dataset.tooltip;
    return;
  }
  if (required.attribute === 'title' && title && required.element.dataset.tooltip !== title) required.element.dataset.tooltip = title;
  decorateTooltip({ element: required.element });
}
