import { navigate, subscribeToRoute } from '@jini-ai/admin/browser';
import { adminHref } from '@jini-ai/admin/core';
import { useEffect, useState } from 'react';
import { useTabBarKeyboard } from '@jini-ai/ui/tab-strip';
import type { MouseEvent } from 'react';
import type { PageTabsProps } from './page-tabs.types.js';

function savedTab(required: { page: string }): string | null {
  try { return window.sessionStorage.getItem('om-page-tab:' + required.page); }
  catch { return null; }
}

function rememberTab(required: { page: string; id: string }): void {
  try { window.sessionStorage.setItem('om-page-tab:' + required.page, required.id); }
  catch { /* Path navigation also works when browser storage is unavailable. */ }
}

function selectedTab(required: PageTabsProps): string {
  const query = window.location.search;
  const requested = new URLSearchParams(query).get('tab') ?? savedTab(required);
  return required.tabs.find(tab => tab.id === requested)?.id ?? required.tabs[0]!.id;
}

/** Bind page sections to /route?tab=id, retaining each page's selection across navigation.
 * Invalid tab ids fall back to the first section; route changes never dispatch API requests.
 * @complexity O(n) per selection for the fixed page section list.
 */
export function usePageTabs(required: PageTabsProps) {
  const [activeId, setActiveId] = useState(() => selectedTab(required));
  const { page, tabs } = required;
  useEffect(() => {
    const sync = (): void => {
      const route = window.location.pathname;
      if (route !== adminHref({ routePath: page }, { base: '' })) return;
      const id = selectedTab({ page, tabs });
      setActiveId(id);
      rememberTab({ page, id });
      const query = new URLSearchParams(window.location.search);
      query.set('tab', id);
      window.history.replaceState(window.history.state, '', route + '?' + query.toString() + window.location.hash);
    };
    sync();
    return subscribeToRoute({ window, onChange: sync });
  }, [page, tabs]);
  // Jini's callback ABI receives the selected id rather than an OM argument object.
  const changeTab = (input: { id: string }): void => {
    const { id } = input;
    if (!tabs.some(tab => tab.id === id)) return;
    setActiveId(id);
    rememberTab({ page, id });
    const query = new URLSearchParams(window.location.search);
    query.set('tab', id);
    navigate({ window, routePath: page + '?' + query.toString() }, { base: '' });
  };
  const onClick = (event: MouseEvent<HTMLButtonElement>): void => { changeTab({ id: event.currentTarget.dataset.tabId! }); };
  const keyboard = useTabBarKeyboard({ tabs, activeId, onChange: id => changeTab({ id }) });
  return { activeId, onClick, ...keyboard };
}
