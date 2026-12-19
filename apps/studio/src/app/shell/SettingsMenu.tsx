import { useT } from '@jini-ai/ui';
import type { StudioApiPort } from '../../shared/api/index.js';
import { MemoryMonitor } from '../../widgets/memory-monitor/index.js';
import { TopBarIcon } from './TopBarIcon.js';
import { useMenu } from './TopBar.hooks.js';

/** Keep the memory-use row and the existing settings menu entry available. */
export function SettingsMenu(props: { api: StudioApiPort; active: boolean }) {
  const t = useT();
  const menu = useMenu();
  return <div className="topbar-menu" ref={menu.ref}>
    <button className="topbar-button" type="button" onClick={menu.toggle} aria-haspopup="menu" aria-expanded={menu.open} aria-controls="topbar-menu-list" aria-label={t('More actions')} title={t('More actions')} data-tooltip-placement="bottom" data-agent-element="topbar-more-actions" data-agent-label={t('More actions')} data-agent-role="button">
      <TopBarIcon markup={'<circle cx="5" cy="12" r="1" /><circle cx="12" cy="12" r="1" /><circle cx="19" cy="12" r="1" />'} />
    </button>
    <div id="topbar-menu-list" className="topbar-menu-list" role="menu" hidden={!menu.open}>
      <a role="menuitem" href="#settings" onClick={menu.close} aria-current={props.active ? 'page' : undefined}>{t('Open settings')}</a>
      <MemoryMonitor api={props.api} />
    </div>
  </div>;
}
