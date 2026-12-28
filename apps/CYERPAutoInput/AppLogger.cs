namespace CYERPAutoInput;

internal sealed class AppLogger : IDisposable
{
    private readonly object _gate = new();
    private StreamWriter _writer;
    private DateTime _day;

    public string LogDirectory { get; }

    /// <summary>
    /// When false (default), actual ERP / order content (item codes, sales order
    /// numbers, OCR text read from ERP screens) is written as its length only.
    /// Users enable it in Settings for on-site troubleshooting; logs stay local.
    /// </summary>
    public bool Diagnostic { get; set; }
    public string LogPath { get; private set; }

    public AppLogger()
    {
        var baseDir = AppContext.BaseDirectory;
        LogDirectory = Path.Combine(baseDir, "logs");
        try
        {
            Directory.CreateDirectory(LogDirectory);
        }
        catch
        {
            LogDirectory = Path.Combine(Path.GetTempPath(), "CYERPAutoInput", "logs");
            Directory.CreateDirectory(LogDirectory);
        }

        _day = DateTime.Today;
        LogPath = PathFor(_day);
        _writer = Open(LogPath);
        Info("app", $"{AppVersionInfo.Display} starting (C# rewrite, PaddleOCR PP-OCRv5 mobile recognition)");
    }

    public string Value(string? value) =>
        Diagnostic ? value ?? string.Empty : $"<{value?.Length ?? 0} chars>";

    public void Info(string area, string message) => Write("INFO", area, message);
    public void Warn(string area, string message) => Write("WARN", area, message);
    /// <summary>With the stack (local log only), so a failure deep in a library can be traced.</summary>
    public void Error(string area, Exception ex) => Write("ERROR", area, $"{ex.GetType().Name}: {ex.Message} | {ex.StackTrace}");
    public void Error(string area, string message) => Write("ERROR", area, message);

    private string PathFor(DateTime day) => Path.Combine(LogDirectory, $"CYERPAutoInput_{day:yyyyMMdd}.log");

    private static StreamWriter Open(string path) =>
        new(new FileStream(path, FileMode.Append, FileAccess.Write, FileShare.ReadWrite)) { AutoFlush = true };

    private void Write(string level, string area, string message)
    {
        var safe = message.Replace('\r', ' ').Replace('\n', ' ');
        var newDay = false;
        lock (_gate)
        {
            var now = DateTime.Now;
            // Left open past midnight: a new day's file (as CYERPAutoQuery), and old logs cleared.
            if (now.Date != _day)
            {
                _day = now.Date;
                try
                {
                    var next = Open(PathFor(_day));
                    _writer.Dispose();
                    _writer = next;
                    LogPath = PathFor(_day);
                    _writer.WriteLine($"{now:yyyy-MM-dd HH:mm:ss.fff} [INFO] app: {AppVersionInfo.Display} new day's log");
                    newDay = true;
                }
                catch (Exception ex) when (ex is IOException or UnauthorizedAccessException) { } // yesterday's file goes on
            }
            _writer.WriteLine($"{now:yyyy-MM-dd HH:mm:ss.fff} [{level}] {area}: {safe}");
        }
        if (newDay)
            _ = Task.Run(() =>
            {
                var removed = LogRetention.Prune(LogDirectory, DateTime.Today, m => Warn("log", m));
                if (removed > 0) Info("log", $"old logs removed count={removed}");
            });
    }

    public void Dispose()
    {
        lock (_gate)
            _writer.Dispose();
    }
}
