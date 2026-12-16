import { useState } from 'react';
import type { ChangeEvent } from 'react';
import { useT } from '@jini-ai/ui';

export interface ListFilterLabels {
  readonly search: string;
  readonly clear: string;
  readonly status: string;
  readonly all: string;
  readonly empty: string;
}

export interface ListFilterControls {
  readonly query: string;
  readonly status: string;
  readonly labels: ListFilterLabels;
  readonly onQuery: (event: ChangeEvent<HTMLInputElement>) => void;
  readonly onStatus: (event: ChangeEvent<HTMLSelectElement>) => void;
  readonly onClear: () => void;
}

/** Local-only search and exact-status state; the owner list stays the source of truth. */
export function useListFilter(): ListFilterControls {
  const t = useT();
  const [query, setQuery] = useState('');
  const [status, setStatus] = useState('');
  return {
    query,
    status,
    labels: { search: t('Search'), clear: t('Clear search'), status: t('Status'), all: t('All statuses'), empty: t('No matching results') },
    onQuery: (event: ChangeEvent<HTMLInputElement>) => setQuery(event.target.value),
    onStatus: (event: ChangeEvent<HTMLSelectElement>) => setStatus(event.target.value),
    onClear: () => setQuery(''),
  };
}
