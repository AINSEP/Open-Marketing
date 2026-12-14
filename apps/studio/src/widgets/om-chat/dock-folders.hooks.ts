import { useCallback, useEffect, useRef, type Dispatch, type SetStateAction } from 'react';
import type { useChatPane } from '@jini-ai/chat/react';
import { chatFolderReferencesSchema } from '../../features/chat-run/index.js';
import { folderPathsFromDataTransfer } from '@jini-ai/ui';
import { getFolderDropPort } from '@jini-ai/admin/screens/fs-files/folder-drop-port';
import { useFolderDropBridge } from '@jini-ai/admin/shell/components/AssistantDock/hooks/composer-files.hooks';
import type { AssistantDockBinding } from '@jini-ai/admin/shell/components/AssistantDock/AssistantDock.binding';

const bridgeKey = 'omDesktopFolders';
type FolderWindow = Window & {
  omDesktopFolders?: FolderBridge;
  showDirectoryPicker?: (options: { mode: 'read' }) => Promise<{ name: string }>;
};
type FolderBridge = { pickFolder?: () => Promise<unknown> };

export function isDesktopAdmin() {
  return typeof desktopBridge()?.pickFolder === 'function';
}

function desktopBridge(): FolderBridge | undefined {
  return (window as FolderWindow)[bridgeKey];
}

export const nativeFolderPickerDeps: AssistantDockBinding['state']['deps']['nativeFolderPickerDeps'] = {
  async probe() {
    if (!isDesktopAdmin() && typeof (window as FolderWindow).showDirectoryPicker !== 'function')
      throw new Error('Folder picker unavailable');
  },
  async pick() {
    const path = await pickFolderReference();
    if (path === null) return { path };
    if (typeof path !== 'string' || path.length > 4096 || path.includes('\0')) throw new Error('Invalid native folder selection');
    return { path };
  },
  isDialogAlreadyOpen: () => false,
};

async function pickFolderReference(): Promise<unknown> {
  if (isDesktopAdmin()) return desktopBridge()?.pickFolder?.();
  try {
    const directory = await (window as FolderWindow).showDirectoryPicker?.({ mode: 'read' });
    return directory?.name ?? null;
  } catch (error) {
    if (error instanceof DOMException && error.name === 'AbortError') return null;
    throw error;
  }
}

const folderDropDeps = {
  mode: 'reference-only' as const,
  getPort: () => getFolderDropPort({ targetWindow: window, bridgeKey }),
  folderPathsFromDataTransfer,
  setCustomRoot: async () => { throw new Error('Folder references do not change filesystem access'); },
  getCustomRoot: async () => ({ path: null }),
  readFailure: () => null,
};

type DropBridge = AssistantDockBinding['state']['hooks']['useDropBridge'];
export const useDockFolderDrop: DropBridge = (input, options) => useFolderDropBridge({ ...input, folderDropDeps }, options);

type Composer = ReturnType<typeof useChatPane>['composer'];

/** Admission is shared by the picker, folder drop and composer restore. File uploads keep their own quota. */
export function useBoundedFolderComposer({ composer, onLimit }: { composer: Composer; onLimit: Dispatch<SetStateAction<boolean>> }): Composer {
  const folders = useRef(composer.folders ?? []);
  folders.current = composer.folders ?? [];
  useEffect(() => onLimit(false), [composer.folders?.length, onLimit]);
  const addFolders = useCallback<Composer['addFolders']>(({ folders: picked }) => {
    const next = [...new Set([...folders.current, ...picked])];
    const checked = chatFolderReferencesSchema.safeParse(next);
    onLimit(!checked.success);
    if (!checked.success) return;
    folders.current = checked.data;
    composer.addFolders({ folders: picked });
  }, [composer.addFolders, onLimit]);
  return { ...composer, addFolders };
}
