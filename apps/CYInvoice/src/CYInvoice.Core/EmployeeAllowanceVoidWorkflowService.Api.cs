using System.Net.Http;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using CYInvoice.Core.Amego;
using CYInvoice.Core.Storage;

namespace CYInvoice.Core.Invoicing;

public sealed record LocalAllowanceVoidResult(string AllowanceNumber, bool OfficialVoidObserved,
    bool AuditRecorded, string Message);
public sealed record LocalAllowanceVoidPreview(string AllowanceNumber, string OriginalInvoiceNumber,
    string BuyerName, string NetAmount, string TaxAmount, string OfficialSnapshotHash, AllowanceQueryItem? OriginalAllowance = null);

public sealed partial class EmployeeAllowanceVoidWorkflowService
{
    private static readonly HttpClient VoidApiHttp = new(new HttpClientHandler { AllowAutoRedirect=false }) {
        Timeout=TimeSpan.FromSeconds(20) };
    public LocalAllowanceVoidApproval? LocalApprovalFor(InvoiceSyncIssue issue) =>
        IsLocalApiMode ? new LocalAllowanceVoidStore(repository.DataDirectory).Find(CurrentAccountKey(), issue.Id) : null;

    private bool IsLocalApiMode => repository.IdentityProvider.Kind == IdentityProviderKind.Local &&
        repository.Settings.LoadOrCreate().CloudMode == CloudModes.LocalOnly;

    private EmployeeAccount RequireLocalApiManager(string employee, string password)
    {
        if (!IsLocalApiMode) throw new InvalidOperationException("此申請須由原交易權威處理");
        return EmployeeOperationAuthentication.AuthenticateManager(repository, employee, password);
    }

    private void RequireNoApiClaim(InvoiceSyncIssue issue)
    {
        var store = new LocalAllowanceVoidStore(repository.DataDirectory);
        // A new local issue ID, including one recreated after a mode change, is
        // not proof that the original allowance number was never submitted.
        var review = ReadReview(FindIssueRecord(issue));
        if (store.Find(issue.AccountKey, issue.Id)?.Claimed == true ||
            (review is not null && store.HasClaimForAllowance(issue.AccountKey, review.AllowanceNumber)))
            throw new InvalidOperationException("原折讓單號已有送出紀錄，不可再次送出、人工結案或取消；只能依原申請查回");
    }

    private (InvoiceRecord Record, InvoiceAllowanceVoidManualReview Review) ApiRequest(InvoiceSyncIssue issue)
    {
        RequireIssue(issue);
        if (issue.AccountKey != CurrentAccountKey() ||
            !issueStore.Unresolved(issue.AccountKey).Any(x => x.Id == issue.Id &&
                x.InvoiceNumber == issue.InvoiceNumber && x.OrderId == issue.OrderId &&
                x.IssueType == InvoiceAllowanceVoidIssueTypes.ManualReview))
            throw new InvalidOperationException("折讓作廢待辦已失效或不屬於目前公司／環境");
        var record = FindIssueRecord(issue);
        ValidateCurrentAccount(record);
        return (record, ReadReview(record) ?? throw new InvalidDataException("折讓作廢申請資料已遺失"));
    }

    private string RequestHash(InvoiceSyncIssue issue)
    {
        var request = ApiRequest(issue);
        var settings = repository.Settings.LoadOrCreate();
        // Hash changes when the local company key changes. The key itself is
        // never put in SQLite approval/audit or returned to the UI.
        var key = settings.Environment == Environments.Test ? AmegoDefaults.TestAppKey :
            repository.Settings.ProductionAppKey(settings);
        if (string.IsNullOrWhiteSpace(key)) throw new InvalidOperationException("尚未設定光貿 App Key");
        return Hash(new { Account=CurrentAccountKey(), issue.Id, request.Record.InvoiceNumber,
            request.Record.BuyerIdentifier,
            request.Review.AllowanceNumber, request.Review.RequesterEmployeeNo,
            request.Review.Reason, request.Review.RequestedUtc, Configuration=Hash(key) });
    }

    private IAmegoAllowanceVoidGateway ApiGateway()
    {
        if (allowanceGateway is not null) return allowanceGateway;
        var settings = repository.Settings.LoadOrCreate();
        var seller = settings.Environment == Environments.Test ? AmegoDefaults.TestInvoice : settings.ProductionInvoice.Trim();
        var key = settings.Environment == Environments.Test ? AmegoDefaults.TestAppKey : repository.Settings.ProductionAppKey(settings);
        return new AmegoClient(seller, key, VoidApiHttp);
    }

    private async Task<AllowanceQueryItem> InspectVoidTargetAsync(InvoiceSyncIssue issue, IAmegoAllowanceVoidGateway gateway,
        CancellationToken token)
    {
        var request = ApiRequest(issue);
        var number = request.Review.AllowanceNumber;
        AmegoClient.ValidateOfficialAllowanceNumber(number);
        var result = await gateway.QueryAllowanceAsync(number, token).ConfigureAwait(false);
        var item = result.Data;
        if (result.Code != 0 || item is null || item.AllowanceNumber != number ||
            item.InvoiceType is not ("D0401" or "D0501") || item.InvoiceStatus != UploadStatuses.Complete ||
            item.AllowanceType != 2 ||
            string.IsNullOrWhiteSpace(item.BuyerIdentifier) ||
            item.BuyerIdentifier != request.Record.BuyerIdentifier ||
            item.ProductItems.ValueKind != JsonValueKind.Array || item.ProductItems.GetArrayLength() is < 1 or > 9999)
            throw new InvalidOperationException("官方原號不是目前買方已完成、尚未作廢的賣方折讓單");
        foreach (var line in item.ProductItems.EnumerateArray())
        {
            if (line.ValueKind != JsonValueKind.Object ||
                !line.TryGetProperty("original_invoice_number", out var original) ||
                original.ValueKind != JsonValueKind.String || original.GetString() != request.Record.InvoiceNumber)
                throw new InvalidOperationException("折讓原發票不明或含其他發票，禁止由此申請整張作廢");
        }
        var status = await gateway.ReadAllowanceVoidStatusAsync(number, token).ConfigureAwait(false);
        if (status.AllowanceNumber != number || (!status.OfficiallyVoided &&
            (status.Type != "D0401" || status.Status != UploadStatuses.Complete || item.InvoiceType != "D0401" || item.CancelDate != 0)))
            throw new InvalidOperationException("官方折讓上傳狀態已變更，禁止作廢");
        return item;
    }

    public async Task<LocalAllowanceVoidPreview> PreviewLocalVoidAsync(InvoiceSyncIssue issue,
        string employee, string password, IAmegoAllowanceVoidGateway? gateway = null,
        CancellationToken cancellationToken = default)
    {
        RequireLocalApiManager(employee, password);
        RequireNoApiClaim(issue);
        var before = RequestHash(issue);
        var item = await InspectVoidTargetAsync(issue, gateway ?? ApiGateway(), cancellationToken).ConfigureAwait(false);
        RequireLocalApiManager(employee, password);
        if (RequestHash(issue) != before) throw new InvalidOperationException("作廢申請或公司設定已變更");
        var request = ApiRequest(issue);
        WriteReview(request.Record,request.Review with { OriginalAllowance=item });
        syncRepository.UpsertMany([request.Record]);
        return new(item.AllowanceNumber, request.Record.InvoiceNumber,
            item.BuyerName, item.TotalAmount, item.TaxAmount, Hash(item), item);
    }

    // One manager confirmation executes the existing verified approval and
    // durable claim within the same active operation. No second UI password,
    // text challenge or delayed approval window is required.
    public async Task<LocalAllowanceVoidResult> ApproveAndExecuteLocalVoidAsync(
        InvoiceSyncIssue issue, string employee, string password,
        string reviewedOfficialHash, IAmegoAllowanceVoidGateway? gateway = null,
        CancellationToken cancellationToken = default)
    {
        var api = gateway ?? ApiGateway();
        var approval = await ApproveLocalVoidAsync(issue, employee, password,
            reviewedOfficialHash, api, cancellationToken).ConfigureAwait(false);
        return await ExecuteApprovedLocalVoidAsync(issue, api, cancellationToken).ConfigureAwait(false);
    }

    // An approved void is ONE decision: no re-check of the approving manager,
    // credential, company settings revision or AMEGO's allowance details. g0501
    // on the same number is idempotent (4050132 = already voided), so there is
    // no attempt cap; POSTs are only spaced 60 s apart. AMEGO's own status of the
    // number decides what happens next, and a definite AMEGO refusal closes the
    // request (退回結案) instead of leaving it stuck.
    public async Task<LocalAllowanceVoidResult> ExecuteApprovedLocalVoidAsync(
        InvoiceSyncIssue issue, IAmegoAllowanceVoidGateway? gateway = null,
        CancellationToken cancellationToken = default)
    {
        cancellationToken.ThrowIfCancellationRequested();
        var store = new LocalAllowanceVoidStore(repository.DataDirectory);
        var approval = store.Find(CurrentAccountKey(), issue.Id)
            ?? throw new InvalidOperationException("缺少原主管核准");
        var api = gateway ?? ApiGateway();
        try
        {
            ApiRequest(issue); // the issue must still be open for this company/environment
            // A return-and-close that was interrupted after its record: just finish it.
            if (approval.LastObservation == "system_returned_closed")
                return ReturnAndCloseVoid(issue, approval, store.LastObservationDetail(approval), false);
            var before = await FollowVoidAsync(issue, approval, store, api, cancellationToken).ConfigureAwait(false);
            if (before is not null) return before;
            // AMEGO still shows the allowance standing: send g0501 for the same number.
            if (!approval.Claimed) { store.Claim(approval, now()); approval = approval with { Claimed = true }; }
            var attempt = store.StartAttempt(approval, now());
            if (attempt == 0)
            {
                const string wait = "等待下一次安全送出（兩次送出至少間隔 60 秒）";
                SetLocalVoidProblem(issue, false, wait);
                return new(approval.AllowanceNumber, false, true, wait);
            }
            IssueDiagnosticLog.Record(repository.DataDirectory, issue.Id, "send_started", InvoiceAllowanceVoidIssueTypes.ManualReview, attempt: attempt, responseReceived: false);
            int? code = null;
            try
            {
                var response = await api.VoidAllowanceOnceAsync(approval.AllowanceNumber, cancellationToken).ConfigureAwait(false);
                code = response.Code;
            }
            catch (AmegoApiException error)
        {
            CYInvoice.Core.Storage.IssueDiagnosticLog.RecordProblem(error,"EmployeeAllowanceVoidWorkflowService.Api"); code = error.Code; }
            catch (Exception error) when (error is HttpRequestException or OperationCanceledException or IOException or JsonException or InvalidDataException)
        {
            CYInvoice.Core.Storage.IssueDiagnosticLog.RecordProblem(error,"EmployeeAllowanceVoidWorkflowService.Api");
                IssueDiagnosticLog.Record(repository.DataDirectory, issue.Id, "response_unknown", InvoiceAllowanceVoidIssueTypes.ManualReview, error: error, attempt: attempt, responseReceived: false);
            }
            if (code is not null) store.RecordResponse(approval, attempt, code);
            IssueDiagnosticLog.Record(repository.DataDirectory, issue.Id, "response_observed", InvoiceAllowanceVoidIssueTypes.ManualReview, code, attempt: attempt, responseReceived: code is not null);
            store.Observe(approval, code == 0 ? "accepted_unconfirmed" : code is null ? "unknown_result" : "rejected_unconfirmed", "", approval.ManagerEmployeeNo, now());
            if (code is int answer)
                switch (AmegoAllowanceCodes.G0501(answer))
                {
                    case AmegoG0501Disposition.AlreadyVoided:
                        // 4050132: AMEGO already voided this number, which is the goal.
                        store.Observe(approval, "official_void_observed_unattributed", "", approval.ManagerEmployeeNo, now());
                        CompleteLocalVoidIssue(issue);
                        return new(approval.AllowanceNumber, true, true, "光貿回覆原折讓已作廢，已自動結案");
                    case AmegoG0501Disposition.Returned:
                        return ReturnAndCloseVoid(issue, approval, AmegoAllowanceCodes.CodeText(answer), true);
                    case AmegoG0501Disposition.Configuration:
                    {
                        var message = AmegoAllowanceCodes.CodeText(answer) + "；請管理員修正公司設定，系統會再送同一折讓單號的作廢";
                        SetLocalVoidProblem(issue, true, message);
                        return new(approval.AllowanceNumber, false, true, message);
                    }
                    case AmegoG0501Disposition.Retry or AmegoG0501Disposition.Wait:
                    {
                        var message = AmegoAllowanceCodes.CodeText(answer) + "；光貿尚在處理，系統會自動再試";
                        SetLocalVoidProblem(issue, false, message);
                        return new(approval.AllowanceNumber, false, true, message);
                    }
                }
            // Accepted, already voided, or no readable answer: AMEGO's status decides.
            var after = await FollowVoidAsync(issue, approval, store, api, cancellationToken).ConfigureAwait(false);
            if (after is not null) return after;
            const string processing = "光貿已接收，等待作廢處理；系統會自動查回";
            SetLocalVoidProblem(issue, false, processing);
            return new(approval.AllowanceNumber, false, true, processing);
        }
        catch (Exception error)
        {
            CYInvoice.Core.Storage.IssueDiagnosticLog.RecordProblem(error,"EmployeeAllowanceVoidWorkflowService.Api");
            // The next automatic run reads the same number back; nothing is locked.
            SetLocalVoidProblem(issue, true, "折讓作廢自動處理未完成，系統會再試：" + error.Message);
            IssueDiagnosticLog.Record(repository.DataDirectory, issue.Id, "execution_failed", InvoiceAllowanceVoidIssueTypes.ManualReview, error: error);
            throw;
        }
    }

    // AMEGO's own status of the original allowance number. Null = the allowance
    // is still standing (D0401/99), so a g0501 may be sent.
    private async Task<LocalAllowanceVoidResult?> FollowVoidAsync(InvoiceSyncIssue issue,
        LocalAllowanceVoidApproval approval, LocalAllowanceVoidStore store, IAmegoAllowanceVoidGateway api,
        CancellationToken cancellationToken)
    {
        var status = await api.ReadAllowanceVoidStatusAsync(approval.AllowanceNumber, cancellationToken).ConfigureAwait(false);
        if (status.AllowanceNumber != approval.AllowanceNumber)
            throw new InvalidDataException("官方查回的折讓號碼不符");
        if (status.OfficiallyVoided)
        {
            if (!approval.Claimed) store.Claim(approval, now());
            store.Observe(approval, "official_void_observed_unattributed", Hash(status), approval.ManagerEmployeeNo, now());
            CompleteLocalVoidIssue(issue);
            return new(approval.AllowanceNumber, true, true, "官方確認原折讓已作廢，已自動結案");
        }
        // AMEGO accepted, but the upload to the MOF platform failed: upload problem
        // that stays until a later readback shows the final status.
        if (status.Status == UploadStatuses.Error)
        {
            const string failed = "光貿已受理，但上傳財政部失敗；系統會持續查回，確認完成後自動解除";
            SetLocalVoidProblem(issue, true, failed);
            return new(approval.AllowanceNumber, false, true, failed);
        }
        if (status.NotFound)
            return ReturnAndCloseVoid(issue, approval, "光貿查無此折讓單", false);
        if (status.Type == "D0401" && status.Status == UploadStatuses.Complete) return null;
        if (InvoiceWorkQueue.IsPendingUpload(status.Status))
        {
            const string waiting = "官方處理中，系統會自動追蹤";
            SetLocalVoidProblem(issue, false, waiting);
            return new(approval.AllowanceNumber, false, true, waiting);
        }
        var unexpected = "官方狀態不符（" + status.Type + "），系統會持續查回";
        SetLocalVoidProblem(issue, true, unexpected);
        return new(approval.AllowanceNumber, false, true, unexpected);
    }

    // Local return-and-close: no "back to requester". The void request is closed
    // (its original-invoice lock released) and an upload problem is recorded that
    // stays until an administrator closes it in 上傳問題.
    private LocalAllowanceVoidResult ReturnAndCloseVoid(InvoiceSyncIssue issue,
        LocalAllowanceVoidApproval approval, string reason, bool amegoRefused)
    {
        var store = new LocalAllowanceVoidStore(repository.DataDirectory);
        var record = FindIssueRecord(issue);
        var prefix = amegoRefused ? "光貿拒絕，系統已退回結案：" : "系統已退回結案：";
        // Record the problem FIRST: a crash before the close below simply repeats both.
        issueStore.Record(CurrentAccountKey(), record.InvoiceNumber.Trim(), EffectiveOrderId(record),
            InvoiceSyncIssueTypes.AllowanceVoidSystemReturned, prefix + reason + "；請確認後結案", now());
        if (approval.LastObservation != "system_returned_closed")
        {
            store.ObserveReturned(approval, reason, now());
        }
        if (ReadReview(record) is { } review)
        {
            record.ExtensionData!["cyinvoice_allowance_void_handled_" + issue.Id] = JsonSerializer.SerializeToElement(
                review with { ReturnReason = reason, ReturnedUtc = now().ToUniversalTime(), ReviewerName = "系統（依光貿回覆）" });
            ClearReview(record);
            syncRepository.UpsertMany([record], completedIssue: issue);
        }
        IssueDiagnosticLog.Record(repository.DataDirectory, issue.Id, "returned_by_system", InvoiceAllowanceVoidIssueTypes.ManualReview);
        return new(approval.AllowanceNumber, false, true, prefix + reason);
    }

    private void CompleteLocalVoidIssue(InvoiceSyncIssue issue)
    {
        var record = FindIssueRecord(issue);
        if (ReadReview(record) is { } review)
        {
            record.ExtensionData!["cyinvoice_allowance_void_handled_" + issue.Id] = JsonSerializer.SerializeToElement(review);
            ClearReview(record);
            syncRepository.UpsertMany([record], completedIssue: issue);
        }
        else issueStore.Resolve(issue.Id, now());
    }

    private void SetLocalVoidProblem(InvoiceSyncIssue issue, bool problem, string message)
    {
        var current = issueStore.All(issue.AccountKey).SingleOrDefault(i => i.Id == issue.Id);
        if (current?.ResolvedUtc is not null) return;
        var record = FindIssueRecord(issue);
        var review = ReadReview(record);
        if (review is null) { issueStore.UpdateMessage(issue.Id, message); return; }
        record.ExtensionData![MetadataKey] = JsonSerializer.SerializeToElement(review with { ConfirmationProblem = problem });
        syncRepository.UpsertMany([record]);
        issueStore.UpdateMessage(issue.Id, message);
    }

    public async Task<LocalAllowanceVoidApproval> ApproveLocalVoidAsync(InvoiceSyncIssue issue,
        string employee, string password, string reviewedOfficialHash, IAmegoAllowanceVoidGateway? gateway = null,
        CancellationToken cancellationToken = default)
    {
        var manager = RequireLocalApiManager(employee, password);
        RequireNoApiClaim(issue);
        var requestHash = RequestHash(issue);
        var originalAllowance = await InspectVoidTargetAsync(issue, gateway ?? ApiGateway(), cancellationToken).ConfigureAwait(false);
        var officialHash = Hash(originalAllowance);
        if (officialHash != reviewedOfficialHash) throw new InvalidOperationException("官方折讓明細已變更，請重新預覽覆核");
        RequireLocalApiManager(employee, password);
        if (RequestHash(issue) != requestHash) throw new InvalidOperationException("作廢申請或公司設定已變更");
        cancellationToken.ThrowIfCancellationRequested();
        var approval = new LocalAllowanceVoidApproval(Guid.NewGuid().ToString("N"), issue.Id,
            CurrentAccountKey(), ApiRequest(issue).Review.AllowanceNumber, requestHash,
            officialHash, manager.EmployeeNo, now().ToUniversalTime(), false, "");
        new LocalAllowanceVoidStore(repository.DataDirectory).Approve(approval, now());
        var request = ApiRequest(issue);
        WriteReview(request.Record, request.Review with {
            ReviewerEmployeeNo = manager.EmployeeNo, ReviewerName = manager.Name, ApprovedUtc=approval.ExpiresUtc, OriginalAllowance = originalAllowance
        });
        syncRepository.UpsertMany([request.Record]);
        return approval;
    }

    private static string Hash<T>(T value) => Convert.ToHexString(SHA256.HashData(
        Encoding.UTF8.GetBytes(JsonSerializer.Serialize(value)))).ToLowerInvariant();
}
