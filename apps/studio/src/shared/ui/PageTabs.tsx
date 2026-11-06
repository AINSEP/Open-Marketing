import { useId } from 'react';
import type { ReactNode } from 'react';
import { resolveTabBarTabIndex } from '@jini-ai/ui/tab-strip';
import { usePageTabs } from './PageTabs.hooks.js';
import './page-tabs.css';

export interface PageSection {
  readonly id: string;
  readonly label: string;
  readonly icon: ReactNode;
  readonly content: ReactNode;
}
export interface PageTabsProps {
  readonly page: string;
  readonly tabs: readonly [PageSection, ...PageSection[]];
}

/** Chrome-shaped section tabs. Panels stay mounted so form state survives switching. */
export function PageTabs(props: PageTabsProps) {
  if (props.tabs.length === 1) return <>{props.tabs[0].content}</>;
  return <TabbedPage {...props} />;
}

function TabbedPage(props: PageTabsProps) {
  const tabs = usePageTabs(props);
  const id = useId();
  const views = sectionViews({ props, state: tabs, id });
  return <div className="om-tabs">
    <div className="om-tabs-strip" role="tablist" aria-label="Page sections" onKeyDown={tabs.onKeyDown}>{views.buttons}</div>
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
      aria-selected={active} aria-controls={panelId} title={tab.label} data-tab-id={tab.id}
      data-agent-element={required.props.page + '-tab-' + tab.id}
      tabIndex={resolveTabBarTabIndex({ tabs: required.props.tabs, activeId: required.state.activeId, tab })} onClick={required.state.onClick}>
      <span className="om-tab-icon" aria-hidden="true">{tab.icon}</span><span className="om-tab-label">{tab.label}</span>
    </button>);
    panels.push(<section key={tab.id} id={panelId} className="om-tabpanel" role="tabpanel" aria-labelledby={tabId}
      hidden={!active} tabIndex={0} data-agent-element={required.props.page + '-panel-' + tab.id}>{tab.content}</section>);
  }
  return { buttons, panels };
}

/** Small decorative section icon; adjacent tab text supplies the accessible name. */
export function PageTabIcon(props: { readonly path: string }) {
  return <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.5} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d={props.path} /></svg>;
}
