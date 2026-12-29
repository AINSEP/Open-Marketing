import { Toast, useT } from '@jini-ai/ui';
import type { Ref, RefCallback } from 'react';
import type { StudioApiPort } from '../../shared/api/index.js';
import { SettingsMenu } from './SettingsMenu.js';
import { TopBarIcon } from './TopBarIcon.js';
import { useConnectionToast } from './TopBar.hooks.js';
import type { SettingsMenuAppearance } from './TopBar.hooks.js';
import { HISTORY_BACK_HANDLE, HISTORY_FORWARD_HANDLE, NAV_ICONS } from '../../shared/navigation/index.js';
import type { HistoryNav } from './history-nav.hooks.js';

export interface TopBarProps {
  readonly history: HistoryNav;
  readonly connection: { readonly state: string; readonly sidebar: string };
  readonly settingsActive: boolean;
  readonly settingsRef: Ref<HTMLButtonElement>;
  readonly openSettings: () => void;
  readonly api: StudioApiPort;
  readonly appearance: SettingsMenuAppearance;
  /** The assistant toggle mounts here, so the dock owns its own button, label and focus return. */
  readonly toggleRef: RefCallback<HTMLElement>;
  /** Something that failed after its own page closed; it stays until the owner dismisses it. */
  readonly notice?: { readonly message: string; dismiss(): void } | null;
  /** The page title sits in the bar itself; the shell moves focus to it after each navigation. */
  readonly heading: { readonly label: string; readonly description: string; readonly ref: Ref<HTMLHeadingElement> };
}

/** Thin bar above the page: history and the page title on the left; assistant and the settings menu on the right. Connection trouble shows as a dismissible toast at the top. It sits inside the main column, so the open dock never covers it. */
export function TopBar(props: TopBarProps) {
  const t = useT();
  const toast = useConnectionToast(props.connection);
  return <div className="topbar" data-shell-region="topbar" role="group" aria-label={t('Top bar')}>
    <div className="history-nav" role="group" aria-label={t('History')}>
      <button className="topbar-button history-button" type="button" onClick={props.history.back} disabled={!props.history.canBack} aria-label={t('Back')} data-agent-element={HISTORY_BACK_HANDLE} data-agent-label={t('Back')} data-agent-role="button"><TopBarIcon markup={NAV_ICONS.back} /></button>
      <button className="topbar-button history-button" type="button" onClick={props.history.forward} disabled={!props.history.canForward} aria-label={t('Forward')} data-agent-element={HISTORY_FORWARD_HANDLE} data-agent-label={t('Forward')} data-agent-role="button"><TopBarIcon markup={NAV_ICONS.forward} /></button>
    </div>
    <header className="page-heading"><h1 tabIndex={-1} ref={props.heading.ref}>{props.heading.label}</h1>{props.heading.description && <p>{props.heading.description}</p>}</header>
    <div className="topbar-actions">
      <span className="topbar-chat-slot" ref={props.toggleRef} />
      <SettingsMenu api={props.api} active={props.settingsActive} settingsRef={props.settingsRef} openSettings={props.openSettings} appearance={props.appearance} />
    </div>
    {toast.visible && <div className="connection-toast-row"><Toast className="connection-toast" message={props.connection.sidebar} placement="top" ttlMs={0} onDismiss={toast.dismiss} tone={toast.tone} /></div>}
    {props.notice && <div className="connection-toast-row"><Toast className="connection-toast" role="alert" message={props.notice.message} placement="top" ttlMs={0} onDismiss={props.notice.dismiss} tone="error" /></div>}
  </div>;
}
