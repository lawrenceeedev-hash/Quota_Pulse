using System.Diagnostics;
using System.Drawing;
using System.Text.Json;
using System.Text.Json.Nodes;
using Microsoft.Web.WebView2.Core;
using Microsoft.Web.WebView2.WinForms;

namespace QuotaPulse.Desktop;

internal sealed class MainForm : Form
{
    private readonly string _serverUrl;
    private readonly string _targetUrl;
    private readonly string _allowedOrigin;
    private readonly string _userDataRoot;
    private readonly SseClientService _sse;
    private readonly Icon _appIcon;

    private readonly WebView2 _mainWebView;
    private CoreWebView2Environment? _mainEnvironment;
    private bool _mainWebViewReady;

    // Lazy-initialized native child WebView2 for built-in Music/Video player
    private WebView2? _musicWebView;
    private CoreWebView2Environment? _musicEnvironment;
    private bool _musicDarkMode = true;
    private bool _musicMuted;
    private bool _musicVisible;
    private Rectangle _musicTargetBounds = new(-4, -4, 2, 2);
    private string? _pendingMusicUrl;
    private readonly SemaphoreSlim _musicInitLock = new(1, 1);

    // Tray & window state
    private readonly NotifyIcon _trayIcon;
    private readonly ContextMenuStrip _trayMenu;
    private IReadOnlyList<string> _latestQuotaLines = Array.Empty<string>();
    private bool _minimizeToTray = true;
    private int _activeTodoCount = 3;
    private string _lastBalloonTargetTab = "monitor";

    private bool _isQuitting;
    private bool _isMiniMode;
    private Rectangle? _savedNormalBounds;
    private FormWindowState _savedWindowStateBeforeMini = FormWindowState.Normal;
    private bool _savedAlwaysOnTopBeforeMini;

    // Pomodoro standalone alert popup
    private PomodoroAlertForm? _alertForm;
    private JsonNode? _pendingPomodoroAlert;
    private System.Windows.Forms.Timer? _bringToFrontRestoreTimer;

    public MainForm(string serverUrl, string targetUrl, string appBaseDir)
    {
        _serverUrl = serverUrl.TrimEnd('/');
        _targetUrl = targetUrl;
        _allowedOrigin = new Uri(targetUrl).GetLeftPart(UriPartial.Authority);
        _userDataRoot = Path.Combine(appBaseDir, "data", "webview2");
        _appIcon = TrayIconGenerator.CreateAppIcon();
        _sse = new SseClientService(_serverUrl);

        Text = "QuotaPulse — AI 订阅额度监控与任务调度";
        Icon = (Icon)_appIcon.Clone();
        BackColor = Color.FromArgb(13, 15, 19);
        AutoScaleMode = AutoScaleMode.None;
        StartPosition = FormStartPosition.Manual;
        ApplyInitialNormalBounds();

        _mainWebView = new WebView2
        {
            Dock = DockStyle.Fill,
            DefaultBackgroundColor = Color.FromArgb(255, 13, 15, 19),
        };
        Controls.Add(_mainWebView);

        _trayMenu = new ContextMenuStrip();
        _trayIcon = new NotifyIcon
        {
            Icon = (Icon)_appIcon.Clone(),
            Text = "QuotaPulse — AI 订阅额度监控",
            ContextMenuStrip = _trayMenu,
            Visible = true,
        };
        _trayIcon.MouseClick += (_, e) =>
        {
            if (e.Button == MouseButtons.Left)
            {
                ToggleWindowVisibility();
            }
        };
        _trayIcon.BalloonTipClicked += (_, _) =>
        {
            ShowAndActivate();
            PostMainEvent("window:navigate-tab", JsonValue.Create(_lastBalloonTargetTab));
        };

        RebuildTrayMenu();

        _sse.DashboardUpdated += state =>
        {
            if (IsDisposed || !IsHandleCreated) return;
            try
            {
                BeginInvoke(() =>
                {
                    _latestQuotaLines = state.CompactLines;
                    _minimizeToTray = state.MinimizeToTray;
                    _activeTodoCount = state.ActiveTodoCount;
                    RebuildTrayMenu();
                });
            }
            catch
            {
                // ignore if shutting down
            }
        };

        _sse.SummaryEventReceived += evt =>
        {
            if (IsDisposed || !IsHandleCreated) return;
            if (Environment.GetEnvironmentVariable("QUOTA_SMOKE_TEST") == "1") return;
            try
            {
                BeginInvoke(() =>
                {
                    _lastBalloonTargetTab = "summaries";
                    _trayIcon.ShowBalloonTip(5000, evt.Title, evt.Body, ToolTipIcon.Info);
                });
            }
            catch
            {
                // ignore
            }
        };

        HandleCreated += (_, _) => Win32Interop.EnableDarkTitleBar(Handle);
        Load += async (_, _) => await OnFormLoadAsync();
        Activated += (_, _) => Win32Interop.FlashTaskbar(Handle, false);
        FormClosing += OnFormClosingHandler;
        FormClosed += (_, _) => CleanupResources();
    }

    public void ShowAndActivate()
    {
        if (IsDisposed) return;
        if (!Visible) Show();
        if (WindowState == FormWindowState.Minimized)
        {
            WindowState = FormWindowState.Normal;
        }
        Activate();
        Win32Interop.ForceTopMost(Handle, TopMost, activate: true);
        RebuildTrayMenu();
    }

    private void ApplyInitialNormalBounds()
    {
        var screen = Environment.GetEnvironmentVariable("QUOTA_SMOKE_PRIMARY") == "1"
            ? (Screen.PrimaryScreen ?? Screen.FromPoint(Cursor.Position))
            : Screen.FromPoint(Cursor.Position);
        var wa = screen.WorkingArea;
        var center = new Point(wa.Left + wa.Width / 2, wa.Top + wa.Height / 2);
        float scale = Win32Interop.GetScaleForPoint(center, DeviceDpi);

        int minW = (int)Math.Round(380 * scale);
        int minH = (int)Math.Round(420 * scale);
        int maxW = Math.Max(minW, (int)Math.Round(wa.Width * 0.94));
        int maxH = Math.Max(minH, (int)Math.Round(wa.Height * 0.92));

        // Logical 1320x840 ensures comfortable two-column layout (CSS viewport > 1024px) at any Windows DPI
        int targetW = Math.Min(maxW, (int)Math.Round(1320 * scale));
        int targetH = Math.Min(maxH, (int)Math.Round(840 * scale));
        int x = wa.Left + (wa.Width - targetW) / 2;
        int y = wa.Top + (wa.Height - targetH) / 2;

        MinimumSize = new Size(minW, minH);
        Bounds = new Rectangle(x, y, targetW, targetH);
    }

    private async Task OnFormLoadAsync()
    {
        Win32Interop.EnableDarkTitleBar(Handle);
        if (!_isMiniMode && WindowState == FormWindowState.Normal)
        {
            ApplyInitialNormalBounds();
        }
        _sse.Start();

        try
        {
            string mainProfileDir = Path.Combine(_userDataRoot, "main");
            Directory.CreateDirectory(mainProfileDir);
            var options = new CoreWebView2EnvironmentOptions("--autoplay-policy=no-user-gesture-required");
            _mainEnvironment = await CoreWebView2Environment.CreateAsync(null, mainProfileDir, options);

            await _mainWebView.EnsureCoreWebView2Async(_mainEnvironment);
            var core = _mainWebView.CoreWebView2;
            core.Settings.IsStatusBarEnabled = false;
            core.Settings.IsZoomControlEnabled = false;
            core.Settings.AreDevToolsEnabled = true;

            await core.AddScriptToExecuteOnDocumentCreatedAsync(BridgeProtocol.InitScript);

            core.DocumentTitleChanged += (_, _) =>
            {
                if (!IsDisposed && !string.IsNullOrWhiteSpace(core.DocumentTitle))
                {
                    Text = core.DocumentTitle;
                }
            };

            core.NavigationStarting += (_, e) =>
            {
                if (!IsAllowedOrigin(e.Uri))
                {
                    e.Cancel = true;
                    OpenExternalSafe(e.Uri);
                }
            };

            core.NewWindowRequested += (_, e) =>
            {
                e.Handled = true;
                OpenExternalSafe(e.Uri);
            };

            core.WebMessageReceived += (_, e) => _ = HandleMainWebMessageAsync(e.WebMessageAsJson);

            core.NavigationCompleted += (_, e) =>
            {
                _mainWebViewReady = e.IsSuccess;
                if (Environment.GetEnvironmentVariable("QUOTA_SMOKE_TEST") == "1")
                {
                    _ = RunSmokeTestAsync();
                }
            };

            core.Navigate(_targetUrl);
        }
        catch (Exception ex)
        {
            MessageBox.Show(
                $"初始化 WebView2 失败：{ex.Message}\n\n请确认系统已安装 Microsoft Edge WebView2 Runtime。",
                "QuotaPulse 2.0",
                MessageBoxButtons.OK,
                MessageBoxIcon.Error);
            _isQuitting = true;
            Close();
        }
    }

    private async Task RunSmokeTestAsync()
    {
        var lines = new List<string>();
        try
        {
            await Task.Delay(3000);
            string title = _mainWebView.CoreWebView2?.DocumentTitle ?? string.Empty;
            string bridgeCheck = await _mainWebView.CoreWebView2!.ExecuteScriptAsync(
                "JSON.stringify({ isElectron: !!window.desktopApi?.isElectron, isNative: !!window.desktopApi?.isNativeWebView2, hasMusic: !!window.desktopApi?.musicPlayer, innerWidth: window.innerWidth, innerHeight: window.innerHeight, dpr: window.devicePixelRatio, rootHtmlLen: document.getElementById('root')?.innerHTML.length || 0 })");
            var proc = Process.GetCurrentProcess();
            proc.Refresh();
            double hostMb = proc.WorkingSet64 / (1024.0 * 1024.0);
            lines.Add($"[smoke-v2] title={title}");
            lines.Add($"[smoke-v2] bridge={bridgeCheck}");
            lines.Add($"[smoke-v2] hostWorkingSetMB={hostMb:F1}");

            // Test toggling mini mode and restoring
            SetMiniMode(true);
            await Task.Delay(350);
            var miniSize = Size;
            SetMiniMode(false);
            await Task.Delay(250);
            lines.Add($"[smoke-v2] miniModeSize={miniSize.Width}x{miniSize.Height} restoredSize={Size.Width}x{Size.Height}");
            lines.Add($"[smoke-v2] trayQuotaLines={_latestQuotaLines.Count}");
        }
        catch (Exception ex)
        {
            lines.Add($"[smoke-v2] error: {ex.Message}");
            Environment.ExitCode = 1;
        }
        finally
        {
            string report = string.Join(Environment.NewLine, lines);
            Console.WriteLine(report);
            string? logPath = Environment.GetEnvironmentVariable("QUOTA_SMOKE_LOG");
            if (!string.IsNullOrWhiteSpace(logPath))
            {
                try { File.WriteAllText(logPath, report); } catch { }
            }
            _isQuitting = true;
            Close();
        }
    }

    private void OnFormClosingHandler(object? sender, FormClosingEventArgs e)
    {
        if (_isQuitting) return;
        if (e.CloseReason == CloseReason.UserClosing && _minimizeToTray)
        {
            e.Cancel = true;
            Hide();
            RebuildTrayMenu();
        }
    }

    private void CleanupResources()
    {
        _bringToFrontRestoreTimer?.Stop();
        _bringToFrontRestoreTimer?.Dispose();
        _bringToFrontRestoreTimer = null;

        ClosePomodoroAlertForm(false);
        DisposeMusicWebView();

        _trayIcon.Visible = false;
        _trayIcon.Dispose();
        _trayMenu.Dispose();
        _appIcon.Dispose();
        _sse.Dispose();
        _musicInitLock.Dispose();
    }

    private void ToggleWindowVisibility()
    {
        if (Visible && WindowState != FormWindowState.Minimized)
        {
            Hide();
        }
        else
        {
            ShowAndActivate();
        }
        RebuildTrayMenu();
    }

    private void RebuildTrayMenu()
    {
        if (IsDisposed) return;

        var tooltipLines = new List<string> { "QuotaPulse — AI 订阅额度监控" };
        tooltipLines.AddRange(_latestQuotaLines.Take(6));
        string tooltip = string.Join("\n", tooltipLines);
        // WinForms NotifyIcon.Text limit is 63 chars on older APIs, 127 on newer .NET
        _trayIcon.Text = tooltip.Length > 127 ? tooltip[..127] : tooltip;

        _trayMenu.Items.Clear();

        var header = new ToolStripMenuItem("QuotaPulse 实时额度") { Enabled = false };
        _trayMenu.Items.Add(header);
        _trayMenu.Items.Add(new ToolStripSeparator());

        if (_latestQuotaLines.Count > 0)
        {
            foreach (string line in _latestQuotaLines)
            {
                _trayMenu.Items.Add(new ToolStripMenuItem(line) { Enabled = false });
            }
        }
        else
        {
            _trayMenu.Items.Add(new ToolStripMenuItem("正在加载各平台额度...") { Enabled = false });
        }

        _trayMenu.Items.Add(new ToolStripSeparator());

        var toggleItem = new ToolStripMenuItem(Visible ? "隐藏到托盘" : "显示主窗口");
        toggleItem.Click += (_, _) => ToggleWindowVisibility();
        _trayMenu.Items.Add(toggleItem);

        var miniItem = new ToolStripMenuItem("置顶迷你模式") { Checked = _isMiniMode };
        miniItem.Click += (_, _) => SetMiniMode(!_isMiniMode);
        _trayMenu.Items.Add(miniItem);

        var pinItem = new ToolStripMenuItem("窗口始终置顶") { Checked = TopMost };
        pinItem.Click += (_, _) =>
        {
            TopMost = !TopMost;
            PostMainEvent("window:always-on-top-changed", JsonValue.Create(TopMost));
            RebuildTrayMenu();
        };
        _trayMenu.Items.Add(pinItem);

        var refreshItem = new ToolStripMenuItem("立即刷新全部额度");
        refreshItem.Click += (_, _) => _ = _sse.RefreshAllQuotasAsync();
        _trayMenu.Items.Add(refreshItem);

        _trayMenu.Items.Add(new ToolStripSeparator());

        var quitItem = new ToolStripMenuItem("退出 QuotaPulse");
        quitItem.Click += (_, _) =>
        {
            _isQuitting = true;
            Close();
        };
        _trayMenu.Items.Add(quitItem);
    }

    private bool SetMiniMode(bool enabled)
    {
        if (IsDisposed || enabled == _isMiniMode) return _isMiniMode;

        if (enabled)
        {
            _savedWindowStateBeforeMini = WindowState;
            _savedNormalBounds = WindowState == FormWindowState.Normal ? Bounds : RestoreBounds;
            _savedAlwaysOnTopBeforeMini = TopMost;
            _isMiniMode = true;

            var center = new Point(Bounds.Left + Bounds.Width / 2, Bounds.Top + Bounds.Height / 2);
            var screen = Screen.FromPoint(center);
            var wa = screen.WorkingArea;
            float scale = Win32Interop.GetScaleForPoint(center, DeviceDpi);

            int minW = (int)Math.Round(250 * scale);
            int minH = (int)Math.Round(150 * scale);
            int width = Math.Min((int)Math.Round(290 * scale), Math.Max(minW, wa.Width - 32));
            int rawHeight = (int)Math.Round(Math.Max(205, 104 + Math.Max(1, _activeTodoCount) * 32) * scale);
            int height = Math.Min((int)Math.Round(360 * scale), Math.Min(Math.Max(minH, wa.Height - 32), rawHeight));
            int margin = (int)Math.Round(16 * scale);

            if (WindowState != FormWindowState.Normal)
            {
                WindowState = FormWindowState.Normal;
            }
            MaximizeBox = false;
            MinimumSize = new Size(minW, minH);
            Bounds = new Rectangle(wa.Right - width - margin, wa.Top + margin, width, height);
            TopMost = true;
        }
        else
        {
            _isMiniMode = false;
            var restoreRef = _savedNormalBounds is Rectangle r && r.Width > 0
                ? new Point(r.Left + r.Width / 2, r.Top + r.Height / 2)
                : new Point(Bounds.Left + Bounds.Width / 2, Bounds.Top + Bounds.Height / 2);
            float scale = Win32Interop.GetScaleForPoint(restoreRef, DeviceDpi);
            int minW = (int)Math.Round(380 * scale);
            int minH = (int)Math.Round(420 * scale);

            MaximizeBox = true;
            MinimumSize = new Size(minW, minH);
            TopMost = _savedAlwaysOnTopBeforeMini;

            if (_savedNormalBounds is Rectangle saved && saved.Width > 0 && saved.Height > 0)
            {
                var center = new Point(saved.Left + saved.Width / 2, saved.Top + saved.Height / 2);
                var wa = Screen.FromPoint(center).WorkingArea;
                int w = Math.Max(minW, Math.Min(saved.Width, wa.Width));
                int h = Math.Max(minH, Math.Min(saved.Height, wa.Height));
                int x = Math.Max(wa.Left, Math.Min(saved.Left, wa.Right - w));
                int y = Math.Max(wa.Top, Math.Min(saved.Top, wa.Bottom - h));
                Bounds = new Rectangle(x, y, w, h);
            }
            else
            {
                ApplyInitialNormalBounds();
            }

            if (_savedWindowStateBeforeMini == FormWindowState.Maximized)
            {
                WindowState = FormWindowState.Maximized;
            }
        }

        PostMainEvent("window:mini-mode-changed", JsonValue.Create(_isMiniMode));
        PostMainEvent("window:always-on-top-changed", JsonValue.Create(TopMost));
        RebuildTrayMenu();
        return _isMiniMode;
    }

    private void BringMainWindowToFront(bool flash, bool keepAlertAbove)
    {
        if (IsDisposed) return;
        bool wasTopMost = TopMost;

        if (!Visible) Show();
        if (WindowState == FormWindowState.Minimized)
        {
            WindowState = FormWindowState.Normal;
        }

        Win32Interop.ForceTopMost(Handle, true, activate: !keepAlertAbove);
        if (!keepAlertAbove)
        {
            Activate();
        }
        if (flash)
        {
            Win32Interop.FlashTaskbar(Handle, true);
        }

        PostMainEvent("window:navigate-tab", JsonValue.Create("monitor"));
        RebuildTrayMenu();

        _bringToFrontRestoreTimer?.Stop();
        _bringToFrontRestoreTimer?.Dispose();
        _bringToFrontRestoreTimer = null;

        if (!wasTopMost && !_isMiniMode)
        {
            _bringToFrontRestoreTimer = new System.Windows.Forms.Timer { Interval = 450 };
            _bringToFrontRestoreTimer.Tick += (_, _) =>
            {
                _bringToFrontRestoreTimer?.Stop();
                _bringToFrontRestoreTimer?.Dispose();
                _bringToFrontRestoreTimer = null;
                if (!IsDisposed && !_isMiniMode)
                {
                    Win32Interop.ForceTopMost(Handle, false, activate: false);
                    TopMost = false;
                }
            };
            _bringToFrontRestoreTimer.Start();
        }
    }

    private bool ShowPomodoroAlertWindow(JsonNode payload)
    {
        if (_mainEnvironment is null) return false;
        _pendingPomodoroAlert = payload.DeepClone();

        if (_alertForm is null || _alertForm.IsDisposed)
        {
            var builder = new UriBuilder(_targetUrl);
            string query = builder.Query.TrimStart('?');
            builder.Query = string.IsNullOrEmpty(query)
                ? "view=pomodoro-alert"
                : $"{query}&view=pomodoro-alert";

            _alertForm = new PomodoroAlertForm(
                _mainEnvironment,
                builder.Uri.ToString(),
                _allowedOrigin,
                _appIcon,
                OnPomodoroAlertAction);
            _alertForm.FormClosed += (_, _) =>
            {
                _alertForm = null;
                _pendingPomodoroAlert = null;
            };
        }

        _alertForm.ShowAlert(payload);
        return true;
    }

    private void OnPomodoroAlertAction(string action, string alertId)
    {
        if (IsDisposed) return;
        BeginInvoke(() =>
        {
            _pendingPomodoroAlert = null;
            Win32Interop.FlashTaskbar(Handle, false);
            if (action == "focus_main")
            {
                BringMainWindowToFront(flash: false, keepAlertAbove: false);
            }
            PostMainEvent("pomodoro:alert-action", JsonValue.Create(action), JsonValue.Create(alertId));
        });
    }

    private void ClosePomodoroAlertForm(bool notifyDismiss)
    {
        var prev = _pendingPomodoroAlert;
        _pendingPomodoroAlert = null;
        if (_alertForm is not null && !_alertForm.IsDisposed)
        {
            if (notifyDismiss)
            {
                _alertForm.Close();
            }
            else
            {
                _alertForm.DismissSilently();
            }
        }
        _alertForm = null;

        if (notifyDismiss && prev is JsonObject obj)
        {
            string id = obj["id"]?.GetValue<string>() ?? string.Empty;
            PostMainEvent("pomodoro:alert-action", JsonValue.Create("dismiss"), JsonValue.Create(id));
        }
    }

    // ==================== Native Child WebView2 Music Player ====================

    private async Task LoadMusicPlayerAsync(string rawUrl, bool darkMode, bool muted)
    {
        if (!IsHttpUrl(rawUrl)) return;
        _musicDarkMode = darkMode;
        _musicMuted = muted;
        _pendingMusicUrl = rawUrl;

        await EnsureMusicWebViewAsync();
        if (_musicWebView?.CoreWebView2 is null || IsDisposed) return;

        string urlToLoad = _pendingMusicUrl ?? rawUrl;
        _musicWebView.CoreWebView2.IsMuted = _musicMuted;
        await ApplyMusicDarkModeAsync(_musicWebView.CoreWebView2, _musicDarkMode);
        _musicWebView.CoreWebView2.Navigate(urlToLoad);
        ApplyMusicWebViewLayout();
    }

    private async Task EnsureMusicWebViewAsync()
    {
        if (_musicWebView?.CoreWebView2 is not null) return;
        await _musicInitLock.WaitAsync();
        try
        {
            if (_musicWebView?.CoreWebView2 is not null || IsDisposed) return;

            if (_musicEnvironment is null)
            {
                string musicProfileDir = Path.Combine(_userDataRoot, "music");
                Directory.CreateDirectory(musicProfileDir);
                var opts = new CoreWebView2EnvironmentOptions("--autoplay-policy=no-user-gesture-required");
                _musicEnvironment = await CoreWebView2Environment.CreateAsync(null, musicProfileDir, opts);
            }

            var wv = new WebView2
            {
                Bounds = _musicVisible ? _musicTargetBounds : new Rectangle(-4, -4, 2, 2),
                DefaultBackgroundColor = Color.FromArgb(255, 13, 15, 19),
            };
            Controls.Add(wv);
            if (_musicVisible) wv.BringToFront();
            else wv.SendToBack();

            await wv.EnsureCoreWebView2Async(_musicEnvironment);
            var core = wv.CoreWebView2;
            core.Settings.IsStatusBarEnabled = false;
            core.Settings.AreDevToolsEnabled = false;
            core.IsMuted = _musicMuted;

            core.NavigationStarting += (_, e) =>
            {
                if (!IsHttpUrl(e.Uri) && !string.Equals(e.Uri, "about:blank", StringComparison.OrdinalIgnoreCase))
                {
                    e.Cancel = true;
                    return;
                }
                PostMainEvent("music-player:loading-changed", JsonValue.Create(true));
            };

            core.DOMContentLoaded += (_, _) =>
            {
                if (_musicDarkMode && !IsDisposed)
                {
                    _ = ApplyMusicDarkModeAsync(core, true);
                }
            };

            core.NavigationCompleted += (_, _) =>
            {
                PostMainEvent("music-player:loading-changed", JsonValue.Create(false));
                if (!IsDisposed)
                {
                    core.IsMuted = _musicMuted;
                    if (_musicDarkMode)
                    {
                        _ = ApplyMusicDarkModeAsync(core, true);
                    }
                }
            };

            core.NewWindowRequested += (_, e) =>
            {
                e.Handled = true;
                if (IsHttpUrl(e.Uri))
                {
                    core.Navigate(e.Uri);
                }
            };

            _musicWebView = wv;
            await ApplyMusicDarkModeAsync(core, _musicDarkMode);
            ApplyMusicWebViewLayout();
        }
        finally
        {
            _musicInitLock.Release();
        }
    }

    private void DisposeMusicWebView()
    {
        _pendingMusicUrl = null;
        _musicVisible = false;
        var wv = _musicWebView;
        _musicWebView = null;
        if (wv is not null)
        {
            try
            {
                Controls.Remove(wv);
                wv.Dispose();
            }
            catch
            {
                // ignore
            }
        }
    }

    private void ApplyMusicWebViewLayout()
    {
        if (_musicWebView is null || _musicWebView.IsDisposed) return;
        if (_musicVisible && _musicTargetBounds.Width >= 2 && _musicTargetBounds.Height >= 2)
        {
            _musicWebView.Bounds = _musicTargetBounds;
            _musicWebView.BringToFront();
        }
        else
        {
            // Keep mounted off-canvas behind main WebView2 so background audio never stops
            _musicWebView.Bounds = new Rectangle(-4, -4, 2, 2);
            _musicWebView.SendToBack();
        }
    }

    private static async Task ApplyMusicDarkModeAsync(CoreWebView2 core, bool enabled)
    {
        try
        {
            string bgParams = enabled
                ? "{\"color\":{\"r\":13,\"g\":15,\"b\":19,\"a\":1}}"
                : "{}";
            await core.CallDevToolsProtocolMethodAsync("Emulation.setDefaultBackgroundColorOverride", bgParams);
            await core.CallDevToolsProtocolMethodAsync(
                "Emulation.setAutoDarkModeOverride",
                enabled ? "{\"enabled\":true}" : "{\"enabled\":false}");

            string cssScript = enabled
                ? """
(() => {
  let el = document.getElementById('__quotapulse_dark_scheme');
  if (!el) {
    el = document.createElement('style');
    el.id = '__quotapulse_dark_scheme';
    el.textContent = ':root { color-scheme: dark !important; }';
    (document.head || document.documentElement).appendChild(el);
  }
})();
"""
                : "document.getElementById('__quotapulse_dark_scheme')?.remove();";
            await core.ExecuteScriptAsync(cssScript);
        }
        catch
        {
            // ignore CDP errors during navigation transitions
        }
    }

    // ==================== Main Bridge RPC Dispatcher ====================

    private async Task HandleMainWebMessageAsync(string rawJson)
    {
        long id = 0;
        try
        {
            var node = JsonNode.Parse(rawJson);
            if (node is not JsonObject msg) return;

            string kind = msg["kind"]?.GetValue<string>() ?? string.Empty;
            string method = msg["method"]?.GetValue<string>() ?? string.Empty;

            if (kind == "notify" && method == "window:start-drag")
            {
                Win32Interop.BeginWindowDrag(Handle);
                return;
            }

            if (kind != "request") return;
            id = msg["id"]?.GetValue<long>() ?? 0;
            var p = msg["params"] as JsonObject;

            switch (method)
            {
                case "window:set-always-on-top":
                {
                    bool enabled = p?["enabled"]?.GetValue<bool>() ?? false;
                    TopMost = enabled;
                    PostMainEvent("window:always-on-top-changed", JsonValue.Create(TopMost));
                    RebuildTrayMenu();
                    SendMainResponse(id, true, JsonValue.Create(TopMost));
                    break;
                }
                case "window:get-always-on-top":
                    SendMainResponse(id, true, JsonValue.Create(TopMost));
                    break;
                case "window:set-mini-mode":
                {
                    bool enabled = p?["enabled"]?.GetValue<bool>() ?? false;
                    bool result = SetMiniMode(enabled);
                    SendMainResponse(id, true, JsonValue.Create(result));
                    break;
                }
                case "window:get-mini-mode":
                    SendMainResponse(id, true, JsonValue.Create(_isMiniMode));
                    break;
                case "window:hide-to-tray":
                    Hide();
                    RebuildTrayMenu();
                    SendMainResponse(id, true, null);
                    break;
                case "shell:open-external":
                {
                    string url = p?["url"]?.GetValue<string>() ?? string.Empty;
                    OpenExternalSafe(url);
                    SendMainResponse(id, true, null);
                    break;
                }
                case "shell:open-vscode":
                {
                    string dirPath = p?["path"]?.GetValue<string>() ?? string.Empty;
                    var (ok, err) = await _sse.PostJsonAsync("/api/system/open-vscode", new { path = dirPath });
                    SendMainResponse(id, true, new JsonObject { ["ok"] = ok, ["error"] = err });
                    break;
                }
                case "shell:open-path":
                {
                    string targetPath = p?["path"]?.GetValue<string>() ?? string.Empty;
                    var (ok, err) = await _sse.PostJsonAsync("/api/system/open-path", new { path = targetPath });
                    SendMainResponse(id, true, new JsonObject { ["ok"] = ok, ["error"] = err });
                    break;
                }
                case "dialog:pick-directory":
                {
                    string? defaultPath = p?["defaultPath"]?.GetValue<string>();
                    using var dlg = new FolderBrowserDialog
                    {
                        Description = "选择任务工作目录",
                        UseDescriptionForTitle = true,
                        ShowNewFolderButton = true,
                    };
                    if (!string.IsNullOrWhiteSpace(defaultPath) && Directory.Exists(defaultPath))
                    {
                        dlg.InitialDirectory = defaultPath;
                    }
                    string? picked = dlg.ShowDialog(this) == DialogResult.OK ? dlg.SelectedPath : null;
                    SendMainResponse(id, true, picked is null ? null : JsonValue.Create(picked));
                    break;
                }
                case "notification:show":
                {
                    if (Environment.GetEnvironmentVariable("QUOTA_SMOKE_TEST") == "1")
                    {
                        SendMainResponse(id, true, JsonValue.Create(false));
                        break;
                    }
                    string title = (p?["title"]?.GetValue<string>() ?? string.Empty).Trim();
                    string body = (p?["body"]?.GetValue<string>() ?? string.Empty).Trim();
                    if (string.IsNullOrEmpty(title))
                    {
                        SendMainResponse(id, true, JsonValue.Create(false));
                        break;
                    }
                    _lastBalloonTargetTab = "monitor";
                    _trayIcon.ShowBalloonTip(5000, title, string.IsNullOrEmpty(body) ? title : body, ToolTipIcon.Info);
                    SendMainResponse(id, true, JsonValue.Create(true));
                    break;
                }
                case "pomodoro:trigger-alert":
                {
                    if (Environment.GetEnvironmentVariable("QUOTA_SMOKE_TEST") == "1")
                    {
                        SendMainResponse(id, true, JsonValue.Create(false));
                        break;
                    }
                    var payload = p?["payload"];
                    bool wantPopup = p?["strongAlertPopup"]?.GetValue<bool>() ?? true;
                    bool wantBringToFront = p?["bringToFront"]?.GetValue<bool>() ?? true;
                    if (payload is null)
                    {
                        SendMainResponse(id, true, JsonValue.Create(false));
                        break;
                    }
                    if (wantBringToFront)
                    {
                        BringMainWindowToFront(flash: true, keepAlertAbove: wantPopup);
                    }
                    else
                    {
                        Win32Interop.FlashTaskbar(Handle, true);
                    }
                    bool opened = wantPopup && ShowPomodoroAlertWindow(payload);
                    SendMainResponse(id, true, JsonValue.Create(opened));
                    break;
                }
                case "pomodoro:dismiss-alert":
                    Win32Interop.FlashTaskbar(Handle, false);
                    ClosePomodoroAlertForm(false);
                    SendMainResponse(id, true, null);
                    break;
                case "pomodoro:get-pending-alert":
                    SendMainResponse(id, true, _pendingPomodoroAlert?.DeepClone());
                    break;
                case "pomodoro:alert-action":
                {
                    string action = p?["action"]?.GetValue<string>() ?? "dismiss";
                    string alertId = p?["alertId"]?.GetValue<string>() ?? string.Empty;
                    ClosePomodoroAlertForm(false);
                    OnPomodoroAlertAction(action, alertId);
                    SendMainResponse(id, true, null);
                    break;
                }
                case "music:set-webview-dark-mode":
                case "music-player:set-dark-mode":
                {
                    _musicDarkMode = p?["enabled"]?.GetValue<bool>() ?? true;
                    if (_musicWebView?.CoreWebView2 is not null)
                    {
                        await ApplyMusicDarkModeAsync(_musicWebView.CoreWebView2, _musicDarkMode);
                    }
                    SendMainResponse(id, true, JsonValue.Create(_musicDarkMode));
                    break;
                }
                case "music:get-webview-dark-mode":
                    SendMainResponse(id, true, JsonValue.Create(_musicDarkMode));
                    break;
                case "music-player:load":
                {
                    string url = p?["url"]?.GetValue<string>() ?? string.Empty;
                    bool darkMode = p?["darkMode"]?.GetValue<bool>() ?? _musicDarkMode;
                    bool muted = p?["muted"]?.GetValue<bool>() ?? _musicMuted;
                    await LoadMusicPlayerAsync(url, darkMode, muted);
                    SendMainResponse(id, true, null);
                    break;
                }
                case "music-player:stop":
                    DisposeMusicWebView();
                    SendMainResponse(id, true, null);
                    break;
                case "music-player:set-visible":
                {
                    _musicVisible = p?["visible"]?.GetValue<bool>() ?? false;
                    ApplyMusicWebViewLayout();
                    SendMainResponse(id, true, null);
                    break;
                }
                case "music-player:set-bounds":
                {
                    double x = p?["x"]?.GetValue<double>() ?? 0;
                    double y = p?["y"]?.GetValue<double>() ?? 0;
                    double w = p?["width"]?.GetValue<double>() ?? 0;
                    double h = p?["height"]?.GetValue<double>() ?? 0;
                    double dpr = p?["dpr"]?.GetValue<double>() ?? (DeviceDpi / 96.0);
                    if (dpr <= 0) dpr = 1.0;

                    int px = Math.Max(0, (int)Math.Round(x * dpr));
                    int py = Math.Max(0, (int)Math.Round(y * dpr));
                    int pw = Math.Max(0, Math.Min(ClientSize.Width - px, (int)Math.Round(w * dpr)));
                    int ph = Math.Max(0, Math.Min(ClientSize.Height - py, (int)Math.Round(h * dpr)));
                    _musicTargetBounds = new Rectangle(px, py, pw, ph);
                    ApplyMusicWebViewLayout();
                    SendMainResponse(id, true, null);
                    break;
                }
                case "music-player:go-back":
                    if (_musicWebView?.CoreWebView2?.CanGoBack == true)
                    {
                        _musicWebView.CoreWebView2.GoBack();
                    }
                    SendMainResponse(id, true, null);
                    break;
                case "music-player:go-forward":
                    if (_musicWebView?.CoreWebView2?.CanGoForward == true)
                    {
                        _musicWebView.CoreWebView2.GoForward();
                    }
                    SendMainResponse(id, true, null);
                    break;
                case "music-player:reload":
                    _musicWebView?.CoreWebView2?.Reload();
                    SendMainResponse(id, true, null);
                    break;
                case "music-player:set-muted":
                {
                    _musicMuted = p?["muted"]?.GetValue<bool>() ?? false;
                    if (_musicWebView?.CoreWebView2 is not null)
                    {
                        _musicWebView.CoreWebView2.IsMuted = _musicMuted;
                    }
                    SendMainResponse(id, true, null);
                    break;
                }
                default:
                    SendMainResponse(id, false, null, $"Unknown desktop IPC method: {method}");
                    break;
            }
        }
        catch (Exception ex)
        {
            if (id != 0)
            {
                SendMainResponse(id, false, null, ex.Message);
            }
        }
    }

    private void SendMainResponse(long id, bool ok, JsonNode? result, string? error = null)
    {
        if (_mainWebView.CoreWebView2 is null || IsDisposed) return;
        var resp = new JsonObject
        {
            ["kind"] = "response",
            ["id"] = id,
            ["ok"] = ok,
            ["result"] = result,
            ["error"] = error,
        };
        _mainWebView.CoreWebView2.PostWebMessageAsJson(resp.ToJsonString());
    }

    private void PostMainEvent(string eventName, params JsonNode?[] args)
    {
        if (!_mainWebViewReady || _mainWebView.CoreWebView2 is null || IsDisposed) return;
        var arr = new JsonArray();
        foreach (var arg in args)
        {
            arr.Add(arg?.DeepClone());
        }
        var payload = new JsonObject
        {
            ["kind"] = "event",
            ["event"] = eventName,
            ["args"] = arr,
        };
        _mainWebView.CoreWebView2.PostWebMessageAsJson(payload.ToJsonString());
    }

    private bool IsAllowedOrigin(string rawUrl)
    {
        if (!Uri.TryCreate(rawUrl, UriKind.Absolute, out var uri)) return false;
        return string.Equals(uri.GetLeftPart(UriPartial.Authority), _allowedOrigin, StringComparison.OrdinalIgnoreCase);
    }

    private static bool IsHttpUrl(string rawUrl)
    {
        return Uri.TryCreate(rawUrl, UriKind.Absolute, out var uri) &&
               (uri.Scheme == Uri.UriSchemeHttp || uri.Scheme == Uri.UriSchemeHttps);
    }

    private static void OpenExternalSafe(string rawUrl)
    {
        if (!IsHttpUrl(rawUrl)) return;
        try
        {
            Process.Start(new ProcessStartInfo(rawUrl) { UseShellExecute = true });
        }
        catch
        {
            // ignore shell open errors
        }
    }
}
