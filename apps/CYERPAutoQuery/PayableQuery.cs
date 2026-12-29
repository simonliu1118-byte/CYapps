using System.Globalization;

namespace CYERPAutoQuery;

/// <summary>
/// 應付帳款 (CY Web, user 2026-12-30): SMART ERP 未結案應付明細表 (ACPR12), driven like ACRR18.
/// Always every supplier: the user presses 即時報表 without filling any condition. Pure rules.
/// </summary>
internal static class PayableLayout
{
    public const string SupplierGroup = "選擇廠商代號";

    // Same three tabs as ACRR18 (user's screenshot, 2026-12-30); 基本選項 is the one shown when the window opens.
    public static readonly ErpReport Report = new("ACPR12", "未結案應付明細表",
        [ReceivableLayout.BasicTab, "進階選項", "系統選項"], ReceivableLayout.Report.Strip);
}

/// <summary>One 應付憑單 with its 未付帳款 (tax included) and the 進貨單／退貨單 it pays, in ERP's order.</summary>
internal sealed record PayableBill(
    string SupplierCode, string SupplierName, DateOnly Date, string PayableNo, string InvoiceNo,
    decimal Tax, decimal Unpaid, IReadOnlyList<ReceivableVoucher> Vouchers);

internal sealed record PayableResult(IReadOnlyList<PayableBill> Bills, TimeSpan Elapsed)
{
    public bool Found => Bills.Count > 0;
    public decimal TotalUnpaid => Bills.Sum(b => b.Unpaid);
}

/// <summary>
/// Reads ACPR12's export (user's sample 2026-12-30): one sheet, row 1 the titles, then one row per 憑證
/// repeating its 應付憑單. After each supplier and at the very end comes a row without 廠商代號 that holds
/// the 未付 sum and, under 憑證號碼, the number of 應付憑單 (「64筆」). The last one is the whole report's and must match.
/// </summary>
internal static class PayableExport
{
    private const string What = "未結案應付明細表";

    private static readonly string[] Required =
    [
        "廠商代號", "廠商名稱", "日期", "應付憑單", "發票號碼", "幣別", "原幣應付稅額", "原幣未付帳款",
        "憑證號碼", "憑證日期", "原幣未稅金額", "原幣稅額",
    ];

    public static IReadOnlyList<PayableBill> Parse(IReadOnlyList<(string Name, List<string[]> Rows)> sheets)
    {
        if (sheets.Count == 0) throw new InvalidDataException($"ERP 匯出的{What}沒有工作表。");
        var rows = sheets[0].Rows;
        var titleIndex = rows.FindIndex(r => r.Select(ReceivableExport.Normalize).Contains("應付憑單"));
        if (titleIndex < 0) throw new InvalidDataException($"ERP 匯出的{What}找不到「應付憑單」欄位標題。");
        var titles = rows[titleIndex].Select(ReceivableExport.Normalize).ToArray();
        var missing = Required.Where(t => !titles.Contains(t)).ToList();
        if (missing.Count > 0) throw new InvalidDataException($"ERP 匯出的{What}缺少欄位：{string.Join("、", missing)}。");

        var order = new List<string>();
        var groups = new Dictionary<string, List<ExportRow>>(StringComparer.Ordinal);
        ExportRow? total = null;
        foreach (var values in rows.Skip(titleIndex + 1))
        {
            if (values.All(string.IsNullOrWhiteSpace)) continue;
            var r = new ExportRow(titles, values);
            if (r["廠商代號"].Trim().Length == 0) { total = r; continue; }
            var no = r["應付憑單"].Trim();
            if (no.Length == 0) throw new InvalidDataException($"ERP 匯出的{What}有一列沒有應付憑單。");
            if (!groups.TryGetValue(no, out var group)) { groups.Add(no, group = []); order.Add(no); }
            group.Add(r);
        }
        if (order.Count == 0) return [];

        var bills = order.Select(no => ToBill(no, groups[no])).ToList();
        if (total is null) throw new InvalidDataException($"ERP 匯出的{What}沒有合計列，可能沒有匯出完整，結果不採用。");
        var count = new string(total["憑證號碼"].Where(char.IsDigit).ToArray());
        if (count != bills.Count.ToString(CultureInfo.InvariantCulture))
            throw new InvalidDataException($"ERP 匯出的{What}有 {bills.Count} 張應付憑單，與報表合計的「{total["憑證號碼"].Trim()}」不符，結果不採用。");
        // ERP adds the amounts up in floating point, so its total may be off by a few cents.
        if (Math.Abs(bills.Sum(b => b.Unpaid) - Money(total["原幣未付帳款"])) > 1m)
            throw new InvalidDataException($"ERP 匯出的{What}各張未付合計 {bills.Sum(b => b.Unpaid):0.##} 與報表合計 {Money(total["原幣未付帳款"]):0.##} 不符，結果不採用。");
        return bills;
    }

    private static PayableBill ToBill(string no, List<ExportRow> rows)
    {
        var h = rows[0];
        var unpaid = Money(h["原幣未付帳款"]);
        if (rows.Any(r => Money(r["原幣未付帳款"]) != unpaid || r["廠商代號"].Trim() != h["廠商代號"].Trim()))
            throw new InvalidDataException($"ERP 匯出的應付憑單「{no}」各列的廠商或未付帳款不一致，結果不採用。");
        // CY Web shows one amount without a currency (user 2026-12-29: 應付目前只有本幣).
        if (h["幣別"].Trim() != "NTD") throw new InvalidDataException($"ERP 匯出的應付憑單「{no}」幣別是「{h["幣別"].Trim()}」，目前只支援 NTD。");
        return new PayableBill(
            h["廠商代號"].Trim(), h["廠商名稱"].Trim(),
            ReceivableExport.TryDate(h["日期"]) ?? throw new InvalidDataException($"ERP 匯出的應付憑單「{no}」日期「{h["日期"].Trim()}」無法辨識。"),
            no, h["發票號碼"].Trim(), Money(h["原幣應付稅額"]), unpaid,
            rows.Where(r => r["憑證號碼"].Trim().Length > 0).Select(r => new ReceivableVoucher(r["憑證號碼"].Trim(),
                ReceivableExport.TryDate(r["憑證日期"]), Money(r["原幣未稅金額"]), Money(r["原幣稅額"]))).ToList());
    }

    /// <summary>An amount to the cent: ERP writes floating point noise such as 1234.480469.</summary>
    private static decimal Money(string text)
    {
        text = text.Trim();
        if (text.Length == 0) return 0m;
        if (!decimal.TryParse(text, NumberStyles.Number | NumberStyles.AllowExponent, CultureInfo.InvariantCulture, out var value))
            throw new InvalidDataException($"ERP 匯出的{What}金額「{text}」無法辨識。");
        return Math.Round(value, 2, MidpointRounding.AwayFromZero);
    }
}
