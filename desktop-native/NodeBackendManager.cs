using System.Diagnostics;
using System.Text;

namespace QuotaPulse.Desktop;

internal sealed class NodeBackendManager : IDisposable
{
    private Process? _process;
    private ChildProcessJob? _job;
    private readonly StringBuilder _recentLogs = new();
    private bool _disposed;

    public string ServerUrl { get; private set; } = string.Empty;
    public string AppBaseDir { get; private set; } = string.Empty;

    public async Task<string> StartAsync(CancellationToken cancellationToken = default)
    {
        string? existingDevUrl = Environment.GetEnvironmentVariable("QUOTA_SERVER_URL");
        if (!string.IsNullOrWhiteSpace(existingDevUrl))
        {
            ServerUrl = existingDevUrl.TrimEnd('/');
            AppBaseDir = ResolveProjectRoot() ?? AppContext.BaseDirectory;
            return ServerUrl;
        }

        string projectRoot = ResolveProjectRoot()
            ?? throw new InvalidOperationException(
                "未找到本地后端入口 server/dist/index.js。请先在项目根目录运行 npm run build。");

        string serverEntry = Path.Combine(projectRoot, "server", "dist", "index.js");
        string staticDir = Path.Combine(projectRoot, "web", "dist");
        AppBaseDir = Environment.GetEnvironmentVariable("QUOTA_APP_BASE_DIR") ?? projectRoot;
        string dbPath = Environment.GetEnvironmentVariable("QUOTA_DB_PATH")
            ?? Path.Combine(AppBaseDir, "data", "app.db");
        string nodeExe = ResolveNodeExecutable()
            ?? throw new InvalidOperationException(
                "未找到 Node.js 可执行文件 (node.exe)。请确认已安装 Node.js 或设置 QUOTA_NODE_PATH。");

        var startInfo = new ProcessStartInfo
        {
            FileName = nodeExe,
            Arguments = $"\"{serverEntry}\"",
            WorkingDirectory = projectRoot,
            UseShellExecute = false,
            CreateNoWindow = true,
            RedirectStandardInput = true,
            RedirectStandardOutput = true,
            RedirectStandardError = true,
            StandardOutputEncoding = Encoding.UTF8,
            StandardErrorEncoding = Encoding.UTF8,
        };

        string preferredPort = Environment.GetEnvironmentVariable("QUOTA_PORT") ?? "47890";
        startInfo.Environment["QUOTA_PORT"] = preferredPort;
        startInfo.Environment["QUOTA_APP_BASE_DIR"] = AppBaseDir;
        startInfo.Environment["QUOTA_DB_PATH"] = dbPath;
        startInfo.Environment["QUOTA_STATIC_DIR"] = staticDir;
        startInfo.Environment["QUOTA_EXIT_ON_STDIN_CLOSE"] = "1";

        var readyTcs = new TaskCompletionSource<string>(TaskCreationOptions.RunContinuationsAsynchronously);

        var proc = new Process { StartInfo = startInfo, EnableRaisingEvents = true };
        proc.OutputDataReceived += (_, e) =>
        {
            if (e.Data is null) return;
            AppendLog(e.Data);
            const string marker = "[quota-server] READY ";
            int idx = e.Data.IndexOf(marker, StringComparison.Ordinal);
            if (idx >= 0)
            {
                string url = e.Data[(idx + marker.Length)..].Trim().TrimEnd('/');
                if (!string.IsNullOrEmpty(url))
                {
                    readyTcs.TrySetResult(url);
                }
            }
        };
        proc.ErrorDataReceived += (_, e) =>
        {
            if (e.Data is null) return;
            AppendLog("[stderr] " + e.Data);
        };
        proc.Exited += (_, _) =>
        {
            if (!readyTcs.Task.IsCompleted)
            {
                readyTcs.TrySetException(new InvalidOperationException(
                    $"本地后端进程异常退出 (exit={proc.ExitCode})。\n{_recentLogs}"));
            }
        };

        if (!proc.Start())
        {
            throw new InvalidOperationException("无法启动本地 Node.js 后端进程。");
        }

        _process = proc;
        try
        {
            _job = new ChildProcessJob();
            _job.AddProcess(proc);
        }
        catch
        {
            // Non-fatal if OS restricts nested job objects; stdin-close & Dispose still clean up.
        }

        proc.BeginOutputReadLine();
        proc.BeginErrorReadLine();

        using var timeoutCts = CancellationTokenSource.CreateLinkedTokenSource(cancellationToken);
        timeoutCts.CancelAfter(TimeSpan.FromSeconds(20));

        await using var reg = timeoutCts.Token.Register(() =>
        {
            readyTcs.TrySetException(new TimeoutException(
                $"等待本地后端启动超时 (20s)。\n{_recentLogs}"));
        });

        ServerUrl = await readyTcs.Task;
        return ServerUrl;
    }

    private void AppendLog(string line)
    {
        lock (_recentLogs)
        {
            if (_recentLogs.Length > 4000)
            {
                _recentLogs.Remove(0, _recentLogs.Length - 2000);
            }
            _recentLogs.AppendLine(line);
        }
    }

    private static string? ResolveProjectRoot()
    {
        string? envRoot = Environment.GetEnvironmentVariable("QUOTA_PROJECT_ROOT");
        if (!string.IsNullOrWhiteSpace(envRoot) &&
            File.Exists(Path.Combine(envRoot, "server", "dist", "index.js")))
        {
            return envRoot;
        }

        // Check current directory and walk upward from executable base directory
        string[] seeds = [AppContext.BaseDirectory, Directory.GetCurrentDirectory()];
        foreach (string seed in seeds)
        {
            var dir = new DirectoryInfo(seed);
            for (int depth = 0; depth < 8 && dir is not null; depth++)
            {
                if (File.Exists(Path.Combine(dir.FullName, "server", "dist", "index.js")))
                {
                    return dir.FullName;
                }
                string nested = Path.Combine(dir.FullName, "app");
                if (File.Exists(Path.Combine(nested, "server", "dist", "index.js")))
                {
                    return nested;
                }
                dir = dir.Parent;
            }
        }

        return null;
    }

    private static string? ResolveNodeExecutable()
    {
        string? envNode = Environment.GetEnvironmentVariable("QUOTA_NODE_PATH");
        if (!string.IsNullOrWhiteSpace(envNode) && File.Exists(envNode))
        {
            return envNode;
        }

        string bundled = Path.Combine(AppContext.BaseDirectory, "node", "node.exe");
        if (File.Exists(bundled))
        {
            return bundled;
        }

        string? pathVar = Environment.GetEnvironmentVariable("PATH");
        if (!string.IsNullOrWhiteSpace(pathVar))
        {
            foreach (string rawDir in pathVar.Split(Path.PathSeparator, StringSplitOptions.RemoveEmptyEntries))
            {
                string dir = rawDir.Trim().Trim('"');
                if (string.IsNullOrEmpty(dir)) continue;
                string candidate = Path.Combine(dir, "node.exe");
                if (File.Exists(candidate))
                {
                    return candidate;
                }
            }
        }

        string[] fallbacks =
        [
            @"D:\software\scoop\apps\nodejs\current\node.exe",
            @"C:\Program Files\nodejs\node.exe",
            Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.UserProfile), "scoop", "apps", "nodejs", "current", "node.exe"),
        ];
        foreach (string candidate in fallbacks)
        {
            if (File.Exists(candidate)) return candidate;
        }

        return null;
    }

    public void Dispose()
    {
        if (_disposed) return;
        _disposed = true;

        var proc = _process;
        _process = null;

        if (proc is not null)
        {
            try
            {
                if (!proc.HasExited)
                {
                    // Closing stdin triggers graceful SQLite/Fastify shutdown in server/src/index.ts
                    try { proc.StandardInput.Close(); } catch { }
                    if (!proc.WaitForExit(3000))
                    {
                        try { proc.Kill(entireProcessTree: true); } catch { }
                    }
                }
            }
            catch
            {
                // ignore shutdown errors
            }
            finally
            {
                proc.Dispose();
            }
        }

        _job?.Dispose();
        _job = null;
    }
}
