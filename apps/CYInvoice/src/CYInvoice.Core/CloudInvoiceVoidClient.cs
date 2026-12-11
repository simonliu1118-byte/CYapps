using System.Text.RegularExpressions;
using System.Text.Json;

namespace CYInvoice.Core.Cloud;

// Cross-machine invoice void (V3.2.0 Build 2). Same device + employee-credential
// pattern as the allowance client; a lost reply is read back by the original
// application ID, never answered with a second create.
public static class CloudInvoiceVoidErrors
{
    public const string Segment = "v1/invoice-voids/";

    // User-facing Chinese text for the codes the invoice-void routes (and the
    // allowance routes' exclusion) return. null = not an invoice-void code.
    public static string? Message(string code) => code switch
    {
        "INVOICE_VOID_UPDATE_REQUIRED" => "雲端資料庫尚未更新到支援發票作廢的版本，請聯絡系統管理員。",
        "INVOICE_VOIDS_NOT_READY" => "發票作廢功能尚未啟用。",
        "INVOICE_VOID_BLOCKED_BY_ALLOWANCE" => "這張發票有折讓或折讓作廢尚未結案，不能作廢",
        "INVOICE_HAS_ACTIVE_ALLOWANCE" => "此發票已有折讓，須先作廢折讓",
        "ALLOWANCE_BLOCKED_BY_INVOICE_VOID" => "這張發票有作廢申請尚未結案，不能折讓",
        "INVOICE_VOID_ALREADY_ACTIVE" => "這張發票已有作廢申請尚未結案",
        "INVOICE_NOT_FOUND_AT_AMEGO" => "光貿查無此發票",
        "INVOICE_ALREADY_VOIDED" => "光貿已將這張發票作廢，請重新整理發票狀態",
        "INVOICE_VOID_PENDING_AT_AMEGO" => "光貿已有這張發票的作廢處理中",
        "INVOICE_NOT_READY_FOR_VOID" => "這張發票在光貿的狀態尚不能作廢",
        "INVOICE_VOID_NOT_PENDING" => "這筆作廢申請已不是待核准狀態",
        "RETURN_NOT_PENDING" => "這筆作廢申請已不是待處理狀態，不能退回",
        "RETURN_REASON_REQUIRED" => "請填寫退回原因（單行，最多 20 字）",
        "INVOICE_VOID_APPLICATION_ID_CONFLICT" => "申請編號已被不同內容使用",
        "INVOICE_VOID_EMPLOYEE_NUMBER_REQUIRED" => "取不到員工編號，無法送出作廢",
        _ => null,
    };
}

public sealed record CloudInvoiceVoidDraft(string ApplicationId, string Environment,
    string InvoiceNumber, string Reason, string PaperReceiptState);

public sealed record CloudInvoiceVoidReceipt(string ApplicationId, string Status, string ExecutionState);

public sealed partial class CloudAllowanceClient
{
    public const string InvoiceVoidOperation = "invoice_void";
    public static readonly string[] InvoiceVoidPaperStates =
        ["electronic", "not_printed_or_not_delivered", "collected", "uncollected"];

    // electronic/collected/not printed are carried out at once; uncollected waits for a manager.
    public async Task<CloudInvoiceVoidReceipt> CreateInvoiceVoidAsync(CloudInvoiceVoidDraft draft,
        string employeeNo, string password, CancellationToken token = default)
    {
        ArgumentNullException.ThrowIfNull(draft);
        Credentials(employeeNo, password); ValidateId(draft.ApplicationId);
        if (draft.Environment is not ("test" or "production") ||
            !Regex.IsMatch(draft.InvoiceNumber ?? "", @"^[A-Z]{2}\d{8}$") ||
            string.IsNullOrWhiteSpace(draft.Reason) || draft.Reason != draft.Reason.Trim() ||
            draft.Reason.EnumerateRunes().Count() > 10 || draft.Reason.Any(char.IsControl) ||
            !InvoiceVoidPaperStates.Contains(draft.PaperReceiptState))
            throw new ArgumentException("Invalid invoice void application.");
        using var doc = await SendAsync("create", new {
            applicationId = draft.ApplicationId, environment = draft.Environment,
            invoiceNumber = draft.InvoiceNumber, reason = draft.Reason,
            paperReceiptState = draft.PaperReceiptState, employeeNo, password },
            token, CloudInvoiceVoidErrors.Segment).ConfigureAwait(false);
        return ReadInvoiceVoidReceipt(doc.RootElement, draft.ApplicationId);
    }

    private static CloudInvoiceVoidReceipt ReadInvoiceVoidReceipt(JsonElement root, string id)
    {
        if (Required(root, "applicationId") != id) throw new InvalidDataException("作廢申請回覆與原申請不符。");
        var status = Required(root, "status");
        var state = Required(root, "executionState");
        if (status is not ("open" or "approved" or "withdrawn") ||
            state is not ("processing" or "problem" or "completed"))
            throw new InvalidDataException("作廢申請狀態無效。");
        return new CloudInvoiceVoidReceipt(id, status, state);
    }

    // A lost create reply is answered by reading the same application back (never a new create).
    public async Task<CloudInvoiceVoidReceipt> InvoiceVoidStatusAsync(string id, string employeeNo,
        string password, CancellationToken token = default)
    {
        Credentials(employeeNo, password); ValidateId(id);
        using var doc = await SendAsync("status", new { applicationId = id, employeeNo, password },
            token, CloudInvoiceVoidErrors.Segment).ConfigureAwait(false);
        return ReadInvoiceVoidReceipt(doc.RootElement, id);
    }

    public async Task<CloudAllowanceOperationDetail> OpenInvoiceVoidAsync(string id,
        string employeeNo, string password, CancellationToken token = default)
    {
        Credentials(employeeNo, password); ValidateId(id);
        using var doc = await SendAsync("detail", new { applicationId = id, employeeNo, password },
            token, CloudInvoiceVoidErrors.Segment).ConfigureAwait(false);
        return ReadOperationDetail(doc.RootElement, id, InvoiceVoidOperation);
    }

    public async Task<CloudAllowanceOperationDetail?> ViewInvoiceVoidAsync(string id, CancellationToken token = default)
    {
        ValidateId(id);
        try
        {
            using var doc = await SendAsync("view", new { applicationId = id }, token,
                CloudInvoiceVoidErrors.Segment).ConfigureAwait(false);
            return ReadOperationDetail(doc.RootElement, id, InvoiceVoidOperation);
        }
        catch (CloudApiException error) when (error.Code == "NOT_FOUND")
        {
            CYInvoice.Core.Storage.IssueDiagnosticLog.RecordProblem(error, "CloudAllowanceClient");
            return null;
        }
    }

    // Manager approval: the single decision. The server carries it out.
    public async Task<CloudAllowanceExecution> ApproveInvoiceVoidAsync(string id,
        string employeeNo, string password, CancellationToken token = default)
    {
        Credentials(employeeNo, password); ValidateId(id);
        using var doc = await SendAsync("approve", new { applicationId = id, employeeNo, password },
            token, CloudInvoiceVoidErrors.Segment).ConfigureAwait(false);
        var root = doc.RootElement;
        if (Required(root, "applicationId") != id) throw new InvalidDataException("核准回覆身分不符");
        var state = Required(root, "executionState");
        if (state is not ("completed" or "processing" or "problem")) throw new InvalidDataException("執行狀態無效");
        return new(id, state, root.TryGetProperty("errorCode", out var code) ? code.GetString() ?? "" : "");
    }

    // 退回結案 (a manager) or the requester withdrawing their own pending request.
    public async Task WithdrawInvoiceVoidAsync(string id, string employeeNo, string password,
        string reason, CancellationToken token = default)
    {
        Credentials(employeeNo, password); ValidateId(id);
        if (string.IsNullOrWhiteSpace(reason) || reason.Trim().EnumerateRunes().Count() > 20 || reason.Any(char.IsControl))
            throw new InvalidOperationException("退回原因須為單行，最多 20 字");
        using var doc = await SendAsync("withdraw", new { applicationId = id, reason = reason.Trim(), employeeNo, password },
            token, CloudInvoiceVoidErrors.Segment).ConfigureAwait(false);
        if (Required(doc.RootElement, "applicationId") != id || Required(doc.RootElement, "status") != "withdrawn")
            throw new InvalidDataException("退回回覆與原申請不符。");
    }

    public async Task AcknowledgeInvoiceVoidReturnAsync(string id, string employeeNo, string password,
        CancellationToken token = default)
    {
        Credentials(employeeNo, password); ValidateId(id);
        using var doc = await SendAsync("return-acknowledge", new { applicationId = id, employeeNo, password },
            token, CloudInvoiceVoidErrors.Segment).ConfigureAwait(false);
        var root = doc.RootElement;
        if (Required(root, "applicationId") != id || Required(root, "operation") != InvoiceVoidOperation ||
            !root.TryGetProperty("acknowledged", out var done) || done.ValueKind != JsonValueKind.True)
            throw new InvalidDataException("退回確認回覆與原申請不符。");
    }
}
