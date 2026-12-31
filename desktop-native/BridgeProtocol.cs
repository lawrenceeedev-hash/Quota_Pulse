namespace QuotaPulse.Desktop;

internal static class BridgeProtocol
{
    /// <summary>
    /// Injected via CoreWebView2.AddScriptToExecuteOnDocumentCreatedAsync before any page
    /// scripts run, providing a 100% drop-in window.desktopApi compatible with the React app
    /// plus native WebView2 child musicPlayer controls.
    /// </summary>
    public const string InitScript = """
(() => {
  if (window.desktopApi && window.desktopApi.isNativeWebView2) return;
  const webview = window.chrome && window.chrome.webview;
  if (!webview) return;

  let nextId = 1;
  const pending = new Map();
  const listeners = new Map();

  function addEventListener(eventName, cb) {
    if (typeof cb !== 'function') return () => {};
    let set = listeners.get(eventName);
    if (!set) {
      set = new Set();
      listeners.set(eventName, set);
    }
    set.add(cb);
    return () => {
      set.delete(cb);
    };
  }

  function emitEvent(eventName, args) {
    const set = listeners.get(eventName);
    if (!set || set.size === 0) return;
    for (const cb of Array.from(set)) {
      try {
        cb(...args);
      } catch (err) {
        console.error('[QuotaPulse Bridge] listener error:', err);
      }
    }
  }

  webview.addEventListener('message', (event) => {
    const msg = event.data;
    if (!msg || typeof msg !== 'object') return;

    if (msg.kind === 'response' && msg.id != null) {
      const entry = pending.get(msg.id);
      if (!entry) return;
      pending.delete(msg.id);
      if (msg.ok) {
        entry.resolve(msg.result);
      } else {
        entry.reject(new Error(msg.error || 'Native host call failed'));
      }
      return;
    }

    if (msg.kind === 'event' && typeof msg.event === 'string') {
      const args = Array.isArray(msg.args) ? msg.args : [];
      emitEvent(msg.event, args);
    }
  });

  function invoke(method, params) {
    return new Promise((resolve, reject) => {
      const id = nextId++;
      pending.set(id, { resolve, reject });
      try {
        webview.postMessage({ kind: 'request', id, method, params: params ?? null });
      } catch (err) {
        pending.delete(id);
        reject(err);
      }
    });
  }

  // Enable native frameless drag on .app-drag-region elements (used by PomodoroAlertWindowView)
  window.addEventListener('mousedown', (e) => {
    if (e.button !== 0) return;
    const target = e.target;
    if (!(target instanceof Element)) return;
    if (!target.closest('.app-drag-region')) return;
    if (target.closest('.app-no-drag, button, a, input, textarea, select')) return;
    try {
      webview.postMessage({ kind: 'notify', method: 'window:start-drag' });
    } catch {
      // ignore
    }
  }, true);

  window.desktopApi = {
    isElectron: true,
    isNativeWebView2: true,

    setAlwaysOnTop: (enabled) => invoke('window:set-always-on-top', { enabled: Boolean(enabled) }),
    getAlwaysOnTop: () => invoke('window:get-always-on-top'),
    setMiniMode: (enabled) => invoke('window:set-mini-mode', { enabled: Boolean(enabled) }),
    getMiniMode: () => invoke('window:get-mini-mode'),
    hideToTray: () => invoke('window:hide-to-tray'),

    openExternal: (url) => invoke('shell:open-external', { url: String(url ?? '') }),
    openInVscode: (dirPath) => invoke('shell:open-vscode', { path: String(dirPath ?? '') }),
    openPathInExplorer: (targetPath) => invoke('shell:open-path', { path: String(targetPath ?? '') }),
    pickDirectory: (defaultPath) => invoke('dialog:pick-directory', {
      defaultPath: typeof defaultPath === 'string' ? defaultPath : null,
    }),

    showNotification: (title, body, options) => invoke('notification:show', {
      title: String(title ?? ''),
      body: String(body ?? ''),
      silent: Boolean(options && options.silent),
    }),

    triggerPomodoroAlert: (payload, options) => invoke('pomodoro:trigger-alert', {
      payload: payload ?? null,
      strongAlertPopup: options && options.strongAlertPopup !== undefined ? Boolean(options.strongAlertPopup) : true,
      bringToFront: options && options.bringToFront !== undefined ? Boolean(options.bringToFront) : true,
    }),
    dismissPomodoroAlert: () => invoke('pomodoro:dismiss-alert'),
    getPendingPomodoroAlert: () => invoke('pomodoro:get-pending-alert'),
    onPomodoroAlertData: (cb) => addEventListener('pomodoro:alert-data', cb),
    sendPomodoroAlertAction: (action, alertId) => invoke('pomodoro:alert-action', {
      action: String(action ?? 'dismiss'),
      alertId: String(alertId ?? ''),
    }),
    onPomodoroAlertAction: (cb) => addEventListener('pomodoro:alert-action', cb),

    setMusicWebviewDarkMode: (enabled) => invoke('music:set-webview-dark-mode', { enabled: Boolean(enabled) }),
    getMusicWebviewDarkMode: () => invoke('music:get-webview-dark-mode'),

    onMiniModeChanged: (cb) => addEventListener('window:mini-mode-changed', cb),
    onAlwaysOnTopChanged: (cb) => addEventListener('window:always-on-top-changed', cb),
    onNavigateTab: (cb) => addEventListener('window:navigate-tab', cb),

    musicPlayer: {
      load: (url, options) => invoke('music-player:load', {
        url: String(url ?? ''),
        darkMode: options && options.darkMode !== undefined ? Boolean(options.darkMode) : true,
        muted: Boolean(options && options.muted),
      }),
      stop: () => invoke('music-player:stop'),
      setVisible: (visible) => invoke('music-player:set-visible', { visible: Boolean(visible) }),
      setBounds: (rect) => invoke('music-player:set-bounds', rect || {}),
      goBack: () => invoke('music-player:go-back'),
      goForward: () => invoke('music-player:go-forward'),
      reload: () => invoke('music-player:reload'),
      setMuted: (muted) => invoke('music-player:set-muted', { muted: Boolean(muted) }),
      setDarkMode: (enabled) => invoke('music-player:set-dark-mode', { enabled: Boolean(enabled) }),
      onLoadingChanged: (cb) => addEventListener('music-player:loading-changed', cb),
    },
  };
})();
""";
}
