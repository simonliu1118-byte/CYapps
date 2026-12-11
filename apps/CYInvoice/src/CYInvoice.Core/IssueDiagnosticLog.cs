using System.Globalization;
using CYInvoice.Core;
using CYInvoice.Core.Cloud;
using System.Text;
using System.Text.Json;
using System.Text.RegularExpressions;

namespace CYInvoice.Core.Storage;

// Diagnostic breadcrumbs are local-only and intentionally exclude raw API
// bodies, credentials, customer identities and invoice/order identifiers.
public static class IssueDiagnosticLog
{
    private sealed record Breadcrumb(string AtUtc, string Stage, string IssueType, string Code,
        int? Attempt = null, bool? ResponseReceived = null, string? ErrorType = null,
        string? Stack = null, string? RequestId = null, int? HttpStatus = null,
        string? ServerStage = null, CloudOfficialQueryDiagnostic? OfficialQuery = null);
    // Require an explicit API error label. An unlabeled number may belong
    // to a phone, a buyer, an invoice or another private identifier.
    private static readonly Regex CodePattern = new(
        @"(?:\bAPI[ _-]?code\b|\berror[ _-]?code\b|\bcode\b|光貿(?:錯誤)?代碼|錯誤碼)\s*[:=]?\s*(?<code>[0-9]{1,7})(?![0-9])",
        RegexOptions.CultureInvariant | RegexOptions.IgnoreCase | RegexOptions.Compiled);
    private static readonly Regex SafeEventName = new(
        @"^[a-zA-Z0-9_:-]{1,72}$",
        RegexOptions.CultureInvariant | RegexOptions.Compiled);

    public static string SafeCode(string? message)
    {
        if (string.IsNullOrWhiteSpace(message)) return "未提供";
        var match = CodePattern.Match(message);
        return match.Success ? match.Groups["code"].Value : "無可辨識代碼";
    }

    // Same owner as the existing per-issue evidence. New files live beside the EXE.
    public static string LogDirectory(string dataDirectory) =>
        Path.Combine(string.Equals(Path.GetFileName(Path.GetFullPath(dataDirectory)), "Data", StringComparison.OrdinalIgnoreCase)
            ? Path.GetDirectoryName(Path.GetFullPath(dataDirectory))! : dataDirectory, "log");
    // The older importer wrote to a second directory beside the executable.
    // Move only the known legacy log, never overwrite a current file, and
    // remove the old folder only when empty. A locked file is retried next start.
    public static void ConsolidateLegacyImportLog(string dataDirectory)
    {
        var directory = LogDirectory(dataDirectory);
        var legacy = Path.Combine(Path.GetDirectoryName(directory)!, "Logs");
        try
        {
            if (!Directory.Exists(legacy)) return;
            var old = Path.Combine(legacy, "import-error.log");
            if (File.Exists(old))
            {
                Directory.CreateDirectory(directory);
                var destination = Path.Combine(directory, "import-error.log");
                if (File.Exists(destination))
                    destination = Path.Combine(directory, "import-error-legacy-" + Guid.NewGuid().ToString("N") + ".log");
                File.Move(old, destination);
            }
            if (!Directory.EnumerateFileSystemEntries(legacy).Any()) Directory.Delete(legacy);
        }
        catch (Exception error) when (error is IOException or UnauthorizedAccessException)
        {
            RecordProblem(error, "LegacyImportLog");
        }
    }
    private static readonly Lock LogGate = new();
    private static string cleanedDay = "";
    public static void RecordProblem(Exception error, string module,
        [System.Runtime.CompilerServices.CallerMemberName] string operation = "")
    {
        RecordCloud(Path.Combine(AppContext.BaseDirectory,"Data"),module,"problem", "app-"+Guid.NewGuid().ToString("N"),
            code:error is CloudApiException api?api.Code:SafeCode(error.Message),error:error,serverStage:operation);
    }
    private static string PathFor(string dataDirectory, long issueId) =>
        Path.Combine(LogDirectory(dataDirectory), "issue-" + issueId.ToString(CultureInfo.InvariantCulture) + ".jsonl");
    public static bool RecordCloud(string dataDirectory, string action, string phase, string requestId,
        string? applicationId = null, long? elapsedMs = null, int? httpStatus = null,
        bool? responseReceived = null, string? code = null, Exception? error = null,
        string? serverStage = null, string? status = null, string? executionState = null,
        int? attempt = null, int? providerCode = null, string? serverAtUtc = null)
    {
        try {
            var directory = LogDirectory(dataDirectory);
            var day = DateTime.UtcNow.ToString("yyyyMMdd", CultureInfo.InvariantCulture);
            var validId = applicationId is not null && Regex.IsMatch(applicationId, @"^[A-Za-z0-9_-]{8,100}$") ? applicationId : null;
            string? Safe(string? value) => value is not null && Regex.IsMatch(value, @"^[A-Za-z0-9_.:-]{1,128}$") ? value : null;
            var root = Path.GetDirectoryName(directory)!;
            var versionPath = Path.Combine(root, "VERSION");
            var buildPath = Path.Combine(root, "BUILD");
            var productVersion = File.Exists(versionPath) ? File.ReadAllText(versionPath).Trim() : typeof(IssueDiagnosticLog).Assembly.GetName().Version?.ToString();
            var build = File.Exists(buildPath) && int.TryParse(File.ReadAllText(buildPath).Trim(), out var buildNumber) ? buildNumber : (int?)null;
            var line = JsonSerializer.Serialize(new {
                format = "CYInvoice-diagnostic-1", atUtc = DateTimeOffset.UtcNow.ToString("O"),
                version = productVersion is not null && Regex.IsMatch(productVersion, @"^\d+\.\d+\.\d+(?:\.\d+)?$") ? productVersion : "unknown", build,
                runtime = Environment.Version.ToString(), action = Safe(action), phase = Safe(phase),
                requestId = Safe(requestId), applicationId = validId, elapsedMs, httpStatus,
                responseReceived, code = Safe(code), serverStage = Safe(serverStage),
                causeCode = Safe(error?.Data["CloudCauseCode"] as string),
                serverDiagnosticsSaved = error?.Data["CloudDiagnosticsSaved"] as bool?,
                officialQuery = error?.Data["OfficialQuery"] as CloudOfficialQueryDiagnostic,
                status = Safe(status), executionState = Safe(executionState), attempt, providerCode,
                serverAtUtc = DateTimeOffset.TryParse(serverAtUtc, out var serverTime) ? serverTime.ToUniversalTime().ToString("O") : null,
                errorType = error?.GetType().FullName,
                stack = error is null ? null : new System.Diagnostics.StackTrace(error, false).ToString()
            });
            lock (LogGate) {
                Directory.CreateDirectory(directory);
                if (cleanedDay != directory + day) {
                    foreach (var old in Directory.EnumerateFiles(directory, "cloud-????????*.jsonl"))
                        if (File.GetLastWriteTimeUtc(old) < DateTime.UtcNow.AddDays(-14)) File.Delete(old);
                    cleanedDay = directory + day;
                }
                var path = Path.Combine(directory, "cloud-" + day + ".jsonl");
                if (File.Exists(path) && new FileInfo(path).Length >= 4 * 1024 * 1024)
                    File.Move(path, Path.Combine(directory, "cloud-" + day + "-previous.jsonl"), true);
                using var stream = new FileStream(path, FileMode.Append, FileAccess.Write, FileShare.Read);
                using var writer = new StreamWriter(stream, new UTF8Encoding(false));
                writer.WriteLine(line);writer.Flush();stream.Flush(true);
            }
            return true;
        } catch (Exception logError) when (logError is IOException or UnauthorizedAccessException or ArgumentException) {
            return false;
        }
    }

    public static void Record(string directory, long issueId, string stage, string issueType,
        int? code = null, Exception? error = null, int? attempt = null,
        bool? responseReceived = null, string? requestId = null)
    {
        var path = PathFor(directory, issueId);
        Directory.CreateDirectory(Path.GetDirectoryName(path)!);
        // Error messages can contain payloads. Keep type/stack and labelled
        // provider codes only; correlation never includes credentials or PII.
        var entry = new Breadcrumb(DateTimeOffset.UtcNow.ToString("O", CultureInfo.InvariantCulture),
            stage, issueType, code?.ToString(CultureInfo.InvariantCulture) ?? (error is CloudApiException cloud && SafeEventName.IsMatch(cloud.Code) ? cloud.Code : SafeCode(error?.Message)),
            attempt, responseReceived, error?.GetType().FullName, error?.StackTrace,
            requestId is not null && SafeEventName.IsMatch(requestId) ? requestId : null,
            error is CloudApiException cloudError ? (int?)cloudError.StatusCode :
            error is HttpRequestException requestError ? (int?)requestError.StatusCode : error?.Data["HttpStatus"] as int?,
            error?.Data["CloudStage"] is string serverStage && SafeEventName.IsMatch(serverStage) ? serverStage : null,
            error?.Data["OfficialQuery"] as CloudOfficialQueryDiagnostic);
        using var stream = new FileStream(path, FileMode.Append, FileAccess.Write, FileShare.Read);
        using var writer = new StreamWriter(stream, new UTF8Encoding(false));
        writer.WriteLine(JsonSerializer.Serialize(entry));
        writer.Flush();
        stream.Flush(true);
    }

    // Logging must never roll back a successfully persisted work issue.
    // A missing breadcrumb file only means the write failed, never that nothing was sent.
    public static bool TryAppend(string dataDirectory, long issueId, string stage,
        string issueType, string? providerMessage = null)
    {
        try
        {
            if (issueId <= 0 || string.IsNullOrWhiteSpace(dataDirectory)) return false;
            var path = PathFor(dataDirectory, issueId);
            Directory.CreateDirectory(Path.GetDirectoryName(path)!);
            var line = JsonSerializer.Serialize(new Breadcrumb(
                DateTimeOffset.UtcNow.ToString("O", CultureInfo.InvariantCulture),
                SafeEventName.IsMatch(stage) ? stage : "unknown",
                SafeEventName.IsMatch(issueType) ? issueType : "unknown",
                SafeCode(providerMessage)));
            using var stream = new FileStream(path, FileMode.Append, FileAccess.Write, FileShare.Read);
            using var writer = new StreamWriter(stream, new UTF8Encoding(false));
            writer.WriteLine(line);
            return true;
        }
        catch (Exception error) when (error is IOException or UnauthorizedAccessException or ArgumentException)
        {
            return false;
        }
    }
}
