using System.Drawing.Printing;

namespace CYERPAutoInput;

/// <summary>
/// 撿貨總表 (user, 2026-10-27): shown when a 全自動 batch ends, before its list of results; 列印
/// prints it on the A4 printer as a table (品號／品名／數量 單位, 10 pt), both sides when the
/// printer can.
/// </summary>
internal sealed class PickListForm : Form
{
    private readonly IReadOnlyList<PickItem> _items;
    private readonly string _heading;
    private readonly string _printer;
    private readonly AppLogger _log;

    public PickListForm(PickList list, string title, string printer, AppLogger log)
    {
        _items = list.Items;
        _printer = printer;
        _log = log;
        _heading = Heading(list, title);
        Text = "撿貨總表";
        StartPosition = FormStartPosition.CenterParent;
        Size = new Size(860, 640);
        MinimizeBox = false;
        Font = new Font("Microsoft JhengHei UI", 10F);
        var grid = new DataGridView
        {
            Dock = DockStyle.Fill, ReadOnly = true, AllowUserToAddRows = false, AllowUserToDeleteRows = false,
            RowHeadersVisible = false, AutoSizeColumnsMode = DataGridViewAutoSizeColumnsMode.Fill, SelectionMode = DataGridViewSelectionMode.FullRowSelect,
            BackgroundColor = SystemColors.Window
        };
        grid.Columns.Add("Code", "品號");
        grid.Columns.Add("Name", "品名");
        grid.Columns.Add("Quantity", "數量");
        grid.Columns.Add("Source", "來源");
        grid.Columns["Code"]!.FillWeight = 18;
        grid.Columns["Name"]!.FillWeight = 42;
        grid.Columns["Quantity"]!.FillWeight = 14;
        grid.Columns["Source"]!.FillWeight = 26;
        grid.Columns["Quantity"]!.DefaultCellStyle.Alignment = DataGridViewContentAlignment.MiddleRight;
        foreach (var item in _items) grid.Rows.Add(item.Code, item.Name, Quantity(item), item.SourceText);
        var top = new Label { Dock = DockStyle.Top, Height = 34, Padding = new Padding(8, 8, 8, 0), Text = _heading };
        var buttons = new FlowLayoutPanel { Dock = DockStyle.Bottom, Height = 48, FlowDirection = FlowDirection.RightToLeft, Padding = new Padding(8) };
        // 列印 prints on the A4 printer and closes; 取消 closes without printing (user, 2026-11-04).
        var close = new Button { Text = "取消", AutoSize = true, DialogResult = DialogResult.Cancel };
        var print = new Button { Text = printer.Length > 0 ? $"列印（A4：{printer}）" : "列印（未設定 A4 印表機）", AutoSize = true, Enabled = printer.Length > 0 && _items.Count > 0 };
        print.Click += (_, _) => { if (Print()) { DialogResult = DialogResult.OK; Close(); } };
        buttons.Controls.AddRange([close, print]);
        Controls.Add(grid);
        Controls.Add(top);
        Controls.Add(buttons);
        AcceptButton = print;
        CancelButton = close;
    }

    public static string Heading(PickList list, string title) =>
        $"{title} 撿貨總表　{DateTime.Now:yyyy/MM/dd HH:mm}　{list.Orders} 張單、{list.Items.Count} 個品號" +
        (list.Items.Any(i => i.NotEntered > 0) ? "　（含 ERP 未輸入的單）" : string.Empty);

    private static string Quantity(PickItem item) => $"{ShipSheet.Show(item.Quantity)} {item.Unit}".TrimEnd();

    /// <summary>Printed on the A4 printer; false (after saying why) when it was not.</summary>
    private bool Print()
    {
        try
        {
            var pages = PrintTable(_printer, _heading, _items);
            _log.Info("pick-list", $"printed items={_items.Count} pages={pages}");
            return true;
        }
        catch (Exception ex) when (ex is InvalidOperationException or System.ComponentModel.Win32Exception)
        {
            _log.Warn("pick-list", $"not printed: {ex.GetType().Name}: {ex.Message}");
            MessageBox.Show(this, $"撿貨總表沒有印出：{ex.Message}", "撿貨總表", MessageBoxButtons.OK, MessageBoxIcon.Warning);
            return false;
        }
    }

    /// <summary>The table on A4, 10 pt, both sides when the printer can (else one side); pages printed.</summary>
    public static int PrintTable(string printer, string heading, IReadOnlyList<PickItem> items)
    {
        using var doc = new PrintDocument();
        doc.PrinterSettings.PrinterName = printer;
        if (!doc.PrinterSettings.IsValid) throw new InvalidOperationException($"找不到印表機 {printer}");
        doc.PrinterSettings.Duplex = doc.PrinterSettings.CanDuplex ? Duplex.Vertical : Duplex.Simplex;
        doc.DocumentName = "撿貨總表";
        doc.PrintController = new StandardPrintController();
        using var font = new Font("Microsoft JhengHei", 10, FontStyle.Regular, GraphicsUnit.Point);
        using var bold = new Font("Microsoft JhengHei", 10, FontStyle.Bold, GraphicsUnit.Point);
        using var title = new Font("Microsoft JhengHei", 12, FontStyle.Bold, GraphicsUnit.Point);
        var next = 0;
        var pages = 0;
        doc.PrintPage += (_, e) =>
        {
            pages++;
            var g = e.Graphics!;
            g.PageUnit = GraphicsUnit.Millimeter;
            // The margins (1/100 inch) in mm, from the printable area's corner.
            var bounds = e.MarginBounds;
            float left = (bounds.Left - e.PageSettings.HardMarginX) * 0.254f, right = (bounds.Right - e.PageSettings.HardMarginX) * 0.254f;
            float top = (bounds.Top - e.PageSettings.HardMarginY) * 0.254f, bottom = (bounds.Bottom - e.PageSettings.HardMarginY) * 0.254f;
            using var pen = new Pen(Color.Black, 0.2f);
            g.DrawString(heading, title, Brushes.Black, left, top);
            g.DrawString($"第 {pages} 頁", font, Brushes.Black, new RectangleF(left, top, right - left, 8), new StringFormat { Alignment = StringAlignment.Far });
            var y = top + 9;
            float codeW = 30, quantityW = 24, sourceW = 50;
            var rowH = font.GetHeight(g) + 2.4f;
            var nowrap = new StringFormat { Trimming = StringTrimming.EllipsisCharacter, FormatFlags = StringFormatFlags.NoWrap, LineAlignment = StringAlignment.Center };
            var rightAligned = new StringFormat(nowrap) { Alignment = StringAlignment.Far };
            // 品號 | 品名 | 數量 | 來源 (user, 2026-12-07: which platform each came from).
            var quantityX = right - sourceW - quantityW;
            void Row(string code, string name, string quantity, string source, Font f)
            {
                g.DrawRectangle(pen, left, y, right - left, rowH);
                g.DrawLine(pen, left + codeW, y, left + codeW, y + rowH);
                g.DrawLine(pen, quantityX, y, quantityX, y + rowH);
                g.DrawLine(pen, right - sourceW, y, right - sourceW, y + rowH);
                g.DrawString(code, f, Brushes.Black, new RectangleF(left + 1.5f, y, codeW - 3, rowH), nowrap);
                g.DrawString(name, f, Brushes.Black, new RectangleF(left + codeW + 1.5f, y, quantityX - left - codeW - 3, rowH), nowrap);
                g.DrawString(quantity, f, Brushes.Black, new RectangleF(quantityX + 1.5f, y, quantityW - 3, rowH), rightAligned);
                g.DrawString(source, f, Brushes.Black, new RectangleF(right - sourceW + 1.5f, y, sourceW - 3, rowH), nowrap);
                y += rowH;
            }
            Row("品號", "品名", "數量", "來源", bold);
            while (next < items.Count && y + rowH <= bottom)
            {
                var item = items[next++];
                Row(item.Code, item.Name, Quantity(item), item.SourceText, font);
            }
            e.HasMorePages = next < items.Count;
        };
        doc.Print();
        PrintWatch.Watch(doc.PrinterSettings.PrinterName, doc.DocumentName, 60);
        return pages;
    }
}
