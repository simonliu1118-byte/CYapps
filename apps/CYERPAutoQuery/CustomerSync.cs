using System.Text.RegularExpressions;

namespace CYERPAutoQuery;

/// <summary>
/// 客戶主檔同步 (CUSTOMER_SYNC, user 2026-12-27): every customer from COPI01 資料瀏覽 轉出全部, a page at a time,
/// with every export column. Works like ITEM_SYNC (<see cref="ItemCodeConditions"/>) on 客戶代號 COPMA.MA001.
/// Pure rules, unit tested on any OS.
/// </summary>
internal static class CustomerSync
{
    /// <summary>The ERP column of 客戶代號 (MA001 of table COPMA, as ERP writes it in 進階設定). Fixed in code.</summary>
    public const string CodeColumn = "COPMA.MA001";

    /// <summary>Codes per CUSTOMER_SYNC codes job at most (CY Web CUSTOMER_SYNC_COMPARE_LIMIT).</summary>
    public const int MaxBatch = ItemCodeConditions.MaxBatch;

    /// <summary>Rows per page (CY Web CUSTOMER_SYNC_PAGE_LIMIT, ERP's 總資料筆數限制).</summary>
    public const int SyncPage = ItemCodeConditions.SyncPage;

    /// <summary>The same code rule as ITEM_SYNC: 1..40 printable ASCII characters, no space or quote.</summary>
    public static bool IsUsable(string code) => ItemCodeConditions.IsUsable(code);

    /// <summary>Every 客戶代號 up to <paramref name="to"/> (a full sync's first page).</summary>
    public static string UpTo(string to) =>
        IsUsable(to) ? $"({CodeColumn} <= N'{to}')" : throw new ArgumentException("客戶代號範圍不能放進查詢條件。");

    /// <summary>A 客戶代號 range in ERP's own form.</summary>
    public static string Range(string from, string to) =>
        IsUsable(from) && IsUsable(to) ? $"({CodeColumn} >= N'{from}' AND {CodeColumn} <= N'{to}')"
            : throw new ArgumentException("客戶代號範圍不能放進查詢條件。");

    /// <summary>The listed 客戶代號 OR-ed, one per line, the way ERP writes it (as ITEM_SYNC's codes).</summary>
    public static string Condition(IEnumerable<string> codes) =>
        string.Join("\r\n  OR ", codes.Select(c => IsUsable(c) ? $"({CodeColumn} = N'{c}')" : throw new ArgumentException($"客戶代號「{c}」不能放進查詢條件。")));

    /// <summary>
    /// One page of a range in CY Web's order (as <see cref="ItemCodeConditions.Page"/>): the rows from
    /// <paramref name="from"/> to <paramref name="to"/>, at most <see cref="SyncPage"/>. A 客戶代號 listed twice
    /// is refused, not dropped.
    /// </summary>
    public static IReadOnlyList<IReadOnlyList<ErpField>> Page(IReadOnlyList<IReadOnlyList<ErpField>> rows, string from, string to)
    {
        CheckUnique(rows);
        return rows
            .Select(r => (Code: ItemSearchResult.Value(r, CustomerSyncFieldCatalog.CodeField), Row: r))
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
            var code = ItemSearchResult.Value(row, CustomerSyncFieldCatalog.CodeField);
            if (!codes.Any(c => ItemCodeRules.SameCode(code, c)))
                throw new InvalidDataException($"ERP 列出的客戶代號「{code}」不在這次查詢的客戶代號裡，查詢條件可能沒有套用，結果不採用。");
        }
        return rows.OrderBy(r => ItemSearchResult.Value(r, CustomerSyncFieldCatalog.CodeField).ToUpperInvariant(), StringComparer.Ordinal).ToList();
    }

    private static void CheckUnique(IReadOnlyList<IReadOnlyList<ErpField>> rows)
    {
        var twice = rows.Select(r => ItemSearchResult.Value(r, CustomerSyncFieldCatalog.CodeField))
            .GroupBy(c => c.ToUpperInvariant()).FirstOrDefault(g => g.Count() > 1);
        if (twice is not null)
            throw new InvalidDataException($"ERP 匯出的客戶代號「{twice.First()}」出現不只一次，結果不採用。");
    }
}

/// <summary>
/// The CUSTOMER_SYNC fields: COPI01's 資料瀏覽 export columns in export order, 版次 left out. Mirrors CY Web's
/// ERP_CUSTOMER_SYNC_FIELDS (shared/customer-erp-sync.ts); both must change together. The export names
/// 「郵遞區號」 four times: by occurrence they are 登記／發票／送貨／文件郵遞區號. Runs of whitespace in a title are
/// read as one space (「結帳日期 每月」).
/// </summary>
internal static class CustomerSyncFieldCatalog
{
    public const string CodeField = "客戶代號";

    /// <summary>The export title repeated once per address, and the names its occurrences get, in order.</summary>
    public const string ZipTitle = "郵遞區號";
    public static readonly IReadOnlyList<string> ZipNames = ["登記郵遞區號", "發票郵遞區號", "送貨郵遞區號", "文件郵遞區號"];

    public static readonly IReadOnlyList<string> Fields =
    [
        "客戶代號", "客戶簡稱", "客戶全名", "負責人", "連絡人", "TEL_NO", "總店號", "總公司請款", "發票號碼依總公司控管", "分店數",
        "FAX NO", "E-Mail", "統一編號", "客戶分類", "行動電話", "交易幣別", "部門別", "業務人員",
        "登記郵遞區號", "登記地址(一)", "登記地址(二)", "發票郵遞區號", "發票地址(一)", "發票地址(二)", "送貨郵遞區號",
        "未兌現應收票據比率", "應收帳款比率", "未結帳銷貨金額比率", "未出貨訂單金額比率", "未歸還暫出金額比率",
        "交易條件", "交易條件簡稱", "送貨地址(一)", "送貨地址(二)", "文件郵遞區號", "文件地址(一)", "文件地址(二)",
        "價格條件", "原付款條件", "付款條件", "付款條件名稱", "信用額度依總公司控管", "信用額度管制", "信用額度",
        "訂單信用查核方式", "銷貨信用查核方式", "暫出單信用查核方式", "通路別", "通路簡稱", "型態別", "型態簡稱",
        "取價順序", "折扣率", "發票聯數", "課稅別", "單據發送方式", "結帳日期 每月", "預計收款日 結帳後", "資金實現日 收款後",
        "收入遞延天數", "付款銀行", "銀行帳號", "帳款科目", "帳款科目名稱", "票據科目", "票據科目名稱", "備註", "客戶描述",
        "運輸方式", "品牌", "目的地", "海運港口", "空運機場", "海運公司", "海運公司簡稱", "空運公司", "空運公司簡稱",
        "代理商", "代理商簡稱", "報關行", "報關行簡稱", "驗貨公司", "驗貨公司簡稱", "佣金比率", "其它比率", "保險費率",
        "客戶核准日", "加值中心代號", "加值中心名稱", "發票寄送E-MAIL", "上傳類型", "使用加值中心寄送發票功能", "賣方開立折讓單",
        "B2B列印電子發票類別(開立)", "B2B電子發票憑證列印格式(銷貨單)", "B2B電子發票憑證列印格式(結帳單)",
        "B2B折讓證明單憑證列印格式(銷退單)", "B2B折讓證明單憑證列印格式(結帳單)", "發票單價上傳依據", "列印客戶品號",
        "B2B列印電子發票類別(銷退/折讓)", "機關團體", "買受人簽署適用零稅率註記",
    ];

    /// <summary>An export title as compared: trimmed, whitespace runs read as one space.</summary>
    public static string NormalizeTitle(string? title) => Regex.Replace((title ?? string.Empty).Trim(), @"\s+", " ");

    /// <summary>The field name of each export column (null for 版次 and unknown columns), 郵遞區號 named by occurrence.</summary>
    public static string?[] Names(IReadOnlyList<string> titles)
    {
        var known = new HashSet<string>(Fields, StringComparer.Ordinal);
        var zips = 0;
        var names = new string?[titles.Count];
        for (var i = 0; i < titles.Count; i++)
        {
            var title = NormalizeTitle(titles[i]);
            if (title == ZipTitle)
                names[i] = zips < ZipNames.Count ? ZipNames[zips++] : throw new InvalidDataException($"ERP 匯出的客戶資料「{ZipTitle}」超過 {ZipNames.Count} 欄。");
            else names[i] = known.Contains(title) && !ZipNames.Contains(title) ? title : null;
        }
        var missing = Fields.Where(f => !names.Contains(f)).ToList();
        if (missing.Count > 0)
            throw new InvalidDataException($"ERP 匯出的客戶資料缺少欄位：{string.Join("、", missing)}。");
        var twice = names.Where(n => n is not null).GroupBy(n => n).FirstOrDefault(g => g.Count() > 1);
        if (twice is not null)
            throw new InvalidDataException($"ERP 匯出的客戶資料欄位「{twice.Key}」重複。");
        return names;
    }
}

/// <summary>
/// Reads COPI01's 資料瀏覽 「轉出全部」 workbook for CUSTOMER_SYNC: sheet 單頭資料, the title row starting with
/// 客戶代號, one row per customer. Values are sent as exported (ends trimmed, line breaks as \n).
/// </summary>
internal static class CustomerSyncExport
{
    public static IReadOnlyList<IReadOnlyList<ErpField>> Parse(IReadOnlyList<(string Name, List<string[]> Rows)> sheets)
    {
        if (sheets.Count == 0) throw new InvalidDataException("ERP 匯出的 Excel 沒有工作表。");
        var sheet = sheets.FirstOrDefault(s => s.Name == Invi02Export.HeaderSheet);
        if (sheet.Rows is null) sheet = sheets[0];
        var titleIndex = sheet.Rows.FindIndex(r => r.Length > 0 && CustomerSyncFieldCatalog.NormalizeTitle(r[0]) == CustomerSyncFieldCatalog.CodeField);
        if (titleIndex < 0) throw new InvalidDataException($"ERP 匯出的客戶資料找不到「{CustomerSyncFieldCatalog.CodeField}」欄位標題。");
        var names = CustomerSyncFieldCatalog.Names(sheet.Rows[titleIndex]);
        var items = new List<IReadOnlyList<ErpField>>();
        foreach (var row in sheet.Rows.Skip(titleIndex + 1).Where(r => !r.All(string.IsNullOrWhiteSpace)))
        {
            var values = new Dictionary<string, string>(StringComparer.Ordinal);
            for (var i = 0; i < names.Length; i++)
                if (names[i] is { } name) values[name] = i < row.Length ? Clean(row[i]) : string.Empty;
            if (values[CustomerSyncFieldCatalog.CodeField].Length == 0)
                throw new InvalidDataException("ERP 匯出的客戶資料有一列沒有客戶代號，結果不採用。");
            items.Add(CustomerSyncFieldCatalog.Fields.Select(f => new ErpField(f, values[f])).ToList());
        }
        return items;
    }

    private static string Clean(string? value) => (value ?? string.Empty).Replace("\r\n", "\n").Replace('\r', '\n').Trim();
}
