import { useT } from '@jini-ai/ui';
import { TopBarIcon } from './TopBarIcon.js';
import { useMenu } from './TopBar.hooks.js';

// JINI gap: Menu has a fixed trigger and button-only items, with no slot for the settings link.
export function SettingsMenu(props: { active: boolean }) {
  const t = useT();
  const menu = useMenu();
  return <div className="topbar-menu" ref={menu.ref}>
    <button className="topbar-button" type="button" onClick={menu.toggle} aria-haspopup="menu" aria-expanded={menu.open} aria-controls="topbar-menu-list" aria-label={t('Workspace menu')} title={t('Workspace menu')} data-tooltip-placement="bottom" data-agent-element="topbar-workspace-menu" data-agent-label={t('Workspace menu')} data-agent-role="button">
      <TopBarIcon markup={'<circle cx="5" cy="12" r="1" /><circle cx="12" cy="12" r="1" /><circle cx="19" cy="12" r="1" />'} />
    </button>
    <div id="topbar-menu-list" className="topbar-menu-list" role="menu" hidden={!menu.open}>
      <a role="menuitem" href="#settings" onClick={menu.close} aria-current={props.active ? 'page' : undefined}>{t('Open settings')}</a>
    </div>
  </div>;
}
