using System.Globalization;
using System.Security.Cryptography;
using System.Text;
using System.Net.Http;
using System.Text.Json;
using CYInvoice.Core.Amego;

namespace CYInvoice.Core.Invoicing;

public enum LocalAllowanceSendOutcome
{
    OfficiallyConfirmed,
    PendingOfficialReadback,
    ConfirmedNumberCollision,
    ReservedNotSent,
    Problem,
    // AMEGO definitively refused the approved request (or the original invoice
    // can no longer be allowed). The ledger row is closed; the caller closes the
    // Local application and records the upload problem.
    ReturnedAndClosed
}

public sealed record LocalAllowanceSendResult(
    LocalAllowanceSendOutcome Outcome, string AllowanceNumber, string Message, int? ProviderCode = null);

// Thrown by the business-facts check: the approved request can never be executed.
public sealed class LocalAllowanceReturnedException(string reason, int? providerCode = null) : Exception(reason)
{
    public string Reason { get; } = reason;
    public int? ProviderCode { get; } = providerCode;
}

// Thrown by the business-facts check: not executable right now, try again later.
public sealed class LocalAllowanceWaitException(string message) : Exception(message);

// Single Local g0401 transport owner. An approved request is ONE decision:
// the supplied check covers business facts only (seller, original invoice not
// cancelled, remaining allowable amount). Every non-zero AMEGO code is a
// definite "not accepted" answer (AmegoAllowanceCodes); only a missing or
// unreadable response is unknown. The SAME number may be POSTed again after a
// not-created answer or a quiet period: AMEGO refuses a duplicate number
// (4040161), so a re-POST can never create a second allowance.
public sealed class LocalAllowanceOneShotService
{
    public static readonly TimeSpan RepostAfter = TimeSpan.FromSeconds(120);

    private readonly LocalAllowanceNumberStore ledger;
    private readonly IAmegoAllowanceGateway amego;
    private readonly Func<LocalAllowanceReservation, CancellationToken, Task> requireBusinessFacts;
    private readonly Action<string, int?, Exception?>? diagnostic;
    private readonly Func<DateTimeOffset> clock;

    public LocalAllowanceOneShotService(LocalAllowanceNumberStore ledger,
        IAmegoAllowanceGateway amego,
        Func<LocalAllowanceReservation, CancellationToken, Task> requireBusinessFacts,
        Action<string, int?, Exception?>? diagnostic = null,
        Func<DateTimeOffset>? clock = null)
    {
        this.diagnostic = diagnostic;
        this.clock = clock ?? (() => DateTimeOffset.UtcNow);
        this.ledger = ledger ?? throw new ArgumentNullException(nameof(ledger));
        this.amego = amego ?? throw new ArgumentNullException(nameof(amego));
        this.requireBusinessFacts = requireBusinessFacts ??
            throw new ArgumentNullException(nameof(requireBusinessFacts));
    }

    public async Task<LocalAllowanceSendResult> SendFirstAsync(
        string sellerInvoice, string environment, LocalAllowanceReservation reservation,
        CancellationToken cancellationToken = default)
    {
        var saved = RequireCurrent(sellerInvoice, environment, reservation);
        if (saved.Status != "reserved")
            throw new InvalidOperationException(
                "折讓已送出、遭占號或等待查回，不能再發送 g0401");
        if (await CheckBusinessFactsAsync(sellerInvoice, environment, saved, cancellationToken)
            .ConfigureAwait(false) is { } stop) return stop;
        cancellationToken.ThrowIfCancellationRequested();
        saved = RequireCurrent(sellerInvoice, environment, reservation);
        if (saved.Status != "reserved")
            throw new InvalidOperationException("折讓狀態已改變，不能重複發送");
        var frozen = ReadFrozen(saved);
        // Full-sync SQLite CAS commits BEFORE the externally visible HTTP call,
        // together with the POST time that later spaces the same-number re-POST.
        ledger.MarkSending(sellerInvoice, environment, saved, clock());
        diagnostic?.Invoke("send_started", null, null);
        return await PostAndSettleAsync(sellerInvoice, environment, saved, frozen, cancellationToken)
            .ConfigureAwait(false);
    }

    // One POST of an already 'sending' number and the answer it got.
    private async Task<LocalAllowanceSendResult> PostAndSettleAsync(string sellerInvoice, string environment,
        LocalAllowanceReservation saved, AllowanceIssueRequest frozen, CancellationToken cancellationToken)
    {
        int? code = null;
        try
        {
            var accepted = await amego.IssueAllowanceOnceAsync(frozen, cancellationToken).ConfigureAwait(false);
            code = accepted.Code;
            diagnostic?.Invoke("response_received", code, null);
        }
        catch (AmegoApiException error)
        {
            CYInvoice.Core.Storage.IssueDiagnosticLog.RecordProblem(error, "LocalAllowanceOneShotService");
            code = error.Code;
            diagnostic?.Invoke("response_received", error.Code, error);
        }
        catch (Exception error) when (
            error is HttpRequestException or TaskCanceledException or IOException or
            JsonException or InvalidDataException)
        {
            CYInvoice.Core.Storage.IssueDiagnosticLog.RecordProblem(error, "LocalAllowanceOneShotService");
            diagnostic?.Invoke("response_unknown", null, error);
        }
        ledger.RecordPostResponse(sellerInvoice, environment, saved, code);
        // No readable answer: AMEGO's own status of this number decides.
        if (code is not int answer)
            return await FollowAsync(sellerInvoice, environment, saved, false, cancellationToken).ConfigureAwait(false);
        switch (AmegoAllowanceCodes.G0401(answer))
        {
            case AmegoG0401Disposition.Accepted:
                // ACK alone is insufficient: readback must show the exact allowance.
                var followed = await FollowAsync(sellerInvoice, environment, saved, false, cancellationToken)
                    .ConfigureAwait(false);
                return followed.Outcome == LocalAllowanceSendOutcome.PendingOfficialReadback
                    ? followed with { Message = "光貿已接收，等待處理" } : followed;
            case AmegoG0401Disposition.Collision:
                // An earlier POST of this same number may have created it: read it back.
                if (ledger.GetPostState(sellerInvoice, environment, saved).UncertainPost)
                    return await FollowAsync(sellerInvoice, environment, saved, false, cancellationToken)
                        .ConfigureAwait(false);
                ledger.MarkExternalCollision(sellerInvoice, environment, saved, answer);
                return new(LocalAllowanceSendOutcome.ConfirmedNumberCollision, saved.AllowanceNumber,
                    "光貿明確拒絕號碼，舊號已保存；同原申請自動改配下一號", answer);
            case AmegoG0401Disposition.Retry:
                return new(LocalAllowanceSendOutcome.PendingOfficialReadback, saved.AllowanceNumber,
                    AmegoAllowanceCodes.CodeText(answer) + "；光貿暫時無法處理，系統稍後會以同一折讓單號再送", answer);
            case AmegoG0401Disposition.Configuration:
                return new(LocalAllowanceSendOutcome.Problem, saved.AllowanceNumber,
                    AmegoAllowanceCodes.CodeText(answer) + "；請管理員修正公司設定，系統會以同一折讓單號再送", answer);
            default:
                var reason = AmegoAllowanceCodes.CodeText(answer);
                ledger.MarkReturned(sellerInvoice, environment, saved, reason, answer);
                return new(LocalAllowanceSendOutcome.ReturnedAndClosed, saved.AllowanceNumber, reason, answer);
        }
    }

    // The business-facts gate before any POST. Returns a result when the approved
    // request must be closed or must wait; null when sending may proceed.
    private async Task<LocalAllowanceSendResult?> CheckBusinessFactsAsync(string sellerInvoice, string environment,
        LocalAllowanceReservation saved, CancellationToken cancellationToken)
    {
        try
        {
            await requireBusinessFacts(saved, cancellationToken).ConfigureAwait(false);
            return null;
        }
        catch (LocalAllowanceReturnedException returned)
        {
            ledger.MarkReturned(sellerInvoice, environment, saved, returned.Reason, returned.ProviderCode);
            diagnostic?.Invoke("returned", returned.ProviderCode, null);
            return new(LocalAllowanceSendOutcome.ReturnedAndClosed, saved.AllowanceNumber,
                returned.Reason, returned.ProviderCode);
        }
        catch (LocalAllowanceWaitException wait)
        {
            return new(LocalAllowanceSendOutcome.PendingOfficialReadback, saved.AllowanceNumber, wait.Message);
        }
    }

    // Drives the approved request as far as it can go in this run. A timeout,
    // crash or unreadable answer only ever leads to readback of the SAME number;
    // a number advances only after an explicit 4040161/4040162 for it.
    public async Task<LocalAllowanceSendResult> SendWithAutomaticNumberAdvanceAsync(
        string sellerInvoice, string environment, LocalAllowanceReservation reservation,
        Action<string>? reportProgress = null, CancellationToken cancellationToken = default)
    {
        var current = RequireCurrent(sellerInvoice, environment, reservation);
        while (true)
        {
            cancellationToken.ThrowIfCancellationRequested();
            LocalAllowanceSendResult outcome;
            switch (current.Status)
            {
                case "occupied_external":
                    if (await CheckBusinessFactsAsync(sellerInvoice, environment, current, cancellationToken)
                        .ConfigureAwait(false) is { } stop) return stop;
                    current = ReserveNext(sellerInvoice, environment, current);
                    reportProgress?.Invoke("光貿明確拒絕上一折讓號，已安全記錄並改配新號：" +
                        current.AllowanceNumber);
                    continue;
                case "reserved":
                    outcome = await SendFirstAsync(sellerInvoice, environment, current,
                        cancellationToken).ConfigureAwait(false);
                    break;
                default:
                    outcome = await FollowAsync(sellerInvoice, environment, current, true,
                        cancellationToken).ConfigureAwait(false);
                    break;
            }
            reportProgress?.Invoke(current.AllowanceNumber + "：" + outcome.Message);
            if (outcome.Outcome != LocalAllowanceSendOutcome.ConfirmedNumberCollision) return outcome;
            current = RequireCurrent(sellerInvoice, environment, current);
        }
    }

    // A persisted occupied_external state is reachable only after an explicit
    // provider number-rejection response. No second manager click is required.
    public async Task<LocalAllowanceReservation> ReserveAfterConfirmedRejectionAsync(
        string sellerInvoice, string environment, LocalAllowanceReservation previous,
        CancellationToken cancellationToken = default)
    {
        var saved = RequireCurrent(sellerInvoice, environment, previous);
        if (saved.Status != "occupied_external")
            throw new InvalidOperationException("Only an explicitly rejected number may advance");
        await requireBusinessFacts(saved, cancellationToken).ConfigureAwait(false);
        cancellationToken.ThrowIfCancellationRequested();
        return ReserveNext(sellerInvoice, environment, saved);
    }

    private LocalAllowanceReservation ReserveNext(string sellerInvoice, string environment,
        LocalAllowanceReservation previous)
    {
        var saved = RequireCurrent(sellerInvoice, environment, previous);
        if (saved.Status != "occupied_external")
            throw new InvalidOperationException("The prior attempt changed while advancing number");
        var frozen = ReadFrozen(saved);
        var template = new AllowanceIssueRequest {
            AllowanceDate = frozen.AllowanceDate, AllowanceNumber = string.Empty,
            AllowanceType = frozen.AllowanceType, BuyerIdentifier = frozen.BuyerIdentifier,
            BuyerName = frozen.BuyerName, BuyerAddress = frozen.BuyerAddress,
            BuyerTelephoneNumber = frozen.BuyerTelephoneNumber,
            BuyerEmailAddress = frozen.BuyerEmailAddress,
            ProductItem = frozen.ProductItem, TaxAmount = frozen.TaxAmount,
            TotalAmount = frozen.TotalAmount
        };
        var day = DateOnly.ParseExact(frozen.AllowanceDate, "yyyyMMdd",
            CultureInfo.InvariantCulture);
        return ledger.ReserveAfterDefinitiveRejection(sellerInvoice, environment,
            saved.WorkItemId, day, template, saved.ApproverEmployeeNo,
            saved.ApprovedAtUtc, saved);
    }

    public Task<LocalAllowanceSendResult> ReconcileAsync(
        string sellerInvoice, string environment, LocalAllowanceReservation reservation,
        CancellationToken cancellationToken = default) =>
        FollowAsync(sellerInvoice, environment, reservation, false, cancellationToken);

    // Follow a number that was posted: AMEGO's own status decides what happened.
    private async Task<LocalAllowanceSendResult> FollowAsync(
        string sellerInvoice, string environment, LocalAllowanceReservation reservation,
        bool allowRepost, CancellationToken cancellationToken)
    {
        var saved = RequireCurrent(sellerInvoice, environment, reservation);
        if (saved.Status == "confirmed")
            return new(LocalAllowanceSendOutcome.OfficiallyConfirmed, saved.AllowanceNumber,
                "已由光貿官方資料核對完成");
        if (saved.Status == "returned")
        {
            var state = ledger.GetPostState(sellerInvoice, environment, saved);
            return new(LocalAllowanceSendOutcome.ReturnedAndClosed, saved.AllowanceNumber,
                state.ClosedReason, state.LastResponseCode);
        }
        if (saved.Status == "reserved")
            return new(LocalAllowanceSendOutcome.ReservedNotSent, saved.AllowanceNumber,
                "僅預留折讓號碼，尚未送出");
        if (saved.Status == "occupied_external")
            return new(LocalAllowanceSendOutcome.ConfirmedNumberCollision, saved.AllowanceNumber,
                "原號已收到明確拒絕，只有原申請受控流程可以繼續配號");
        if (saved.Status != "sending")
            throw new InvalidOperationException("未知折讓執行狀態，停止操作");
        try
        {
            var status = await amego.ReadAllowanceVoidStatusAsync(saved.AllowanceNumber, cancellationToken)
                .ConfigureAwait(false);
            diagnostic?.Invoke("readback_received", status.Status, null);
            if (status.AllowanceNumber != saved.AllowanceNumber)
                throw new InvalidDataException("官方查回的折讓號碼不符");
            if (status.NotFound)
                return await NotFoundAsync(sellerInvoice, environment, saved, allowRepost, cancellationToken)
                    .ConfigureAwait(false);
            if (status.Type == "D0501")
            {
                if (status.Status != UploadStatuses.Complete)
                    return Pending(saved, "光貿正在處理折讓作廢，系統會自動追蹤");
                const string voided = "光貿端已將此折讓單作廢，系統已退回結案";
                ledger.MarkReturned(sellerInvoice, environment, saved, voided, null);
                return new(LocalAllowanceSendOutcome.ReturnedAndClosed, saved.AllowanceNumber, voided);
            }
            if (status.Type != "D0401")
                return new(LocalAllowanceSendOutcome.Problem, saved.AllowanceNumber,
                    "光貿回傳未知的折讓類型，系統會繼續查回，不會重送或換號");
            if (status.Status == UploadStatuses.Error)
                return new(LocalAllowanceSendOutcome.Problem, saved.AllowanceNumber,
                    "光貿已收到折讓，但上傳財政部失敗；系統會持續查回，確認完成後自動解除");
            if (InvoiceWorkQueue.IsPendingUpload(status.Status))
                return Pending(saved, "光貿正在處理原折讓，系統會自動追蹤");
            if (status.Status != UploadStatuses.Complete)
                return new(LocalAllowanceSendOutcome.Problem, saved.AllowanceNumber,
                    "光貿回傳未知的折讓狀態，系統會繼續查回，不會重送或換號");
            return await ConfirmExactAsync(sellerInvoice, environment, saved, cancellationToken)
                .ConfigureAwait(false);
        }
        catch (Exception error) when (
            error is AmegoApiException or HttpRequestException or TaskCanceledException or
            IOException or JsonException or InvalidDataException)
        {
            CYInvoice.Core.Storage.IssueDiagnosticLog.RecordProblem(error,"LocalAllowanceOneShotService");
            diagnostic?.Invoke("readback_failed", error is AmegoApiException api ? api.Code : null, error);
            // No permanent lock: the next run reads the same number back again.
            return new(LocalAllowanceSendOutcome.Problem, saved.AllowanceNumber,
                "官方查回失敗，原號保留；系統稍後會自動再查，詳細紀錄已保存至上傳問題");
        }
    }

    // AMEGO has no such number. Post the SAME number again when AMEGO last said
    // "not created" (busy / configuration), or when the last POST is old enough
    // to have landed. A duplicate number is refused by AMEGO, never doubled.
    private async Task<LocalAllowanceSendResult> NotFoundAsync(string sellerInvoice, string environment,
        LocalAllowanceReservation saved, bool allowRepost, CancellationToken cancellationToken)
    {
        var state = ledger.GetPostState(sellerInvoice, environment, saved);
        var notCreated = state.LastResponseCode is int last && last != 0 &&
            AmegoAllowanceCodes.G0401(last) is AmegoG0401Disposition.Retry or AmegoG0401Disposition.Configuration;
        var quiet = state.LastPostUtc is null || clock() - state.LastPostUtc.Value >= RepostAfter;
        if (!allowRepost || !(notCreated || quiet))
            return Pending(saved, "光貿尚未查到此折讓單，系統稍後會繼續查證");
        if (await CheckBusinessFactsAsync(sellerInvoice, environment, saved, cancellationToken)
            .ConfigureAwait(false) is { } stop) return stop;
        var frozen = ReadFrozen(saved);
        ledger.BeginRepost(sellerInvoice, environment, saved, clock());
        diagnostic?.Invoke("resend_started", null, null);
        return await PostAndSettleAsync(sellerInvoice, environment, saved, frozen, cancellationToken)
            .ConfigureAwait(false);
    }

    private async Task<LocalAllowanceSendResult> ConfirmExactAsync(string sellerInvoice, string environment,
        LocalAllowanceReservation saved, CancellationToken cancellationToken)
    {
        var official = await amego.QueryAllowanceAsync(saved.AllowanceNumber, cancellationToken)
            .ConfigureAwait(false);
        diagnostic?.Invoke("readback_received", official.Code, null);
        if (official.Code == 0 && official.Data is { } waiting &&
            waiting.AllowanceNumber == saved.AllowanceNumber &&
            InvoiceWorkQueue.IsPendingUpload(waiting.InvoiceStatus))
            return Pending(saved, "光貿正在處理原折讓，系統會自動追蹤");
        var mismatch = official.Code == 0 ? FrozenMismatch(ReadFrozen(saved), official.Data) : "provider_rejected";
        if (mismatch is not null)
        {
            diagnostic?.Invoke("readback_" + mismatch, official.Code, null);
            // Never advance the number here: that could create a duplicate allowance.
            return new(LocalAllowanceSendOutcome.Problem, saved.AllowanceNumber,
                "折讓單號內容與核准內容不符；原號保留，系統不會重送或換號，請管理員至光貿確認");
        }
        // Hash exact official evidence but retain no raw buyer or item PII.
        // The readback and matching number are never origin evidence.
        var digest = Convert.ToHexString(SHA256.HashData(
            Encoding.UTF8.GetBytes(JsonSerializer.Serialize(official.Data))))
            .ToLowerInvariant();
        ledger.RecordUnattributedFullMatch(sellerInvoice, environment, saved, digest);
        ledger.MarkOfficiallyConfirmed(sellerInvoice, environment, saved);
        return new(LocalAllowanceSendOutcome.OfficiallyConfirmed, saved.AllowanceNumber,
            "原號、原發票與全部折讓明細已由官方確認完成");
    }

    private LocalAllowanceReservation RequireCurrent(string seller, string environment,
        LocalAllowanceReservation reservation)
    {
        ArgumentNullException.ThrowIfNull(reservation);
        var current = ledger.FindLatest(seller, environment, reservation.WorkItemId)
            ?? throw new InvalidOperationException("找不到本機原折讓核准與配號紀錄");
        if (current.AllowanceNumber != reservation.AllowanceNumber ||
            current.PayloadJson != reservation.PayloadJson ||
            current.ApprovedAtUtc != reservation.ApprovedAtUtc ||
            current.ApproverEmployeeNo != reservation.ApproverEmployeeNo)
            throw new InvalidDataException("折讓執行資料與已鎖定的配號紀錄不符");
        return current;
    }

    private static AllowanceIssueRequest ReadFrozen(LocalAllowanceReservation saved)
    {
        var frozen = JsonSerializer.Deserialize<AllowanceIssueRequest>(saved.PayloadJson)
            ?? throw new InvalidDataException("凍結的折讓 API 內容無法讀取");
        if (frozen.AllowanceNumber != saved.AllowanceNumber ||
            frozen.AllowanceType != 2 || frozen.ProductItem is not { Count: > 0 } ||
            JsonSerializer.Serialize(frozen) != saved.PayloadJson)
            throw new InvalidDataException("折讓送出內容與已持久化的原始版本不符");
        return frozen;
    }

    private static string? FrozenMismatch(AllowanceIssueRequest frozen, AllowanceQueryItem official)
    {
        if (official.AllowanceNumber != frozen.AllowanceNumber) return "number_mismatch";
        if (official.InvoiceType is not ("D0401" or "B0401") ||
            official.InvoiceStatus != UploadStatuses.Complete ||
            official.AllowanceType != 2 || official.CancelDate != 0) return "state_mismatch";
        if (official.AllowanceDate != frozen.AllowanceDate) return "date_mismatch";
        if (!string.Equals(official.BuyerIdentifier, frozen.BuyerIdentifier, StringComparison.Ordinal) ||
            !string.Equals(official.BuyerName, frozen.BuyerName, StringComparison.Ordinal)) return "buyer_mismatch";
        if (!MatchDecimal(official.TotalAmount, frozen.TotalAmount) ||
            !MatchDecimal(official.TaxAmount, frozen.TaxAmount)) return "amount_mismatch";
        if (official.ProductItems.ValueKind != JsonValueKind.Array ||
            official.ProductItems.GetArrayLength() != frozen.ProductItem.Count) return "items_mismatch";
        for (var i = 0; i < frozen.ProductItem.Count; i++)
        {
            var source = frozen.ProductItem[i];
            var candidate = official.ProductItems[i];
            if (candidate.ValueKind != JsonValueKind.Object ||
                !MatchText(candidate, "original_invoice_number", source.OriginalInvoiceNumber) ||
                !MatchText(candidate, "original_invoice_date", source.OriginalInvoiceDate.ToString(CultureInfo.InvariantCulture)) ||
                !MatchText(candidate, candidate.TryGetProperty("description", out _) ? "description" : "original_description", source.OriginalDescription) ||
                !MatchDecimal(candidate, "quantity", source.Quantity) ||
                !MatchDecimal(candidate, "unit_price", source.UnitPrice) ||
                !MatchDecimal(candidate, "amount", source.Amount) ||
                !MatchDecimal(candidate, "tax", source.Tax) ||
                !MatchDecimal(candidate, "tax_type", source.TaxType))
                return "items_mismatch";
        }
        return null;
    }

    private static bool MatchText(JsonElement source, string property, string expected) =>
        source.TryGetProperty(property, out var value) &&
        value.ValueKind is JsonValueKind.String or JsonValueKind.Number &&
        string.Equals(value.ToString().Trim(), expected, StringComparison.Ordinal);
    private static bool MatchDecimal(JsonElement source, string property, decimal expected) =>
        source.TryGetProperty(property, out var value) && MatchDecimal(value.ToString(), expected);
    private static bool MatchDecimal(string text, decimal expected) =>
        decimal.TryParse(text, NumberStyles.Number, CultureInfo.InvariantCulture, out var parsed) &&
        parsed == expected;
    private static LocalAllowanceSendResult Pending(LocalAllowanceReservation reservation, string text) =>
        new(LocalAllowanceSendOutcome.PendingOfficialReadback, reservation.AllowanceNumber, text);
}
