import { expect, it, vi } from 'vitest';
import { bindFolderDialog } from '../src/folder-dialog.js';

it('allows a new folder selection after the native picker rejects', async () => {
 const origin = 'http://127.0.0.1:43120';
 const mainFrame = { url: origin };
 type SelectFolder = (event: { senderFrame: typeof mainFrame }) => Promise<string | null>;
 const handle = vi.fn<(_channel: string, handler: SelectFolder) => void>();
 const window = { webContents: { mainFrame, ipc: { handle } } } as unknown as Parameters<typeof bindFolderDialog>[0]['window'];
 const error = new Error('Picker unavailable');
 const selected = 'selected-folder';
 const pickFolder = vi.fn<() => Promise<string | null>>().mockRejectedValueOnce(error).mockResolvedValueOnce(selected);

 bindFolderDialog({ window, origin, pickFolder });
 const select = handle.mock.calls[0]?.[1];
 if (!select) throw new Error('Folder picker handler was not registered');
 await expect(select({ senderFrame: mainFrame })).rejects.toBe(error);
 await expect(select({ senderFrame: mainFrame })).resolves.toBe(selected);
 expect(pickFolder.mock.calls).toHaveLength(2);
});
