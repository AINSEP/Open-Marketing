import { agentHandle } from '@jini-ai/core/agent-handles';
import { useT } from '@jini-ai/ui';
import { useId } from 'react';
import type { ReactNode } from 'react';
import { resolveTabBarTabIndex } from '@jini-ai/ui/tab-strip';
import { usePageTabs } from './PageTabs.hooks.js';
import { pageTabHandle } from './page-tab-handles.js';
import './page-tabs.css';

import type { PageTabsProps } from './page-tabs.types.js';
export type { PageSection, PageTabsProps } from './page-tabs.types.js';

/** Chrome-shaped section tabs. Panels stay mounted so form state survives switching. */
export function PageTabs(props: PageTabsProps) {
  const t = useT();
  const tabs = usePageTabs(props);
  const id = useId();
  const views = sectionViews({ props, state: tabs, id });
  return <div className={props.list ? 'om-tabs om-tabs--list' : 'om-tabs'}>
    <div className="om-tabs-strip" role="tablist" aria-label={t('Page sections')} aria-orientation={props.list ? 'vertical' : undefined} onKeyDown={tabs.onKeyDown}>{views.buttons}</div>
    {props.toolbar && <div className="om-tabs-toolbar">{props.toolbar}</div>}
    {views.panels}
  </div>;
}

function sectionViews(required: { props: PageTabsProps; state: ReturnType<typeof usePageTabs>; id: string }) {
  const buttons: ReactNode[] = [];
  const panels: ReactNode[] = [];
  for (const tab of required.props.tabs) {
    const active = tab.id === required.state.activeId;
    const tabId = required.id + '-tab-' + tab.id;
    const panelId = required.id + '-panel-' + tab.id;
    buttons.push(<button key={tab.id} id={tabId} type="button" role="tab" className={active ? 'om-tab om-tab--active' : 'om-tab'}
      aria-selected={active} aria-controls={panelId} data-tab-id={tab.id}
      {...agentHandle({ handle: pageTabHandle({ page: required.props.page, kind: 'tab', id: tab.id }) }, { label: tab.label, role: 'button' })}
      tabIndex={resolveTabBarTabIndex({ tabs: required.props.tabs, activeId: required.state.activeId, tab })} onClick={required.state.onClick}>
      {tab.icon && <span className="om-tab-icon" aria-hidden="true">{tab.icon}</span>}<span className="om-tab-label">{tab.label}</span>
      {required.props.soon && <span className="om-tab-soon">{required.props.soon}</span>}
    </button>);
    panels.push(<section key={tab.id} id={panelId} className="om-tabpanel" role="tabpanel" aria-labelledby={tabId}
      hidden={!active} tabIndex={0}
      {...agentHandle({ handle: pageTabHandle({ page: required.props.page, kind: 'panel', id: tab.id }) }, { label: tab.label, role: 'region' })}>{tab.content}</section>);
  }
  return { buttons, panels };
}

/** Small decorative section icon; adjacent tab text supplies the accessible name. */
export function PageTabIcon(props: { readonly path: string }) {
  return <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.5} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d={props.path} /></svg>;
}
