using System.Text.RegularExpressions;

namespace CYERPAutoInput;

/// <summary>One part of a batch's closing list: a heading and its lines (left out when empty).</summary>
internal sealed record BatchSummarySection(string Heading, IReadOnlyList<string> Items)
{
    /// <summary>The platform, in 全自動印單's one list for 蝦皮, MO店+ and 酷澎 (user, 2026-12-07).</summary>
    public string Source { get; init; } = string.Empty;
}

/// <summary>One row of the closing list's table: what happened, the order, the rest.</summary>
internal sealed record BatchSummaryRow(string Status, string OrderSn, string Detail, string Source = "")
{
    /// <summary>The status as shown: with the platform when the list has several.</summary>
    public string Label => Source.Length > 0 ? $"{Source}｜{Status}" : Status;

    /// <summary>Done rows start with 已 (已完成, 已用聊聊通知…); every other row needs a person.</summary>
    public bool NeedsPerson => !Status.StartsWith("已", StringComparison.Ordinal);
}

/// <summary>
/// The closing list as table rows (user, 2026-10-15: a table rather than plain text, easier to
/// read). A section's heading gives the status ("已完成 2 張：" → 已完成); a line is split into
/// the order number and the rest at its first 「：」 or 「 → 」 ("訂單 X：…", "X → T01-…"); a line
/// without an order number keeps the whole text as detail. Pure, unit tested.
/// </summary>
internal static class BatchSummary
{
    private static readonly Regex Line = new(@"^(?:訂單\s*)?(?<sn>[0-9A-Z]{6,20})(?:\s*→\s*|：|:|\s*(?=（)|$)(?<rest>.*)$", RegexOptions.Singleline | RegexOptions.CultureInvariant);

    public static string Status(string heading)
    {
        var cut = heading.IndexOfAny([' ', '：', '（', ':']);
        var status = (cut > 0 ? heading[..cut] : heading).Trim();
        return Regex.Replace(status, @"\d+$", string.Empty);
    }

    public static List<BatchSummaryRow> Rows(IEnumerable<BatchSummarySection> sections)
    {
        var rows = new List<BatchSummaryRow>();
        foreach (var section in sections.Where(s => s.Items.Count > 0))
        {
            var status = Status(section.Heading);
            foreach (var item in section.Items)
            {
                var text = item.Replace("\r\n", " ").Replace('\n', ' ').Trim();
                var m = Line.Match(text);
                rows.Add(m.Success
                    ? new BatchSummaryRow(status, m.Groups["sn"].Value, m.Groups["rest"].Value.Trim(), section.Source)
                    : new BatchSummaryRow(status, string.Empty, text, section.Source));
            }
        }
        return rows;
    }

    /// <summary>The table as tab-separated text for 複製 (pastes into Excel as columns).</summary>
    public static string Tsv(string headline, IEnumerable<BatchSummaryRow> rows, string? stoppedAt) =>
        string.Join(Environment.NewLine,
            new[] { headline, "狀態\t訂單編號\t說明" }
                .Concat(rows.Select(r => $"{r.Label}\t{r.OrderSn}\t{r.Detail}"))
                .Concat(stoppedAt is null ? [] : [string.Empty, stoppedAt]));

    /// <summary>
    /// The orders left for a person, as a text file's content (user, 2026-12-07: a list on screen
    /// alone is lost when closed by mistake; a .txt goes on the desktop). Null when nothing needs
    /// a person and nothing stopped.
    /// </summary>
    public static string? FailureText(string title, string headline, IEnumerable<BatchSummaryRow> rows, string? stoppedAt, DateTime at)
    {
        var open = rows.Where(r => r.NeedsPerson && !IsInformation(r.Detail)).Select(WithoutStockWarnings).Where(r => r is not null).Select(r => r!).ToList();
        if (open.Count == 0 && string.IsNullOrWhiteSpace(stoppedAt)) return null;
        var lines = new List<string>
        {
            $"{title}：需要人工處理的訂單",
            $"時間：{at:yyyy-MM-dd HH:mm}",
            headline,
            $"需要人工處理 {open.Count} 張",
            string.Empty
        };
        foreach (var row in open)
        {
            lines.Add($"【{row.Label}】{(row.OrderSn.Length > 0 ? "訂單 " + row.OrderSn : string.Empty)}");
            lines.Add("    " + row.Detail);
            lines.Add(string.Empty);
        }
        if (!string.IsNullOrWhiteSpace(stoppedAt))
        {
            lines.Add("中途停止：");
            lines.AddRange(stoppedAt.Replace("\r\n", "\n").Split('\n').Select(l => "    " + l.Trim()));
        }
        return string.Join(Environment.NewLine, lines) + Environment.NewLine;
    }

    private const string StockWarning = "庫存量或批號量不足";

    /// <summary>
    /// Notes that only say what was done, listed under 其他事項 on screen, kept off the desktop file
    /// (user LOG 2026-12-14: a clean MO店+ batch made a file for 「CYInvoice（正式環境）：1／1 筆發票已帶入預覽。」).
    /// </summary>
    private static bool IsInformation(string detail) =>
        Regex.IsMatch(detail, @"^CYInvoice（[^）]*）：(\d+)／\1 筆發票已帶入預覽") ||
        detail.StartsWith("Wing：確認訂單", StringComparison.Ordinal) ||
        detail.Contains("筆先前已輸入 ERP（配送指示仍列著）", StringComparison.Ordinal) ||
        detail.StartsWith("配送指示上另有", StringComparison.Ordinal);

    /// <summary>
    /// ERP's stock warning is no reason for the desktop file (user, 2026-12-11: it was closed with
    /// OK and the order saved); a row with nothing else is left out, a row with more keeps the rest.
    /// The list on screen still shows it.
    /// </summary>
    private static BatchSummaryRow? WithoutStockWarnings(BatchSummaryRow row)
    {
        if (!row.Detail.Contains(StockWarning, StringComparison.Ordinal)) return row;
        var parts = row.Detail.Split('・');
        if (parts.Length == 1) return null;
        var rest = parts.Skip(1).Where(p => !p.Contains(StockWarning, StringComparison.Ordinal)).ToList();
        return rest.Count == 0 ? null : row with { Detail = parts[0] + string.Concat(rest.Select(p => "・" + p)) };
    }

    /// <summary>The file name on the desktop: the title and the time, so runs never overwrite each other.</summary>
    public static string FailureFileName(string title, DateTime at) =>
        $"需人工處理_{Regex.Replace(title, @"[\\/:*?""<>|\s]", string.Empty)}_{at:yyyyMMdd-HHmmss}.txt";
}
