import { useEffect } from 'react';

/** The chat composer's controls keep their own aria-labels. Chat history rows name themselves, and a bubble would hide the row above. */
const noTooltipArea = ':is(.jini-chat-pane__controls,.jini-conv-list)';
/** The default above-the-icon bubble has no room in the chat header and lands on the neighbouring icons. */
const opensBelow = '#om-chat .jini-chat-pane__title, #om-chat .om-chat-header-actions button, .package-row:has(.package-connect) .package-actions .package-icon';
/** Text being edited. An editor takes any attribute written here as a change and redraws the node, which brings
 * the node back to us as new: the two never stop and the tab freezes. */
const editedText = '[contenteditable]:not([contenteditable="false"])';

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
    if (!(node instanceof HTMLElement)) return;
    hideInputAreaBubble({ element: node });
    decorateTooltips({ root: node });
  });
}

/** Jini portals the model and effort bubble to the body, so the control that opened it identifies it. */
function hideInputAreaBubble(required: { element: HTMLElement }): void {
  if (!required.element.classList.contains('info-tip-bubble')) return;
  if (document.querySelector(noTooltipArea + ' .jini-runtime-dropup-trigger:is(:hover,:focus)')) required.element.style.display = 'none';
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
  required.element.classList.toggle('jini-tooltip', true);
  if (required.element.dataset.tooltip !== text) required.element.dataset.tooltip = text;
}

function decorateTooltip(required: { element: HTMLElement }): void {
  const element = required.element;
  if (element.closest(editedText)) return;
  const title = element.getAttribute('title')?.trim();
  // A button's tooltip must not repeat the words already on it, and the chat input area has none.
  if (element.closest(noTooltipArea) || (title && element.tagName === 'BUTTON' && element.textContent?.trim() === title)) {
    clearTooltip({ element });
    return;
  }
  const text = element.dataset.tooltip || element.getAttribute('tooltip') || title;
  // A tooltip the page removed (an expanded sidebar link) must not leave its bubble class behind.
  // `toggle` with a second argument writes only on a real change; `add` and `remove` rewrite the class every time.
  element.classList.toggle('jini-tooltip', Boolean(text));
  if (!text) return;
  if (element.dataset.tooltip !== text) element.dataset.tooltip = text;
  if (element.matches(opensBelow) && element.dataset.tooltipPlacement !== 'bottom') element.dataset.tooltipPlacement = 'bottom';
}

function clearTooltip(required: { element: HTMLElement }): void {
  required.element.removeAttribute('title');
  required.element.classList.toggle('jini-tooltip', false);
  delete required.element.dataset.tooltip;
}

function refreshTooltip(required: { element: HTMLElement; attribute: string | null }): void {
  if (required.element.closest(editedText)) return;
  const title = required.element.getAttribute('title');
  // TooltipLayer temporarily removes the native title and uses data-tooltip to identify the target on pointer exit.
  if (required.attribute === 'title' && !title) return;
  if (required.attribute === 'title' && title && required.element.dataset.tooltip !== title) required.element.dataset.tooltip = title;
  decorateTooltip({ element: required.element });
}
