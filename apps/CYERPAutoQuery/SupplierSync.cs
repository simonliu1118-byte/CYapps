using System.Text.RegularExpressions;

namespace CYERPAutoQuery;

/// <summary>
/// 供應廠商主檔同步 (SUPPLIER_SYNC, user 2026-12-27): every supplier from PURI01 資料瀏覽 轉出全部, a page at a
/// time, with every export column. The same flow as <see cref="CustomerSync"/> on 廠商代號 PURMA.MA001.
/// Pure rules, unit tested on any OS.
/// </summary>
internal static class SupplierSync
{
    /// <summary>The ERP column of 廠商代號 (MA001 of table PURMA, as ERP writes it in 進階設定). Fixed in code.</summary>
    public const string CodeColumn = "PURMA.MA001";

    /// <summary>Codes per SUPPLIER_SYNC codes job at most (CY Web SUPPLIER_SYNC_COMPARE_LIMIT).</summary>
    public const int MaxBatch = ItemCodeConditions.MaxBatch;

    /// <summary>Rows per page (CY Web SUPPLIER_SYNC_PAGE_LIMIT, ERP's 總資料筆數限制).</summary>
    public const int SyncPage = ItemCodeConditions.SyncPage;

    /// <summary>The same code rule as ITEM_SYNC: 1..40 printable ASCII characters, no space or quote.</summary>
    public static bool IsUsable(string code) => ItemCodeConditions.IsUsable(code);

    /// <summary>Every 廠商代號 up to <paramref name="to"/> (a full sync's first page).</summary>
    public static string UpTo(string to) =>
        IsUsable(to) ? $"({CodeColumn} <= N'{to}')" : throw new ArgumentException("廠商代號範圍不能放進查詢條件。");

    /// <summary>A 廠商代號 range in ERP's own form.</summary>
    public static string Range(string from, string to) =>
        IsUsable(from) && IsUsable(to) ? $"({CodeColumn} >= N'{from}' AND {CodeColumn} <= N'{to}')"
            : throw new ArgumentException("廠商代號範圍不能放進查詢條件。");

    /// <summary>The listed 廠商代號 OR-ed, one per line, the way ERP writes it (as ITEM_SYNC's codes).</summary>
    public static string Condition(IEnumerable<string> codes) =>
        string.Join("\r\n  OR ", codes.Select(c => IsUsable(c) ? $"({CodeColumn} = N'{c}')" : throw new ArgumentException($"廠商代號「{c}」不能放進查詢條件。")));

    /// <summary>One page of a range in CY Web's order: the rows from <paramref name="from"/> to <paramref name="to"/>, at most <see cref="SyncPage"/>.</summary>
    public static IReadOnlyList<IReadOnlyList<ErpField>> Page(IReadOnlyList<IReadOnlyList<ErpField>> rows, string from, string to)
    {
        CheckUnique(rows);
        return rows
            .Select(r => (Code: ItemSearchResult.Value(r, SupplierSyncFieldCatalog.CodeField), Row: r))
            .Where(r => r.Code.Length > 0 && ItemCodeConditions.Compare(r.Code, from) >= 0 && ItemCodeConditions.Compare(r.Code, to) <= 0)
            .OrderBy(r => r.Code.ToUpperInvariant(), StringComparer.Ordinal)
            .Take(SyncPage)
            .Select(r => r.Row)
            .ToList();
    }

    /// <summary>A codes job: every row must be one of the codes asked for (else the condition was not applied), in CY Web's order.</summary>
    public static IReadOnlyList<IReadOnlyList<ErpField>> ForCodes(IReadOnlyList<IReadOnlyList<ErpField>> rows, IReadOnlyCollection<string> codes)
    {
        CheckUnique(rows);
        foreach (var row in rows)
        {
            var code = ItemSearchResult.Value(row, SupplierSyncFieldCatalog.CodeField);
            if (!codes.Any(c => ItemCodeRules.SameCode(code, c)))
                throw new InvalidDataException($"ERP 列出的廠商代號「{code}」不在這次查詢的廠商代號裡，查詢條件可能沒有套用，結果不採用。");
        }
        return rows.OrderBy(r => ItemSearchResult.Value(r, SupplierSyncFieldCatalog.CodeField).ToUpperInvariant(), StringComparer.Ordinal).ToList();
    }

    private static void CheckUnique(IReadOnlyList<IReadOnlyList<ErpField>> rows)
    {
        var twice = rows.Select(r => ItemSearchResult.Value(r, SupplierSyncFieldCatalog.CodeField))
            .GroupBy(c => c.ToUpperInvariant()).FirstOrDefault(g => g.Count() > 1);
        if (twice is not null)
            throw new InvalidDataException($"ERP 匯出的廠商代號「{twice.First()}」出現不只一次，結果不採用。");
    }
}

/// <summary>
/// The SUPPLIER_SYNC fields: PURI01's 資料瀏覽 export columns in export order, 版次 left out. Mirrors CY Web's
/// ERP_SUPPLIER_SYNC_FIELDS (shared/supplier-erp-sync.ts); both must change together. The export names
/// 「個月逢」 three times: by occurrence they are 結帳日期／付款日期／票期 個月逢. Titles are compared without any
/// whitespace and with 「：」 read as 「:」 (a title may break across lines in the workbook).
/// </summary>
internal static class SupplierSyncFieldCatalog
{
    public const string CodeField = "廠商代號";

    /// <summary>The export title repeated once per term, and the names its occurrences get, in order.</summary>
    public const string DayTitle = "個月逢";
    public static readonly IReadOnlyList<string> DayNames = ["結帳日期 個月逢", "付款日期 個月逢", "票期 個月逢"];

    public static readonly IReadOnlyList<string> Fields =
    [
        "廠商代號", "簡稱", "公司全名", "統一編號", "TEL", "FAXNO", "E_MAIL", "總公司收款", "總公司", "廠商簡稱",
        "負責人", "聯絡人", "行動電話", "採購人員", "人員名稱", "備註", "廠商分類", "廠商分類名稱", "交易幣別", "幣別名稱",
        "付款方式", "原付款條件", "付款條件", "付款條件名稱", "價格條件", "匯款銀行", "銀行名稱", "匯款帳號", "發票聯數", "課稅別",
        "應付帳款科目", "帳款科目名稱", "加工費用科目", "費用科目名稱", "應付票據科目", "票據科目名稱", "交貨評等",
        "郵遞區號(一)", "聯絡地址(一)", "聯絡地址(二)", "郵遞區號(二)", "帳單地址(一)", "帳單地址(二)",
        "結帳日期:驗收後", "結帳日期 個月逢", "付款日期:結帳後", "付款日期 個月逢", "票期:付款日起", "票期 個月逢",
        "廠商描述", "使用加值中心寄送發票功能", "發票寄送E-MAIL", "啟動電子發票自動對帳", "買方開立折讓單", "上傳類型",
        "進項發票處理人員", "進項發票處理人員E-MAIL",
    ];

    /// <summary>An export title as compared: no whitespace at all, full-width colon as 「:」.</summary>
    public static string NormalizeTitle(string? title) => Regex.Replace(title ?? string.Empty, @"\s+", string.Empty).Replace('：', ':');

    /// <summary>The field name of each export column (null for 版次 and unknown columns), 個月逢 named by occurrence.</summary>
    public static string?[] Names(IReadOnlyList<string> titles)
    {
        var known = Fields.Where(f => !DayNames.Contains(f)).ToDictionary(NormalizeTitle, f => f, StringComparer.Ordinal);
        var days = 0;
        var names = new string?[titles.Count];
        for (var i = 0; i < titles.Count; i++)
        {
            var title = NormalizeTitle(titles[i]);
            if (title == DayTitle)
                names[i] = days < DayNames.Count ? DayNames[days++] : throw new InvalidDataException($"ERP 匯出的廠商資料「{DayTitle}」超過 {DayNames.Count} 欄。");
            else names[i] = known.TryGetValue(title, out var name) ? name : null;
        }
        var missing = Fields.Where(f => !names.Contains(f)).ToList();
        if (missing.Count > 0)
            throw new InvalidDataException($"ERP 匯出的廠商資料缺少欄位：{string.Join("、", missing)}。");
        var twice = names.Where(n => n is not null).GroupBy(n => n).FirstOrDefault(g => g.Count() > 1);
        if (twice is not null)
            throw new InvalidDataException($"ERP 匯出的廠商資料欄位「{twice.Key}」重複。");
        return names;
    }
}

/// <summary>
/// Reads PURI01's 資料瀏覽 「轉出全部」 workbook for SUPPLIER_SYNC: sheet 單頭資料, the title row starting with
/// 廠商代號, one row per supplier. Values are sent as exported (ends trimmed, line breaks as \n).
/// </summary>
internal static class SupplierSyncExport
{
    public static IReadOnlyList<IReadOnlyList<ErpField>> Parse(IReadOnlyList<(string Name, List<string[]> Rows)> sheets)
    {
        if (sheets.Count == 0) throw new InvalidDataException("ERP 匯出的 Excel 沒有工作表。");
        var sheet = sheets.FirstOrDefault(s => s.Name == Invi02Export.HeaderSheet);
        if (sheet.Rows is null) sheet = sheets[0];
        var titleIndex = sheet.Rows.FindIndex(r => r.Length > 0 && SupplierSyncFieldCatalog.NormalizeTitle(r[0]) == SupplierSyncFieldCatalog.CodeField);
        if (titleIndex < 0) throw new InvalidDataException($"ERP 匯出的廠商資料找不到「{SupplierSyncFieldCatalog.CodeField}」欄位標題。");
        var names = SupplierSyncFieldCatalog.Names(sheet.Rows[titleIndex]);
        var items = new List<IReadOnlyList<ErpField>>();
        foreach (var row in sheet.Rows.Skip(titleIndex + 1).Where(r => !r.All(string.IsNullOrWhiteSpace)))
        {
            var values = new Dictionary<string, string>(StringComparer.Ordinal);
            for (var i = 0; i < names.Length; i++)
                if (names[i] is { } name) values[name] = i < row.Length ? Clean(row[i]) : string.Empty;
            if (values[SupplierSyncFieldCatalog.CodeField].Length == 0)
                throw new InvalidDataException("ERP 匯出的廠商資料有一列沒有廠商代號，結果不採用。");
            items.Add(SupplierSyncFieldCatalog.Fields.Select(f => new ErpField(f, values[f])).ToList());
        }
        return items;
    }

    private static string Clean(string? value) => (value ?? string.Empty).Replace("\r\n", "\n").Replace('\r', '\n').Trim();
}
