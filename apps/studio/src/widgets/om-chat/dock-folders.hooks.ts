import { orFallbackSync } from '@jini-ai/core/errors/idioms';
import { folderPathsFromDataTransfer } from '@jini-ai/ui';
import { getFolderDropPort } from '@jini-ai/admin/screens/fs-files/folder-drop-port';
import { useFolderDropBridge, useWorkingDirectoryAccess } from '@jini-ai/admin/shell/components/AssistantDock/hooks/composer-files.hooks';
import type { AssistantDockBinding } from '@jini-ai/admin/shell/components/AssistantDock/AssistantDock.binding';

const bridgeKey = 'omDesktopFolders';
type FolderBridge = { pickFolder?: () => Promise<unknown> };

export function isDesktopAdmin() {
  return typeof desktopBridge()?.pickFolder === 'function';
}

function desktopBridge(): FolderBridge | undefined {
  return (window as Window & { omDesktopFolders?: FolderBridge })[bridgeKey];
}

export const nativeFolderPickerDeps: AssistantDockBinding['state']['deps']['nativeFolderPickerDeps'] = {
  async probe() { if (!isDesktopAdmin()) throw new Error('Native folder picker unavailable'); },
  async pick() {
    const path = await desktopBridge()?.pickFolder?.();
    if (path === null) return { path };
    if (typeof path !== 'string' || path.length > 4096 || path.includes('\0')) throw new Error('Invalid native folder selection');
    return { path };
  },
  isDialogAlreadyOpen: () => false,
};

const folderDropDeps = {
  getPort: () => getFolderDropPort({ targetWindow: window, bridgeKey }),
  folderPathsFromDataTransfer,
  // OM stages references only. A dialog/drop must not change the agent's filesystem scope.
  setCustomRoot: async () => {},
  getCustomRoot: async () => ({ path: null }),
  readFailure: () => null,
};

type DropBridge = AssistantDockBinding['state']['hooks']['useDropBridge'];
export const useDockFolderDrop: DropBridge = (input, options) => useFolderDropBridge({ ...input, folderDropDeps }, options);

export function useDockBrowserFolder() {
  const access = useWorkingDirectoryAccess({ recentDirectoryNamesStorageKey: 'om.chat-recent-folders.v1', orFallbackSync });
  return isDesktopAdmin() ? undefined : access;
}
