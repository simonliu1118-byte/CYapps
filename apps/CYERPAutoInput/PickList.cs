using System.Text.Json;

namespace CYERPAutoInput;

/// <summary>
/// One product of the 撿貨總表: everything to take off the shelves for it, how much of it each
/// platform asked for, and how much of it belongs to orders ERP did not take.
/// </summary>
internal sealed record PickItem(string Code, string Name, decimal Quantity, string Unit)
{
    public IReadOnlyDictionary<string, decimal> BySource { get; init; } = new Dictionary<string, decimal>();
    public decimal NotEntered { get; init; }

    /// <summary>「蝦皮 3、MO店+ 2」, and the part ERP did not take (user, 2026-12-07).</summary>
    public string SourceText =>
        string.Join("、", BySource.Where(p => p.Key.Length > 0).Select(p => $"{p.Key} {ShipSheet.Show(p.Value)}")) +
        (NotEntered > 0 ? $"（ERP 未輸入 {ShipSheet.Show(NotEntered)}）" : string.Empty);
}

/// <summary>
/// 撿貨總表 (user, 2026-10-27): the goods of a run's orders added up per 品號 (數量 and 贈／備品量),
/// for the people picking. Since 2026-12-07 every order read from a platform counts, ERP saved or
/// not (the goods still go out), with the platform each came from. The 折價券／運費／促銷組合 lines
/// are not goods and are left out. Pure.
/// </summary>
internal sealed class PickList(IEnumerable<string> notGoods)
{
    private readonly HashSet<string> _notGoods = new(notGoods.Where(c => c.Trim().Length > 0).Select(c => c.Trim()), StringComparer.OrdinalIgnoreCase);
    private readonly Dictionary<string, Entry> _items = new(StringComparer.OrdinalIgnoreCase);

    private sealed class Entry
    {
        public string Name = string.Empty;
        public string Unit = string.Empty;
        public decimal Quantity;
        public decimal NotEntered;
        public readonly Dictionary<string, decimal> BySource = new(StringComparer.Ordinal);
    }

    /// <summary>Orders added.</summary>
    public int Orders { get; private set; }

    public void Add(IEnumerable<ShipSheetLine> lines, string source = "", bool entered = true) =>
        Add(Lines(lines), source, entered);

    public void Add(IEnumerable<PickRecordLine> lines, string source, bool entered)
    {
        Orders++;
        foreach (var line in lines)
        {
            var code = line.Code.Trim();
            if (code.Length == 0 || _notGoods.Contains(code) || line.Quantity == 0) continue;
            if (!_items.TryGetValue(code, out var entry)) _items[code] = entry = new Entry();
            if (entry.Name.Length == 0) entry.Name = line.Name.Trim();
            if (entry.Unit.Length == 0) entry.Unit = line.Unit.Trim();
            entry.Quantity += line.Quantity;
            if (!entered) entry.NotEntered += line.Quantity;
            entry.BySource[source] = entry.BySource.GetValueOrDefault(source) + line.Quantity;
        }
    }

    /// <summary>A document's lines as the quantities to pick (數量 plus 贈／備品量).</summary>
    public static List<PickRecordLine> Lines(IEnumerable<ShipSheetLine> lines) =>
        lines.Select(l => new PickRecordLine(l.Code.Trim(), l.Name.Trim(),
                (ShipSheet.Number(l.Quantity) ?? 0) + (ShipSheet.Number(l.GiftQuantity) ?? 0), l.Unit.Trim()))
            .Where(l => l.Code.Length > 0)
            .ToList();

    /// <summary>By 品號.</summary>
    public IReadOnlyList<PickItem> Items =>
        _items.OrderBy(p => p.Key, StringComparer.OrdinalIgnoreCase)
            .Select(p => new PickItem(p.Key, p.Value.Name, p.Value.Quantity, p.Value.Unit)
            {
                BySource = new Dictionary<string, decimal>(p.Value.BySource),
                NotEntered = p.Value.NotEntered
            })
            .ToList();
}

internal sealed record PickRecordLine(string Code, string Name, decimal Quantity, string Unit);

/// <summary>One order's goods for 今日撿貨總表: where it came from, whether a 全自動／批次 or a person entered it, and whether ERP took it.</summary>
internal sealed record PickRecord(string Source, string OrderSn, bool Batch, bool Entered, IReadOnlyList<PickRecordLine> Lines);

/// <summary>
/// 今日撿貨總表 (user, 2026-12-07): every order of the day kept in Data, so the day's goods can be
/// printed at once at any time. A new day starts empty (never counting the day before); an order
/// entered again replaces its earlier record. Pure apart from the file.
/// </summary>
internal sealed class TodayPicks
{
    public DateTime Day { get; set; }
    public List<PickRecord> Records { get; set; } = [];

    public static string DefaultPath => Path.Combine(AppContext.BaseDirectory, "Data", "pick_today.json");

    public static TodayPicks Load(string path, DateTime today)
    {
        try
        {
            if (File.Exists(path) && JsonSerializer.Deserialize<TodayPicks>(File.ReadAllText(path)) is { } saved && saved.Day.Date == today.Date)
                return saved;
        }
        catch (Exception ex) when (ex is IOException or UnauthorizedAccessException or JsonException) { }
        return new TodayPicks { Day = today.Date };
    }

    public void Record(PickRecord record)
    {
        if (record.OrderSn.Length > 0)
            Records.RemoveAll(r => r.Source == record.Source && r.OrderSn == record.OrderSn);
        Records.Add(record);
    }

    public void Save(string path)
    {
        Directory.CreateDirectory(Path.GetDirectoryName(path)!);
        var temp = path + ".tmp";
        File.WriteAllText(temp, JsonSerializer.Serialize(this));
        File.Move(temp, path, overwrite: true);
    }

    /// <summary>The day's list; orders a person entered (F8, 匯入, 開始輸入) only when <paramref name="withManual"/>.</summary>
    public PickList ToPickList(IEnumerable<string> notGoods, bool withManual)
    {
        var list = new PickList(notGoods);
        foreach (var record in Records.Where(r => r.Batch || withManual))
            list.Add(record.Lines, record.Source, record.Entered);
        return list;
    }
}
