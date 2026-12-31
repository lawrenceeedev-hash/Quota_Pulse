namespace QuotaPulse.Desktop;

internal static class Program
{
    private const string SingleInstanceMutexName = @"Local\QuotaPulse2_SingleInstance_Mutex";
    private const string ShowWindowEventName = @"Local\QuotaPulse2_ShowWindow_Event";

    [STAThread]
    private static void Main()
    {
        ApplicationConfiguration.Initialize();

        using var mutex = new Mutex(initiallyOwned: true, SingleInstanceMutexName, out bool createdNew);
        if (!createdNew)
        {
            try
            {
                using var showEvt = EventWaitHandle.OpenExisting(ShowWindowEventName);
                showEvt.Set();
            }
            catch
            {
                // ignore if existing instance is still starting
            }
            return;
        }

        using var showWindowEvent = new EventWaitHandle(false, EventResetMode.AutoReset, ShowWindowEventName);
        using var backend = new NodeBackendManager();

        string serverUrl;
        try
        {
            serverUrl = backend.StartAsync().GetAwaiter().GetResult();
        }
        catch (Exception ex)
        {
            MessageBox.Show(
                $"QuotaPulse 2.0 后端启动失败：\n\n{ex.Message}",
                "QuotaPulse 2.0",
                MessageBoxButtons.OK,
                MessageBoxIcon.Error);
            return;
        }

        string targetUrl = Environment.GetEnvironmentVariable("QUOTA_DEV_URL") ?? serverUrl;
        using var mainForm = new MainForm(serverUrl, targetUrl, backend.AppBaseDir);

        using var watcherCts = new CancellationTokenSource();
        var waitHandles = new WaitHandle[] { showWindowEvent, watcherCts.Token.WaitHandle };
        var wakeTask = Task.Run(() =>
        {
            while (!watcherCts.IsCancellationRequested)
            {
                int signaled = WaitHandle.WaitAny(waitHandles);
                if (signaled == 1) break;
                if (signaled == 0 && !mainForm.IsDisposed && mainForm.IsHandleCreated)
                {
                    try
                    {
                        mainForm.BeginInvoke(() => mainForm.ShowAndActivate());
                    }
                    catch
                    {
                        // ignore during shutdown
                    }
                }
            }
        });

        try
        {
            Application.Run(mainForm);
        }
        finally
        {
            watcherCts.Cancel();
            try { wakeTask.Wait(500); } catch { }
        }
    }
}
