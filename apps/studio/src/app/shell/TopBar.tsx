import { useT } from '@jini-ai/ui';
import type { Ref, RefCallback } from 'react';
import type { StudioApiPort } from '../../shared/api/index.js';
import { SettingsMenu } from './SettingsMenu.js';
import { TopBarIcon } from './TopBarIcon.js';
import { HISTORY_BACK_HANDLE, HISTORY_FORWARD_HANDLE, NAV_ICONS } from '../../shared/navigation/index.js';
import type { HistoryNav } from './history-nav.hooks.js';

export interface TopBarProps {
  readonly history: HistoryNav;
  readonly connection: { readonly state: string; readonly badge: string };
  readonly settingsActive: boolean;
  readonly settingsRef: Ref<HTMLButtonElement>;
  readonly openSettings: () => void;
  readonly api: StudioApiPort;
  /** The assistant toggle mounts here, so the dock owns its own button, label and focus return. */
  readonly toggleRef: RefCallback<HTMLElement>;
  /** The page title sits in the bar itself; the shell moves focus to it after each navigation. */
  readonly heading: { readonly label: string; readonly description: string; readonly ref: Ref<HTMLHeadingElement> };
}

/** Thin bar above the page: history and the page title on the left; status, assistant and settings on the right. It sits inside the main column, so the open dock never covers it. */
export function TopBar(props: TopBarProps) {
  const t = useT();
  return <div className="topbar" role="group" aria-label={t('Top bar')}>
    <div className="history-nav" role="group" aria-label={t('History')}>
      <button className="topbar-button history-button" type="button" onClick={props.history.back} disabled={!props.history.canBack} aria-label={t('Back')} title={t('Back')} data-agent-element={HISTORY_BACK_HANDLE} data-agent-label={t('Back')} data-agent-role="button"><TopBarIcon markup={NAV_ICONS.back} /></button>
      <button className="topbar-button history-button" type="button" onClick={props.history.forward} disabled={!props.history.canForward} aria-label={t('Forward')} title={t('Forward')} data-agent-element={HISTORY_FORWARD_HANDLE} data-agent-label={t('Forward')} data-agent-role="button"><TopBarIcon markup={NAV_ICONS.forward} /></button>
    </div>
    <header className="page-heading"><h1 tabIndex={-1} ref={props.heading.ref}>{props.heading.label}</h1>{props.heading.description && <p>{props.heading.description}</p>}</header>
    <div className="topbar-actions">
      {props.connection.state === 'connected' ? null : <span className="mode-badge" role="status" data-state={props.connection.state}>{props.connection.badge}</span>}
      <span className="topbar-chat-slot" ref={props.toggleRef} />
      <button className="topbar-button" type="button" ref={props.settingsRef} onClick={props.openSettings}
        aria-label={t('Settings')} title={t('Settings')} data-tooltip={t('Settings')} data-tooltip-placement="bottom"
        aria-current={props.settingsActive ? 'page' : undefined} data-active={props.settingsActive ? 'true' : undefined}
        data-agent-element="topbar-settings" data-agent-label={t('Settings')} data-agent-role="button"><TopBarIcon markup={NAV_ICONS.gear} /></button>
      <SettingsMenu api={props.api} active={props.settingsActive} />
    </div>
  </div>;
}
