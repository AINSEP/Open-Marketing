import { fileURLToPath } from 'node:url';
import type { BrowserWindow, IpcMainInvokeEvent } from 'electron';
import { isSameOrigin } from '@jini-ai/desktop-host/electron/navigation-policy';

export const folderPreload = fileURLToPath(new URL('./folder-preload.cjs', import.meta.url));

/** Expose only the user-facing directory dialog, scoped to this local Studio web contents. */
export function bindFolderDialog(required: {
  window: BrowserWindow; origin: string; pickFolder(required: { window: BrowserWindow }): Promise<string | null>;
}): void {
  const { window, origin, pickFolder } = required;
  const { webContents } = window;
  let picking = false;
  webContents.ipc.handle('om:pick-directory', async (event: IpcMainInvokeEvent) => {
    const frame = event.senderFrame;
    if (!frame || frame !== webContents.mainFrame || !isSameOrigin({ candidate: frame.url, reference: origin })) return null;
    if (picking) return null;
    picking = true;
    try { return await pickFolder({ window }); }
    finally { picking = false; }
  });
}
