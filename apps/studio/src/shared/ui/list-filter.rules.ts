import type { useT } from '@jini-ai/ui';

/** One owner-list row reduced to the fields a local search and status filter read. */
export interface FilterableItem { readonly status: string; readonly text: readonly (string | null | undefined)[] }
export interface ListFilterOption { readonly value: string; readonly label: string }
type Translate = ReturnType<typeof useT>;

/** Case-insensitive text match across the row's own copy plus an exact status match; no inferred status. */
export function matchesListFilter(required: { item: FilterableItem; query: string; status: string }): boolean {
  if (required.status && required.item.status !== required.status) return false;
  const needle = required.query.trim().toLowerCase();
  if (!needle) return true;
  return required.item.text.some(value => value?.toLowerCase().includes(needle) ?? false);
}

/** Keep the original row order and identity while applying the owner's local filter. */
export function filterList<T>(required: {
  items: readonly T[]; query: string; status: string;
  fieldsOf: (input: { item: T }) => FilterableItem;
}): readonly T[] {
  const visible: T[] = [];
  for (const item of required.items) {
    if (matchesListFilter({ item: required.fieldsOf({ item }), query: required.query, status: required.status })) visible.push(item);
  }
  return visible;
}

/** Stable first-seen status values for the filter choices; an empty status means every row. */
export function listStatuses(required: { items: readonly { readonly status: string }[] }): readonly string[] {
  const seen = new Set<string>();
  const statuses: string[] = [];
  for (const item of required.items) {
    if (!item.status || seen.has(item.status)) continue;
    seen.add(item.status);
    statuses.push(item.status);
  }
  return statuses;
}

/** Translate the stable status values once, in their first-seen order. */
export function statusOptions(required: { statuses: readonly string[]; t: Translate }): readonly ListFilterOption[] {
  const options: ListFilterOption[] = [];
  for (const status of required.statuses) options.push({ value: status, label: required.t(status) });
  return options;
}
