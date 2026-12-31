using System.Drawing;
using System.Text.Json;
using System.Text.Json.Nodes;
using Microsoft.Web.WebView2.Core;
using Microsoft.Web.WebView2.WinForms;

namespace QuotaPulse.Desktop;

internal sealed class PomodoroAlertForm : Form
{
    private readonly CoreWebView2Environment _environment;
    private readonly string _alertUrl;
    private readonly string _allowedOrigin;
    private readonly Action<string, string> _onAlertAction;
    private readonly WebView2 _webView;

    private JsonNode? _currentPayload;
    private bool _actionDelivered;
    private bool _webViewReady;

    public PomodoroAlertForm(
        CoreWebView2Environment environment,
        string alertUrl,
        string allowedOrigin,
        Icon appIcon,
        Action<string, string> onAlertAction)
    {
        _environment = environment;
        _alertUrl = alertUrl;
        _allowedOrigin = allowedOrigin;
        _onAlertAction = onAlertAction;

        Text = "QuotaPulse · 番茄钟提醒";
        Icon = (Icon)appIcon.Clone();
        AutoScaleMode = AutoScaleMode.None;
        FormBorderStyle = FormBorderStyle.None;
        StartPosition = FormStartPosition.Manual;
        ShowInTaskbar = false;
        TopMost = true;
        BackColor = Color.FromArgb(17, 20, 28);
        Size = new Size(500, 372);

        _webView = new WebView2
        {
            Dock = DockStyle.Fill,
            DefaultBackgroundColor = Color.FromArgb(255, 17, 20, 28),
        };
        Controls.Add(_webView);

        Load += async (_, _) => await InitializeWebViewAsync();
        FormClosed += (_, _) =>
        {
            if (!_actionDelivered && _currentPayload is JsonObject obj)
            {
                string id = obj["id"]?.GetValue<string>() ?? string.Empty;
                _onAlertAction("dismiss", id);
            }
            _actionDelivered = false;
        };
    }

    public void ShowAlert(JsonNode payload)
    {
        _currentPayload = payload.DeepClone();
        _actionDelivered = false;
        PositionOnCursorScreen();

        if (!Visible)
        {
            Show();
        }
        Win32Interop.ForceTopMost(Handle, true, activate: true);
        Activate();

        if (_webViewReady && _webView.CoreWebView2 is not null)
        {
            PostEvent("pomodoro:alert-data", _currentPayload);
        }
    }

    public void DismissSilently()
    {
        _actionDelivered = true;
        _currentPayload = null;
        if (!IsDisposed)
        {
            Close();
        }
    }

    private void PositionOnCursorScreen()
    {
        var cursor = Cursor.Position;
        var screen = Screen.FromPoint(cursor);
        var wa = screen.WorkingArea;
        float scale = Win32Interop.GetScaleForPoint(cursor, DeviceDpi);
        int w = Math.Min((int)Math.Round(500 * scale), Math.Max(320, wa.Width - 32));
        int h = Math.Min((int)Math.Round(372 * scale), Math.Max(260, wa.Height - 32));
        int x = wa.Left + (wa.Width - w) / 2;
        int y = wa.Top + (wa.Height - h) / 2;
        Bounds = new Rectangle(x, y, w, h);
    }

    private async Task InitializeWebViewAsync()
    {
        try
        {
            await _webView.EnsureCoreWebView2Async(_environment);
            var core = _webView.CoreWebView2;
            core.Settings.IsStatusBarEnabled = false;
            core.Settings.AreDefaultContextMenusEnabled = false;
            core.Settings.IsZoomControlEnabled = false;

            await core.AddScriptToExecuteOnDocumentCreatedAsync(BridgeProtocol.InitScript);

            core.NavigationStarting += (_, e) =>
            {
                if (!IsAllowedOrigin(e.Uri))
                {
                    e.Cancel = true;
                }
            };
            core.NewWindowRequested += (_, e) =>
            {
                e.Handled = true;
            };
            core.WebMessageReceived += OnWebMessageReceived;
            core.NavigationCompleted += (_, _) =>
            {
                _webViewReady = true;
                if (_currentPayload is not null)
                {
                    PostEvent("pomodoro:alert-data", _currentPayload);
                }
            };

            core.Navigate(_alertUrl);
        }
        catch
        {
            if (!IsDisposed) Close();
        }
    }

    private void OnWebMessageReceived(object? sender, CoreWebView2WebMessageReceivedEventArgs e)
    {
        try
        {
            var node = JsonNode.Parse(e.WebMessageAsJson);
            if (node is not JsonObject msg) return;

            string kind = msg["kind"]?.GetValue<string>() ?? string.Empty;
            string method = msg["method"]?.GetValue<string>() ?? string.Empty;

            if (kind == "notify" && method == "window:start-drag")
            {
                Win32Interop.BeginWindowDrag(Handle);
                return;
            }

            if (kind != "request") return;
            long id = msg["id"]?.GetValue<long>() ?? 0;
            var p = msg["params"] as JsonObject;

            switch (method)
            {
                case "pomodoro:get-pending-alert":
                    SendResponse(id, true, _currentPayload?.DeepClone());
                    break;
                case "pomodoro:dismiss-alert":
                    SendResponse(id, true, null);
                    DismissSilently();
                    break;
                case "pomodoro:alert-action":
                {
                    string action = p?["action"]?.GetValue<string>() ?? "dismiss";
                    string alertId = p?["alertId"]?.GetValue<string>() ?? string.Empty;
                    SendResponse(id, true, null);
                    _actionDelivered = true;
                    _onAlertAction(action, alertId);
                    if (!IsDisposed) Close();
                    break;
                }
                default:
                    SendResponse(id, false, null, $"Unsupported alert IPC method: {method}");
                    break;
            }
        }
        catch
        {
            // ignore malformed bridge messages
        }
    }

    private void SendResponse(long id, bool ok, JsonNode? result, string? error = null)
    {
        if (_webView.CoreWebView2 is null || IsDisposed) return;
        var resp = new JsonObject
        {
            ["kind"] = "response",
            ["id"] = id,
            ["ok"] = ok,
            ["result"] = result,
            ["error"] = error,
        };
        _webView.CoreWebView2.PostWebMessageAsJson(resp.ToJsonString());
    }

    private void PostEvent(string eventName, params JsonNode?[] args)
    {
        if (_webView.CoreWebView2 is null || IsDisposed) return;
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
        _webView.CoreWebView2.PostWebMessageAsJson(payload.ToJsonString());
    }

    private bool IsAllowedOrigin(string rawUrl)
    {
        if (!Uri.TryCreate(rawUrl, UriKind.Absolute, out var uri)) return false;
        return string.Equals(uri.GetLeftPart(UriPartial.Authority), _allowedOrigin, StringComparison.OrdinalIgnoreCase);
    }
}
