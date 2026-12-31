import { expect, it, vi } from 'vitest';
import { createRequire } from 'node:module';

it('exposes only the main frame folder and update actions and forwards their results', async () => {
 const require = createRequire(import.meta.url);
 const id = require.resolve('electron');
 const previous = require.cache[id];
 const exposeInMainWorld = vi.fn();
 const invoke = vi.fn().mockResolvedValueOnce('1.2').mockResolvedValueOnce('ready')
  .mockResolvedValueOnce(undefined).mockResolvedValueOnce(true).mockResolvedValueOnce(null);
 const getPathForFile = vi.fn().mockReturnValue('selected');
 const electron = { contextBridge: { exposeInMainWorld }, ipcRenderer: { invoke }, webUtils: { getPathForFile } };
 // The preload is CommonJS, so substitute Electron at its require boundary.
 require.cache[id] = { exports: electron, loaded: true } as NodeModule;
 try {
  vi.stubGlobal('process', Object.assign(Object.create(process), { isMainFrame: false }));
  await import('../src/folder-preload.cjs');
  expect(exposeInMainWorld).not.toHaveBeenCalled();
  vi.resetModules();
  vi.stubGlobal('process', Object.assign(Object.create(process), { isMainFrame: true }));
  await import('../src/folder-preload.cjs');
  const [[updatesName, updates], [foldersName, folders]] = exposeInMainWorld.mock.calls;
  expect([updatesName, foldersName]).toEqual(['omDesktopUpdates', 'omDesktopFolders']);
  expect(await Promise.all([updates.getAppVersion(), updates.getUpdateState(), updates.checkForUpdates(),
   updates.installAndRestart(), folders.pickFolder()])).toEqual(['1.2', 'ready', undefined, true, null]);
  expect(invoke.mock.calls).toEqual([['om:app-version'], ['om:update-state'], ['om:check-updates'], ['om:install-update'], ['om:pick-directory']]);
  const file = new File([], 'photo');
  expect(folders.getPathForFile(file)).toBe('selected');
  expect(getPathForFile).toHaveBeenCalledWith(file);
 } finally {
  vi.unstubAllGlobals();
  if (previous) require.cache[id] = previous;
  else delete require.cache[id];
 }
});
