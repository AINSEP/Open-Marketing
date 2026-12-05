import electron = require('electron');

const { contextBridge, ipcRenderer, webUtils } = electron;
if (process.isMainFrame) {
  contextBridge.exposeInMainWorld('omDesktopFolders', {
    pickFolder: (): Promise<string | null> => ipcRenderer.invoke('om:pick-directory'),
    getPathForFile: (file: File) => webUtils.getPathForFile(file),
  });
}
