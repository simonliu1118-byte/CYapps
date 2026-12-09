using System.Text;

namespace CYERPAutoQuery;

/// <summary>
/// 品名 search (user, 2026-10-16): INVI02 F6 → 進階設定 → the condition text, in ERP's own
/// form 「(INVMB.MB002 like N'%穴位貼%')」, pasted into the condition box → 確定 → ERP lists
/// the matches on 資料瀏覽, exported to Excel. The user then picks one and it is queried by
/// 品號. Pure rules, unit tested on any OS.
/// </summary>
internal static class ItemNameRules
{
    public const int MaxLength = 40;

    /// <summary>
    /// The ERP column of 品名 (MB002 of table INVMB, as ERP writes it in 進階設定). Fixed in
    /// code, not in a settings file: the condition is SQL text and must only ever hold this
    /// column and a checked keyword.
    /// </summary>
    public const string NameColumn = "INVMB.MB002";

    /// <summary>Characters that would end ERP's N'…' string (') or act as LIKE wildcards (% _ [ ]).</summary>
    private const string Forbidden = "'%_[]";

    /// <summary>One keyword: trimmed, 1..40 characters, no control characters and none of ' % _ [ ].</summary>
    public static bool TryNormalize(string? input, out string keyword, out string error)
    {
        keyword = (input ?? string.Empty).Trim();
        error = string.Empty;
        if (keyword.Length == 0)
        {
            error = "請輸入品名關鍵字。";
            return false;
        }
        if (keyword.Length > MaxLength)
        {
            error = $"品名關鍵字超過 {MaxLength} 字。";
            return false;
        }
        if (keyword.Any(char.IsControl))
        {
            error = "品名關鍵字不可包含控制字元。";
            return false;
        }
        if (keyword.Any(c => Forbidden.Contains(c)))
        {
            error = "品名關鍵字不可包含 ' % _ [ ] 這些符號。";
            return false;
        }
        return true;
    }

    /// <summary>The 進階設定 condition text for <paramref name="keyword"/> (already normalized).</summary>
    public static string Condition(string keyword) => $"({NameColumn} like N'%{keyword}%')";

    /// <summary>True when the condition box shows <paramref name="expected"/> (ERP may add spaces or line breaks).</summary>
    public static bool SameCondition(string? shown, string expected) =>
        Collapse(shown) == Collapse(expected);

    /// <summary>
    /// Whether ERP's 品名 contains the keyword the way SQL Server's case- and width-insensitive
    /// LIKE matches it (A = a = Ａ): every listed item must, or the condition was not applied.
    /// </summary>
    public static bool NameContains(string name, string keyword) =>
        Fold(name).Contains(Fold(keyword), StringComparison.Ordinal);

    private static string Fold(string value) => value.Normalize(NormalizationForm.FormKC).ToUpperInvariant();

    private static string Collapse(string? value) =>
        new((value ?? string.Empty).Where(c => !char.IsWhiteSpace(c)).ToArray());
}

/// <summary>The items whose 品名 contains a keyword, as ERP listed them on 資料瀏覽.</summary>
internal sealed record ItemSearchResult(
    string Keyword,
    IReadOnlyList<IReadOnlyList<ErpField>> Items,
    int? Limit,
    TimeSpan Elapsed)
{
    /// <summary>True when ERP's 總資料筆數限制 was reached, so more items may match.</summary>
    public bool Truncated => Limit is int limit && limit > 0 && Items.Count >= limit;

    public static string Value(IReadOnlyList<ErpField> row, string name) =>
        row.FirstOrDefault(f => f.Name == name)?.Value ?? string.Empty;
}

/// <summary>
/// Reads the INVI02 export taken from 資料瀏覽 after a 品名 search (user's sample
/// 2026-10-16): sheet 單頭資料, one row per listed item, the same columns as a 品號 export.
/// </summary>
internal static class ItemSearchExport
{
    public static IReadOnlyList<IReadOnlyList<ErpField>> Parse(
        IReadOnlyList<(string Name, List<string[]> Rows)> sheets, string keyword)
    {
        if (sheets.Count == 0) throw new InvalidDataException("ERP 匯出的 Excel 沒有工作表。");
        var header = sheets.FirstOrDefault(s => s.Name == Invi02Export.HeaderSheet);
        if (header.Rows is null) header = sheets[0];
        var items = Invi02Export.Table(header.Rows, "品號", "單頭")
            .Select(row => ItemFieldCatalog.Select(row, ItemFieldCatalog.SearchList, "單頭資料"))
            .ToList();
        foreach (var item in items)
        {
            var name = ItemSearchResult.Value(item, "品名");
            if (!ItemNameRules.NameContains(name, keyword))
                throw new InvalidDataException($"ERP 列出的品號「{ItemSearchResult.Value(item, "品號")}」品名不含「{keyword}」，查詢條件可能沒有套用，結果不採用。");
        }
        return items;
    }
}

/// <summary>
/// Many 品號 at once (進貨輔助, user 2026-10-20): INVI02 F6 → 進階設定 with every code OR-ed, in
/// ERP's own form 「(INVMB.MB001 = N'A00001')」 one per line → 確定 → 資料瀏覽 lists them all →
/// 轉出全部. How long the condition may be is not known, so the codes go in batches (see
/// <see cref="Batch"/>); a batch ERP does not take whole is split. Pure rules, unit tested.
/// </summary>
internal static class ItemCodeConditions
{
    public const string CodeColumn = "INVMB.MB001";

    /// <summary>Codes per batch at most; the dialog's 總資料筆數限制 (500 by default) must not cut a batch.</summary>
    public const int MaxBatch = 100;

    /// <summary>
    /// A code that can go into the condition: 1..40 printable ASCII characters without spaces or
    /// a quote (which would end ERP's N'…' string). ERP 品號 such as 「X00315-1」 pass.
    /// </summary>
    public static bool IsUsable(string code) =>
        code.Length is > 0 and <= ItemCodeRules.MaxLength && code.All(c => c is > ' ' and < '\x7f' && c != '\'');

    /// <summary>Every 品號 up to <paramref name="to"/>, in ERP's own form (商品主檔同步).</summary>
    public static string UpTo(string to) =>
        IsUsable(to) ? $"({CodeColumn} <= N'{to}')" : throw new ArgumentException("品號範圍不能放進查詢條件。");

    /// <summary>A 品號 range in ERP's own form.</summary>
    public static string Range(string from, string to) =>
        IsUsable(from) && IsUsable(to) ? $"({CodeColumn} >= N'{from}' AND {CodeColumn} <= N'{to}')"
            : throw new ArgumentException("品號範圍不能放進查詢條件。");

    public static string Condition(IEnumerable<string> codes) =>
        string.Join("\r\n  OR ", codes.Select(c => IsUsable(c) ? $"({CodeColumn} = N'{c}')" : throw new ArgumentException($"品號「{c}」不能放進查詢條件。")));

    /// <summary>
    /// The largest batch from the start of <paramref name="codes"/> whose condition fits in
    /// <paramref name="maxChars"/> (no limit when null) and <paramref name="maxCount"/>; at least one.
    /// </summary>
    public static int Batch(IReadOnlyList<string> codes, int? maxChars, int maxCount)
    {
        var n = Math.Min(codes.Count, Math.Max(1, maxCount));
        while (n > 1 && maxChars is { } max && Condition(codes.Take(n)).Length > max) n--;
        return n;
    }

    /// <summary>The 資料瀏覽 export: one 單頭 row per code; a code that was not asked for means the condition was not applied.</summary>
    public static IReadOnlyList<IReadOnlyList<ErpField>> Parse(IReadOnlyList<(string Name, List<string[]> Rows)> sheets, IReadOnlyCollection<string> codes,
        IReadOnlyList<CatalogField>? catalog = null) =>
        Parse(sheets, catalog ?? ItemFieldCatalog.SearchList, code => codes.Any(c => ItemCodeRules.SameCode(code, c)));

    /// <summary>
    /// The same for a 品號 range, in ERP's own order (its last row is where the next batch starts). The rows are
    /// not checked against the range: ERP's database orders 品號 its own way (it may skip symbols such as 「-」),
    /// so a row ERP put in the range may look outside it here.
    /// </summary>
    public static IReadOnlyList<IReadOnlyList<ErpField>> ParseRange(IReadOnlyList<(string Name, List<string[]> Rows)> sheets) =>
        Parse(sheets, ItemFieldCatalog.Header, _ => true, sort: false);

    /// <summary>The 品號 after <paramref name="last"/> up to <paramref name="to"/>, in ERP's own form: the next batch of a range.</summary>
    public static string After(string last, string to) =>
        last.Length is > 0 and <= 80 && !last.Contains('\'') && IsUsable(to)
            ? $"({CodeColumn} > N'{last}' AND {CodeColumn} <= N'{to}')"
            : throw new ArgumentException($"品號「{last}」不能放進查詢條件。");

    /// <summary>CY Web's 品號 order (JS toUpperCase then code points).</summary>
    public static int Compare(string a, string b) => string.CompareOrdinal(a.ToUpperInvariant(), b.ToUpperInvariant());

    /// <summary>Rows per ITEM_SYNC page (CY Web ITEM_SYNC_PAGE_LIMIT).</summary>
    public const int SyncPage = 500;

    /// <summary>
    /// One ITEM_SYNC page (CY Web's contract, 2026-12-09): the rows from <paramref name="from"/> to <paramref name="to"/>
    /// in CY Web's order, no 品號 twice, at most <see cref="SyncPage"/>; More when rows remain after the page.
    /// </summary>
    public static (IReadOnlyList<IReadOnlyList<ErpField>> Items, bool More) Page(IReadOnlyList<IReadOnlyList<ErpField>> rows, string from, string to)
    {
        var inRange = rows
            .Select(r => (Code: ItemSearchResult.Value(r, "品號"), Row: r))
            .Where(r => r.Code.Length > 0 && Compare(r.Code, from) >= 0 && Compare(r.Code, to) <= 0)
            .OrderBy(r => r.Code.ToUpperInvariant(), StringComparer.Ordinal)
            .DistinctBy(r => r.Code.ToUpperInvariant())
            .ToList();
        return (inRange.Take(SyncPage).Select(r => r.Row).ToList(), inRange.Count > SyncPage);
    }

    private static IReadOnlyList<IReadOnlyList<ErpField>> Parse(IReadOnlyList<(string Name, List<string[]> Rows)> sheets,
        IReadOnlyList<CatalogField> catalog, Func<string, bool> asked, bool sort = true)
    {
        if (sheets.Count == 0) throw new InvalidDataException("ERP 匯出的 Excel 沒有工作表。");
        var header = sheets.FirstOrDefault(s => s.Name == Invi02Export.HeaderSheet);
        if (header.Rows is null) header = sheets[0];
        var rows = Invi02Export.Table(header.Rows, "品號", "單頭")
            .Select(row => ItemFieldCatalog.Select(row, catalog, "單頭資料"));
        var items = (sort ? rows.OrderBy(row => ItemSearchResult.Value(row, "品號"), StringComparer.OrdinalIgnoreCase) : rows).ToList();
        foreach (var item in items)
        {
            var code = ItemSearchResult.Value(item, "品號");
            if (!asked(code))
                throw new InvalidDataException($"ERP 列出的品號「{code}」不在這次查詢的品號裡，查詢條件可能沒有套用，結果不採用。");
        }
        return items;
    }
}
