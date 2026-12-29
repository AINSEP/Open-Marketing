import { useT } from '@jini-ai/ui';
import { FindBar } from '@jini-ai/ui/find-bar';
import { studioAdminKit } from './admin-kit.js';
import type { ListFilterModel } from './list-filter.hooks.js';
import './list-filter.css';

const { Select } = studioAdminKit.components;

/** Text search plus an exact status choice above one list (Campaigns, Activity, Creative, Leads, timings). */
export function ListFilter({ filter }: { readonly filter: ListFilterModel }) {
  const t = useT();
  if (!filter.available) return null;
  return <div className="list-filter">
    <div className="list-filter-search" data-has-query={filter.query !== ''}><FindBar {...filter.findBar} /></div>
    {/* A list without statuses is searched only. */}
    {filter.options.length > 0 && <Select label={t('Status')} value={filter.status} options={[{ value: '', label: t('All statuses') }, ...filter.options]} onValueChange={filter.setStatus} />}
    {filter.empty && <p className="list-filter-empty" role="status">{t('No matching results')}</p>}
  </div>;
}
