using CYInvoice.Core.Amego;
using CYInvoice.Core.Cloud;
using System.Net.Http.Json;
using System.Text.Json;

namespace CYInvoice.Core.Storage;

public sealed record ServiceConnectionState(bool AmegoAvailable, bool CloudAvailable, bool CloudRequired,
    string AmegoProblem = "", string CloudProblem = "", bool CloudRejected = false)
{
    public bool BlockAll => CloudRejected || (!AmegoAvailable && (!CloudRequired || !CloudAvailable));
    public bool UsesExistingFallback => CloudRequired && AmegoAvailable && !CloudAvailable && !CloudRejected;
}

public sealed class ServiceConnectionException(string message, Exception? inner = null)
    : InvalidOperationException(message, inner);

// Service reachability is not Employee authorization. Providers retain their
// original action-time authority checks and their existing protected fallback.
public sealed class ServiceConnectivity(SettingsStore settings, HttpClient? http = null, Action? forgetRejectedAuthority = null,
    CyIdOfflineCache? cyIdOffline = null, CloudEmployeeCacheStore? builtInCache = null, string? baseDirectory = null,
    InvoiceStore? invoices = null)
{
    private readonly SemaphoreSlim checkGate = new(1, 1);
    private readonly object checkTaskGate = new();
    private (Settings Scope, Task<ServiceConnectionState> Task)? inFlightCheck;
    private static readonly HttpClient SharedHttp = new() { Timeout = TimeSpan.FromSeconds(8) };
    private readonly HttpClient client = http ?? SharedHttp;
    public ServiceConnectionState? Current { get; private set; }
    // Set by LocalRepository: re-reads completed Cloud invoice voids from AMEGO.
    public Func<CancellationToken, Task>? AfterInvoiceVoidSync { get; set; }

    public async Task RequireAmegoAsync(CancellationToken cancellationToken = default)
    {
        if (Current is { CloudRejected: true })
            throw new ServiceConnectionException("雲端已拒絕目前裝置或綁定，不能使用單機備援。請確認授權後重新檢查。", null);
        try { await new AmegoConnectivityProbe(client).CheckAsync(cancellationToken).ConfigureAwait(false); }
        catch (OperationCanceledException diagnosticError1) when (cancellationToken.IsCancellationRequested)
        {
            CYInvoice.Core.Storage.IssueDiagnosticLog.RecordProblem(diagnosticError1,"ServiceConnectivity"); throw; }
        catch (Exception error)
        {
            CYInvoice.Core.Storage.IssueDiagnosticLog.RecordProblem(error,"ServiceConnectivity");
            throw new ServiceConnectionException("目前無法連線光貿，已停止開票、查詢及光貿相關操作。請恢復連線後重試。", error);
        }
    }

    public async Task<ServiceConnectionState> CheckAsync(CancellationToken cancellationToken = default)
    {
        cancellationToken.ThrowIfCancellationRequested();
        var current = settings.LoadOrCreate();
        Task<ServiceConnectionState> check;
        lock (checkTaskGate)
        {
            if (inFlightCheck is { } ongoing && !ongoing.Task.IsCompleted && SameCloudScope(ongoing.Scope, current))
                check = ongoing.Task;
            else
                inFlightCheck = (current, check = CheckUnderGateAsync(current));
        }
        // Closing a window cancels its wait without cancelling the shared round.
        return await check.WaitAsync(cancellationToken).ConfigureAwait(false);
    }

    public static bool SameCloudScope(Settings a, Settings b) =>
        a.CloudMode == b.CloudMode && a.CloudIdentityProvider == b.CloudIdentityProvider &&
        a.CloudEmployeeAuthorityReady == b.CloudEmployeeAuthorityReady &&
        a.CloudWorkspaceId == b.CloudWorkspaceId && a.CloudDeviceId == b.CloudDeviceId &&
        a.CloudBaseUrl == b.CloudBaseUrl && a.CloudDeviceTokenEncrypted == b.CloudDeviceTokenEncrypted &&
        a.Environment == b.Environment && a.ProductionInvoice == b.ProductionInvoice;

    private async Task<ServiceConnectionState> CheckUnderGateAsync(Settings current)
    {
        await checkGate.WaitAsync().ConfigureAwait(false);
        try { return await CheckCoreAsync(current, CancellationToken.None).ConfigureAwait(false); }
        finally { checkGate.Release(); }
    }

    private async Task<ServiceConnectionState> CheckCoreAsync(Settings current, CancellationToken cancellationToken)
    {
        var cloudRequired = current.CloudMode != CloudModes.LocalOnly;
        var ame = CheckServiceAsync(() => new AmegoConnectivityProbe(client).CheckAsync(cancellationToken), cancellationToken);
        var cloud = cloudRequired
            ? CheckServiceAsync(() => CheckCloudAsync(current, cancellationToken), cancellationToken)
            : Task.FromResult((Problem: "", Rejected: false));
        await Task.WhenAll(ame, cloud).ConfigureAwait(false);
        // A known denial cannot turn into a fallback grant on the next outage.
        // Only a successful check of the same Device/binding clears this state.
        var rejected = cloudRequired && (cloud.Result.Rejected
            || Current is { CloudRejected: true } && cloud.Result.Problem.Length != 0);
        if (cloud.Result.Rejected) forgetRejectedAuthority?.Invoke();
        return Current = new(ame.Result.Problem.Length == 0, cloudRequired && cloud.Result.Problem.Length == 0,
            cloudRequired, ame.Result.Problem, cloud.Result.Problem, rejected);
    }

    private async Task CheckCloudAsync(Settings current, CancellationToken cancellationToken)
    {
        var synchronize = current.CloudMode == CloudModes.CloudPreferred && current.CloudEmployeeAuthorityReady;
        if (synchronize && cyIdOffline is not null) await cyIdOffline.AuthorityGate.WaitAsync(cancellationToken).ConfigureAwait(false);
        try
        {
            var binding = current.CloudIdentityProvider == "CYID" ? settings.CyIdConfiguration(current) : null;
            var authorities = synchronize && binding is not null && cyIdOffline is not null ? cyIdOffline.AuthorityChecks(binding) : [];
            using var request = new HttpRequestMessage(HttpMethod.Post, new Uri(new Uri(current.CloudBaseUrl), "v1/runtime/sync"));
            request.Headers.Authorization = new("Bearer", settings.CloudDeviceToken(current));
            var dataDirectory = baseDirectory is null ? null : Path.Combine(baseDirectory, "Data");
            var seller = current.Environment == Environments.Test ? AmegoDefaults.TestInvoice : current.ProductionInvoice.Trim();
            var accountKey = current.Environment + "|" + seller;
            if (dataDirectory is not null && synchronize)
            {
                CloudAllowanceSubmissionService.RestorePendingIssues(dataDirectory, current.ProductionInvoice, current.CloudWorkspaceId);
                CloudInvoiceVoidPending.RestoreIssues(dataDirectory, current.ProductionInvoice, current.CloudWorkspaceId);
            }
            var unresolved = dataDirectory is null || !synchronize ? [] : new InvoiceSyncIssueStore(dataDirectory).Unresolved(accountKey);
            var allowanceIds = dataDirectory is null || !synchronize ? [] : unresolved
                .Where(i => i.IssueType.StartsWith("cloud_allowance_", StringComparison.Ordinal) ||
                    i.IssueType.StartsWith("cloud_invoice_void_", StringComparison.Ordinal)).Select(i => i.OrderId)
                .Concat(CloudAllowanceSubmissionService.PendingIds(dataDirectory, current.ProductionInvoice))
                .Concat(CloudInvoiceVoidPending.Ids(dataDirectory, current.ProductionInvoice)).Distinct().Take(100).ToArray();
            var cursorScope = "cloud-allowance-cursors:" + current.CloudWorkspaceId + ":" + new Uri(current.CloudBaseUrl).AbsoluteUri;
            var stateStore = dataDirectory is null || !synchronize ? null : new InvoiceSyncStateStore(dataDirectory);
            var savedCursors = stateStore?.Checkpoint(accountKey, cursorScope);
            var savedEvents=stateStore?.Checkpoint(accountKey,cursorScope+":events");
            var allowanceEventCursor=long.TryParse(savedEvents,out var previousEvent)?previousEvent:0;
            using var cursors = JsonDocument.Parse(string.IsNullOrEmpty(savedCursors) ? "{}" : savedCursors);
            var issueCursor = cursors.RootElement.TryGetProperty("issue", out var ic) ? ic.GetString() ?? "" : "";
            var voidCursor = cursors.RootElement.TryGetProperty("void", out var vc) ? vc.GetString() ?? "" : "";
            var invoiceVoidCursor = cursors.RootElement.TryGetProperty("invoiceVoid", out var ivc) ? ivc.GetString() ?? "" : "";
            var invoiceIssues = dataDirectory is not null && synchronize
                ? new CloudInvoiceIssues(stateStore!, invoices ??= new InvoiceStore(dataDirectory, current.ProductionInvoice),
                    unresolved, current, seller) : null;
            request.Content = synchronize
                ? JsonContent.Create(new { synchronize, authorities, allowanceIds, allowanceIssueCursor = issueCursor,
                    allowanceVoidCursor = voidCursor, invoiceVoidCursor, allowanceEventCursor, invoiceIssues = invoiceIssues?.Report, allowanceEnvironment = Environments.ToCloud(current.Environment) })
                : JsonContent.Create(new { synchronize, authorities, allowanceIds, allowanceIssueCursor = issueCursor,
                    allowanceVoidCursor = voidCursor, allowanceEventCursor });
            using var response = await client.SendAsync(request, cancellationToken).ConfigureAwait(false);
            if (response.StatusCode == System.Net.HttpStatusCode.NotFound)
                throw new CloudApiException("RUNTIME_SYNC_UNSUPPORTED",
                    "雲端版本尚未提供裝置／權限合併同步。請先更新 Cloud，再測試新同步功能。", response.StatusCode);
            if (!response.IsSuccessStatusCode)
                throw new CloudApiException("RUNTIME_SYNC_FAILED", "無法確認雲端狀態。", response.StatusCode);
            using var json = JsonDocument.Parse(await response.Content.ReadAsStringAsync(cancellationToken).ConfigureAwait(false));
            var latest = settings.LoadOrCreate();
            if (latest.CloudWorkspaceId != current.CloudWorkspaceId || latest.CloudDeviceId != current.CloudDeviceId
                || latest.CloudMode != current.CloudMode || latest.CloudIdentityProvider != current.CloudIdentityProvider
                || latest.CloudBaseUrl != current.CloudBaseUrl || settings.CloudDeviceToken(latest) != settings.CloudDeviceToken(current)
                || synchronize && (latest.Environment != current.Environment ||
                    latest.ProductionInvoice != current.ProductionInvoice || !latest.CloudEmployeeAuthorityReady))
                throw new InvalidDataException("同步期間裝置／Workspace 綁定已變更，請重新確認。");
            var root = json.RootElement;
            if (!root.GetProperty("ok").GetBoolean()) throw new InvalidDataException("同步回應無效。");
            var d = root.GetProperty("device");
            var self = CloudDeviceSelfStatusClient.ReadStatus(d);
            if (self.WorkspaceId != current.CloudWorkspaceId || self.DeviceId != current.CloudDeviceId)
                throw new InvalidDataException("同步裝置／Workspace 不一致。");
            if (self.Status == "revoked")
            {
                if (baseDirectory is not null) LocalResetCoordinator.PrepareRevokedDeviceReset(baseDirectory, current, self);
                throw new CloudApiException("DEVICE_REVOKED", "目前裝置已撤銷。", System.Net.HttpStatusCode.Forbidden);
            }
            if (self.Status != "active" || self.WorkspaceStatus != "active")
                throw new InvalidDataException("目前裝置或 Workspace 已停用。");
            if (root.TryGetProperty("permissions", out var permissions) && !permissions.GetProperty("ok").GetBoolean())
            {
                var code = permissions.GetProperty("code").GetString();
                if (code == "IDENTITY_UNAVAILABLE")
                {
                    throw new CloudApiException(code, "雲端驗證暫時無法連線。", System.Net.HttpStatusCode.ServiceUnavailable);
                }
                throw new InvalidDataException("中央權限已拒絕：" + code);
            }
            var remote = root.GetProperty("binding");
            if (binding is null && remote.GetProperty("provider").GetString() == "CYID")
            {
                var discovered = new CyIdBinding(new Uri(current.CloudBaseUrl).AbsoluteUri, current.CloudWorkspaceId,
                    current.CloudDeviceId, remote.GetProperty("identityWorkspaceId").GetString()!,
                    remote.GetProperty("applicationId").GetString()!, remote.GetProperty("consumerVersion").GetString()!,
                    CyIdGateway.TokenDigest(settings.CloudDeviceToken(current)));
                settings.ConfirmCyIdConfiguration(current, discovered);
                settings.Save(current);
                builtInCache?.Clear();
                binding = discovered;
            }
            if (binding is not null && (remote.GetProperty("provider").GetString() != "CYID"
                || remote.GetProperty("identityWorkspaceId").GetString() != binding.IdentityWorkspaceId
                || remote.GetProperty("applicationId").GetString() != binding.ApplicationId
                || remote.GetProperty("workspaceId").GetString() != binding.WorkspaceId))
                throw new InvalidDataException("CYID 綁定不一致。");
            if (binding is null) throw new InvalidDataException("此版本只支援 CYID 雲端帳號，舊 Built-in 已退役。");
            if (binding is not null)
            {
                var updated = binding with { ConsumerVersion = remote.GetProperty("consumerVersion").GetString()! };
                CyIdGateway.ValidateBinding(updated);
                if (updated != binding)
                {
                    settings.ConfirmCyIdConfiguration(current, updated);
                    settings.Save(current);
                    binding = updated;
                }
            }
            if (synchronize)
            {
                if (!root.TryGetProperty("permissions", out permissions)) throw new InvalidDataException("權限同步結果缺失。");
                if (binding is not null && cyIdOffline is not null)
                    cyIdOffline.InvalidateEmployees(permissions.GetProperty("invalidated").EnumerateArray()
                        .Select(id => id.GetString() ?? throw new InvalidDataException("權限失效清單無效。")).ToHashSet(StringComparer.Ordinal));
            }
            if (invoiceIssues is not null && root.TryGetProperty("invoiceIssues", out var issueResult))
                invoiceIssues.Accept(issueResult);
            if (dataDirectory is not null && root.TryGetProperty("allowances", out var allowances))
            {
                if (allowances.ValueKind != JsonValueKind.Array || allowances.GetArrayLength() > 150)
                    throw new InvalidDataException("Cloud 折讓同步回應無效");
                var store = new InvoiceSyncIssueStore(dataDirectory);
                var projections = allowances.EnumerateArray().ToDictionary(AllowanceKey);
                if (root.TryGetProperty("unclosedAllowances", out var unclosed))
                {
                    if (!synchronize || unclosed.ValueKind != JsonValueKind.Array)
                        throw new InvalidDataException("雲端未結案折讓回應無效。");
                    foreach (var item in unclosed.EnumerateArray())
                    {
                        if (item.GetProperty("environment").GetString() != Environments.ToCloud(current.Environment) ||
                            !(item.GetProperty("status").GetString() is "open" or "review" ||
                              item.GetProperty("status").GetString() == "approved" &&
                              item.GetProperty("execution_state").GetString() is "processing" or "problem"))
                            throw new InvalidDataException("雲端未結案折讓環境或狀態不符。");
                        var key = AllowanceKey(item);
                        // The unclosed row is the live, in-progress view of this application. Keep a
                        // historical projection only when it is already final (returned, rejected or
                        // completed); the prior-state guard below also stops it reopening local final state.
                        if (!projections.TryGetValue(key, out var historical) ||
                            !(historical.GetProperty("status").GetString() is "withdrawn" or "rejected" ||
                              historical.GetProperty("execution_state").GetString() == "completed"))
                            projections[key] = item;
                    }
                }
                if (root.TryGetProperty("pendingReturnAcknowledgements", out var awaiting))
                {
                    // System returns that no administrator has acknowledged: kept
                    // apart from open work so older clients are unaffected.
                    if (!synchronize || awaiting.ValueKind != JsonValueKind.Array || awaiting.GetArrayLength() > 100)
                        throw new InvalidDataException("雲端待確認退回回應無效。");
                    foreach (var item in awaiting.EnumerateArray())
                    {
                        if (item.GetProperty("environment").GetString() != Environments.ToCloud(current.Environment) ||
                            item.GetProperty("status").GetString() != "withdrawn" ||
                            item.GetProperty("operation").GetString() is not ("issue" or "void" or "invoice_void") ||
                            !System.Text.RegularExpressions.Regex.IsMatch(item.GetProperty("application_id").GetString() ?? "", @"^[A-Za-z0-9_-]{8,100}$"))
                            throw new InvalidDataException("雲端待確認退回環境或狀態不符。");
                        projections.TryAdd(AllowanceKey(item), item);
                    }
                }
                foreach (var item in projections.Values)
                {
                    var id = item.GetProperty("application_id").GetString()!;
                    var operation = item.GetProperty("operation").GetString()!;
                    var state = item.GetProperty("execution_state").GetString()!;
                    var status = item.GetProperty("status").GetString()!;
                    if (!System.Text.RegularExpressions.Regex.IsMatch(id, @"^[A-Za-z0-9_-]{8,100}$") ||
                        operation is not ("issue" or "void" or "invoice_void") || state is not ("processing" or "problem" or "completed"))
                        throw new InvalidDataException("Cloud 折讓操作識別無效");
                    var itemEnvironment = item.TryGetProperty("environment",out var remoteEnvironment)
                        ? Environments.FromCloud(remoteEnvironment.GetString() ?? "")
                        : current.Environment; // previous Worker had no environment in the projection
                    var itemAccount = itemEnvironment+"|"+(itemEnvironment==Environments.Test
                        ? AmegoDefaults.TestInvoice : current.ProductionInvoice.Trim());
                    var previousAccount = !item.TryGetProperty("environment",out _) ? null : itemEnvironment==Environments.Test
                        ? Environments.Production+"|"+current.ProductionInvoice.Trim()
                        : Environments.Test+"|"+AmegoDefaults.TestInvoice;
                    var needsAcknowledgement = item.TryGetProperty("returnAcknowledgementRequired", out var acknowledgement) &&
                        acknowledgement.ValueKind == JsonValueKind.True;
                    if (needsAcknowledgement && status != "withdrawn")
                        throw new InvalidDataException("Cloud 折讓退回確認狀態無效");
                    var prior = store.CloudProjection(itemAccount, id, operation);
                    // A response captured just before a decision must not
                    // replace a decision already applied by this desktop.
                    if (prior is not null &&
                        (status is ("open" or "review") && (prior.Status is "approved" or "withdrawn" or "rejected" || prior.ExecutionState == "completed") ||
                         status == "approved" && prior.Status is "withdrawn" or "rejected" ||
                         state != "completed" && prior.ExecutionState == "completed"))
                        continue;
                    var diagnosticSaved = true;
                    if (prior?.Status != status || prior.ExecutionState != state) {
                        var correlation = item.TryGetProperty("request_id", out var requestId) ? requestId.GetString() ?? "runtime" : "runtime";
                        diagnosticSaved = IssueDiagnosticLog.RecordCloud(dataDirectory, operation, "state_synchronized", correlation, id,
                            code: item.GetProperty("last_error").GetString(), status: status, executionState: state);
                    }
                    store.ApplyCloudAllowance(itemAccount, id, operation, state, status, item.GetProperty("last_error").GetString() ?? "", previousAccount,
                        item.TryGetProperty("originalInvoiceNumber", out var originalNumber) && originalNumber.ValueKind == JsonValueKind.String ? originalNumber.GetString() : null,
                        item.TryGetProperty("originalOrderId", out var originalOrder) && originalOrder.ValueKind == JsonValueKind.String ? originalOrder.GetString() : null,
                        item.TryGetProperty("allowanceNumber",out var allowanceNumber)&&allowanceNumber.ValueKind==JsonValueKind.String?allowanceNumber.GetString():null,
                        item.TryGetProperty("progress",out var progress)&&progress.ValueKind==JsonValueKind.String?progress.GetString():null,
                        item.TryGetProperty("approvalProblem",out var problem) ? CloudAllowanceApprovalProblem.Read(problem) : null,
                        needsAcknowledgement);
                    if (!diagnosticSaved) {
                        var currentIssue = store.Unresolved(itemAccount).FirstOrDefault(x => x.OrderId == id &&
                            (x.IssueType.StartsWith("cloud_allowance_", StringComparison.Ordinal) || x.IssueType.StartsWith("cloud_invoice_void_", StringComparison.Ordinal)));
                        if (currentIssue is not null) store.UpdateMessage(currentIssue.Id, currentIssue.Message + "；程式同目錄 log 寫入失敗，請確認權限與磁碟空間。");
                    }
                }
                // A completed invoice void is re-read from AMEGO and its local pending marker released.
                if (AfterInvoiceVoidSync is not null)
                {
                    try { await AfterInvoiceVoidSync(cancellationToken).ConfigureAwait(false); }
                    catch (Exception error) when (error is not OperationCanceledException)
                    {
                        IssueDiagnosticLog.RecordProblem(error, "ServiceConnectivity"); // retried by the next sync
                    }
                }
                if(root.TryGetProperty("allowanceEvents",out var events)) {
                    var saved=true;
                    foreach(var entry in events.EnumerateArray()) {
                        string? Text(string key)=>entry.TryGetProperty(key,out var value)&&value.ValueKind==JsonValueKind.String?value.GetString():null;
                        int? Number(string key)=>entry.TryGetProperty(key,out var value)&&value.ValueKind==JsonValueKind.Number&&value.TryGetInt32(out var number)?number:null;
                        saved &= IssueDiagnosticLog.RecordCloud(dataDirectory,Text("operation")??"unknown","server_event",Text("request_id")??"runtime",Text("application_id"),
                            httpStatus:Number("http_status"),responseReceived:Number("response_received") is { } received?received==1:null,
                            code:Text("error_code"),serverStage:Text("stage"),attempt:Number("attempt"),providerCode:Number("provider_code"),serverAtUtc:Text("recorded_at"));
                    }
                    if(saved&&stateStore is not null&&root.TryGetProperty("allowanceEventCursor",out var cursor))stateStore.SaveCheckpoint(accountKey,cursorScope+":events",cursor.GetInt64().ToString());
                }
                if (stateStore is not null && root.TryGetProperty("allowanceCursors", out var nextCursors))
                {
                    foreach (var name in new[] { "issue", "void", "invoiceVoid" })
                    {
                        var cursor = nextCursors.GetProperty(name).GetString() ?? throw new InvalidDataException("Cloud 折讓游標無效");
                        if (cursor.Length != 0 && !System.Text.RegularExpressions.Regex.IsMatch(cursor, @"^[A-Za-z0-9_-]{8,100}$"))
                            throw new InvalidDataException("Cloud 折讓游標無效");
                    }
                    stateStore.SaveCheckpoint(accountKey, cursorScope, nextCursors.GetRawText());
                }
            }
        }
        catch (Exception error) when (error is KeyNotFoundException or InvalidOperationException
            && error is not CloudApiException && error is not CyIdAuthenticationException)
        {
            CYInvoice.Core.Storage.IssueDiagnosticLog.RecordProblem(error,"ServiceConnectivity");
            throw new InvalidDataException("雲端同步回應或快取格式無效。", error);
        }
        finally { if (synchronize && cyIdOffline is not null) cyIdOffline.AuthorityGate.Release(); }
    }

    private static (string? Operation, string? Id) AllowanceKey(JsonElement row) =>
        (row.GetProperty("operation").GetString(), row.GetProperty("application_id").GetString());

    private static async Task<(string Problem, bool Rejected)> CheckServiceAsync(Func<Task> check, CancellationToken cancellationToken)
    {
        try { await check().ConfigureAwait(false); return ("", false); }
        catch (OperationCanceledException diagnosticError2) when (cancellationToken.IsCancellationRequested)
        {
            CYInvoice.Core.Storage.IssueDiagnosticLog.RecordProblem(diagnosticError2,"ServiceConnectivity"); throw; }
        catch (Exception error)
        {
            CYInvoice.Core.Storage.IssueDiagnosticLog.RecordProblem(error,"ServiceConnectivity"); return (error.Message, error is InvalidDataException or System.Text.Json.JsonException or UriFormatException
            || error is CloudApiException cloud && (cloud.StatusCode is System.Net.HttpStatusCode.Unauthorized or System.Net.HttpStatusCode.Forbidden
                || cloud.Code is "DEVICE_REVOKED" or "DEVICE_INVALID" or "ACCESS_DENIED" or "UNAUTHORIZED")
            || error is CyIdAuthenticationException identity && identity.Code is "DEVICE_INVALID" or "IDENTITY_WORKSPACE_MISMATCH" or "IDENTITY_PROVIDER_MISMATCH" or "ACCESS_DENIED"); }
    }
}
