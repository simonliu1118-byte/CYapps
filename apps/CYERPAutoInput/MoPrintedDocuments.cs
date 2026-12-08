using System.Text.Json;

namespace CYERPAutoInput;

/// <summary>One printed MO店+ document kept for 重新列印.</summary>
internal sealed record MoPrintedDocument(string Kind, string File, DateTime Printed, string Detail)
{
    public const string Family = "全家標籤";
    public const string Seven = "7-11標籤";
    public const string HctLabel = "新竹寄件單";
    public const string Summary = "新竹到廠取貨總表";
}

/// <summary>
/// MO店+ 寄件單 kept for 重新列印 (user, 2026-10-14: the program cannot tell a printer that
/// failed, so what was printed stays): each run's Temp\mo-… folder keeps its label and 總表
/// PDFs, listed in documents.json, for 7 days; the exports go once the orders are saved.
/// </summary>
internal static class MoPrintedDocuments
{
    public const int KeepDays = 7;
    private const string ListName = "documents.json";

    public static string TempRoot => Path.Combine(AppContext.BaseDirectory, "Temp");

    // Temp's layout since V1.2.17 (user, 2026-12-07: a folder for every slip, each with one file):
    //   Temp\yyyyMMdd\               the day's kept files: 寄件單 PDFs named by kind, time and order,
    //   Temp\yyyyMMdd\MO-HHmmss\     and a folder per batch (MO店+, 酷澎, 發票) whose files belong together;
    //   Temp\work\                   a slip's working folder while it is printed, emptied as it goes;
    //   Temp\update-V…               a downloaded update.
    // The day folders go after KeepDays days; folders of the old layout keep their old rules.

    /// <summary>The day's folder (made when missing).</summary>
    public static string Day(DateTime? at = null)
    {
        var folder = Path.Combine(TempRoot, (at ?? DateTime.Now).ToString("yyyyMMdd", System.Globalization.CultureInfo.InvariantCulture));
        Directory.CreateDirectory(folder);
        return folder;
    }

    /// <summary>A batch's folder in the day's folder: 「MO-093517」 (not made here).</summary>
    public static string NewBatch(string kind, string suffix = "") =>
        Path.Combine(Day(), $"{kind}-{DateTime.Now.ToString("HHmmss", System.Globalization.CultureInfo.InvariantCulture)}{suffix}");

    /// <summary>
    /// A slip's working folder under Temp\work (made here); working folders an earlier slip could
    /// not delete (a PDF still held) are deleted now.
    /// </summary>
    public static string NewWork(string kind)
    {
        var root = Path.Combine(TempRoot, "work");
        Directory.CreateDirectory(root);
        foreach (var old in Directory.GetDirectories(root).Where(d => Directory.GetCreationTime(d) < DateTime.Now.AddMinutes(-10)))
            try { Directory.Delete(old, recursive: true); } catch (IOException) { } catch (UnauthorizedAccessException) { }
        var folder = Path.Combine(root, $"{kind}-{DateTime.Now.ToString("HHmmss-fff", System.Globalization.CultureInfo.InvariantCulture)}");
        Directory.CreateDirectory(folder);
        return folder;
    }

    /// <summary>
    /// A working file kept in the day's folder under a name that says what it is (「蝦皮寄件單-093517-2612…pdf」),
    /// then its working folder deleted. A copy that fails is only logged by the caller.
    /// </summary>
    public static string? KeepAndClear(string? file, string name, string workFolder)
    {
        string? kept = null;
        try
        {
            if (file is not null && File.Exists(file))
            {
                var safe = string.Concat(name.Select(c => Path.GetInvalidFileNameChars().Contains(c) ? '_' : c));
                kept = Path.Combine(Day(), $"{safe}-{DateTime.Now.ToString("HHmmss", System.Globalization.CultureInfo.InvariantCulture)}{Path.GetExtension(file)}");
                File.Copy(file, kept, overwrite: true);
            }
        }
        catch (Exception ex) when (ex is IOException or UnauthorizedAccessException) { kept = null; }
        try { Directory.Delete(workFolder, recursive: true); } catch (IOException) { } catch (UnauthorizedAccessException) { }
        return kept;
    }

    /// <summary>MO店+ batch folders, newest first: the old layout's Temp\mo-… and the new day folders' MO-….</summary>
    public static List<string> MoBatchFolders()
    {
        if (!Directory.Exists(TempRoot)) return [];
        return Directory.GetDirectories(TempRoot, "mo-*")
            .Concat(Directory.GetDirectories(TempRoot).Where(IsDayFolder).SelectMany(d => Directory.GetDirectories(d, "MO-*")))
            .OrderByDescending(Directory.GetCreationTime)
            .ToList();
    }

    private static bool IsDayFolder(string path) =>
        Path.GetFileName(path) is { Length: 8 } name && name.All(char.IsAsciiDigit);

    public static void Save(string folder, IReadOnlyList<MoPrintedDocument> documents)
    {
        if (documents.Count == 0) return;
        var list = documents.Select(d => d with { File = Path.GetFileName(d.File) }).ToList();
        File.WriteAllText(Path.Combine(folder, ListName), JsonSerializer.Serialize(list));
    }

    /// <summary>Every kept document, newest first, with its full path.</summary>
    public static List<MoPrintedDocument> All()
    {
        var all = new List<MoPrintedDocument>();
        if (!Directory.Exists(TempRoot)) return all;
        foreach (var folder in MoBatchFolders())
        {
            var path = Path.Combine(folder, ListName);
            if (!File.Exists(path)) continue;
            try
            {
                foreach (var d in JsonSerializer.Deserialize<List<MoPrintedDocument>>(File.ReadAllText(path)) ?? [])
                {
                    var file = Path.Combine(folder, d.File);
                    if (File.Exists(file)) all.Add(d with { File = file });
                }
            }
            catch (JsonException) { }
        }
        return all.OrderByDescending(d => d.Printed).ThenBy(d => d.Kind).ToList();
    }

    /// <summary>Once the batch's orders are saved: the folder keeps only the printed documents.</summary>
    public static void KeepOnlyDocuments(string folder)
    {
        if (!Directory.Exists(folder)) return;
        var keep = File.Exists(Path.Combine(folder, ListName))
            ? (JsonSerializer.Deserialize<List<MoPrintedDocument>>(File.ReadAllText(Path.Combine(folder, ListName))) ?? []).Select(d => d.File).Append(ListName).ToHashSet(StringComparer.OrdinalIgnoreCase)
            : [];
        if (keep.Count == 0) { Directory.Delete(folder, recursive: true); return; }
        foreach (var file in Directory.GetFiles(folder)) if (!keep.Contains(Path.GetFileName(file))) File.Delete(file);
        foreach (var dir in Directory.GetDirectories(folder)) Directory.Delete(dir, recursive: true);
    }

    /// <summary>
    /// Temp folders that have served their turn go (user, 2026-11-04: Temp had grown to 3.8 GB):
    /// MO店+ runs (mo-*), CYInvoice requests／results and paper PDFs (invoice-*) and 酷澎 downloads
    /// (coupang-*) after <see cref="KeepDays"/> days (重新列印, F8); a slip's working folder left by a
    /// stopped run or a PDF still held when it was printed (slip-*, note-slip-*, blackcat-*,
    /// coupang-slip-*) after a day; a downloaded update (update-V*, the zip and its unpacked copy)
    /// once an hour old, as it is installed by then; ERP's 轉出至 Excel files after <see cref="KeepDays"/>
    /// days. Run when the program starts and when MO店+ 全自動 starts.
    /// </summary>
    public static void Prune(AppLogger log)
    {
        if (!Directory.Exists(TempRoot)) return;
        var now = DateTime.Now;
        (string Pattern, TimeSpan Age)[] rules =
        [
            ("mo-*", TimeSpan.FromDays(KeepDays)), ("invoice-*", TimeSpan.FromDays(KeepDays)), ("coupang-*", TimeSpan.FromDays(KeepDays)),
            ("slip-*", TimeSpan.FromDays(1)), ("note-slip-*", TimeSpan.FromDays(1)), ("blackcat-*", TimeSpan.FromDays(1)),
            ("update-V*", TimeSpan.FromHours(1))
        ];
        long freed = 0;
        var removed = 0;
        foreach (var (pattern, age) in rules)
            foreach (var folder in Directory.GetDirectories(TempRoot, pattern))
            {
                // coupang-slip-* matches coupang-* too; the shorter wait wins.
                if (pattern == "coupang-*" && Path.GetFileName(folder).StartsWith("coupang-slip-", StringComparison.Ordinal)
                    ? Directory.GetCreationTime(folder) > now.AddDays(-1)
                    : Directory.GetCreationTime(folder) > now - age)
                    continue;
                try
                {
                    var size = new DirectoryInfo(folder).EnumerateFiles("*", SearchOption.AllDirectories).Sum(f => f.Length);
                    Directory.Delete(folder, recursive: true);
                    freed += size;
                    removed++;
                }
                catch (Exception ex) when (ex is IOException or UnauthorizedAccessException) { log.Warn("temp", $"old folder left: {Path.GetFileName(folder)} {ex.Message}"); }
            }
        // The new layout: a day folder goes whole after KeepDays days; Temp\work's leftovers after a day.
        foreach (var day in Directory.GetDirectories(TempRoot).Where(IsDayFolder))
        {
            if (!DateTime.TryParseExact(Path.GetFileName(day), "yyyyMMdd", System.Globalization.CultureInfo.InvariantCulture, System.Globalization.DateTimeStyles.None, out var date) ||
                date > now.Date.AddDays(-KeepDays)) continue;
            try
            {
                var size = new DirectoryInfo(day).EnumerateFiles("*", SearchOption.AllDirectories).Sum(f => f.Length);
                Directory.Delete(day, recursive: true);
                freed += size;
                removed++;
            }
            catch (Exception ex) when (ex is IOException or UnauthorizedAccessException) { log.Warn("temp", $"old day folder left: {Path.GetFileName(day)} {ex.Message}"); }
        }
        var work = Path.Combine(TempRoot, "work");
        if (Directory.Exists(work))
            foreach (var folder in Directory.GetDirectories(work).Where(d => Directory.GetCreationTime(d) < now.AddDays(-1)))
                try { Directory.Delete(folder, recursive: true); removed++; }
                catch (Exception ex) when (ex is IOException or UnauthorizedAccessException) { log.Warn("temp", $"old work folder left: {ex.Message}"); }
        var export = Path.Combine(TempRoot, "erp-export");
        if (Directory.Exists(export))
            foreach (var file in Directory.GetFiles(export).Where(f => File.GetLastWriteTime(f) < now.AddDays(-KeepDays)))
                try { freed += new FileInfo(file).Length; File.Delete(file); removed++; }
                catch (Exception ex) when (ex is IOException or UnauthorizedAccessException) { log.Warn("temp", $"old export left: {ex.Message}"); }
        if (removed > 0) log.Info("temp", $"old temp removed items={removed} freed_mb={freed / 1048576}");
    }
}

/// <summary>重新列印寄件單 (user, 2026-10-14): the kept documents, ticked and printed again.</summary>
internal sealed class MoReprintForm : Form
{
    private readonly CheckedListBox _list = new() { Dock = DockStyle.Fill, CheckOnClick = true, IntegralHeight = false };
    private readonly List<MoPrintedDocument> _documents;

    public List<MoPrintedDocument> Selected => _list.CheckedIndices.Cast<int>().Select(i => _documents[i]).ToList();

    public MoReprintForm(List<MoPrintedDocument> documents)
    {
        _documents = documents;
        Text = "MO店+ 重新列印寄件單";
        StartPosition = FormStartPosition.CenterParent;
        Size = new Size(720, 460);
        MinimumSize = new Size(520, 320);
        MinimizeBox = false;
        ShowIcon = false;
        Font = new Font("Microsoft JhengHei UI", 10F);
        foreach (var d in documents)
            _list.Items.Add($"{d.Printed:MM/dd HH:mm}　{d.Kind}　{d.Detail}　{Path.GetFileName(d.File)}");
        var top = new Label
        {
            Dock = DockStyle.Top,
            Height = 48,
            Padding = new Padding(12, 10, 12, 0),
            Text = documents.Count == 0
                ? $"最近 {MoPrintedDocuments.KeepDays} 天沒有 MO店+ 全自動印過的寄件單。"
                : $"最近 {MoPrintedDocuments.KeepDays} 天 MO店+ 全自動印過的寄件單與總表。勾選要重印的，按「重新列印」。"
        };
        var pad = new Panel { Dock = DockStyle.Fill, Padding = new Padding(12, 4, 12, 4) };
        pad.Controls.Add(_list);
        var buttons = new FlowLayoutPanel { Dock = DockStyle.Bottom, FlowDirection = FlowDirection.RightToLeft, Height = 52, Padding = new Padding(8) };
        var print = new CyPrimaryButton { Text = "重新列印", Size = new Size(110, 34), DialogResult = DialogResult.OK };
        var close = new CyButton { Text = "關閉", Size = new Size(92, 34), DialogResult = DialogResult.Cancel };
        print.Click += (_, _) => { if (_list.CheckedItems.Count == 0) DialogResult = DialogResult.None; };
        buttons.Controls.Add(print);
        buttons.Controls.Add(close);
        Controls.Add(pad);
        Controls.Add(top);
        Controls.Add(buttons);
        AcceptButton = print;
        CancelButton = close;
        CyVisualTheme.Apply(this);
    }
}
