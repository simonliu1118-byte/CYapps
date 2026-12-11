using CYInvoice.Core.Cloud;
using CYInvoice.Core.Storage;

namespace CYInvoice.Core.Invoicing;

// Mutual exclusion of 發票作廢 and 折讓／折讓作廢 as the desktop sees it. The
// synced Cloud projections cover requests made on ANY machine; the server is
// still the authority (409 INVOICE_VOID_BLOCKED_BY_ALLOWANCE / ALLOWANCE_BLOCKED_BY_INVOICE_VOID).
public sealed record InvoiceActionGateState(
    string? VoidBlockedReason, string VoidButtonText,
    string? AllowanceBlockedReason, string AllowanceButtonText)
{
    public bool VoidBlocked => VoidBlockedReason is not null;
    public bool AllowanceBlocked => AllowanceBlockedReason is not null;
}

public static class InvoiceActionGate
{
    public const string VoidInProgressText = "作廢處理中";
    public const string RequestSentText = "申請已送出";
    public const string BlockedByAllowance = "這張發票有折讓或折讓作廢尚未結案，不能作廢";
    public const string BlockedByInvoiceVoid = "這張發票有作廢申請尚未結案，不能折讓";

    // A closed request (completed, withdrawn, rejected, or a system return that only
    // awaits an administrator's acknowledgement) no longer holds the invoice.
    public static bool IsUnclosed(CloudAllowanceProjection projection) =>
        !projection.ReturnAcknowledgementRequired &&
        projection.Status is not ("withdrawn" or "rejected") &&
        projection.ExecutionState != "completed";

    // Pure decision: no storage, so it is testable anywhere.
    public static InvoiceActionGateState Evaluate(string invoiceNumber,
        IEnumerable<(string Operation, CloudAllowanceProjection Projection)> projections,
        bool ownCloudVoidPending = false, bool ownCloudAllowancePending = false)
    {
        var number = (invoiceNumber ?? "").Trim();
        var unclosed = number.Length == 0 ? [] : projections
            .Where(p => string.Equals(p.Projection.OriginalInvoiceNumber.Trim(), number, StringComparison.OrdinalIgnoreCase) &&
                IsUnclosed(p.Projection)).ToArray();
        var voidInProgress = ownCloudVoidPending || unclosed.Any(p => p.Operation == "invoice_void");
        var allowanceInProgress = ownCloudAllowancePending || unclosed.Any(p => p.Operation is "issue" or "void");
        return new(
            voidInProgress ? "這張發票已有作廢申請尚未結案" : allowanceInProgress ? BlockedByAllowance : null,
            voidInProgress ? VoidInProgressText : allowanceInProgress ? RequestSentText : "作廢",
            voidInProgress ? BlockedByInvoiceVoid : null,
            voidInProgress ? VoidInProgressText : "折讓");
    }

    public static InvoiceActionGateState For(InvoiceRecord record, InvoiceSyncIssueStore store, string accountKey)
    {
        ArgumentNullException.ThrowIfNull(record);
        return Evaluate(record.InvoiceNumber,
            store.CloudProjections(accountKey).Select(p => (p.Operation, p.Projection)),
            CloudInvoiceVoidPending.Has(record), CloudAllowanceSubmissionService.HasPending(record));
    }
}
