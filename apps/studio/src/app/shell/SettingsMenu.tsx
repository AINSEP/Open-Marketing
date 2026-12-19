import { useT } from '@jini-ai/ui';
import type { StudioApiPort } from '../../shared/api/index.js';
import { MemoryMonitor } from '../../widgets/memory-monitor/index.js';
import { NAV_ICONS } from '../../shared/navigation/index.js';
import { TopBarIcon } from './TopBarIcon.js';
import { useMenu } from './TopBar.hooks.js';

// JINI gap: Menu has a fixed trigger and button-only items, with no slot for the settings link and live memory monitor.
/** The gear opens a short menu: the settings page and a quiet memory-use row. */
export function SettingsMenu(props: { api: StudioApiPort; active: boolean }) {
  const t = useT();
  const menu = useMenu();
  return <div className="topbar-menu" ref={menu.ref}>
    <button className="topbar-button" type="button" onClick={menu.toggle} aria-haspopup="menu" aria-expanded={menu.open} aria-controls="topbar-menu-list" aria-label={t('Settings')} data-active={props.active ? 'true' : undefined} data-agent-element="topbar-settings" data-agent-label={t('Settings')} data-agent-role="button">
      <TopBarIcon markup={NAV_ICONS.gear} />
    </button>
    <div id="topbar-menu-list" className="topbar-menu-list" role="menu" hidden={!menu.open}>
      <a role="menuitem" href="#settings" onClick={menu.close} aria-current={props.active ? 'page' : undefined}>{t('Open settings')}</a>
      <MemoryMonitor api={props.api} />
    </div>
  </div>;
}
