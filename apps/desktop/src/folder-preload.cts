import electron = require('electron');

const { contextBridge, ipcRenderer, webUtils } = electron;
if (process.isMainFrame) {
  contextBridge.exposeInMainWorld('omDesktopUpdates', {
    getAppVersion: (): Promise<string> => ipcRenderer.invoke('om:app-version'),
    getUpdateState: () => ipcRenderer.invoke('om:update-state'),
    checkForUpdates: (): Promise<void> => ipcRenderer.invoke('om:check-updates'),
    installAndRestart: (): Promise<boolean> => ipcRenderer.invoke('om:install-update'),
  });
  contextBridge.exposeInMainWorld('omDesktopFolders', {
    pickFolder: (): Promise<string | null> => ipcRenderer.invoke('om:pick-directory'),
    getPathForFile: (file: File) => webUtils.getPathForFile(file),
  });
}
