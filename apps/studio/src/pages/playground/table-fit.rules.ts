/** A table too wide for the board is drawn as one labelled card per row. CSS cannot tell that a table
 * overflows, or name a cell by its column, so both are done here.
 * JINI gap: DataTable has no stacked layout and its cells carry no column name; remove when it does. */
const stacked = 'data-stacked';
/** Restated because a stacked table is no longer laid out as one, and browsers then drop its meaning. */
const roles = [['table', 'table'], ['thead, tbody, tfoot', 'rowgroup'], ['tr', 'row'], ['thead th', 'columnheader'],
  ['tbody th, tfoot th', 'rowheader'], ['td', 'cell']] as const;

function describe({ frame }: { frame: Element }) {
  for (const [selector, role] of roles) for (const element of Array.from(frame.querySelectorAll(selector))) element.setAttribute('role', role);
  // A sortable heading is a button holding the label and then its arrow.
  const names = Array.from(frame.querySelectorAll('thead th'), heading => (heading.querySelector('button > span') ?? heading).textContent ?? '');
  for (const row of Array.from(frame.querySelectorAll('tbody tr, tfoot tr'))) {
    Array.from(row.children).forEach((cell, index) => cell.setAttribute('data-label', names[index] ?? ''));
  }
}

/** Each table is measured in its normal layout, so one that fits again goes back to being a table. */
export function fitTables({ root }: { root: Element }): void {
  for (const frame of Array.from(root.querySelectorAll('.jini-ui-data-table-frame'))) {
    frame.removeAttribute(stacked);
    const scroller = frame.querySelector('.jini-ui-data-table')?.parentElement;
    if (!scroller || scroller.scrollWidth <= scroller.clientWidth) continue;
    describe({ frame });
    frame.setAttribute(stacked, '');
  }
}

/** Refits after a surface is drawn, sorted or revealed, and when the board changes width.
 * @returns Stops watching. */
export function watchTableWidths({ root }: { root: HTMLElement }): () => void {
  const view = root.ownerDocument.defaultView;
  if (!view?.ResizeObserver) return () => {};
  let frame = 0, width = -1;
  const schedule = () => { view.cancelAnimationFrame(frame); frame = view.requestAnimationFrame(() => fitTables({ root })); };
  // Stacking changes the height, which must not start another round.
  const resized = new view.ResizeObserver(() => { if (root.clientWidth !== width) { width = root.clientWidth; schedule(); } });
  // The attributes this module writes are not in the filter, so it never answers its own changes.
  const drawn = new view.MutationObserver(schedule);
  resized.observe(root);
  drawn.observe(root, { childList: true, subtree: true, characterData: true, attributes: true, attributeFilter: ['hidden', 'aria-busy', 'aria-sort'] });
  return () => { view.cancelAnimationFrame(frame); resized.disconnect(); drawn.disconnect(); };
}
