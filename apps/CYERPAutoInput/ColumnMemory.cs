namespace CYERPAutoInput;

/// <summary>
/// Where the 單身 columns were when the header was read whole. The header's OCR now and then misses
/// 批號 though it is on screen (user LOG 2026-12-18: the fast and the full reading both did, and the
/// order was given up): when every column read now stands where it stood then, the missed one does too.
/// Pure.
/// </summary>
internal sealed class ColumnMemory
{
    private const int Tolerance = 4;
    private const int Needed = 4;
    private Dictionary<int, int> _known = [];

    public void Remember(IReadOnlyDictionary<int, int> columns)
    {
        if (columns.Count >= _known.Count || !Agrees(columns)) _known = new Dictionary<int, int>(columns);
    }

    public int? Find(IReadOnlyDictionary<int, int> columns, int wanted) =>
        _known.TryGetValue(wanted, out var x) && Agrees(columns) ? x : null;

    private bool Agrees(IReadOnlyDictionary<int, int> columns)
    {
        var common = columns.Where(c => _known.ContainsKey(c.Key)).ToList();
        return common.Count >= Needed && common.All(c => Math.Abs(_known[c.Key] - c.Value) <= Tolerance);
    }
}
