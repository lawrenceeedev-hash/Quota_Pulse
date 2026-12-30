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
  nativeTheme,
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
import type {
  PomodoroAlertAction,
  PomodoroAlertPayload,
  QuotaSnapshot,
} from '@quota/shared';

const currentDir =
  typeof __dirname !== 'undefined'
    ? __dirname
    : path.dirname(fileURLToPath(import.meta.url));
const projectRoot = path.resolve(currentDir, '..', '..');

let mainWindow: Electron.BrowserWindow | null = null;
let pomodoroAlertWindow: Electron.BrowserWindow | null = null;
let pendingPomodoroAlert: PomodoroAlertPayload | null = null;
let alertActionDelivered = false;
let bringToFrontRestoreTimer: NodeJS.Timeout | null = null;
let tray: Electron.Tray | null = null;
let musicWebviewDarkMode = true;
const activeMusicWebviews = new Set<Electron.WebContents>();
const webviewDarkCssKeys = new WeakMap<Electron.WebContents, string>();
let serverCtx: RunningAppContext | null = null;
let serverUrl = '';
let isQuitting = false;
let isShuttingDown = false;
let isMiniMode = false;
let allowedOrigin = '';
let savedNormalBounds: Electron.Rectangle | null = null;
let savedWasMaximizedBeforeMini = false;
let savedWasFullScreenBeforeMini = false;
let savedAlwaysOnTopBeforeMini = false;
let cancelPendingMiniTransition: (() => void) | null = null;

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

function getTargetDisplayForBounds(
  bounds: Electron.Rectangle,
): Electron.Display {
  // Use window center rather than getDisplayMatching so Windows maximized
  // -8px frame overhangs cannot accidentally pick an adjacent monitor.
  const centerPoint = {
    x: Math.round(bounds.x + bounds.width / 2),
    y: Math.round(bounds.y + bounds.height / 2),
  };
  return screen.getDisplayNearestPoint(centerPoint);
}

function clampBoundsToDisplay(
  bounds: Electron.Rectangle,
  display: Electron.Display,
  minWidth: number,
  minHeight: number,
): Electron.Rectangle {
  const { workArea } = display;
  const width = Math.max(minWidth, Math.min(bounds.width, workArea.width));
  const height = Math.max(minHeight, Math.min(bounds.height, workArea.height));
  const x = Math.max(
    workArea.x,
    Math.min(bounds.x, workArea.x + workArea.width - width),
  );
  const y = Math.max(
    workArea.y,
    Math.min(bounds.y, workArea.y + workArea.height - height),
  );
  return {
    x: Math.round(x),
    y: Math.round(y),
    width: Math.round(width),
    height: Math.round(height),
  };
}

function applyBoundsWithDpiGuard(
  win: Electron.BrowserWindow,
  targetBounds: Electron.Rectangle,
): void {
  win.setBounds(targetBounds);
  // On Windows mixed-DPI multi-monitor setups, the first setBounds can scale
  // width/height by the old monitor's DPI before settling on the new monitor.
  const actual = win.getBounds();
  if (
    Math.abs(actual.width - targetBounds.width) > 2 ||
    Math.abs(actual.height - targetBounds.height) > 2 ||
    Math.abs(actual.x - targetBounds.x) > 4 ||
    Math.abs(actual.y - targetBounds.y) > 4
  ) {
    win.setBounds(targetBounds);
  }
}

function clearPendingMiniTransition(): void {
  if (cancelPendingMiniTransition) {
    cancelPendingMiniTransition();
    cancelPendingMiniTransition = null;
  }
}

function setMiniMode(enabled: boolean): boolean {
  if (!mainWindow || mainWindow.isDestroyed()) return false;
  if (enabled === isMiniMode) return isMiniMode;

  clearPendingMiniTransition();

  if (enabled) {
    const win = mainWindow;
    const wasFullScreen = win.isFullScreen();
    const wasMaximized = win.isMaximized();
    const currentBounds = win.getBounds();
    const normalBounds = win.getNormalBounds();

    savedWasFullScreenBeforeMini = wasFullScreen;
    savedWasMaximizedBeforeMini = wasMaximized;
    savedNormalBounds =
      normalBounds.width > 0 && normalBounds.height > 0
        ? normalBounds
        : currentBounds;
    savedAlwaysOnTopBeforeMini = win.isAlwaysOnTop();
    isMiniMode = true;

    const display = getTargetDisplayForBounds(currentBounds);
    const workArea = display.workArea;
    const activeTodoCount =
      serverCtx?.todoStore.list().filter((t) => t.status !== 'done').length ?? 3;
    const width = Math.min(290, Math.max(250, workArea.width - 32));
    const height = Math.min(
      360,
      Math.max(150, workArea.height - 32),
      Math.max(205, 104 + Math.max(1, activeTodoCount) * 32),
    );
    const targetBounds: Electron.Rectangle = {
      x: Math.round(workArea.x + workArea.width - width - 16),
      y: Math.round(workArea.y + 16),
      width: Math.round(width),
      height: Math.round(height),
    };

    if (win.isMinimized()) {
      win.restore();
    }
    // Exit fullscreen / maximized BEFORE disabling fullScreenable / maximizable
    // or applying mini bounds, otherwise Windows ignores setBounds or snaps back.
    if (wasFullScreen) {
      win.setFullScreen(false);
    }
    if (wasMaximized) {
      win.unmaximize();
    }

    const finalizeMiniBounds = () => {
      if (!mainWindow || mainWindow.isDestroyed() || !isMiniMode) return;
      if (mainWindow.isFullScreen()) {
        mainWindow.setFullScreen(false);
      }
      if (mainWindow.isMaximized()) {
        mainWindow.unmaximize();
      }
      mainWindow.setMinimumSize(250, 150);
      applyBoundsWithDpiGuard(mainWindow, targetBounds);
      if (!mainWindow.isFullScreen()) {
        mainWindow.setFullScreenable(false);
      }
      if (!mainWindow.isMaximized()) {
        mainWindow.setMaximizable(false);
      }
      mainWindow.setAlwaysOnTop(true);
    };

    finalizeMiniBounds();

    // Windows finishes leaving fullscreen / unmaximizing asynchronously and may
    // restore pre-maximize bounds after our synchronous call; re-enforce once
    // the transition settles.
    if (wasFullScreen || wasMaximized) {
      const onLeaveFullScreen = () => finalizeMiniBounds();
      const onUnmaximize = () => finalizeMiniBounds();
      win.on('leave-full-screen', onLeaveFullScreen);
      win.on('unmaximize', onUnmaximize);

      const timer1 = setTimeout(() => finalizeMiniBounds(), 80);
      const timer2 = setTimeout(() => {
        finalizeMiniBounds();
        clearPendingMiniTransition();
      }, 220);
      timer1.unref?.();
      timer2.unref?.();

      cancelPendingMiniTransition = () => {
        clearTimeout(timer1);
        clearTimeout(timer2);
        if (!win.isDestroyed()) {
          win.removeListener('leave-full-screen', onLeaveFullScreen);
          win.removeListener('unmaximize', onUnmaximize);
        }
      };
    }
  } else {
    const win = mainWindow;
    isMiniMode = false;
    win.setMaximizable(true);
    win.setFullScreenable(true);
    win.setMinimumSize(380, 420);
    win.setAlwaysOnTop(savedAlwaysOnTopBeforeMini);

    if (savedNormalBounds) {
      const targetDisplay = getTargetDisplayForBounds(savedNormalBounds);
      const safeBounds = clampBoundsToDisplay(
        savedNormalBounds,
        targetDisplay,
        380,
        420,
      );
      applyBoundsWithDpiGuard(win, safeBounds);
    } else {
      win.setSize(1240, 780);
      win.center();
    }

    if (savedWasFullScreenBeforeMini) {
      win.setFullScreen(true);
    } else if (savedWasMaximizedBeforeMini) {
      win.maximize();
    }
    savedWasFullScreenBeforeMini = false;
    savedWasMaximizedBeforeMini = false;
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

  mainWindow.on('focus', () => {
    mainWindow?.flashFrame(false);
  });

  mainWindow.on('closed', () => {
    clearPendingMiniTransition();
    closePomodoroAlertWindow(false);
    isMiniMode = false;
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

function assertAuthorizedAlertIpc(event: Electron.IpcMainInvokeEvent): void {
  const isFromAlert =
    Boolean(pomodoroAlertWindow) &&
    !pomodoroAlertWindow!.isDestroyed() &&
    event.senderFrame === pomodoroAlertWindow!.webContents.mainFrame;
  const isFromMain =
    Boolean(mainWindow) &&
    !mainWindow!.isDestroyed() &&
    event.senderFrame === mainWindow!.webContents.mainFrame;
  if (!isFromAlert && !isFromMain) {
    throw new Error('Unauthorized alert IPC sender');
  }
  const frameUrl = event.senderFrame?.url ?? '';
  if (allowedOrigin) {
    try {
      if (new URL(frameUrl).origin !== allowedOrigin) {
        throw new Error('Unauthorized alert IPC origin');
      }
    } catch {
      throw new Error('Unauthorized alert IPC origin');
    }
  }
}

function sanitizePomodoroAlertPayload(raw: unknown): PomodoroAlertPayload | null {
  if (!raw || typeof raw !== 'object') return null;
  const rec = raw as Record<string, unknown>;
  const finishedMode =
    rec.finishedMode === 'work' || rec.finishedMode === 'break'
      ? rec.finishedMode
      : null;
  const nextMode =
    rec.nextMode === 'work' || rec.nextMode === 'break'
      ? rec.nextMode
      : finishedMode === 'work'
        ? 'break'
        : 'work';
  if (!finishedMode) return null;

  const id =
    typeof rec.id === 'string' && rec.id.trim()
      ? rec.id.trim().slice(0, 80)
      : `alert-${Date.now()}`;
  const durationMinutes = Math.max(
    1,
    Math.min(180, Math.round(Number(rec.durationMinutes) || 25)),
  );
  const nextDurationMinutes = Math.max(
    1,
    Math.min(180, Math.round(Number(rec.nextDurationMinutes) || 5)),
  );
  const todoTitle =
    typeof rec.todoTitle === 'string' && rec.todoTitle.trim()
      ? rec.todoTitle.trim().slice(0, 140)
      : null;
  const pomodoroCountNum = Number(rec.pomodoroCount);
  const pomodoroCount =
    rec.pomodoroCount !== null &&
    rec.pomodoroCount !== undefined &&
    Number.isFinite(pomodoroCountNum) &&
    pomodoroCountNum >= 0
      ? Math.round(pomodoroCountNum)
      : null;
  const completedAt =
    typeof rec.completedAt === 'string' && !Number.isNaN(Date.parse(rec.completedAt))
      ? rec.completedAt
      : new Date().toISOString();

  return {
    id,
    finishedMode,
    nextMode,
    durationMinutes,
    nextDurationMinutes,
    todoTitle,
    pomodoroCount,
    autoStartedNext: Boolean(rec.autoStartedNext),
    completedAt,
    isPreview: Boolean(rec.isPreview),
  };
}

function bringMainWindowToFront(options?: {
  flash?: boolean;
  keepAlertAbove?: boolean;
}): void {
  if (!mainWindow || mainWindow.isDestroyed()) {
    createMainWindow();
  }
  const win = mainWindow;
  if (!win || win.isDestroyed()) return;

  const wasAlwaysOnTop = win.isAlwaysOnTop();
  if (win.isMinimized()) {
    win.restore();
  }
  if (!win.isVisible()) {
    win.show();
  }

  // Use temporary top-level elevation so Windows actually brings the window
  // over fullscreen/active apps instead of only blinking in the taskbar.
  const elevationLevel = options?.keepAlertAbove ? 'floating' : 'screen-saver';
  win.setAlwaysOnTop(true, elevationLevel);
  win.moveTop();
  win.focus();
  app.focus({ steal: true });
  if (options?.flash) {
    win.flashFrame(true);
  }
  win.webContents.send('window:navigate-tab', 'monitor');
  updateTray(serverCtx?.poller.getSnapshots() ?? []);

  if (bringToFrontRestoreTimer) {
    clearTimeout(bringToFrontRestoreTimer);
    bringToFrontRestoreTimer = null;
  }
  if (!wasAlwaysOnTop && !isMiniMode) {
    bringToFrontRestoreTimer = setTimeout(() => {
      bringToFrontRestoreTimer = null;
      if (!win.isDestroyed() && !isMiniMode) {
        win.setAlwaysOnTop(false);
      }
    }, 450);
    bringToFrontRestoreTimer.unref?.();
  }
}

function closePomodoroAlertWindow(notifyDismiss = false): void {
  const prevAlert = pendingPomodoroAlert;
  pendingPomodoroAlert = null;
  if (pomodoroAlertWindow && !pomodoroAlertWindow.isDestroyed()) {
    alertActionDelivered = !notifyDismiss;
    pomodoroAlertWindow.close();
  }
  pomodoroAlertWindow = null;
  if (notifyDismiss && prevAlert && mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send('pomodoro:alert-action', 'dismiss', prevAlert.id);
  }
}

function getCenterBoundsForCursorDisplay(
  width: number,
  height: number,
): Electron.Rectangle {
  const cursorPoint = screen.getCursorScreenPoint();
  const display = screen.getDisplayNearestPoint(cursorPoint);
  const { workArea } = display;
  const clampedW = Math.min(width, Math.max(320, workArea.width - 32));
  const clampedH = Math.min(height, Math.max(260, workArea.height - 32));
  return {
    x: Math.round(workArea.x + (workArea.width - clampedW) / 2),
    y: Math.round(workArea.y + (workArea.height - clampedH) / 2),
    width: Math.round(clampedW),
    height: Math.round(clampedH),
  };
}

function showPomodoroAlertWindow(payload: PomodoroAlertPayload): boolean {
  const preloadPath = path.join(currentDir, 'preload.cjs');
  const targetBounds = getCenterBoundsForCursorDisplay(500, 372);
  pendingPomodoroAlert = payload;
  alertActionDelivered = false;

  if (pomodoroAlertWindow && !pomodoroAlertWindow.isDestroyed()) {
    applyBoundsWithDpiGuard(pomodoroAlertWindow, targetBounds);
    pomodoroAlertWindow.setAlwaysOnTop(true, 'screen-saver');
    pomodoroAlertWindow.show();
    pomodoroAlertWindow.moveTop();
    pomodoroAlertWindow.focus();
    app.focus({ steal: true });
    pomodoroAlertWindow.webContents.send('pomodoro:alert-data', payload);
    return true;
  }

  const base = process.env.QUOTA_DEV_URL ?? serverUrl;
  let alertUrl: string;
  try {
    const parsed = new URL(base);
    parsed.searchParams.set('view', 'pomodoro-alert');
    alertUrl = parsed.toString();
  } catch {
    return false;
  }

  const win = new BrowserWindow({
    x: targetBounds.x,
    y: targetBounds.y,
    width: targetBounds.width,
    height: targetBounds.height,
    frame: false,
    resizable: false,
    movable: true,
    minimizable: false,
    maximizable: false,
    fullscreenable: false,
    skipTaskbar: true,
    alwaysOnTop: true,
    show: false,
    title: 'QuotaPulse · 番茄钟提醒',
    backgroundColor: '#11141c',
    icon: createTrayIcon(),
    webPreferences: {
      preload: preloadPath,
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      backgroundThrottling: false,
    },
  });

  pomodoroAlertWindow = win;

  win.webContents.on('will-navigate', (event, url) => {
    try {
      if (allowedOrigin && new URL(url).origin !== allowedOrigin) {
        event.preventDefault();
      }
    } catch {
      event.preventDefault();
    }
  });

  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));

  win.webContents.on('did-fail-load', () => {
    if (!win.isDestroyed()) {
      win.close();
    }
  });

  win.webContents.on('render-process-gone', () => {
    if (!win.isDestroyed()) {
      win.close();
    }
  });

  win.once('ready-to-show', () => {
    if (win.isDestroyed()) return;
    applyBoundsWithDpiGuard(win, targetBounds);
    win.setAlwaysOnTop(true, 'screen-saver');
    win.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });
    win.show();
    win.moveTop();
    win.focus();
    app.focus({ steal: true });
    if (pendingPomodoroAlert) {
      win.webContents.send('pomodoro:alert-data', pendingPomodoroAlert);
    }
  });

  win.on('closed', () => {
    const closedAlert = pendingPomodoroAlert;
    if (pomodoroAlertWindow === win) {
      pomodoroAlertWindow = null;
    }
    pendingPomodoroAlert = null;
    if (!alertActionDelivered && closedAlert && mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send('pomodoro:alert-action', 'dismiss', closedAlert.id);
    }
    alertActionDelivered = false;
  });

  void win.loadURL(alertUrl);
  return true;
}

function applyWebviewDarkMode(
  contents: Electron.WebContents,
  enabled: boolean,
): void {
  if (contents.isDestroyed()) return;

  // Use Chromium Blink's native Auto Dark Mode & default dark canvas via CDP on
  // the embedded webview only:
  // - Eliminates white flash during initial page load
  // - Darkens light sites (including Shadow DOM like Bilibili comments)
  // - Automatically skips already-dark sites (e.g. YouTube dark theme)
  // - Keeps <video>, thumbnails, and images un-inverted and preserves position:fixed
  try {
    if (!contents.debugger.isAttached()) {
      contents.debugger.attach('1.3');
    }
    void contents.debugger
      .sendCommand('Emulation.setDefaultBackgroundColorOverride', {
        color: enabled ? { r: 13, g: 15, b: 19, a: 1 } : undefined,
      })
      .catch(() => {});
    void contents.debugger
      .sendCommand('Emulation.setAutoDarkModeOverride', { enabled })
      .catch(() => {});
  } catch {
    // ignore if debugger cannot attach
  }

  const prevKey = webviewDarkCssKeys.get(contents);
  if (enabled) {
    if (!prevKey) {
      void contents
        .insertCSS(':root { color-scheme: dark !important; }')
        .then((key) => {
          if (!contents.isDestroyed()) {
            webviewDarkCssKeys.set(contents, key);
          }
        })
        .catch(() => {});
    }
  } else if (prevKey) {
    webviewDarkCssKeys.delete(contents);
    void contents.removeInsertedCSS(prevKey).catch(() => {});
  }
}

function setAllMusicWebviewDarkMode(enabled: boolean): boolean {
  musicWebviewDarkMode = Boolean(enabled);
  for (const contents of Array.from(activeMusicWebviews)) {
    if (contents.isDestroyed()) {
      activeMusicWebviews.delete(contents);
      continue;
    }
    applyWebviewDarkMode(contents, musicWebviewDarkMode);
  }
  return musicWebviewDarkMode;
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
  ipcMain.handle(
    'pomodoro:trigger-alert',
    (
      event,
      rawPayload: PomodoroAlertPayload,
      options?: { strongAlertPopup?: boolean; bringToFront?: boolean },
    ) => {
      assertAuthorizedIpc(event);
      if (process.env.QUOTA_SMOKE_TEST === '1') {
        return false;
      }
      const payload = sanitizePomodoroAlertPayload(rawPayload);
      if (!payload) return false;

      const wantPopup = options?.strongAlertPopup !== false;
      const wantBringToFront = options?.bringToFront !== false;

      if (wantBringToFront) {
        bringMainWindowToFront({
          flash: true,
          keepAlertAbove: wantPopup,
        });
      } else if (mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.flashFrame(true);
      }

      if (wantPopup) {
        return showPomodoroAlertWindow(payload);
      }
      return false;
    },
  );
  ipcMain.handle('pomodoro:dismiss-alert', (event) => {
    assertAuthorizedAlertIpc(event);
    mainWindow?.flashFrame(false);
    closePomodoroAlertWindow(false);
  });
  ipcMain.handle('pomodoro:get-pending-alert', (event) => {
    assertAuthorizedAlertIpc(event);
    return pendingPomodoroAlert;
  });
  ipcMain.handle(
    'pomodoro:alert-action',
    (event, rawAction: PomodoroAlertAction, rawAlertId: string) => {
      assertAuthorizedAlertIpc(event);
      const action: PomodoroAlertAction =
        rawAction === 'start_next' ||
        rawAction === 'focus_main' ||
        rawAction === 'dismiss'
          ? rawAction
          : 'dismiss';
      const alertId =
        typeof rawAlertId === 'string' && rawAlertId.trim()
          ? rawAlertId.trim().slice(0, 80)
          : pendingPomodoroAlert?.id ?? '';

      alertActionDelivered = true;
      closePomodoroAlertWindow(false);
      mainWindow?.flashFrame(false);

      if (action === 'focus_main') {
        bringMainWindowToFront({ flash: false, keepAlertAbove: false });
      }
      if (mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.webContents.send('pomodoro:alert-action', action, alertId);
      }
    },
  );
  ipcMain.handle(
    'music:set-webview-dark-mode',
    (event, enabled: boolean) => {
      assertAuthorizedIpc(event);
      return setAllMusicWebviewDarkMode(Boolean(enabled));
    },
  );
  ipcMain.handle('music:get-webview-dark-mode', (event) => {
    assertAuthorizedIpc(event);
    return musicWebviewDarkMode;
  });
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
    activeMusicWebviews.add(contents);
    applyWebviewDarkMode(contents, musicWebviewDarkMode);

    contents.on('dom-ready', () => {
      if (musicWebviewDarkMode) {
        webviewDarkCssKeys.delete(contents);
        applyWebviewDarkMode(contents, true);
      }
    });

    contents.on('did-navigate', () => {
      if (musicWebviewDarkMode) {
        webviewDarkCssKeys.delete(contents);
        applyWebviewDarkMode(contents, true);
      }
    });

    contents.on('destroyed', () => {
      activeMusicWebviews.delete(contents);
      webviewDarkCssKeys.delete(contents);
      try {
        if (contents.debugger.isAttached()) {
          contents.debugger.detach();
        }
      } catch {
        // ignore
      }
    });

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

  // Tell Chromium & embedded web pages that QuotaPulse uses a dark theme
  nativeTheme.themeSource = 'dark';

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
    closePomodoroAlertWindow(false);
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
