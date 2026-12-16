import type { ListFilterControls } from './list-filter.hooks.js';
import type { ListFilterOption } from './list-filter.rules.js';
import './list-filter.css';

/** Owner-controlled text search and exact-status choice above one bounded list. */
export function ListFilter(props: {
  readonly controls: ListFilterControls;
  readonly options: readonly ListFilterOption[];
  readonly element: string;
  readonly empty?: boolean;
}) {
  const controls = props.controls;
  return <div className="list-filter">
    <input className="jini-input list-filter-search" type="search" aria-label={controls.labels.search} placeholder={controls.labels.search}
      value={controls.query} onChange={controls.onQuery} data-agent-element={props.element} />
    {controls.query && <button type="button" className="list-filter-clear" onClick={controls.onClear}>{controls.labels.clear}</button>}
    <label className="list-filter-status">{controls.labels.status}
      <select className="jini-input" value={controls.status} onChange={controls.onStatus}>
        <option value="">{controls.labels.all}</option>
        {props.options.map(renderOption)}
      </select>
    </label>
    {props.empty && <p className="list-filter-empty" role="status">{controls.labels.empty}</p>}
  </div>;
}

function renderOption(option: ListFilterOption) {
  return <option key={option.value} value={option.value}>{option.label}</option>;
}
