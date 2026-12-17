import { useRef, useState, type ComponentProps } from 'react';
import { useT } from '@jini-ai/ui';
import type { FindBar } from '@jini-ai/ui/find-bar';
import { filterList, statusOptions, type FilterableItem, type ListFilterOption } from './list-filter.rules.js';

type FindBarProps = ComponentProps<typeof FindBar>;
export interface ListFilterModel {
  readonly query: string;
  readonly status: string;
  readonly findBar: FindBarProps;
  readonly options: readonly ListFilterOption[];
  /** False while the list itself is empty: there is nothing to search yet. */
  readonly available: boolean;
  readonly empty: boolean;
  setStatus(input: { value: string }): void;
}

/** Local search and exact-status state over one already-loaded list, with Jini's FindBar as the
 * search field (the Media library pattern). The server list stays the source of truth.
 * @example const { visible, filter } = useListFilter({ items, fieldsOf, element: 'campaigns-search' });
 */
export function useListFilter<T>(required: { items: readonly T[]; fieldsOf: (input: { item: T }) => FilterableItem; element: string;
  /** English label key for a status value; the status itself is used when omitted. */
  labelOf?: (input: { status: string }) => string }): { visible: readonly T[]; filter: ListFilterModel } {
  const t = useT();
  const [query, setQuery] = useState('');
  const [status, setStatus] = useState('');
  const input = useRef<HTMLInputElement | null>(null);
  const inputRef: FindBarProps['find']['inputRef'] = node => {
    input.current = node;
    if (node) node.dataset.agentElement = required.element;
  };
  const visible = filterList({ items: required.items, query, status, fieldsOf: required.fieldsOf });
  const options = statusOptions({ items: required.items, fieldsOf: required.fieldsOf, label: ({ status: value }) => t(required.labelOf?.({ status: value }) ?? value) });
  const search = t('Search');
  const clear = t('Clear search');
  const findBar: FindBarProps = { labels: { field: search, close: clear, closeTip: clear, previous: t('Previous'), previousTip: t('Previous'), next: t('Next'), nextTip: t('Next') },
    find: { open: true, query, countLabel: '', inputRef, setQuery: ({ text }) => setQuery(text), close() { input.current?.focus(); setQuery(''); }, next() {}, previous() {} } };
  return { visible, filter: { query, status, findBar, options, available: required.items.length > 0, empty: required.items.length > 0 && visible.length === 0,
    setStatus: ({ value }) => setStatus(value) } };
}
