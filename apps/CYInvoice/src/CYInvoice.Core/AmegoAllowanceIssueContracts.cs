using System.Globalization;
using System.Text.Json;

namespace CYInvoice.Core.Amego;

// A + yyyyMMdd + XXX. 001..999 are decimal; 1000..34695 map to A00..ZZZ.
// Number assignment is NOT performed here: the approving manager's operation
// must allocate and durably persist exactly one number via the authoritative
// company/environment store before invoking /json/g0401.
// Allocated numbers are never recycled, even after rejection or cancellation.
public static class AllowanceNumberGenerator
{
    public const char DefaultPrefix = 'A';
    public const int DailyMaximum = 999 + 26 * 36 * 36;
    private const string Digits = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ";

    public static string Format(DateOnly allowanceDate, int sequence, char prefix = DefaultPrefix)
    {
        if (prefix is < 'A' or > 'Z')
            throw new ArgumentOutOfRangeException(nameof(prefix), "prefix must be one uppercase ASCII letter");
        if (sequence is < 1 or > DailyMaximum)
            throw new ArgumentOutOfRangeException(nameof(sequence), "daily allowance sequence out of range");
        string suffix;
        if (sequence <= 999)
        {
            suffix = sequence.ToString("D3", CultureInfo.InvariantCulture);
        }
        else
        {
            var index = sequence - 1000;
            suffix = string.Concat(
                (char)('A' + index / (36 * 36)),
                Digits[(index / 36) % 36],
                Digits[index % 36]);
        }
        return string.Concat(prefix, allowanceDate.ToString("yyyyMMdd", CultureInfo.InvariantCulture), suffix);
    }

    public static bool TryReadSequence(string? number, DateOnly allowanceDate, out int sequence, char prefix = DefaultPrefix)
    {
        sequence = 0;
        if (prefix is < 'A' or > 'Z' || number is not { Length: 12 } || number[0] != prefix ||
            !string.Equals(number.Substring(1, 8), allowanceDate.ToString("yyyyMMdd", CultureInfo.InvariantCulture), StringComparison.Ordinal))
            return false;

        var suffix = number.AsSpan(9, 3);
        if (int.TryParse(suffix, NumberStyles.None, CultureInfo.InvariantCulture, out var decimalSequence))
        {
            if (decimalSequence is < 1 or > 999) return false;
            sequence = decimalSequence;
            return true;
        }

        if (suffix[0] is < 'A' or > 'Z') return false;
        var second = Digits.IndexOf(suffix[1]);
        var third = Digits.IndexOf(suffix[2]);
        if (second < 0 || third < 0) return false;
        sequence = 1000 + (suffix[0] - 'A') * (36 * 36) + second * 36 + third;
        return true;
    }
}

// Official AMEGO g0401 errors: https://invoice.amego.tw/info_detail?mid=71
// The code identifies an existing allowance number, but retrying with a new
// number is safe ONLY when the operation had no earlier ambiguous submission.
// The workflow (not this classifier) must enforce that precondition.
public static class AmegoAllowanceErrorCodes
{
    public const int ExistingIssuedAllowanceNumber = 4040161;
    public const int ExistingVoidedAllowanceNumber = 4040162;
    public const int IncorrectAllowanceType = 4040163;

    // Both an issued and a subsequently voided allowance permanently occupy
    // the same number. This only classifies a confirmed API rejection;
    // it does NOT authorize a new submission after an ambiguous prior attempt.
    public static bool IsAllowanceNumberOccupied(int code) =>
        code is ExistingIssuedAllowanceNumber or ExistingVoidedAllowanceNumber;
}

public enum AmegoG0401Disposition { Accepted, Collision, Retry, Configuration, Returned }
public enum AmegoG0501Disposition { Accepted, AlreadyVoided, Wait, Retry, Configuration, Returned }
public enum AmegoF0501Disposition { Accepted, AlreadyVoided, Wait, Retry, Configuration, Returned }

// AMEGO API error codes (光貿 API 文件「API 錯誤代碼」, invoice.amego.tw/info_detail?mid=71).
// Mirrors cloud/src/amego-allowance-codes.ts. Code 0 is success; every other
// code is a DEFINITE answer that the request was NOT accepted. Only a missing
// or unreadable response is an unknown result.
public static class AmegoAllowanceCodes
{
    // AMEGO is busy/maintaining: nothing was created; the same number may be sent again.
    private static readonly HashSet<int> Temporary = [10, 18, 21];
    // Account/credential configuration: nothing was created; the company settings
    // must be corrected, then the same request is sent again.
    private static readonly HashSet<int> Configuration = [11, 12, 13, 14, 15, 16, 19, 22];

    public static AmegoG0401Disposition G0401(int code)
    {
        if (code == 0) return AmegoG0401Disposition.Accepted;
        if (AmegoAllowanceErrorCodes.IsAllowanceNumberOccupied(code)) return AmegoG0401Disposition.Collision;
        // 4040152 原發票開立中, 4040158 原發票有未處理的排程: AMEGO is still processing.
        if (Temporary.Contains(code) || code is 4040152 or 4040158) return AmegoG0401Disposition.Retry;
        if (Configuration.Contains(code)) return AmegoG0401Disposition.Configuration;
        return AmegoG0401Disposition.Returned;
    }

    public static AmegoG0501Disposition G0501(int code)
    {
        if (code == 0) return AmegoG0501Disposition.Accepted;
        if (code == 4050132) return AmegoG0501Disposition.AlreadyVoided;
        // 4050131 折讓開立中, 4050141 等待折讓開立／作廢折讓.
        if (code is 4050131 or 4050141) return AmegoG0501Disposition.Wait;
        if (Temporary.Contains(code)) return AmegoG0501Disposition.Retry;
        if (Configuration.Contains(code)) return AmegoG0501Disposition.Configuration;
        return AmegoG0501Disposition.Returned;
    }

    // f0501 (發票作廢). 3050122 = AMEGO already holds the void (the desired end state).
    // 3050121/3050131 = AMEGO is still opening/processing the invoice. Every other
    // non-zero code is a DEFINITE refusal (mirrors cloud f0501Disposition).
    public static AmegoF0501Disposition F0501(int code)
    {
        if (code == 0) return AmegoF0501Disposition.Accepted;
        if (code == 3050122) return AmegoF0501Disposition.AlreadyVoided;
        if (code is 3050121 or 3050131) return AmegoF0501Disposition.Wait;
        if (Temporary.Contains(code)) return AmegoF0501Disposition.Retry;
        if (Configuration.Contains(code)) return AmegoF0501Disposition.Configuration;
        return AmegoF0501Disposition.Returned;
    }

    // Reason text of an invoice void AMEGO definitively refused.
    public static string InvoiceVoidReturnText(int code) =>
        code == 3050141 ? "此發票已有折讓，須先作廢折讓" : CodeText(code);

    private static readonly Dictionary<int, string> Text = new()
    {
        [3050111] = "作廢發票號碼錯誤", [3050112] = "送出資料應為陣列", [3050113] = "作廢原因超過 20 字",
        [3050121] = "發票開立中", [3050122] = "發票已作廢", [3050123] = "發票已註銷", [3050124] = "發票類型錯誤",
        [3050125] = "發票不存在", [3050126] = "已超過修改期限", [3050131] = "發票等待開立／作廢／註銷", [3050141] = "發票已存在折讓單",
        [10] = "光貿系統停機維護中", [11] = "光貿統編不可為空值", [12] = "光貿統編錯誤", [13] = "光貿 API 未啟用",
        [14] = "光貿 IP 錯誤", [15] = "光貿時間錯誤", [16] = "光貿簽名驗證錯誤", [18] = "光貿無法建立資料庫連線",
        [19] = "公司停權，無法使用光貿 API", [20] = "送出資料不是 JSON 格式", [21] = "光貿人數過多，請稍後",
        [22] = "尚未申請光貿 API 串接", [23] = "送出資料應為陣列",
        [4040112] = "送出資料應為陣列", [4040113] = "商品明細應為陣列", [4040121] = "折讓單號空白或超過16字",
        [4040122] = "折讓日期錯誤", [4040123] = "折讓種類錯誤", [4040124] = "原發票號碼錯誤", [4040125] = "原發票日期錯誤",
        [4040126] = "買方統編錯誤", [4040127] = "買方名稱錯誤", [4040128] = "買方地址錯誤", [4040129] = "買方電話錯誤",
        [4040130] = "買方信箱錯誤", [4040131] = "商品明細錯誤", [4040132] = "一張折讓單只能折讓同一張發票",
        [4040133] = "一張折讓單只能折讓同一張發票", [4040134] = "原品名錯誤", [4040135] = "數量錯誤", [4040136] = "單價錯誤",
        [4040137] = "小計錯誤", [4040138] = "稅金錯誤", [4040139] = "稅金必須為整數", [4040140] = "課稅別錯誤",
        [4040141] = "營業稅額錯誤", [4040142] = "金額合計錯誤", [4040145] = "折讓種類不可為買方開立",
        [4040151] = "原發票日期錯誤", [4040152] = "原發票開立中", [4040153] = "原發票已作廢", [4040154] = "原發票已註銷",
        [4040155] = "原發票類型錯誤", [4040156] = "原發票不存在", [4040157] = "與原發票買方統編不一致",
        [4040158] = "原發票有未處理的排程", [4040159] = "原發票無權限折讓", [4040161] = "折讓單號已存在",
        [4040162] = "折讓單號已存在作廢折讓", [4040163] = "折讓類型錯誤",
        [4040171] = "折讓金額已大於原發票開立金額", [4040173] = "加上其他折讓後已大於原發票開立金額",
        [4050112] = "送出資料應為陣列", [4050121] = "折讓單號錯誤", [4050131] = "折讓開立中", [4050132] = "折讓已作廢",
        [4050133] = "折讓類型錯誤", [4050134] = "折讓單不存在", [4050135] = "已超過修改期限", [4050141] = "等待折讓開立／作廢",
    };

    // 「光貿回覆 {code}：{說明}」; an undocumented code still names its number.
    public static string CodeText(int code) =>
        Text.TryGetValue(code, out var text) ? $"光貿回覆 {code}：{text}" : $"光貿回覆代碼 {code}";
}

public sealed class AllowanceIssueRequest
{
    public string AllowanceNumber { get; init; } = string.Empty;
    public string AllowanceDate { get; init; } = string.Empty;
    public int AllowanceType { get; init; } = 2;
    public string BuyerIdentifier { get; init; } = string.Empty;
    public string BuyerName { get; init; } = string.Empty;
    public string BuyerAddress { get; init; } = string.Empty;
    public string BuyerTelephoneNumber { get; init; } = string.Empty;
    public string BuyerEmailAddress { get; init; } = string.Empty;
    public IReadOnlyList<AllowanceProductItem> ProductItem { get; init; } = [];
    public decimal TaxAmount { get; init; }
    public decimal TotalAmount { get; init; }
}


// g0401 is a one-shot write; /allowance_query is read-only.
// The caller must durably mark 'sending' before IssueAllowanceOnceAsync.
public interface IAmegoAllowanceGateway
{
    Task<AllowanceIssueResponse> IssueAllowanceOnceAsync(
        AllowanceIssueRequest request, CancellationToken cancellationToken = default);
    Task<AllowanceQueryResponse> QueryAllowanceAsync(
        string allowanceNumber, CancellationToken cancellationToken = default);
    // allowance_status: D0401/D0501 plus upload status, or type NOT_FOUND (status -1).
    Task<AllowanceVoidStatus> ReadAllowanceVoidStatusAsync(
        string allowanceNumber, CancellationToken cancellationToken = default);
}

public sealed record AllowanceIssueResponse(int Code, string Message);

public sealed record AllowanceQueryItem(
    string AllowanceNumber,
    string InvoiceType,
    int InvoiceStatus,
    string AllowanceDate,
    int AllowanceType,
    string BuyerIdentifier,
    string BuyerName,
    string TaxAmount,
    string TotalAmount,
    long CancelDate,
    JsonElement ProductItems);
public sealed record AllowanceQueryResponse(int Code, string Message, AllowanceQueryItem Data);
