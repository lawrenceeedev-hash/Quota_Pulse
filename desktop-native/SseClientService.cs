using System.Net.Http;
using System.Text;
using System.Text.Json;

namespace QuotaPulse.Desktop;

internal sealed record DashboardTrayState(
    IReadOnlyList<string> CompactLines,
    bool MinimizeToTray,
    int ActiveTodoCount
);

internal sealed record SummaryNotificationEvent(
    string Type,
    string Title,
    string Body
);

internal sealed class SseClientService : IDisposable
{
    private readonly string _serverUrl;
    private readonly HttpClient _http;
    private readonly CancellationTokenSource _cts = new();
    private Task? _loopTask;

    public event Action<DashboardTrayState>? DashboardUpdated;
    public event Action<SummaryNotificationEvent>? SummaryEventReceived;

    public SseClientService(string serverUrl)
    {
        _serverUrl = serverUrl.TrimEnd('/');
        _http = new HttpClient
        {
            Timeout = Timeout.InfiniteTimeSpan,
        };
    }

    public void Start()
    {
        _loopTask = Task.Run(() => RunLoopAsync(_cts.Token));
    }

    public async Task RefreshAllQuotasAsync()
    {
        try
        {
            using var cts = new CancellationTokenSource(TimeSpan.FromSeconds(15));
            using var resp = await _http.PostAsync($"{_serverUrl}/api/quotas/refresh", null, cts.Token);
        }
        catch
        {
            // ignore network errors
        }
    }

    public async Task<(bool Ok, string? Error)> PostJsonAsync(string path, object body)
    {
        try
        {
            using var cts = new CancellationTokenSource(TimeSpan.FromSeconds(10));
            string json = JsonSerializer.Serialize(body);
            using var content = new StringContent(json, Encoding.UTF8, "application/json");
            using var resp = await _http.PostAsync($"{_serverUrl}{path}", content, cts.Token);
            string respText = await resp.Content.ReadAsStringAsync(cts.Token);
            using var doc = JsonDocument.Parse(respText);
            var root = doc.RootElement;
            bool ok = root.TryGetProperty("ok", out var okProp) && okProp.ValueKind == JsonValueKind.True;
            string? err = root.TryGetProperty("error", out var errProp) && errProp.ValueKind == JsonValueKind.String
                ? errProp.GetString()
                : (resp.IsSuccessStatusCode ? null : $"HTTP {(int)resp.StatusCode}");
            return (ok, err);
        }
        catch (Exception ex)
        {
            return (false, ex.Message);
        }
    }

    private async Task RunLoopAsync(CancellationToken ct)
    {
        while (!ct.IsCancellationRequested)
        {
            try
            {
                using var req = new HttpRequestMessage(HttpMethod.Get, $"{_serverUrl}/api/stream");
                req.Headers.Accept.ParseAdd("text/event-stream");
                using var resp = await _http.SendAsync(req, HttpCompletionOption.ResponseHeadersRead, ct);
                resp.EnsureSuccessStatusCode();

                await using var stream = await resp.Content.ReadAsStreamAsync(ct);
                using var reader = new StreamReader(stream, Encoding.UTF8);

                string? eventName = null;
                var dataBuilder = new StringBuilder();

                while (!ct.IsCancellationRequested)
                {
                    string? line = await reader.ReadLineAsync(ct);
                    if (line is null) break;

                    if (line.Length == 0)
                    {
                        if (dataBuilder.Length > 0)
                        {
                            HandleEvent(eventName ?? "message", dataBuilder.ToString());
                            dataBuilder.Clear();
                        }
                        eventName = null;
                        continue;
                    }

                    if (line.StartsWith(':')) continue;

                    if (line.StartsWith("event:", StringComparison.Ordinal))
                    {
                        eventName = line[6..].Trim();
                    }
                    else if (line.StartsWith("data:", StringComparison.Ordinal))
                    {
                        if (dataBuilder.Length > 0) dataBuilder.Append('\n');
                        dataBuilder.Append(line[5..].TrimStart());
                    }
                }
            }
            catch (OperationCanceledException)
            {
                break;
            }
            catch
            {
                // reconnect after brief backoff
            }

            try
            {
                await Task.Delay(2000, ct);
            }
            catch (OperationCanceledException)
            {
                break;
            }
        }
    }

    private void HandleEvent(string eventName, string payload)
    {
        try
        {
            if (eventName == "dashboard")
            {
                var state = ParseDashboardTrayState(payload);
                if (state is not null)
                {
                    DashboardUpdated?.Invoke(state);
                }
            }
            else if (eventName == "summary_event")
            {
                var summaryEvt = ParseSummaryEvent(payload);
                if (summaryEvt is not null)
                {
                    SummaryEventReceived?.Invoke(summaryEvt);
                }
            }
        }
        catch
        {
            // ignore malformed SSE payloads
        }
    }

    private static DashboardTrayState? ParseDashboardTrayState(string json)
    {
        using var doc = JsonDocument.Parse(json);
        var root = doc.RootElement;

        var lines = new List<string>();
        if (root.TryGetProperty("snapshots", out var snaps) && snaps.ValueKind == JsonValueKind.Array)
        {
            foreach (var snap in snaps.EnumerateArray())
            {
                lines.Add(FormatCompactTrayLine(snap));
            }
        }

        bool minimizeToTray = true;
        if (root.TryGetProperty("settings", out var settings) &&
            settings.ValueKind == JsonValueKind.Object &&
            settings.TryGetProperty("minimizeToTray", out var minProp) &&
            (minProp.ValueKind == JsonValueKind.True || minProp.ValueKind == JsonValueKind.False))
        {
            minimizeToTray = minProp.GetBoolean();
        }

        int activeTodos = 3;
        if (root.TryGetProperty("todos", out var todos) && todos.ValueKind == JsonValueKind.Array)
        {
            activeTodos = 0;
            foreach (var todo in todos.EnumerateArray())
            {
                string status = todo.TryGetProperty("status", out var st) ? (st.GetString() ?? "") : "";
                if (!string.Equals(status, "done", StringComparison.OrdinalIgnoreCase))
                {
                    activeTodos++;
                }
            }
        }

        return new DashboardTrayState(lines, minimizeToTray, activeTodos);
    }

    private static string FormatCompactTrayLine(JsonElement snap)
    {
        string name = snap.TryGetProperty("name", out var n) ? (n.GetString() ?? "未知平台") : "未知平台";
        string status = snap.TryGetProperty("status", out var st) ? (st.GetString() ?? "") : "";
        bool stale = snap.TryGetProperty("stale", out var staleProp) && staleProp.ValueKind == JsonValueKind.True;
        string headline = snap.TryGetProperty("headline", out var hl) && hl.ValueKind == JsonValueKind.String
            ? (hl.GetString() ?? "")
            : "";

        int windowCount = 0;
        if (snap.TryGetProperty("windows", out var windows) && windows.ValueKind == JsonValueKind.Array)
        {
            windowCount = windows.GetArrayLength();
        }

        if (status == "loading") return $"{name} · 正在刷新...";
        if (status == "error" && windowCount == 0) return $"{name} · 查询失败";

        var parts = new List<string>();
        if (windowCount > 0)
        {
            int idx = 0;
            foreach (var w in snap.GetProperty("windows").EnumerateArray())
            {
                if (idx++ >= 2) break;
                string kind = w.TryGetProperty("kind", out var k) ? (k.GetString() ?? "") : "";
                if (kind == "subscription") continue;

                double? remAmt = TryGetNullableDouble(w, "remainingAmount");
                double? remPct = TryGetNullableDouble(w, "remainingPercent");
                string unit = w.TryGetProperty("unit", out var u) && u.ValueKind == JsonValueKind.String
                    ? (u.GetString() ?? "")
                    : "";

                if (remAmt.HasValue && unit == "USD")
                {
                    string pct = remPct.HasValue ? $" ({Math.Round(remPct.Value)}%)" : "";
                    parts.Add($"${remAmt.Value:F1}{pct}");
                }
                else if (remPct.HasValue)
                {
                    string group = w.TryGetProperty("group", out var g) && g.ValueKind == JsonValueKind.String
                        ? (g.GetString() ?? "")
                        : "";
                    string label = w.TryGetProperty("label", out var l) && l.ValueKind == JsonValueKind.String
                        ? (l.GetString() ?? "")
                        : "";
                    string lbl = string.IsNullOrEmpty(group) ? label : $"{group} {label}";
                    parts.Add($"{lbl} {Math.Round(remPct.Value)}%");
                }
            }
        }

        string suffix = stale ? " [缓存]" : "";
        string summary = parts.Count > 0 ? string.Join(" / ", parts) : (!string.IsNullOrEmpty(headline) ? headline : "正常");
        return $"{name} · {summary}{suffix}";
    }

    private static double? TryGetNullableDouble(JsonElement el, string propName)
    {
        if (el.TryGetProperty(propName, out var prop) && prop.ValueKind == JsonValueKind.Number)
        {
            return prop.GetDouble();
        }
        return null;
    }

    private static SummaryNotificationEvent? ParseSummaryEvent(string json)
    {
        using var doc = JsonDocument.Parse(json);
        var root = doc.RootElement;
        string type = root.TryGetProperty("type", out var t) ? (t.GetString() ?? "") : "";

        if (type == "generated" && root.TryGetProperty("summary", out var summary))
        {
            string title = summary.TryGetProperty("title", out var st) ? (st.GetString() ?? "工作总结") : "工作总结";
            string model = summary.TryGetProperty("modelUsed", out var m) ? (m.GetString() ?? "AI") : "AI";
            return new SummaryNotificationEvent(
                "generated",
                $"QuotaPulse · {title}已生成",
                $"已使用 {model} 自动汇总并同步为 Markdown 文件");
        }

        if (type == "missed_reminder" &&
            root.TryGetProperty("pending", out var pending) &&
            pending.ValueKind == JsonValueKind.Array &&
            pending.GetArrayLength() > 0)
        {
            var labels = new List<string>();
            foreach (var item in pending.EnumerateArray())
            {
                if (item.TryGetProperty("label", out var l) && l.ValueKind == JsonValueKind.String)
                {
                    labels.Add(l.GetString() ?? "");
                }
            }
            if (labels.Count > 0)
            {
                return new SummaryNotificationEvent(
                    "missed_reminder",
                    "QuotaPulse · 有待补生成的工作总结",
                    $"检测到 {string.Join("、", labels)} 尚未生成，点击打开查看并一键补总结");
            }
        }

        return null;
    }

    public void Dispose()
    {
        _cts.Cancel();
        try { _loopTask?.Wait(500); } catch { }
        _http.Dispose();
        _cts.Dispose();
    }
}
