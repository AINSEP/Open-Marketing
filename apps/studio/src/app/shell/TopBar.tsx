import { useT } from '@jini-ai/ui';
import type { RefCallback } from 'react';
import { HISTORY_BACK_HANDLE, HISTORY_FORWARD_HANDLE, NAV_ICONS } from '../../shared/navigation/index.js';
import type { HistoryNav } from './history-nav.hooks.js';

export interface TopBarProps {
  readonly history: HistoryNav;
  readonly connection: { readonly state: string; readonly badge: string };
  readonly settingsActive: boolean;
  /** The assistant toggle mounts here, so the dock owns its own button, label and focus return. */
  readonly toggleRef: RefCallback<HTMLElement>;
}

/** Thin bar above the page: history on the left; status, assistant and settings on the right. It sits inside the main column, so the open dock never covers it. */
export function TopBar(props: TopBarProps) {
  const t = useT();
  return <div className="topbar" role="group" aria-label={t('Top bar')}>
    <div className="history-nav" role="group" aria-label={t('History')}>
      <button className="history-button" type="button" onClick={props.history.back} disabled={!props.history.canBack} aria-label={t('Back')} title={t('Back')} data-agent-element={HISTORY_BACK_HANDLE} data-agent-label={t('Back')} data-agent-role="button"><TopBarIcon markup={NAV_ICONS.back} /></button>
      <button className="history-button" type="button" onClick={props.history.forward} disabled={!props.history.canForward} aria-label={t('Forward')} title={t('Forward')} data-agent-element={HISTORY_FORWARD_HANDLE} data-agent-label={t('Forward')} data-agent-role="button"><TopBarIcon markup={NAV_ICONS.forward} /></button>
    </div>
    <div className="topbar-actions">
      <span className="mode-badge" role="status" data-state={props.connection.state}>{props.connection.badge}</span>
      <span className="topbar-chat-slot" ref={props.toggleRef} />
      <a className="topbar-button" href="#settings" aria-label={t('Open settings')} title={t('Open settings')} aria-current={props.settingsActive ? 'page' : undefined} data-agent-element="topbar-settings" data-agent-label={t('Open settings')} data-agent-role="link"><TopBarIcon markup={NAV_ICONS.gear} /></a>
    </div>
  </div>;
}

/** Markup comes exclusively from the checked-in Lucide constants, never external input. */
function TopBarIcon(props: { markup: string }) {
  return <svg className="nav-icon" viewBox="0 0 24 24" width="16" height="16" aria-hidden="true" focusable="false" fill="none" stroke="currentColor" strokeWidth={1.75} strokeLinecap="round" strokeLinejoin="round" dangerouslySetInnerHTML={{ __html: props.markup }} />;
}
