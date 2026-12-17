/** One list row reduced to what a local search and an exact status filter read. */
export interface FilterableItem { readonly status: string; readonly text: readonly (string | null | undefined)[] }
export interface ListFilterOption { readonly value: string; readonly label: string }

/** Case-insensitive text match across the row's own copy plus an exact status match; no inferred status. */
export function matchesListFilter(required: { item: FilterableItem; query: string; status: string }): boolean {
  if (required.status && required.item.status !== required.status) return false;
  const needle = required.query.trim().toLocaleLowerCase();
  if (!needle) return true;
  return required.item.text.some(value => value?.toLocaleLowerCase().includes(needle) ?? false);
}

/** Keep the original row order and identity while applying the owner's local filter.
 * @complexity O(n * t) for n rows and t text fields; no I/O. */
export function filterList<T>(required: { items: readonly T[]; query: string; status: string; fieldsOf: (input: { item: T }) => FilterableItem }): readonly T[] {
  const visible: T[] = [];
  for (const item of required.items) {
    if (matchesListFilter({ item: required.fieldsOf({ item }), query: required.query, status: required.status })) visible.push(item);
  }
  return visible;
}

/** Status choices in first-seen order, labelled by the caller; an empty filter value means every row. */
export function statusOptions<T>(required: { items: readonly T[]; fieldsOf: (input: { item: T }) => FilterableItem; label: (input: { status: string }) => string }): readonly ListFilterOption[] {
  const seen = new Set<string>();
  const options: ListFilterOption[] = [];
  for (const item of required.items) {
    const { status } = required.fieldsOf({ item });
    if (!status || seen.has(status)) continue;
    seen.add(status);
    options.push({ value: status, label: required.label({ status }) });
  }
  return options;
}
