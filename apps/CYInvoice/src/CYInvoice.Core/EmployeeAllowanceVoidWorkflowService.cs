using System.Text.Json;
using CYInvoice.Core.Amego;
using CYInvoice.Core.Storage;

namespace CYInvoice.Core.Invoicing;

public static class InvoiceAllowanceVoidIssueTypes
{
    public const string ManualReview = "allowance_void_manual_review";
}

public sealed record InvoiceAllowanceVoidManualReview(
    string AllowanceNumber,
    string RequesterEmployeeNo,
    string Reason,
    DateTimeOffset RequestedUtc, bool ConfirmationProblem = false)
{
    public string RequesterName { get; init; } = "";
    public string ReviewerEmployeeNo { get; init; } = "";
    public string ReviewerName { get; init; } = "";
    public string ReturnReason { get; init; } = "";
    public DateTimeOffset? ReturnedUtc { get; init; }
    public DateTimeOffset? ApprovedUtc { get; init; }
    public AllowanceQueryItem? OriginalAllowance { get; init; }
}

public sealed record EmployeeAllowanceVoidWorkflowResult(
    InvoiceRecord Record,
    InvoiceAllowanceVoidManualReview Review,
    bool AlreadyQueued,
    string Message);

public sealed partial class EmployeeAllowanceVoidWorkflowService
{
    private const string MetadataKey = "cyinvoice_allowance_void_manual_review";
    private readonly LocalRepository repository;
    private readonly InvoiceSyncRepository syncRepository;
    private readonly InvoiceSyncIssueStore issueStore;
    private readonly InvoiceDetailRefreshService detailRefreshService;
    private readonly Func<DateTimeOffset> now;
    private readonly IAmegoAllowanceVoidGateway? allowanceGateway;

    public EmployeeAllowanceVoidWorkflowService(
        LocalRepository repository,
        InvoiceDetailRefreshService? detailRefreshService = null,
        Func<DateTimeOffset>? now = null, IAmegoAllowanceVoidGateway? allowanceGateway = null)
    {
        this.allowanceGateway = allowanceGateway;
        this.repository = repository ?? throw new ArgumentNullException(nameof(repository));
        syncRepository = new InvoiceSyncRepository(repository.DataDirectory);
        issueStore = new InvoiceSyncIssueStore(repository.DataDirectory);
        this.now = now ?? (() => DateTimeOffset.Now);
        this.detailRefreshService = detailRefreshService ?? new InvoiceDetailRefreshService(repository, now: this.now);
    }

    public async Task<EmployeeAllowanceVoidWorkflowResult> SubmitAsync(
        InvoiceRecord selected,
        string allowanceNumber,
        string employeeNo,
        string password,
        string reason,
        CancellationToken cancellationToken = default)
    {
        ArgumentNullException.ThrowIfNull(selected);
        allowanceNumber = (allowanceNumber ?? string.Empty).Trim();
        reason = (reason ?? string.Empty).Trim();
        if (allowanceNumber.Length == 0) throw new InvalidOperationException("折讓單號不可空白");
        if (reason.Length == 0) throw new InvalidOperationException("折讓作廢原因不可空白");

        var employee = EmployeeOperationAuthentication.AuthenticateEmployee(
            repository,
            employeeNo,
            password,
            now());

        var fresh = await detailRefreshService.RefreshAsync(selected, cancellationToken).ConfigureAwait(false);
        ValidateCurrentAccount(fresh);
        // A void of the invoice (any machine's synced Cloud request, or a local one) blocks this.
        if (InvoiceActionGate.For(fresh, issueStore, CurrentAccountKey()).AllowanceBlockedReason is { } blockedByVoid ||
            issueStore.HasUnresolved(CurrentAccountKey(), fresh.InvoiceNumber.Trim(), EffectiveOrderId(fresh),
                InvoiceVoidIssueTypes.ManualReview, InvoiceVoidSyncIssueTypes.PendingConfirmation) ||
            InvoiceVoidService.HasPendingMarker(fresh))
            throw new InvalidOperationException(InvoiceActionGate.BlockedByInvoiceVoid);
        var matched = InvoiceAllowanceMetadata.ReadOfficial(fresh)
            .Where(item => string.Equals(item.AllowanceNumber.Trim(), allowanceNumber, StringComparison.OrdinalIgnoreCase))
            .ToArray();
        if (matched.Length != 1)
            throw new InvalidOperationException(matched.Length == 0
                ? "目前光貿資料已找不到這張折讓單，請重新開啟發票詳細資訊"
                : "光貿回傳多筆相同折讓單號，已停止建立作廢申請");
        if (matched[0].InvoiceStatus != UploadStatuses.Complete)
            throw new InvalidOperationException("只有已完成的折讓單可以提出作廢申請");

        if (repository.IdentityProvider.Kind == IdentityProviderKind.CyId)
        {
            var settings = repository.Settings.LoadOrCreate();
            var id = CYInvoice.Core.Cloud.CloudAllowanceClient.OriginalVoidApplicationId(settings.CloudWorkspaceId, Environments.ToCloud(settings.Environment), allowanceNumber);
            using var http = new HttpClient(new HttpClientHandler { AllowAutoRedirect = false });
            var client = new CYInvoice.Core.Cloud.CloudAllowanceClient(http, new Uri(settings.CloudBaseUrl), repository.Settings.CloudDeviceToken(settings),repository.DataDirectory);
            var details=await ApiGateway().QueryAllowanceAsync(allowanceNumber,cancellationToken).ConfigureAwait(false);
            var tables=new List<BusinessDetailTable>();
            if(details.Data is { } original && original.ProductItems.ValueKind==JsonValueKind.Array) {
                static string Value(JsonElement item,string name)=>item.TryGetProperty(name,out var value)?value.ToString():"－";
                static string Description(JsonElement item)=>item.TryGetProperty("description",out _)?Value(item,"description"):Value(item,"original_description");
                tables.Add(new("原折讓商品",["品名","數量","單價","稅別","未稅金額","稅額"],original.ProductItems.EnumerateArray()
                    .Select(item=>(IReadOnlyList<string>)new[] {Description(item),Value(item,"quantity"),Value(item,"unit_price"),Value(item,"tax_type"),Value(item,"amount"),Value(item,"tax")}).ToArray()));
            }
            issueStore.ApplyCloudAllowance(CurrentAccountKey(),id,"void","processing","open","",originalInvoiceNumber:fresh.InvoiceNumber,
                originalOrderId:fresh.OrderId,allowanceNumber:allowanceNumber,progress:"待主管核准");
            issueStore.SaveCloudDetail(CurrentAccountKey(),new(id,"void","open",1,[new("原發票",fresh.InvoiceNumber),new("折讓單號",allowanceNumber),
                new("申請員工",employee.EmployeeNo+" "+employee.Name),new("申請時間",now().ToUniversalTime().ToString("O")),new("作廢原因",reason),
                new("原折讓未稅金額",details.Data?.TotalAmount??"未取得"),new("原折讓稅額",details.Data?.TaxAmount??"未取得")],"","") {Tables=tables});
            CYInvoice.Core.Cloud.CloudAllowanceVoidState state;
            try { state = await client.CreateOrReadVoidApplicationAsync(new(id, Environments.ToCloud(settings.Environment), allowanceNumber,
                fresh.InvoiceNumber, reason), employeeNo, password, cancellationToken).ConfigureAwait(false); }
            catch (Exception error)
        {
            CYInvoice.Core.Storage.IssueDiagnosticLog.RecordProblem(error,"EmployeeAllowanceVoidWorkflowService");issueStore.ApplyCloudAllowance(CurrentAccountKey(),id,"void","problem","unknown",error is CYInvoice.Core.Cloud.CloudApiException api?api.Code:error.GetType().Name);throw;}
            issueStore.ApplyCloudAllowance(CurrentAccountKey(),id,"void",state.Status=="withdrawn"?"completed":"processing",state.Status,"",allowanceNumber:allowanceNumber);
            return new(fresh, new(allowanceNumber, employee.EmployeeNo, reason, now().ToUniversalTime()),
                state.Status != "open", "原折讓作廢申請已送交主管，請從處理中開啟詳情核准");
        }

        if (!IsLocalApiMode)
            throw new InvalidOperationException("此交易須由原CYID雲端提出申請，舊網站人工入口已退役。");

        // Check the official number before idempotently returning an old
        // application: a claimed g0501 is not just "waiting for review".
        var accountKey = CurrentAccountKey();
        if (new LocalAllowanceVoidStore(repository.DataDirectory)
            .HasClaimForAllowance(accountKey, allowanceNumber))
            throw new InvalidOperationException("原折讓單號已有不可重送的作廢紀錄，請依原申請查回");
        var existing = ReadReview(fresh);
        if (existing is not null)
        {
            if (!string.Equals(existing.AllowanceNumber, allowanceNumber, StringComparison.OrdinalIgnoreCase))
                throw new InvalidOperationException($"這張發票已有折讓單 {existing.AllowanceNumber} 的作廢申請等待管理員處理");
            return new EmployeeAllowanceVoidWorkflowResult(
                fresh,
                existing,
                AlreadyQueued: true,
                Message: "這張折讓單已有作廢申請等待管理員處理");
        }

        var invoiceNumber = fresh.InvoiceNumber.Trim();
        var orderId = EffectiveOrderId(fresh);
        if (issueStore.HasUnresolved(accountKey, invoiceNumber, orderId, InvoiceAllowanceVoidIssueTypes.ManualReview))
            throw new InvalidDataException("折讓作廢待辦存在，但申請資料遺失，已停止重複建立");

        var review = new InvoiceAllowanceVoidManualReview(
            allowanceNumber,
            employee.EmployeeNo,
            reason,
            now().ToUniversalTime()) { RequesterName = employee.Name };
        WriteReview(fresh, review);
        syncRepository.UpsertMany([fresh]);
        try
        {
            issueStore.Record(
                accountKey,
                invoiceNumber,
                orderId,
                InvoiceAllowanceVoidIssueTypes.ManualReview,
                $"折讓單 {allowanceNumber} 作廢申請等待主管核准。",
                now());
        }
        catch (Exception diagnosticError1)
        {
            CYInvoice.Core.Storage.IssueDiagnosticLog.RecordProblem(diagnosticError1,"EmployeeAllowanceVoidWorkflowService");
            ClearReview(fresh);
            syncRepository.UpsertMany([fresh]);
            throw;
        }

        return new EmployeeAllowanceVoidWorkflowResult(
            Reload(fresh),
            review,
            AlreadyQueued: false,
            Message: "折讓作廢申請已送交主管核准");
    }

    public InvoiceAllowanceVoidManualReview? ManualReviewFor(InvoiceRecord record)
    {
        ArgumentNullException.ThrowIfNull(record);
        return ReadReview(record);
    }

    public async Task<LocalAllowanceVoidResult> CheckHistoricalAsync(
        InvoiceSyncIssue issue,string actorEmployeeNo,string actorPassword,
        IAmegoAllowanceVoidGateway? gateway=null,CancellationToken cancellationToken=default)
    {
        EmployeeOperationAuthentication.AuthenticateManager(repository,actorEmployeeNo,actorPassword);
        var request=ApiRequest(issue);
        RequireNoApiClaim(issue);
        var before=RequestHash(issue);
        var api=gateway??ApiGateway();
        try
        {
            await InspectVoidTargetAsync(issue,api,cancellationToken).ConfigureAwait(false);
            var status=await api.ReadAllowanceVoidStatusAsync(request.Review.AllowanceNumber,cancellationToken).ConfigureAwait(false);
            EmployeeOperationAuthentication.AuthenticateManager(repository,actorEmployeeNo,actorPassword);
            if (before!=RequestHash(issue))throw new InvalidOperationException("查證期間原申請或公司設定已改變");
            if (!status.OfficiallyVoided || status.AllowanceNumber!=request.Review.AllowanceNumber)
                return new(request.Review.AllowanceNumber,false,false,"官方尚未確認原折讓作廢，保留舊待辦繼續查證；沒有送出作廢。");
            var record=Reload(request.Record);
            record.ExtensionData ??= new Dictionary<string,JsonElement>(StringComparer.Ordinal);
            record.ExtensionData["cyinvoice_allowance_void_handled_" + issue.Id]=JsonSerializer.SerializeToElement(request.Review);
            ClearReview(record);
            IssueDiagnosticLog.Record(repository.DataDirectory,issue.Id,"historical_void_confirmed",InvoiceAllowanceVoidIssueTypes.ManualReview,code:99);
            syncRepository.UpsertMany([record],completedIssue:issue);
            return new(request.Review.AllowanceNumber,true,true,"已查證官方原折讓作廢，原申請及歷史已保留。");
        }
        catch (Exception error)
        {
            CYInvoice.Core.Storage.IssueDiagnosticLog.RecordProblem(error,"EmployeeAllowanceVoidWorkflowService");
            IssueDiagnosticLog.Record(repository.DataDirectory,issue.Id,"historical_readback_failed",InvoiceAllowanceVoidIssueTypes.ManualReview,error:error);
            var failed=Reload(request.Record);
            if (ReadReview(failed) is { } current && RequestHash(issue)==before)
            {
                WriteReview(failed,current with {ConfirmationProblem=true});
                syncRepository.UpsertMany([failed]);
                issueStore.UpdateMessage(issue.Id,"舊折讓作廢官方查證未完成："+error.Message);
            }
            throw;
        }
    }

    public void CancelManualReview(InvoiceSyncIssue issue, string actorEmployeeNo, string actorPassword,string returnReason)
    {
        ArgumentNullException.ThrowIfNull(issue);
        var manager=EmployeeOperationAuthentication.AuthenticateManager(repository, actorEmployeeNo, actorPassword);
        if(string.IsNullOrWhiteSpace(returnReason)||returnReason.Length>20||returnReason.Any(char.IsControl))
            throw new InvalidOperationException("請填寫單行退回原因，最多 20 字");
        RequireIssue(issue);
        var record = FindIssueRecord(issue);
        _ = ReadReview(record) ?? throw new InvalidOperationException("這筆折讓作廢申請資料已不存在");
        if(LocalApprovalFor(issue) is not null)throw new InvalidOperationException("主管核准後不能取消退回");
        RequireNoApiClaim(issue);
        issueStore.Resolve(issue.Id, now());
        record.ExtensionData ??= new Dictionary<string,JsonElement>(StringComparer.Ordinal);
        record.ExtensionData["cyinvoice_allowance_void_handled_" + issue.Id]=JsonSerializer.SerializeToElement(ReadReview(record)! with {
            ReturnReason=returnReason.Trim(),ReturnedUtc=now().ToUniversalTime(),ReviewerEmployeeNo=manager.EmployeeNo,ReviewerName=manager.Name });
        ClearReview(record);
        syncRepository.UpsertMany([record]);
    }

    private static InvoiceAllowanceVoidManualReview? ReadReview(InvoiceRecord record)
    {
        if (record.ExtensionData is null || !record.ExtensionData.TryGetValue(MetadataKey, out var value) ||
            value.ValueKind is JsonValueKind.Null or JsonValueKind.Undefined)
            return null;
        try { return value.Deserialize<InvoiceAllowanceVoidManualReview>(); }
        catch (JsonException error)
        {
            CYInvoice.Core.Storage.IssueDiagnosticLog.RecordProblem(error,"EmployeeAllowanceVoidWorkflowService"); throw new InvalidDataException("折讓作廢申請資料格式損壞", error); }
    }

    private static void WriteReview(InvoiceRecord record, InvoiceAllowanceVoidManualReview review)
    {
        record.ExtensionData ??= new Dictionary<string, JsonElement>(StringComparer.Ordinal);
        record.ExtensionData[MetadataKey] = JsonSerializer.SerializeToElement(review);
    }

    private static void ClearReview(InvoiceRecord record)
    {
        record.ExtensionData?.Remove(MetadataKey);
        if (record.ExtensionData is { Count: 0 }) record.ExtensionData = null;
    }

    private void RequireIssue(InvoiceSyncIssue issue)
    {
        if (!string.Equals(issue.IssueType, InvoiceAllowanceVoidIssueTypes.ManualReview, StringComparison.Ordinal))
            throw new InvalidOperationException("這筆待辦不是折讓作廢人工處理");
        if (issue.ResolvedUtc is not null) throw new InvalidOperationException("這筆折讓作廢待辦已經結案");
    }

    private InvoiceRecord FindIssueRecord(InvoiceSyncIssue issue)
    {
        var matches = repository.Invoices.LoadOrCreate()
            .Where(record =>
                (issue.InvoiceNumber.Trim().Length != 0 && string.Equals(record.InvoiceNumber.Trim(), issue.InvoiceNumber.Trim(), StringComparison.OrdinalIgnoreCase)) ||
                (issue.OrderId.Trim().Length != 0 && string.Equals(EffectiveOrderId(record), issue.OrderId.Trim(), StringComparison.Ordinal)))
            .ToArray();
        if (matches.Length != 1)
            throw new InvalidOperationException(matches.Length == 0
                ? "本機找不到這筆折讓作廢申請對應的發票"
                : "折讓作廢申請對到多筆本機發票，已停止處理");
        return matches[0];
    }

    private InvoiceRecord Reload(InvoiceRecord record) =>
        repository.Invoices.LoadOrCreate().SingleOrDefault(item => item.Id == record.Id) ?? record;

    private void ValidateCurrentAccount(InvoiceRecord record)
    {
        var settings = repository.Settings.LoadOrCreate();
        if (!string.Equals(record.Environment, settings.Environment, StringComparison.Ordinal))
            throw new InvalidOperationException("這張發票屬於其他環境，請切換到正確環境後再操作");
        var seller = settings.Environment == Environments.Test ? AmegoDefaults.TestInvoice : settings.ProductionInvoice.Trim();
        if (record.SellerInvoice.Trim().Length != 0 && !string.Equals(record.SellerInvoice.Trim(), seller, StringComparison.Ordinal))
            throw new InvalidOperationException("這張發票不屬於目前公司帳號");
    }

    private string CurrentAccountKey()
    {
        var settings = repository.Settings.LoadOrCreate();
        var seller = settings.Environment == Environments.Test ? AmegoDefaults.TestInvoice : settings.ProductionInvoice.Trim();
        if (seller.Length == 0) throw new InvalidOperationException("目前環境缺少可識別的公司統編");
        return settings.Environment + "|" + seller;
    }

    private static string EffectiveOrderId(InvoiceRecord record) =>
        record.ApiOrderId.Trim().Length != 0 ? record.ApiOrderId.Trim() :
        record.OrderId.Trim().Length != 0 ? record.OrderId.Trim() : record.OriginalOrderId.Trim();
}
