namespace CYERPAutoQuery;

/// <summary>
/// 進貨輔助 (CY Web, user 2026-10-20): every customer's 銷貨單 and 銷退單 in a 單據日期 range, both
/// dates required, at most <see cref="MaxDays"/> days.
/// </summary>
internal sealed record RestockQuery(DateOnly From, DateOnly To)
{
    public const int MaxDays = 31;

    public static RestockQuery Resolve(DateOnly? from, DateOnly? to, DateOnly today)
    {
        if (from is not { } start || to is not { } end) throw new ArgumentException("進貨輔助的單據日期起訖都要填。");
        if (start > end) throw new ArgumentException("單據日期的起日不可晚於迄日。");
        if (end > today) throw new ArgumentException("單據日期的迄日不可晚於今天。");
        if (end.DayNumber - start.DayNumber + 1 > MaxDays) throw new ArgumentException($"單據日期範圍最多 {MaxDays} 天。");
        return new RestockQuery(start, end);
    }

    /// <summary>The reports are run for every customer: an empty 客戶代號 range.</summary>
    public SalesQuery Sales => new(string.Empty, From, To);
}

/// <summary>
/// One day of an item: what left and came back, 贈／備品量 included (user 2026-10-21: gifts count as
/// 銷貨／銷退); the gift part is kept apart too, for later 銷貨分析.
/// </summary>
internal sealed record RestockDay(DateOnly Date, decimal Sold, decimal Returned, decimal SoldGift = 0m, decimal ReturnedGift = 0m);

/// <summary>
/// One 品號 in one 單位 sold or returned in the range (a 品號 shipped in 盒 and 箱 is two items, user
/// 2026-12-07), and the 品號's 庫存數量 and 庫存單位 once looked up.
/// </summary>
internal sealed record RestockItem(string ItemCode, string ItemName, string Unit, IReadOnlyList<RestockDay> Days)
{
    public decimal Sold => Days.Sum(d => d.Sold);
    public decimal Returned => Days.Sum(d => d.Returned);
    public decimal SoldGift => Days.Sum(d => d.SoldGift);
    public decimal ReturnedGift => Days.Sum(d => d.ReturnedGift);
    /// <summary>INVI02 庫存數量; null when it was not looked up or could not be read (<see cref="StockNote"/> says why).</summary>
    public string? Stock { get; init; }
    public string StockNote { get; init; } = string.Empty;
    /// <summary>INVI02 單位 (the 庫存's unit), so CY Web can tell when it differs from <see cref="Unit"/>.</summary>
    public string? StockUnit { get; init; }
}

internal sealed record RestockResult(RestockQuery Query, IReadOnlyList<RestockItem> Items, TimeSpan Elapsed)
{
    public bool Found => Items.Count > 0;
}

internal static class Restock
{
    /// <summary>Items whose 庫存 is looked up (as many as are reported to CY Web); past this the rest say so.</summary>
    public const int MaxStockLookups = ErpAgentProtocol.MaxRestockItems;

    /// <summary>ERP's 庫存數量 as a plain number (「1,234.000」 → 「1234」), or null when it is not one; CY Web takes digits only.</summary>
    public static string? Quantity(string text) =>
        decimal.TryParse(text.Trim(), System.Globalization.NumberStyles.Number, System.Globalization.CultureInfo.InvariantCulture, out var value)
            ? value.ToString("0.######", System.Globalization.CultureInfo.InvariantCulture)
            : null;

    /// <summary>
    /// The orders' lines by 品號 and 單位 (order of 品號, then 單位) and by day; 品名 from the first line seen.
    /// Quantities in different 單位 are never added together (user 2026-12-07: 3 盒＋2 箱 came out as 5).
    /// </summary>
    public static List<RestockItem> Summarize(IEnumerable<SalesOrder> orders)
    {
        var items = new SortedDictionary<(string Code, string Unit), (string Name, SortedDictionary<DateOnly, RestockDay> Days)>(KeyOrder.Instance);
        foreach (var order in orders)
            foreach (var line in order.Lines.Where(l => l.ItemCode.Length > 0))
            {
                var key = (line.ItemCode, line.Unit.Trim());
                if (!items.TryGetValue(key, out var item))
                    items[key] = item = (line.ItemName, new SortedDictionary<DateOnly, RestockDay>());
                var day = item.Days.GetValueOrDefault(order.Date) ?? new RestockDay(order.Date, 0m, 0m);
                item.Days[order.Date] = order.Kind == SalesReport.Returns.Kind
                    ? day with { Returned = day.Returned + line.Quantity + line.GiftQuantity, ReturnedGift = day.ReturnedGift + line.GiftQuantity }
                    : day with { Sold = day.Sold + line.Quantity + line.GiftQuantity, SoldGift = day.SoldGift + line.GiftQuantity };
            }
        return items.Select(p => new RestockItem(p.Key.Code, p.Value.Name, p.Key.Unit, p.Value.Days.Values.ToList())).ToList();
    }

    /// <summary>品號 ignoring case (ERP treats them so), then 單位.</summary>
    private sealed class KeyOrder : IComparer<(string Code, string Unit)>
    {
        public static readonly KeyOrder Instance = new();
        public int Compare((string Code, string Unit) a, (string Code, string Unit) b)
        {
            var code = StringComparer.OrdinalIgnoreCase.Compare(a.Code, b.Code);
            return code != 0 ? code : StringComparer.Ordinal.Compare(a.Unit, b.Unit);
        }
    }
}
