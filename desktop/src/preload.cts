import { contextBridge, ipcRenderer } from 'electron';

contextBridge.exposeInMainWorld('desktopApi', {
  isElectron: true,
  setAlwaysOnTop: (enabled: boolean) =>
    ipcRenderer.invoke('window:set-always-on-top', Boolean(enabled)),
  getAlwaysOnTop: () => ipcRenderer.invoke('window:get-always-on-top'),
  setMiniMode: (enabled: boolean) =>
    ipcRenderer.invoke('window:set-mini-mode', Boolean(enabled)),
  getMiniMode: () => ipcRenderer.invoke('window:get-mini-mode'),
  hideToTray: () => ipcRenderer.invoke('window:hide-to-tray'),
  openExternal: (url: string) => ipcRenderer.invoke('shell:open-external', url),
  openInVscode: (dirPath: string) =>
    ipcRenderer.invoke('shell:open-vscode', String(dirPath ?? '')),
  openPathInExplorer: (targetPath: string) =>
    ipcRenderer.invoke('shell:open-path', String(targetPath ?? '')),
  pickDirectory: (defaultPath?: string) =>
    ipcRenderer.invoke(
      'dialog:pick-directory',
      typeof defaultPath === 'string' ? defaultPath : undefined,
    ),
  showNotification: (
    title: string,
    body: string,
    options?: { silent?: boolean },
  ) =>
    ipcRenderer.invoke(
      'notification:show',
      String(title ?? ''),
      String(body ?? ''),
      options ? { silent: Boolean(options.silent) } : undefined,
    ),
  onMiniModeChanged: (cb: (enabled: boolean) => void) => {
    const handler = (_e: Electron.IpcRendererEvent, enabled: boolean) => cb(Boolean(enabled));
    ipcRenderer.on('window:mini-mode-changed', handler);
    return () => {
      ipcRenderer.removeListener('window:mini-mode-changed', handler);
    };
  },
  onAlwaysOnTopChanged: (cb: (enabled: boolean) => void) => {
    const handler = (_e: Electron.IpcRendererEvent, enabled: boolean) => cb(Boolean(enabled));
    ipcRenderer.on('window:always-on-top-changed', handler);
    return () => {
      ipcRenderer.removeListener('window:always-on-top-changed', handler);
    };
  },
  onNavigateTab: (cb: (tab: 'monitor' | 'summaries' | 'music') => void) => {
    const handler = (
      _e: Electron.IpcRendererEvent,
      tab: 'monitor' | 'summaries' | 'music',
    ) => cb(tab);
    ipcRenderer.on('window:navigate-tab', handler);
    return () => {
      ipcRenderer.removeListener('window:navigate-tab', handler);
    };
  },
});
