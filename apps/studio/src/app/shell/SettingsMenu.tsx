import { useT } from '@jini-ai/ui';
import type { Ref } from 'react';
import type { StudioApiPort } from '../../shared/api/index.js';
import { NAV_ICONS } from '../../shared/navigation/index.js';
import { MemoryMonitor } from '../../widgets/memory-monitor/index.js';
import { TopBarIcon } from './TopBarIcon.js';
import { useSettingsMenu } from './TopBar.hooks.js';
import type { SettingsMenuAppearance } from './TopBar.hooks.js';

export interface SettingsMenuProps {
  readonly api: StudioApiPort;
  readonly active: boolean;
  readonly settingsRef: Ref<HTMLButtonElement>;
  readonly openSettings: () => void;
  readonly appearance: SettingsMenuAppearance;
}

// JINI gap: HeaderActionsMenu has a fixed trigger icon and action-only items, with no slot for the live memory readout and its dialog.
/** The gear opens one menu: go to Settings, switch light or dark, and the memory readout. */
export function SettingsMenu(props: SettingsMenuProps) {
  const t = useT();
  const menu = useSettingsMenu(props);
  return <div className="topbar-menu" ref={menu.ref} onBlur={menu.onBlur}>
    <button className="topbar-button" type="button" ref={props.settingsRef} onClick={menu.toggle} aria-haspopup="menu" aria-expanded={menu.open} aria-controls="topbar-menu-list"
      aria-label={t('Settings')} data-tooltip={t('Settings')} data-tooltip-placement="bottom" data-active={props.active ? 'true' : undefined}
      data-agent-element="topbar-settings" data-agent-label={t('Settings')} data-agent-role="button"><TopBarIcon markup={NAV_ICONS.gear} /></button>
    <div id="topbar-menu-list" className="topbar-menu-list" role="menu" aria-label={t('Settings')} hidden={!menu.open} onKeyDown={menu.onKeyDown}>
      <button type="button" role="menuitem" tabIndex={-1} onClick={menu.goToSettings} aria-current={props.active ? 'page' : undefined}
        data-agent-element="topbar-go-to-settings" data-agent-label={t('Go to settings')} data-agent-role="button">{t('Go to settings')}</button>
      <button type="button" role="menuitemcheckbox" tabIndex={-1} aria-checked={menu.dark} onClick={menu.toggleDark}
        data-agent-element="topbar-dark-mode" data-agent-label={t('Dark mode')} data-agent-role="button"><span>{t('Dark mode')}</span><span className="topbar-menu-switch" aria-hidden="true" /></button>
      <MemoryMonitor api={props.api} active={menu.open} />
    </div>
  </div>;
}
