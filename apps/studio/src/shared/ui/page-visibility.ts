/** Host visibility checks for context and local actions that have no Jini field descriptor. */
export function renderedOnPage({ element }: { element: Element }): boolean {
  if (!element.isConnected || element.closest('[hidden], [inert], [aria-hidden="true"], dialog:not([open])')) return false;
  if (element.checkVisibility?.({ checkOpacity: true, checkVisibilityCSS: true }) === false) return false;
  for (let node: Element | null = element; node; node = node.parentElement) {
    const style = node.ownerDocument.defaultView?.getComputedStyle(node);
    if (style?.display === 'none' || style?.visibility === 'hidden' || style?.opacity === '0') return false;
  }
  return true;
}

export function frontmostModal({ doc }: { doc: Document }): Element | undefined {
  const native = doc.defaultView?.CSS?.supports?.('selector(:modal)') ? ':modal' : 'dialog[open]';
  const modals = Array.from(doc.querySelectorAll(`${native}, [role="dialog"][aria-modal="true"], [role="alertdialog"][aria-modal="true"]`))
    .filter(element => renderedOnPage({ element }));
  return modals.findLast(modal => modal.contains(doc.activeElement)) ?? modals.at(-1);
}
