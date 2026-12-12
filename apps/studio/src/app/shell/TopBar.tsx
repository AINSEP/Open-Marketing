import { RemixIcon, useT } from '@jini-ai/ui';
import type { RefCallback } from 'react';
import type { StudioApiPort } from '../../shared/api/index.js';
import { SettingsMenu } from './SettingsMenu.js';
import { TopBarIcon } from './TopBarIcon.js';
import { HISTORY_BACK_HANDLE, HISTORY_FORWARD_HANDLE, NAV_ICONS } from '../../shared/navigation/index.js';
import type { HistoryNav } from './history-nav.hooks.js';

export interface TopBarProps {
  readonly history: HistoryNav;
  readonly connection: { readonly state: string; readonly badge: string };
  readonly settingsActive: boolean;
  readonly api: StudioApiPort;
  readonly openApiKeys: () => void;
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
      <button className="topbar-button" type="button" onClick={props.openApiKeys} aria-haspopup="dialog"
        aria-keyshortcuts="Meta+Shift+K Control+Shift+K" aria-label={t('Open API keys')} title={t('Open API keys')}>
        <RemixIcon name="key-2-line" size={18} />
      </button>
      <SettingsMenu api={props.api} active={props.settingsActive} />
    </div>
  </div>;
}
