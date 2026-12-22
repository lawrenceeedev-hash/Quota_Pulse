import { existsSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import electron, { type MenuItemConstructorOptions } from 'electron';
const {
  app,
  BrowserWindow,
  dialog,
  ipcMain,
  Menu,
  nativeImage,
  net,
  Notification,
  screen,
  shell,
  Tray,
} = electron;
import {
  createAppServer,
  openDirectoryInVscode,
  setAdapterFetch,
  type RunningAppContext,
} from '@quota/server';
import type { QuotaSnapshot } from '@quota/shared';

const currentDir =
  typeof __dirname !== 'undefined'
    ? __dirname
    : path.dirname(fileURLToPath(import.meta.url));
const projectRoot = path.resolve(currentDir, '..', '..');

let mainWindow: Electron.BrowserWindow | null = null;
let tray: Electron.Tray | null = null;
let serverCtx: RunningAppContext | null = null;
let serverUrl = '';
let isQuitting = false;
let isShuttingDown = false;
let isMiniMode = false;
let allowedOrigin = '';
let savedNormalBounds: Electron.Rectangle | null = null;
let savedAlwaysOnTopBeforeMini = false;

function createTrayIcon(): Electron.NativeImage {
  // Programmatic 32x32 crisp dark badge with emerald quota arc (no external assets needed)
  const size = 32;
  const buf = Buffer.alloc(size * size * 4);
  const cx = (size - 1) / 2;
  const cy = (size - 1) / 2;

  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const dx = x - cx;
      const dy = y - cy;
      const r = Math.hypot(dx, dy);
      const idx = (y * size + x) * 4;

      if (r <= 14.5) {
        // Dark obsidian circle background (#141820)
        let red = 20;
        let green = 24;
        let blue = 32;
        let alpha = 255;

        if (r > 13.3) {
          // Subtle outer rim
          red = 46;
          green = 56;
          blue = 72;
        } else if (r >= 8.2 && r <= 12.0) {
          // Ring gauge: emerald active arc (~270deg), slate track
          const angle = Math.atan2(dy, dx); // -PI..PI
          const isActive = angle > -Math.PI * 0.75 && angle < Math.PI * 0.85;
          if (isActive) {
            red = 52;
            green = 211;
            blue = 153; // emerald-400
          } else {
            red = 51;
            green = 65;
            blue = 85;
          }
        } else if (r <= 3.6) {
          // Bright center indicator dot
          red = 56;
          green = 189;
          blue = 248; // sky-400
        }

        // BGRA on Windows for Electron createFromBitmap
        buf[idx] = blue;
        buf[idx + 1] = green;
        buf[idx + 2] = red;
        buf[idx + 3] = alpha;
      }
    }
  }

  return nativeImage.createFromBitmap(buf, { width: size, height: size });
}

function formatCompactTrayLine(snap: QuotaSnapshot): string {
  if (snap.status === 'loading') return `${snap.name} · 正在刷新...`;
  if (snap.status === 'error' && snap.windows.length === 0) {
    return `${snap.name} · 查询失败`;
  }
  const parts: string[] = [];
  for (const w of snap.windows.slice(0, 2)) {
    if (w.kind === 'subscription') continue;
    if (w.remainingAmount != null && w.unit === 'USD') {
      const pct =
        w.remainingPercent != null ? ` (${Math.round(w.remainingPercent)}%)` : '';
      parts.push(`$${w.remainingAmount.toFixed(1)}${pct}`);
    } else if (w.remainingPercent != null) {
      const lbl = w.group ? `${w.group} ${w.label}` : w.label;
      parts.push(`${lbl} ${Math.round(w.remainingPercent)}%`);
    }
  }
  const suffix = snap.stale ? ' [缓存]' : '';
  return `${snap.name} · ${parts.join(' / ') || snap.headline || '正常'}${suffix}`;
}

function updateTray(snapshots: QuotaSnapshot[]): void {
  if (!tray) return;

  const tooltipLines = [
    'QuotaPulse — AI 订阅额度监控',
    ...snapshots.slice(0, 6).map(formatCompactTrayLine),
  ];
  tray.setToolTip(tooltipLines.join('\n').slice(0, 127));

  const quotaItems: MenuItemConstructorOptions[] =
    snapshots.length > 0
      ? snapshots.map((s) => ({
          label: formatCompactTrayLine(s),
          enabled: false,
        }))
      : [{ label: '正在加载各平台额度...', enabled: false }];

  const menu = Menu.buildFromTemplate([
    { label: 'QuotaPulse 实时额度', enabled: false },
    { type: 'separator' },
    ...quotaItems,
    { type: 'separator' },
    {
      label: mainWindow?.isVisible() ? '隐藏到托盘' : '显示主窗口',
      click: () => toggleWindowVisibility(),
    },
    {
      label: '置顶迷你模式',
      type: 'checkbox',
      checked: isMiniMode,
      click: () => setMiniMode(!isMiniMode),
    },
    {
      label: '窗口始终置顶',
      type: 'checkbox',
      checked: Boolean(mainWindow?.isAlwaysOnTop()),
      click: () => {
        if (!mainWindow) return;
        const next = !mainWindow.isAlwaysOnTop();
        mainWindow.setAlwaysOnTop(next);
        mainWindow.webContents.send('window:always-on-top-changed', next);
        updateTray(serverCtx?.poller.getSnapshots() ?? []);
      },
    },
    {
      label: '立即刷新全部额度',
      click: () => {
        void serverCtx?.poller.refreshAll();
      },
    },
    { type: 'separator' },
    {
      label: '退出 QuotaPulse',
      click: () => {
        isQuitting = true;
        app.quit();
      },
    },
  ]);
  tray.setContextMenu(menu);
}

function toggleWindowVisibility(): void {
  if (!mainWindow) {
    createMainWindow();
    updateTray(serverCtx?.poller.getSnapshots() ?? []);
    return;
  }
  if (mainWindow.isVisible() && !mainWindow.isMinimized()) {
    mainWindow.hide();
  } else {
    mainWindow.show();
    if (mainWindow.isMinimized()) mainWindow.restore();
    mainWindow.focus();
  }
  updateTray(serverCtx?.poller.getSnapshots() ?? []);
}

function setMiniMode(enabled: boolean): boolean {
  if (!mainWindow) return false;
  if (enabled === isMiniMode) return isMiniMode;

  if (enabled) {
    savedNormalBounds = mainWindow.getBounds();
    savedAlwaysOnTopBeforeMini = mainWindow.isAlwaysOnTop();
    isMiniMode = true;
    const display = screen.getDisplayMatching(savedNormalBounds);
    const workArea = display.workArea;
    const activeTodoCount =
      serverCtx?.todoStore.list().filter((t) => t.status !== 'done').length ?? 3;
    const width = 290;
    const height = Math.min(360, Math.max(205, 104 + Math.max(1, activeTodoCount) * 32));
    mainWindow.setMinimumSize(250, 150);
    mainWindow.setBounds({
      x: workArea.x + workArea.width - width - 16,
      y: workArea.y + 16,
      width,
      height,
    });
    mainWindow.setAlwaysOnTop(true);
  } else {
    isMiniMode = false;
    mainWindow.setMinimumSize(380, 420);
    mainWindow.setAlwaysOnTop(savedAlwaysOnTopBeforeMini);
    if (savedNormalBounds) {
      mainWindow.setBounds(savedNormalBounds);
    } else {
      mainWindow.setSize(1240, 780);
      mainWindow.center();
    }
  }
  mainWindow.webContents.send('window:mini-mode-changed', isMiniMode);
  mainWindow.webContents.send('window:always-on-top-changed', mainWindow.isAlwaysOnTop());
  updateTray(serverCtx?.poller.getSnapshots() ?? []);
  return isMiniMode;
}

async function startLocalServer(): Promise<string> {
  const dataBaseDir = app.isPackaged ? app.getPath('userData') : projectRoot;
  const dbPath =
    process.env.QUOTA_DB_PATH ?? path.join(dataBaseDir, 'data', 'app.db');
  const staticDir = app.isPackaged
    ? path.join(process.resourcesPath, 'web-dist')
    : path.join(projectRoot, 'web', 'dist');

  serverCtx = await createAppServer({
    dbPath,
    staticDir,
    appBaseDir: dataBaseDir,
    autoStartPoller: true,
  });

  const preferredPort = Number(process.env.QUOTA_PORT ?? 47890);
  try {
    await serverCtx.app.listen({ host: '127.0.0.1', port: preferredPort });
    return `http://127.0.0.1:${preferredPort}`;
  } catch {
    const address = await serverCtx.app.listen({ host: '127.0.0.1', port: 0 });
    return address;
  }
}

function createMainWindow(): void {
  const preloadPath = path.join(currentDir, 'preload.cjs');
  mainWindow = new BrowserWindow({
    width: 1240,
    height: 780,
    minWidth: 380,
    minHeight: 420,
    title: 'QuotaPulse — AI 订阅额度监控与任务调度',
    backgroundColor: '#0d0f13',
    icon: createTrayIcon(),
    autoHideMenuBar: true,
    show: false,
    webPreferences: {
      preload: preloadPath,
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webviewTag: true,
      backgroundThrottling: false,
    },
  });

  // Harden embedded <webview> (used strictly for the in-app music/video player)
  mainWindow.webContents.on('will-attach-webview', (event, webPreferences, params) => {
    delete webPreferences.preload;
    webPreferences.nodeIntegration = false;
    webPreferences.contextIsolation = true;
    webPreferences.sandbox = true;
    try {
      const parsed = new URL(params.src || '');
      if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
        event.preventDefault();
      }
    } catch {
      event.preventDefault();
    }
  });

  mainWindow.once('ready-to-show', () => {
    mainWindow?.show();
  });

  mainWindow.on('close', (event) => {
    if (isQuitting) return;
    const minimizeToTray =
      serverCtx?.providerStore.getSettings().minimizeToTray ?? true;
    if (minimizeToTray) {
      event.preventDefault();
      mainWindow?.hide();
      updateTray(serverCtx?.poller.getSnapshots() ?? []);
    }
  });

  mainWindow.on('closed', () => {
    mainWindow = null;
  });

  mainWindow.webContents.on('will-navigate', (event, url) => {
    try {
      if (allowedOrigin && new URL(url).origin !== allowedOrigin) {
        event.preventDefault();
      }
    } catch {
      event.preventDefault();
    }
  });

  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    if (url.startsWith('http://') || url.startsWith('https://')) {
      void shell.openExternal(url);
    }
    return { action: 'deny' };
  });

  const targetUrl = process.env.QUOTA_DEV_URL ?? serverUrl;
  allowedOrigin = new URL(targetUrl).origin;
  void mainWindow.loadURL(targetUrl);
}

function assertAuthorizedIpc(event: Electron.IpcMainInvokeEvent): void {
  if (!mainWindow || event.senderFrame !== mainWindow.webContents.mainFrame) {
    throw new Error('Unauthorized IPC sender');
  }
  const frameUrl = event.senderFrame?.url ?? '';
  if (allowedOrigin) {
    try {
      if (new URL(frameUrl).origin !== allowedOrigin) {
        throw new Error('Unauthorized IPC origin');
      }
    } catch {
      throw new Error('Unauthorized IPC origin');
    }
  }
}

function registerIpc(): void {
  ipcMain.handle('window:set-always-on-top', (event, enabled: boolean) => {
    assertAuthorizedIpc(event);
    if (!mainWindow) return false;
    mainWindow.setAlwaysOnTop(Boolean(enabled));
    mainWindow.webContents.send('window:always-on-top-changed', mainWindow.isAlwaysOnTop());
    updateTray(serverCtx?.poller.getSnapshots() ?? []);
    return mainWindow.isAlwaysOnTop();
  });
  ipcMain.handle('window:get-always-on-top', (event) => {
    assertAuthorizedIpc(event);
    return Boolean(mainWindow?.isAlwaysOnTop());
  });
  ipcMain.handle('window:set-mini-mode', (event, enabled: boolean) => {
    assertAuthorizedIpc(event);
    return setMiniMode(Boolean(enabled));
  });
  ipcMain.handle('window:get-mini-mode', (event) => {
    assertAuthorizedIpc(event);
    return isMiniMode;
  });
  ipcMain.handle('window:hide-to-tray', (event) => {
    assertAuthorizedIpc(event);
    mainWindow?.hide();
    updateTray(serverCtx?.poller.getSnapshots() ?? []);
  });
  ipcMain.handle('shell:open-external', (event, rawUrl: string) => {
    assertAuthorizedIpc(event);
    try {
      const parsed = new URL(rawUrl);
      if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
        return shell.openExternal(parsed.toString());
      }
    } catch {
      // ignore invalid url
    }
    return undefined;
  });
  ipcMain.handle('shell:open-vscode', (event, dirPath: string) => {
    assertAuthorizedIpc(event);
    const res = openDirectoryInVscode(String(dirPath ?? ''));
    if (res.ok) {
      serverCtx?.workLogStore.recordTodoEvent(
        null,
        path.basename(String(dirPath ?? '')),
        'opened_vscode',
        { path: String(dirPath ?? '') },
      );
    }
    return res;
  });
  ipcMain.handle('shell:open-path', async (event, targetPath: string) => {
    assertAuthorizedIpc(event);
    const raw = String(targetPath ?? '').trim();
    if (!raw || /[\0\r\n]/.test(raw)) {
      return { ok: false, error: '路径无效' };
    }
    const resolved = path.resolve(raw);
    if (!existsSync(resolved)) {
      return { ok: false, error: `路径不存在：${resolved}` };
    }
    const err = await shell.openPath(resolved);
    return err ? { ok: false, error: err } : { ok: true };
  });
  ipcMain.handle(
    'dialog:pick-directory',
    async (event, defaultPath?: string) => {
      assertAuthorizedIpc(event);
      if (!mainWindow) return null;
      const validDefault =
        typeof defaultPath === 'string' &&
        defaultPath.trim().length > 0 &&
        existsSync(defaultPath.trim())
          ? defaultPath.trim()
          : undefined;
      const result = await dialog.showOpenDialog(mainWindow, {
        title: '选择任务工作目录',
        properties: ['openDirectory'],
        ...(validDefault ? { defaultPath: validDefault } : {}),
      });
      if (result.canceled || result.filePaths.length === 0) {
        return null;
      }
      return result.filePaths[0] ?? null;
    },
  );
  ipcMain.handle(
    'notification:show',
    (
      event,
      title: string,
      body: string,
      options?: { silent?: boolean },
    ) => {
      assertAuthorizedIpc(event);
      if (!Notification.isSupported() || process.env.QUOTA_SMOKE_TEST === '1') {
        return false;
      }
      const safeTitle = String(title ?? '').trim().slice(0, 100);
      const safeBody = String(body ?? '').trim().slice(0, 300);
      if (!safeTitle) return false;
      const n = new Notification({
        title: safeTitle,
        body: safeBody,
        silent: Boolean(options?.silent),
      });
      n.on('click', () => {
        if (!mainWindow) createMainWindow();
        mainWindow?.show();
        if (mainWindow?.isMinimized()) mainWindow.restore();
        mainWindow?.focus();
        mainWindow?.webContents.send('window:navigate-tab', 'monitor');
      });
      n.show();
      return true;
    },
  );
}

const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (!mainWindow) {
      createMainWindow();
      return;
    }
    if (!mainWindow.isVisible()) mainWindow.show();
    if (mainWindow.isMinimized()) mainWindow.restore();
    mainWindow.focus();
  });

  app.on('web-contents-created', (_event, contents) => {
    if (contents.getType() !== 'webview') return;
    contents.on('will-navigate', (navEvent, navUrl) => {
      try {
        const parsed = new URL(navUrl);
        if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
          navEvent.preventDefault();
        }
      } catch {
        navEvent.preventDefault();
      }
    });
    contents.setWindowOpenHandler(({ url }) => {
      try {
        const parsed = new URL(url);
        if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
          void contents.loadURL(parsed.toString());
        }
      } catch {
        // ignore
      }
      return { action: 'deny' };
    });
  });

  if (process.platform === 'win32') {
    app.setAppUserModelId('com.quotapulse.app');
  }

  // Allow custom Pomodoro reminder audio to play asynchronously from timer/tray without user-gesture blocking
  app.commandLine.appendSwitch('autoplay-policy', 'no-user-gesture-required');

  app.whenReady().then(async () => {
    setAdapterFetch(async (url, init) => {
      const res = await net.fetch(url, {
        method: init?.method,
        headers: init?.headers,
        body: init?.body,
        signal: init?.signal,
        redirect: 'manual',
      });
      if (res.status >= 300 && res.status < 400) {
        await res.body?.cancel().catch(() => {});
        throw new Error(`接口返回重定向 HTTP ${res.status}，已拦截以防凭证泄漏`);
      }
      if (!res.ok) {
        await res.body?.cancel().catch(() => {});
      }
      return res;
    });
    serverUrl = await startLocalServer();
    registerIpc();
    createMainWindow();

    tray = new Tray(createTrayIcon());
    tray.on('click', () => toggleWindowVisibility());
    updateTray(serverCtx?.poller.getSnapshots() ?? []);
    serverCtx?.poller.subscribe((snaps) => updateTray(snaps));

    serverCtx?.summaryScheduler.subscribe((event) => {
      if (!Notification.isSupported() || process.env.QUOTA_SMOKE_TEST === '1') {
        return;
      }
      if (event.type === 'generated') {
        const n = new Notification({
          title: `QuotaPulse · ${event.summary.title}已生成`,
          body: `已使用 ${event.summary.modelUsed} 自动汇总并同步为 Markdown 文件`,
        });
        n.on('click', () => {
          if (!mainWindow) createMainWindow();
          mainWindow?.show();
          mainWindow?.focus();
          mainWindow?.webContents.send('window:navigate-tab', 'summaries');
        });
        n.show();
      } else if (event.type === 'missed_reminder' && event.pending.length > 0) {
        const labels = event.pending.map((p) => p.label).join('、');
        const n = new Notification({
          title: 'QuotaPulse · 有待补生成的工作总结',
          body: `检测到 ${labels} 尚未生成，点击打开查看并一键补总结`,
        });
        n.on('click', () => {
          if (!mainWindow) createMainWindow();
          mainWindow?.show();
          mainWindow?.focus();
          mainWindow?.webContents.send('window:navigate-tab', 'summaries');
        });
        n.show();
      }
    });

    if (process.env.QUOTA_SMOKE_TEST === '1') {
      const screenshotPath = process.env.QUOTA_SMOKE_SCREENSHOT;
      const miniScreenshotPath = process.env.QUOTA_SMOKE_MINI_SCREENSHOT;
      const summaryScreenshotPath = process.env.QUOTA_SMOKE_SUMMARY_SCREENSHOT;
      setTimeout(async () => {
        try {
          await serverCtx?.poller.refreshAll();
          await new Promise((r) => setTimeout(r, 1200));
          const snaps = serverCtx?.poller.getSnapshots() ?? [];
          console.log(
            '[smoke] snapshots:',
            JSON.stringify(
              snaps.map((s) => ({
                id: s.providerId,
                status: s.status,
                headline: s.headline,
                windows: s.windows.length,
                hasError: Boolean(s.error),
              })),
            ),
          );
          if (screenshotPath && mainWindow) {
            const img = await mainWindow.webContents.capturePage();
            writeFileSync(screenshotPath, img.toPNG());
            console.log('[smoke] saved desktop screenshot:', screenshotPath);
          }
          if (summaryScreenshotPath && mainWindow) {
            mainWindow.webContents.send('window:navigate-tab', 'summaries');
            await new Promise((r) => setTimeout(r, 900));
            const sumImg = await mainWindow.webContents.capturePage();
            writeFileSync(summaryScreenshotPath, sumImg.toPNG());
            console.log('[smoke] saved summary screenshot:', summaryScreenshotPath);
            mainWindow.webContents.send('window:navigate-tab', 'monitor');
          }
          if (miniScreenshotPath && mainWindow) {
            setMiniMode(true);
            await new Promise((r) => setTimeout(r, 600));
            const miniImg = await mainWindow.webContents.capturePage();
            writeFileSync(miniScreenshotPath, miniImg.toPNG());
            console.log('[smoke] saved mini screenshot:', miniScreenshotPath);
            setMiniMode(false);
          }
        } catch (err) {
          console.error('[smoke] error:', err instanceof Error ? err.name : 'unknown');
        } finally {
          isQuitting = true;
          app.quit();
        }
      }, 2500);
    }
  });

  app.on('before-quit', () => {
    isQuitting = true;
  });

  app.on('will-quit', (event) => {
    if (isShuttingDown || !serverCtx) return;
    event.preventDefault();
    isShuttingDown = true;
    const ctxToClose = serverCtx;
    serverCtx = null;
    void Promise.race([
      ctxToClose.closeAll(),
      new Promise<void>((r) => setTimeout(r, 3000)),
    ]).finally(() => {
      app.exit(0);
    });
  });

  app.on('window-all-closed', () => {
    const minimizeToTray =
      serverCtx?.providerStore.getSettings().minimizeToTray ?? true;
    if (isQuitting || !minimizeToTray) {
      isQuitting = true;
      app.quit();
    }
  });
}
