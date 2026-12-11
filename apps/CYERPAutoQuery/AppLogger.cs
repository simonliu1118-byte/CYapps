namespace CYERPAutoQuery;

internal sealed class AppLogger : IDisposable
{
    private readonly object _gate = new();
    private StreamWriter _writer;
    private DateTime _day;

    public string LogDirectory { get; }
    /// <summary>Today's file: a new one starts at midnight even while the program keeps running (user 2026-12-10).</summary>
    public string LogPath => PathFor(_day);

    /// <summary>
    /// When false (default), actual ERP content (item codes, field values) is written as
    /// its length only. Logs stay local and are never uploaded.
    /// </summary>
    public bool Diagnostic { get; set; }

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
            LogDirectory = Path.Combine(Path.GetTempPath(), "CYERPAutoQuery", "logs");
            Directory.CreateDirectory(LogDirectory);
        }

        _day = DateTime.Today;
        _writer = Open(_day);
        Info("app", $"{AppVersionInfo.Display} starting");
        DeleteOld();
    }

    /// <summary>LOG files older than 14 days are deleted at start and at each new day (user 2026-12-10).</summary>
    private void DeleteOld()
    {
        foreach (var file in Directory.EnumerateFiles(LogDirectory, "CYERPAutoQuery_*.log"))
        {
            var name = Path.GetFileNameWithoutExtension(file)["CYERPAutoQuery_".Length..];
            if (!DateTime.TryParseExact(name, "yyyyMMdd", null, System.Globalization.DateTimeStyles.None, out var day) ||
                day > _day.AddDays(-14)) continue;
            try { File.Delete(file); }
            catch (IOException) { } // still open elsewhere: tried again tomorrow
            catch (UnauthorizedAccessException) { }
        }
    }

    private string PathFor(DateTime day) => Path.Combine(LogDirectory, $"CYERPAutoQuery_{day:yyyyMMdd}.log");

    private StreamWriter Open(DateTime day) =>
        new(new FileStream(PathFor(day), FileMode.Append, FileAccess.Write, FileShare.ReadWrite)) { AutoFlush = true };

    public string Value(string? value) =>
        Diagnostic ? value ?? string.Empty : $"<{value?.Length ?? 0} chars>";

    public void Info(string area, string message) => Write("INFO", area, message);
    public void Warn(string area, string message) => Write("WARN", area, message);
    // The place in the code is logged too (V0.5.0 LOG: a bare IndexOutOfRangeException could not
    // be traced). Stack frames name methods and line numbers only, no business data.
    public void Error(string area, Exception ex) =>
        Write("ERROR", area, $"{ex.GetType().Name}: {ex.Message} at {Where(ex)}" +
                             (ex.InnerException is { } inner ? $" inner={inner.GetType().Name} at {Where(inner)}" : string.Empty));

    /// <summary>The innermost few stack frames of <paramref name="ex"/>, on one line.</summary>
    public static string Where(Exception ex) =>
        string.Join(" < ", (ex.StackTrace ?? string.Empty)
            .Split('\n', StringSplitOptions.RemoveEmptyEntries | StringSplitOptions.TrimEntries)
            .Take(4)
            .Select(f => f.StartsWith("at ", StringComparison.Ordinal) ? f[3..] : f));

    private void Write(string level, string area, string message)
    {
        var safe = message.Replace('\r', ' ').Replace('\n', ' ');
        lock (_gate)
        {
            var now = DateTime.Now;
            if (now.Date != _day)
            {
                _writer.Dispose();
                _day = now.Date;
                _writer = Open(_day);
                _writer.WriteLine($"{now:yyyy-MM-dd HH:mm:ss.fff} [INFO] app: {AppVersionInfo.Display} new day's log");
                DeleteOld();
            }
            _writer.WriteLine($"{now:yyyy-MM-dd HH:mm:ss.fff} [{level}] {area}: {safe}");
        }
    }

    public void Dispose()
    {
        lock (_gate)
            _writer.Dispose();
    }
}
