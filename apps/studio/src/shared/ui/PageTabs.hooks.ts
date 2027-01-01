import { useEffect, useState } from 'react';
import { useTabBarKeyboard } from '@jini-ai/ui/tab-strip';
import type { MouseEvent } from 'react';
import type { PageTabsProps } from './page-tabs.types.js';
import { currentRoute, goToRoute } from './route-location.js';

function savedTab(required: { page: string }): string | null {
  try { return window.sessionStorage.getItem('om-page-tab:' + required.page); }
  catch { /* The page supplies its default tab when storage is blocked. */ return null; }
}

function rememberTab(required: { page: string; id: string }): void {
  try { window.sessionStorage.setItem('om-page-tab:' + required.page, required.id); }
  catch { /* Hash navigation also works when browser storage is unavailable. */ }
}

function selectedTab(required: PageTabsProps): string {
  const query = currentRoute().split('?')[1];
  const requested = new URLSearchParams(query).get('tab') ?? savedTab(required);
  return required.tabs.find(tab => tab.id === requested)?.id ?? required.tabs[0]!.id;
}

/** Bind page sections to #route?tab=id, retaining each page's selection across navigation.
 * Invalid tab ids fall back to the first section; hash changes never dispatch API requests.
 * @complexity O(n) per selection for the fixed page section list.
 */
export function usePageTabs(required: PageTabsProps) {
  const [activeId, setActiveId] = useState(() => selectedTab(required));
  const { page, tabs } = required;
  useEffect(() => {
    const sync = (): void => {
      const route = currentRoute().slice(1).split('?')[0];
      if (route !== page) return;
      const id = selectedTab({ page, tabs });
      setActiveId(id);
      rememberTab({ page, id });
      const query = new URLSearchParams(currentRoute().split('?')[1]);
      query.set('tab', id);
      goToRoute({ route: page + '?' + query.toString() }, { replace: true });
    };
    sync();
    window.addEventListener('hashchange', sync);
    return () => window.removeEventListener('hashchange', sync);
  }, [page, tabs]);
  // Jini's callback ABI receives the selected id rather than an OM argument object.
  const changeTab = (input: { id: string }): void => {
    const { id } = input;
    if (!tabs.some(tab => tab.id === id)) return;
    setActiveId(id);
    rememberTab({ page, id });
    const query = new URLSearchParams(currentRoute().split('?')[1]);
    query.set('tab', id);
    goToRoute({ route: page + '?' + query.toString() });
  };
  const onClick = (event: MouseEvent<HTMLButtonElement>): void => { changeTab({ id: event.currentTarget.dataset.tabId! }); };
  const bar = { tabs, activeId, onChange: (id: string) => changeTab({ id }) };
  const across = useTabBarKeyboard(bar);
  const down = useTabBarKeyboard(bar, { orientation: 'vertical' });
  // A list also wraps into a row where the page is narrow, so it answers both pairs of arrows.
  const onKeyDown: typeof across.onKeyDown = event => {
    if (required.list) down.onKeyDown(event);
    across.onKeyDown(event);
  };
  return { activeId, onClick, onKeyDown };
}
