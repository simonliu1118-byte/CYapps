namespace CYERPAutoQuery;

/// <summary>One field CYERPAutoQuery delivers: ERP's export column title and the label shown.</summary>
/// <param name="Cost">Only sent to CY Web members allowed to see ERP 商品成本 (includeCost).</param>
internal sealed record CatalogField(string Column, string Label, bool Cost = false);

/// <summary>
/// The fields a query delivers (user, 2026-10-16), in display order. The single source for the
/// local window and, later, the Web whitelist; ERP export columns not listed here are dropped
/// right after parsing (costs and the like never leave the parser).
/// </summary>
internal static class ItemFieldCatalog
{
    /// <summary>
    /// 單頭資料 columns, the same for ITEM_NO (基本資料1 轉出) and ITEM_SYNC (資料瀏覽 轉出全部): CY Web's
    /// 商品主檔同步 list (user 2026-12-09). Titles are trimmed when read, so ERP's 「 會計」 is 「會計」.
    /// </summary>
    public static readonly IReadOnlyList<CatalogField> Header =
    [
        new("品號", "品號"),
        new("品名", "品名"),
        new("規格", "規格"),
        new("單位", "單位"),
        new("庫存數量", "庫存數量"),
        new("標準售價", "標準售價"),
        new("售價定價一", "售價定價一"),
        new("售價定價二", "售價定價二"),
        new("售價定價三", "售價定價三"),
        new("售價定價四", "售價定價四"),
        new("售價定價五", "售價定價五"),
        new("售價定價六", "售價定價六"),
        // 料件分類一～三: the code column, then its name.
        new("會計", "會計分類"),
        new("料件分類一名稱", "會計分類名稱"),
        new("POS介面", "POS分類"),
        new("料件分類二名稱", "POS分類名稱"),
        new("商品", "商品分類"),
        new("料件分類三名稱", "商品分類名稱"),
        new("商品描述", "商品描述"),
        new("條碼編號", "條碼編號"),
        new("庫存管理", "庫存管理"),
        new("批號管理", "批號管理"),
        new("有效天數", "有效天數"),
        new("複檢天數", "複檢天數"),
        new("品號屬性", "品號屬性"),
        new("應稅否", "應稅否"),
        new("採購人員", "採購人員"),
        new("採購人員名稱", "採購人員名稱"),
        new("主供應商", "主供應商"),
        new("主供應商名稱", "主供應商名稱"),
        new("補貨政策", "補貨政策"),
        new("最低補量", "最低補量"),
        new("補貨倍量", "補貨倍量"),
        new("領料碼", "領料碼"),
        new("檢驗方式", "檢驗方式"),
        new("零售價", "零售價"),
        new("零售價含稅", "零售價含稅"),
        new("關稅率", "關稅率"),
        new("貨物稅率", "貨物稅率"),
        new("標準進價", "標準進價", Cost: true),
        new("最近進價幣別-原幣別", "最近進價幣別", Cost: true),
        new("最近進價-原幣單價", "最近進價原幣單價", Cost: true),
        new("NTD", "最近進價本國幣", Cost: true),
        new("單位標準材料成本@", "單位標準材料成本", Cost: true),
        new("單位標準人工成本@", "單位標準人工成本", Cost: true),
        new("單位標準製造費用@", "單位標準製造費用", Cost: true),
        new("單位標準加工費用@", "單位標準加工費用", Cost: true),
        new("標準成本合計@", "標準成本合計", Cost: true),
        new("本階人工@", "本階人工", Cost: true),
        new("本階製費@", "本階製費", Cost: true),
        new("本階加工@", "本階加工", Cost: true),
        new("本階成本合計@", "本階成本合計", Cost: true),
    ];

    /// <summary>The labels of the <see cref="CatalogField.Cost"/> fields.</summary>
    public static readonly IReadOnlySet<string> CostLabels =
        Header.Where(f => f.Cost).Select(f => f.Label).ToHashSet(StringComparer.Ordinal);

    /// <summary>單身資料 (庫別) columns.</summary>
    public static readonly IReadOnlyList<CatalogField> Warehouse =
    [
        new("庫別", "庫別"),
        new("庫別名稱", "庫別名稱"),
        new("庫性", "庫性"),
        new("儲位", "儲位"),
        new("安全存量", "安全存量"),
        new("補貨點", "補貨點"),
        new("經濟批量", "經濟批量"),
        new("上次盤點日", "上次盤點日"),
        new("最近入庫日", "最近入庫日"),
        new("最近出庫日", "最近出庫日"),
    ];

    /// <summary>
    /// The columns of the 品名 search list (one row per matching item); the user picks a row
    /// and that item is then queried by 品號 for the full data.
    /// </summary>
    public static readonly IReadOnlyList<CatalogField> SearchList =
    [
        new("品號", "品號"),
        new("品名", "品名"),
        new("規格", "規格"),
        new("單位", "單位"),
        new("庫存數量", "庫存數量"),
        new("標準售價", "標準售價"),
    ];

    /// <summary>INVQ01 查各批庫存量 columns (user, 2026-10-16).</summary>
    public static readonly IReadOnlyList<CatalogField> Batch =
    [
        new("批號", "批號"),
        new("庫存數量", "庫存數量"),
        new("入庫日", "入庫日"),
        new("有效日期", "有效日期"),
    ];

    /// <summary>
    /// INVQ01 查歷史異動 columns. 單位成本 and 異動金額 are costs and are left out, the same as
    /// INVI02's cost columns.
    /// </summary>
    public static readonly IReadOnlyList<CatalogField> History =
    [
        new("日期", "日期"),
        new("單別-單號-序號", "單別-單號-序號"),
        new("庫別", "庫別"),
        new("庫別名稱", "庫別名稱"),
        new("入出別", "入出別"),
        new("異動數量", "異動數量"),
        new("備註", "備註"),
    ];

    /// <summary>
    /// The catalog's fields of one exported row, in catalog order and labelled. A missing
    /// column means the export did not include it (全選 failed or ERP changed); that stops
    /// the query instead of silently returning less.
    /// </summary>
    public static IReadOnlyList<ErpField> Select(IReadOnlyList<ErpField> row, IReadOnlyList<CatalogField> catalog, string what)
    {
        var byName = new Dictionary<string, string>(StringComparer.Ordinal);
        foreach (var f in row) byName.TryAdd(f.Name, f.Value);
        var missing = catalog.Where(c => !byName.ContainsKey(c.Column)).Select(c => c.Column).ToList();
        if (missing.Count > 0)
            throw new InvalidDataException($"ERP 匯出的{what}缺少欄位：{string.Join("、", missing)}。");
        return catalog.Select(c => new ErpField(c.Label, byName[c.Column])).ToList();
    }
}
