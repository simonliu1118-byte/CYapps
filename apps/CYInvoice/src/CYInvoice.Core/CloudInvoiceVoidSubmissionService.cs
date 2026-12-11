using System.Text.Json;
using CYInvoice.Core.Invoicing;
using CYInvoice.Core.Storage;

namespace CYInvoice.Core.Cloud;

// Cross-machine invoice void (V3.2.0 Build 2), applicant side. The application ID is
// persisted in Local SQLite BEFORE the first Cloud write; a lost reply is answered by
// reading that same application back, never by a second create. The cloud owns the
// approval and the AMEGO f0501 call; this desktop never sends an official void here.
public sealed record CloudInvoiceVoidSubmissionResult(string ApplicationId, string Status, string ExecutionState,
    string Message);

internal sealed record PendingCloudInvoiceVoidMarker(
    string ApplicationId, string WorkspaceId, string DeviceId, string Environment,
    string InvoiceNumber, DateTimeOffset CreatedAtUtc);

// Test seam for the Cloud calls. The production implementation is the Cloud client.
public interface ICloudInvoiceVoidGateway
{
    Task<CloudInvoiceVoidReceipt> CreateAsync(CloudInvoiceVoidDraft draft, string employeeNo, string password, CancellationToken token);
    Task<CloudInvoiceVoidReceipt> StatusAsync(string applicationId, string employeeNo, string password, CancellationToken token);
}

public sealed class CloudInvoiceVoidGateway(LocalRepository repository) : ICloudInvoiceVoidGateway
{
    private static readonly HttpClient Http = new(new HttpClientHandler { AllowAutoRedirect = false });
    private CloudAllowanceClient Client()
    {
        var settings = repository.Settings.LoadOrCreate();
        return new CloudAllowanceClient(Http, new Uri(settings.CloudBaseUrl), repository.Settings.CloudDeviceToken(settings), repository.DataDirectory);
    }
    public Task<CloudInvoiceVoidReceipt> CreateAsync(CloudInvoiceVoidDraft draft, string employeeNo, string password, CancellationToken token) =>
        Client().CreateInvoiceVoidAsync(draft, employeeNo, password, token);
    public Task<CloudInvoiceVoidReceipt> StatusAsync(string applicationId, string employeeNo, string password, CancellationToken token) =>
        Client().InvoiceVoidStatusAsync(applicationId, employeeNo, password, token);
}

public static class CloudInvoiceVoidPending
{
    public const string Key = "cyinvoice_pending_v32_cloud_invoice_void";

    public static bool Has(InvoiceRecord invoice) => invoice.ExtensionData?.ContainsKey(Key) == true;

    public static string? ApplicationId(InvoiceRecord invoice) => Read(invoice)?.ApplicationId;

    internal static PendingCloudInvoiceVoidMarker? Read(InvoiceRecord invoice)
    {
        if (invoice.ExtensionData is null || !invoice.ExtensionData.TryGetValue(Key, out var json)) return null;
        try
        {
            var marker = json.Deserialize<PendingCloudInvoiceVoidMarker>();
            if (marker is not null && marker.ApplicationId.Length >= 8) return marker;
        }
        catch (JsonException error) { IssueDiagnosticLog.RecordProblem(error, "CloudInvoiceVoidPending"); }
        throw new InvalidDataException("原發票作廢申請的本機 ID 記錄損壞，禁止重複建立");
    }

    internal static void Mark(InvoiceRecord invoice, PendingCloudInvoiceVoidMarker marker)
    {
        invoice.ExtensionData ??= new Dictionary<string, JsonElement>(StringComparer.Ordinal);
        invoice.ExtensionData[Key] = JsonSerializer.SerializeToElement(marker);
    }

    public static IReadOnlyList<string> Ids(string dataDirectory, string productionSeller) =>
        new InvoiceStore(dataDirectory, productionSeller).LoadOrCreate()
            .Select(Read).Where(m => m is not null).Select(m => m!.ApplicationId).ToArray();

    // A marker whose request this machine can no longer find in Cloud projections is
    // restored as a problem issue so the next sync reads the original application back.
    internal static void RestoreIssues(string dataDirectory, string productionSeller, string workspaceId)
    {
        var store = new InvoiceSyncIssueStore(dataDirectory);
        foreach (var record in new InvoiceStore(dataDirectory, productionSeller).LoadOrCreate().Take(2000))
        {
            var marker = Read(record);
            if (marker is null || marker.WorkspaceId != workspaceId) continue;
            var account = record.Environment + "|" + record.SellerInvoice;
            if (store.CloudProjection(account, marker.ApplicationId, "invoice_void") is not null) continue;
            store.ApplyCloudAllowance(account, marker.ApplicationId, "invoice_void", "problem", "unknown",
                "原申請等待系統查證", originalInvoiceNumber: marker.InvoiceNumber, originalOrderId: record.OrderId);
        }
    }
}

public sealed class CloudInvoiceVoidSubmissionService(LocalRepository repository,
    ICloudInvoiceVoidGateway? gateway = null, InvoiceDetailRefreshService? refresh = null)
{
    private readonly ICloudInvoiceVoidGateway cloud = gateway ?? new CloudInvoiceVoidGateway(repository);
    private readonly InvoiceDetailRefreshService refreshService = refresh ?? new InvoiceDetailRefreshService(repository);

    public async Task<CloudInvoiceVoidSubmissionResult> SubmitAsync(InvoiceRecord record, string employeeName,
        string employeeNo, string password, string reason, string paperReceiptState, CancellationToken cancellationToken = default)
    {
        ArgumentNullException.ThrowIfNull(record);
        var settings = repository.Settings.LoadOrCreate();
        var environment = Environments.ToCloud(settings.Environment);
        var account = record.Environment + "|" + record.SellerInvoice;
        var store = new InvoiceSyncIssueStore(repository.DataDirectory);
        var number = record.InvoiceNumber.Trim();

        // An unconfirmed earlier request is only ever read back (runtime sync); never create a second ID.
        if (CloudInvoiceVoidPending.Has(record))
            throw new InvalidOperationException("這張發票已有作廢申請尚未確認，請等待處理結果，勿重新送出");

        var id = "invoicevoid_" + Guid.NewGuid().ToString("N");
        var marker = new PendingCloudInvoiceVoidMarker(id, settings.CloudWorkspaceId, settings.CloudDeviceId,
            environment, number, DateTimeOffset.UtcNow);
        // The ID must survive a lost reply: write it locally before the first Cloud call.
        CloudInvoiceVoidPending.Mark(record, marker);
        new InvoiceSyncRepository(repository.DataDirectory).UpsertMany([record], cancellationToken: cancellationToken);
        store.ApplyCloudAllowance(account, id, "invoice_void", "processing", "open", "",
            originalInvoiceNumber: number, originalOrderId: record.OrderId, progress: "作廢申請送出中");
        store.SaveCloudDetail(account, new(id, "invoice_void", "open", 1,
            [new("申請員工", employeeNo.Trim() + " " + (string.IsNullOrWhiteSpace(employeeName) ? "（姓名未取得）" : employeeName)),
             new("發票號碼", number), new("作廢原因", reason)], "", ""));
        try
        {
            var receipt = await cloud.CreateAsync(new(id, environment, number, reason, paperReceiptState),
                employeeNo, password, cancellationToken).ConfigureAwait(false);
            Track(store, account, record, id, receipt);
            await TryRefreshCompletedAsync(record, receipt, cancellationToken).ConfigureAwait(false);
            return Result(receipt, "");
        }
        catch (CloudApiException refused) when (Definite(refused))
        {
            // The server answered "no": nothing was created, so the lock is released at once.
            IssueDiagnosticLog.RecordProblem(refused, "CloudInvoiceVoidSubmissionService");
            store.ApplyCloudAllowance(account, id, "invoice_void", "completed", "withdrawn", refused.Code,
                originalInvoiceNumber: number, originalOrderId: record.OrderId);
            throw;
        }
        catch (Exception error) when (error is HttpRequestException or TaskCanceledException or CloudApiException or InvalidDataException)
        {
            IssueDiagnosticLog.RecordProblem(error, "CloudInvoiceVoidSubmissionService");
            store.ApplyCloudAllowance(account, id, "invoice_void", "problem", "unknown", CodeOf(error),
                originalInvoiceNumber: number, originalOrderId: record.OrderId);
            try
            {
                // Exactly one bounded readback of the original ID. Never another create.
                var state = await cloud.StatusAsync(id, employeeNo, password, cancellationToken).ConfigureAwait(false);
                Track(store, account, record, id, state);
                return Result(state, "");
            }
            catch (Exception readback) when (readback is HttpRequestException or TaskCanceledException or CloudApiException or InvalidDataException)
            {
                IssueDiagnosticLog.RecordProblem(readback, "CloudInvoiceVoidSubmissionService");
                throw new InvalidOperationException("作廢申請尚無法確認，已保留在「上傳問題」並保存診斷（" + CodeOf(error) + "）。請勿重新建立或重送。", error);
            }
        }
    }

    private static bool Definite(CloudApiException error) =>
        (int)error.StatusCode is >= 400 and < 500 and not (408 or 429) && error.Code != "INVOICE_VOID_RESULT_OR_STORAGE_UNKNOWN";

    private static string CodeOf(Exception error) => error is CloudApiException api ? api.Code : error.GetType().Name;

    private static void Track(InvoiceSyncIssueStore store, string account, InvoiceRecord record, string id, CloudInvoiceVoidReceipt receipt)
    {
        var closed = receipt.Status == "withdrawn" || receipt.ExecutionState == "completed";
        store.ApplyCloudAllowance(account, id, "invoice_void", closed ? "completed" : receipt.ExecutionState, receipt.Status, "",
            originalInvoiceNumber: record.InvoiceNumber.Trim(), originalOrderId: record.OrderId);
    }

    private async Task TryRefreshCompletedAsync(InvoiceRecord record, CloudInvoiceVoidReceipt receipt, CancellationToken token)
    {
        if (receipt.ExecutionState != "completed") return;
        try { await new CloudInvoiceVoidCompletion(repository, refreshService).RefreshCompletedAsync(token).ConfigureAwait(false); }
        catch (Exception error) when (error is not OperationCanceledException)
        {
            IssueDiagnosticLog.RecordProblem(error, "CloudInvoiceVoidSubmissionService"); // retried by the next sync
        }
    }

    private static CloudInvoiceVoidSubmissionResult Result(CloudInvoiceVoidReceipt receipt, string fallback)
    {
        var message = receipt switch
        {
            { Status: "withdrawn" } => "這筆作廢申請已退回結案",
            { ExecutionState: "completed" } => "發票已作廢，所有電腦都看得到",
            { Status: "open" } => "已送主管核准，所有電腦都看得到，任何一台電腦都能處理",
            _ => "已送出作廢，系統處理中，所有電腦都看得到處理結果",
        };
        return new(receipt.ApplicationId, receipt.Status, receipt.ExecutionState, fallback.Length != 0 && receipt.Status != "withdrawn" ? fallback + "；" + message : message);
    }
}

// Completion of a Cloud invoice void: re-read this invoice from AMEGO (the official source,
// never a fabricated "voided"), then release the pending marker. Retried until it works.
public sealed class CloudInvoiceVoidCompletion(LocalRepository repository, InvoiceDetailRefreshService? refresh = null)
{
    private readonly InvoiceDetailRefreshService refreshService = refresh ?? new InvoiceDetailRefreshService(repository);

    public async Task RefreshCompletedAsync(CancellationToken cancellationToken = default)
    {
        var settings = repository.Settings.LoadOrCreate();
        var store = new InvoiceSyncIssueStore(repository.DataDirectory);
        foreach (var record in repository.Invoices.LoadOrCreate().Where(CloudInvoiceVoidPending.Has).Take(20).ToArray())
        {
            var marker = CloudInvoiceVoidPending.Read(record);
            if (marker is null || marker.WorkspaceId != settings.CloudWorkspaceId) continue;
            var account = record.Environment + "|" + record.SellerInvoice;
            var projection = store.CloudProjection(account, marker.ApplicationId, "invoice_void");
            if (projection is not { ExecutionState: "completed" } || projection.Status == "withdrawn") continue;
            await refreshService.RefreshAsync(record, cancellationToken).ConfigureAwait(false);
            repository.Invoices.ClearCloudAllowancePending(account, marker.InvoiceNumber, marker.ApplicationId, CloudInvoiceVoidPending.Key);
        }

        // A void completed on ANOTHER machine: this machine re-reads that invoice from AMEGO
        // too, so every computer shows it voided after its next sync.
        var completedElsewhere = repository.Invoices.LoadOrCreate()
            .Where(record => !CloudInvoiceVoidPending.Has(record) && record.InvoiceState != InvoiceStates.Voided &&
                record.InvoiceNumber.Trim().Length != 0 &&
                store.CloudProjections(record.Environment + "|" + record.SellerInvoice).Any(p =>
                    p.Operation == "invoice_void" && p.Projection.ExecutionState == "completed" &&
                    p.Projection.Status is not ("withdrawn" or "rejected") && !p.Projection.ReturnAcknowledgementRequired &&
                    string.Equals(p.Projection.OriginalInvoiceNumber.Trim(), record.InvoiceNumber.Trim(), StringComparison.OrdinalIgnoreCase)))
            .Take(20).ToArray();
        foreach (var record in completedElsewhere)
        {
            try { await refreshService.RefreshAsync(record, cancellationToken).ConfigureAwait(false); }
            catch (Exception error) when (error is not OperationCanceledException)
            {
                IssueDiagnosticLog.RecordProblem(error, "CloudInvoiceVoidCompletion"); // retried by the next sync
            }
        }
    }
}
