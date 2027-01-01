import { useEffect, useState } from 'react';

export const DOCK_OPEN_KEY = 'om.chat-dock.v1';

/** Per-tab preference, best effort; blocked storage means closed. */
function readDock(): boolean {
  try { return window.sessionStorage.getItem(DOCK_OPEN_KEY) === 'true'; }
  catch { /* Without session storage the dock starts closed. */ return false; }
}

/** Whether the chat dock is open survives a reload of this tab. */
export function useDockOpen() {
  const [open, setOpen] = useState(readDock);
  useEffect(() => {
    try { window.sessionStorage.setItem(DOCK_OPEN_KEY, String(open)); }
    catch { /* Restricted storage does not disable the dock. */ }
  }, [open]);
  return [open, setOpen] as const;
}
