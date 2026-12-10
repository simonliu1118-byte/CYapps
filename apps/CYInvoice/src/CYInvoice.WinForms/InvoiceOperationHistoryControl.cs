using System.Text.Json;
using System.Globalization;
using CYInvoice.Core;
using CYInvoice.Core.Amego;
using CYInvoice.Core.Invoicing;
using CYInvoice.Core.Storage;
using CYInvoice.Core.Cloud;

namespace CYInvoice.WinForms;

internal sealed class InvoiceOperationHistoryControl : UserControl
{
    internal const int VisibleRows = 5;
    private readonly NativeListViewHost listHost = new(fontSize: 10F, rowHeight: 22);
    private ListView list => listHost.List;
    private readonly int emptyFiveRowHeight;
    private LocalRepository? repository;
    private InvoiceRecord? loadedRecord;
    internal int FiveRowHeight => list.Items.Count > 0 ? listHost.HeightForRows(VisibleRows) : emptyFiveRowHeight;

    public InvoiceOperationHistoryControl()
    {
        Dock = DockStyle.Fill;
        Margin = Padding.Empty;
        list.MultiSelect = false;
        list.HideSelection = false;
        list.GridLines = true;
        list.HeaderStyle = ColumnHeaderStyle.Nonclickable;
        list.Columns.Add("類型", 76, HorizontalAlignment.Left);
        list.Columns.Add("日期", 100, HorizontalAlignment.Left);
        list.Columns.Add("摘要", 140, HorizontalAlignment.Left);
        // Measure native row geometry before attaching observers or loading history.
        // The blank measurement item is removed while the control is still hidden.
        list.Items.Add(new ListViewItem(string.Empty));
        try { emptyFiveRowHeight = listHost.HeightForRows(VisibleRows); }
        finally { list.Items.Clear(); }
        list.OwnerDraw = true;
        list.DrawColumnHeader += (_, eventArgs) => NativeListViewHost.DrawHeader(eventArgs, list.Font);
        list.DrawItem += (_, eventArgs) => { if (list.View != View.Details) eventArgs.DrawDefault = true; };
        list.DrawSubItem += DrawSubItem;
        list.ColumnWidthChanging += (_, eventArgs) =>
        {
            eventArgs.Cancel = true;
            eventArgs.NewWidth = list.Columns[eventArgs.ColumnIndex].Width;
        };
        list.ClientSizeChanged += (_, _) => LayoutColumns();
        list.DoubleClick += async (_, _) => await OpenSelectedAsync();
        Controls.Add(listHost);
    }

    public void LoadRecord(
        InvoiceRecord record,
        InvoiceVoidHandledReview? handledReview = null,
        IReadOnlyList<OfficialAllowanceObservation>? officialObservations = null,
        LocalRepository? repository = null)
    {
        this.repository = repository;
        loadedRecord = record;
        list.BeginUpdate();
        try
        {
            list.Items.Clear();
            if (record.InvoiceState == InvoiceStates.Voided && InvoiceOfficialMetadata.CancelDate(record) > 0)
            {
                var cancelText = InvoiceOfficialMetadata.CancelDateText(record);
                var parsed = handledReview is null
                    ? VoidOperationSessionCache.Parse(VoidOperationSessionCache.ReasonFor(record.InvoiceNumber))
                    : new ParsedVoidReason(
                        handledReview.RequesterEmployeeNo,
                        handledReview.ReviewerEmployeeNo,
                        handledReview.Reason);
                var row = NewRow("作廢", ShortDate(cancelText),
                    "已作廢(" + (parsed?.Reason ?? "原因未取得") + ")");
                row.Tag = new VoidHistoryItem(record.InvoiceNumber, cancelText, parsed,
                    EmployeeDisplayText.Format(repository, parsed?.UserEmployeeNo ?? "", handledReview?.RequesterName),
                    EmployeeDisplayText.Format(repository, parsed?.ReviewerEmployeeNo ?? "", handledReview?.ReviewerName));
                list.Items.Add(row);
            }

            var allowances = InvoiceAllowanceMetadata.ReadOfficial(record)
                .GroupBy(item => item.AllowanceNumber, StringComparer.OrdinalIgnoreCase).Select(group => group.First()).ToArray();
            foreach (var allowance in allowances)
            {
                var row = NewRow("折讓", FormatAllowanceDate(allowance.AllowanceDate),
                    AllowanceStatus(allowance));
                row.Tag = new AllowanceHistoryItem(record, allowance);
                list.Items.Add(row);
            }

            // Historical *observations* (not proof this app caused a POST).
            // A previously queried invoice may already be pruned normally:
            // the independent read-only audit remains in the same SQLite DB.
            foreach (var observation in (officialObservations ?? [])
                .Where(item => !allowances.Any(allowance => string.Equals(allowance.AllowanceNumber, item.AllowanceNumber, StringComparison.OrdinalIgnoreCase)))
                .GroupBy(item => item.AllowanceNumber, StringComparer.OrdinalIgnoreCase)
                .Select(group => group.OrderByDescending(item => item.AuditId).First()))
            {
                var snapshot = observation.Snapshot;
                var row = NewRow("折讓", FormatAllowanceDate(snapshot.AllowanceDate), AllowanceStatus(snapshot));
                row.Tag = observation;
                list.Items.Add(row);
            }
        }
        finally
        {
            list.EndUpdate();
            LayoutColumns();
        }
    }

    private static string AllowanceStatus(InvoiceAllowanceResult allowance) => allowance.CancelDate > 0 ? "已作廢" :
        allowance.InvoiceStatus == UploadStatuses.Complete ? "已完成" : "待核對";

    private async Task OpenSelectedAsync()
    {
        if (list.SelectedItems.Count != 1) return;
        switch (list.SelectedItems[0].Tag)
        {
            case OfficialAllowanceObservation observation:
                if (loadedRecord is not null)
                    await ShowAllowanceAsync(loadedRecord, observation.Snapshot, observation.ObservedUtc);
                break;
            case VoidHistoryItem item:
                using (var form = new VoidHistoryDetailForm(item)) form.ShowDialog(FindForm());
                break;
            case AllowanceHistoryItem item:
            {
                await ShowAllowanceAsync(item.Record, item.Allowance);
                break;
            }
        }
    }

    private async Task ShowAllowanceAsync(InvoiceRecord record, InvoiceAllowanceResult allowance, DateTimeOffset? observedUtc = null)
    {
        var local = repository ?? LocalRepository.Open(AppContext.BaseDirectory, new DpapiSecretProtector());
        IReadOnlyList<KeyValuePair<string,string>>? requestRows = null;
        var settings = local.Settings.LoadOrCreate();
        IReadOnlyList<BusinessDetailTable> requestTables=[];
        if (settings.CloudMode == CloudModes.CloudPreferred && settings.CloudIdentityProvider == "CYID")
        {
            var store=new InvoiceSyncIssueStore(local.DataDirectory);
            var account=record.Environment+"|"+record.SellerInvoice;
            var saved=store.CloudDetailForNumber(account,allowance.AllowanceNumber);
            requestRows=saved?.Projection.DetailRows; requestTables=saved?.Projection.Tables??[];
            var voidRows=store.CloudDetailForNumber(account,allowance.AllowanceNumber,"void")?.Projection.DetailRows;
            using var http = new HttpClient(new HttpClientHandler { AllowAutoRedirect = false });
            var api = new CloudAllowanceClient(http, new Uri(settings.CloudBaseUrl), local.Settings.CloudDeviceToken(settings), local.DataDirectory);
            try {
                var detail=await api.ViewHistoryAsync(allowance.AllowanceNumber,record.InvoiceNumber,Environments.ToCloud(record.Environment));
                if(detail is not null){store.SaveCloudDetail(account,detail);requestRows=detail.Rows;requestTables=detail.Tables;}
                var voidId=CloudAllowanceClient.OriginalVoidApplicationId(settings.CloudWorkspaceId,Environments.ToCloud(record.Environment),allowance.AllowanceNumber);
                var returned=await api.ViewAsync(voidId,true);
                if(returned is not null){
                    store.SaveCloudDetail(account,returned);
                    voidRows=returned.Rows;
                }
            } catch (Exception error)
        {
            CYInvoice.Core.Storage.IssueDiagnosticLog.RecordProblem(error,"InvoiceOperationHistoryControl");
                IssueDiagnosticLog.RecordCloud(local.DataDirectory,"history","read_failed","history-"+Guid.NewGuid().ToString("N"),error:error);
                requestRows=(requestRows??[]).Append(new("讀取狀態","最新申請資料暫未取得，保留已知歷程")).ToArray();
            }
            if(voidRows is not null)requestRows=(requestRows??[]).Concat(voidRows.Where(row=>row.Key is "申請員工" or "申請時間" or "作廢原因" or "覆核主管" or "核准時間" or "處理狀態" or "退回原因" or "退回主管" or "退回者" or "退回時間")
                .Select(row=>new KeyValuePair<string,string>(row.Key.StartsWith("作廢",StringComparison.Ordinal)?row.Key:"作廢"+row.Key,row.Value))).ToArray();
        }
        if (IsDisposed) return;
        using var form = new AllowanceHistoryDetailForm(record, allowance, local, requestRows, observedUtc,requestTables);
        form.ShowDialog(FindForm());
    }

    private void LayoutColumns()
    {
        if (list.ClientSize.Width <= 0) return;
        var typeWidth = Math.Max(76, TextRenderer.MeasureText("類型", list.Font).Width + 24);
        var dateWidth = TextRenderer.MeasureText("2026/09/08", list.Font).Width + 14;
        list.Columns[0].Width = typeWidth;
        list.Columns[1].Width = dateWidth;
        list.Columns[2].Width = Math.Max(60, list.ClientSize.Width - typeWidth - dateWidth - 4);
    }

    private void DrawSubItem(object? sender, DrawListViewSubItemEventArgs eventArgs)
    {
        if (eventArgs.SubItem is null || eventArgs.Item is null) return;
        var background = eventArgs.Item.Selected ? SystemColors.Highlight : eventArgs.SubItem.BackColor;
        var foreground = eventArgs.Item.Selected ? SystemColors.HighlightText : eventArgs.SubItem.ForeColor;
        using (var brush = new SolidBrush(background))
            eventArgs.Graphics.FillRectangle(brush, eventArgs.Bounds);
        TextRenderer.DrawText(eventArgs.Graphics, eventArgs.SubItem.Text, list.Font,
            Rectangle.Inflate(eventArgs.Bounds, -5, 0), foreground,
            TextFormatFlags.VerticalCenter | TextFormatFlags.SingleLine | TextFormatFlags.EndEllipsis | TextFormatFlags.NoPrefix);
        using var pen = new Pen(Color.FromArgb(190, 190, 190));
        eventArgs.Graphics.DrawLine(pen, eventArgs.Bounds.Right - 1, eventArgs.Bounds.Top,
            eventArgs.Bounds.Right - 1, eventArgs.Bounds.Bottom);
        eventArgs.Graphics.DrawLine(pen, eventArgs.Bounds.Left, eventArgs.Bounds.Bottom - 1,
            eventArgs.Bounds.Right, eventArgs.Bounds.Bottom - 1);
    }

    private static ListViewItem NewRow(string type, string date, string summary)
    {
        var row = new ListViewItem(type);
        row.SubItems.Add(date);
        row.SubItems.Add(summary);
        return row;
    }

    internal static void VerifySmokeFiveRows()
    {
        using var host = new Form { ClientSize = new Size(320, 180), ShowInTaskbar = false };
        using var history = new InvoiceOperationHistoryControl();
        host.Controls.Add(history);
        host.Show();
        host.ClientSize = new Size(320, history.FiveRowHeight);
        var list = history.list;
        var listHost = history.listHost;
        var original = list.Items.Cast<ListViewItem>().ToArray();
        try
        {
            foreach (var count in new[] { 0, 1, 5, 8 })
            {
                list.Items.Clear();
                for (var index = 0; index < count; index++)
                    list.Items.Add(NewRow("折讓", "2026/10/09", "合成測試"));
                Application.DoEvents();
                if (listHost.VisibleRowCapacity() != VisibleRows || !listHost.UsesOnlyNativeScrollBar ||
                    (count > VisibleRows && !listHost.VerticalScrollVisible))
                    throw new InvalidOperationException($"History viewport: items={count}, capacity={listHost.VisibleRowCapacity()}, height={history.Height}, scroll={listHost.VerticalScrollVisible}; expected five rows and native scrolling above five items.");
            }
            var record = new InvoiceRecord { InvoiceNumber = "AB12345678" };
            var pending = new InvoiceAllowanceResult("D0401", 1, 2, "A20261019001", "20261019", "5", "100");
            var complete = pending with { InvoiceStatus = UploadStatuses.Complete };
            var observations = new[] {
                new OfficialAllowanceObservation(1, record.InvoiceNumber, pending.AllowanceNumber, pending, DateTimeOffset.UtcNow),
                new OfficialAllowanceObservation(2, record.InvoiceNumber, complete.AllowanceNumber, complete, DateTimeOffset.UtcNow)
            };
            history.LoadRecord(record, officialObservations: observations);
            if (list.Items.Count != 1 || list.Items[0].Text != "折讓" || list.Items[0].SubItems[2].Text != "已完成")
                throw new InvalidOperationException("同張折讓的多次官方快照只能顯示一列最新狀態。");
            InvoiceAllowanceMetadata.ApplyQuery(record, [complete]);
            history.LoadRecord(record, officialObservations: observations);
            if (list.Items.Count != 1 || list.Items[0].SubItems[2].Text != "已完成")
                throw new InvalidOperationException("完成折讓不能重複列出官方查證快照。");
        }
        finally
        {
            list.Items.Clear();
            list.Items.AddRange(original);
        }
    }

    private static string ShortDate(string value)
    {
        if (value.Length >= 10) return value[..10];
        return value;
    }

    internal static string FormatAllowanceDate(string value)
    {
        value = (value ?? string.Empty).Trim();
        if (value.Length == 8 && value.All(char.IsAsciiDigit))
            return value[..4] + "/" + value.Substring(4, 2) + "/" + value.Substring(6, 2);
        return value;
    }

    internal static string InclusiveAmount(InvoiceAllowanceResult allowance)
    {
        try
        {
            return FixedDecimal.Add(FixedDecimal.Parse(allowance.TotalAmount), FixedDecimal.Parse(allowance.TaxAmount)).ToString();
        }
        catch (Exception error) when (error is FormatException or OverflowException)
        {
            CYInvoice.Core.Storage.IssueDiagnosticLog.RecordProblem(error,"InvoiceOperationHistoryControl");
            return "?";
        }
    }

    internal void VerifySmokeVoidNames()
    {
        var item = list.Items.Cast<ListViewItem>().Select(x => x.Tag).OfType<VoidHistoryItem>().Single();
        using var detail = new VoidHistoryDetailForm(item);
        static IEnumerable<Control> Descendants(Control control) => control.Controls.Cast<Control>()
            .SelectMany(child => new[] { child }.Concat(Descendants(child)));
        var labels = Descendants(detail).OfType<Label>().Select(x => x.Text).ToArray();
        if (!labels.Contains("3002 測試申請員工") || !labels.Contains("0001 測試核准管理員"))
            throw new InvalidOperationException("作廢歷程彈窗遺失申請或核准姓名。");
    }

    internal sealed record VoidHistoryItem(string InvoiceNumber, string CancelDate, ParsedVoidReason? ParsedReason,
        string? RequesterDisplay = null, string? ReviewerDisplay = null);
    internal sealed record AllowanceHistoryItem(InvoiceRecord Record, InvoiceAllowanceResult Allowance);


}

internal sealed class VoidHistoryDetailForm : Form
{
    public VoidHistoryDetailForm(InvoiceOperationHistoryControl.VoidHistoryItem item)
    {
        Text = "作廢詳細資訊";
        StartPosition = FormStartPosition.CenterParent;
        ClientSize = new Size(430, 290);
        FormBorderStyle = FormBorderStyle.FixedDialog;
        MaximizeBox = false;
        MinimizeBox = false;
        ShowInTaskbar = false;
        ShowIcon = false;
        Font = new Font("Microsoft JhengHei UI", 10F);

        var rows = new List<KeyValuePair<string, string>>
        {
            new("發票號碼", item.InvoiceNumber),
            new("作廢時間", item.CancelDate),
        };
        rows.Add(new("操作使用者", item.RequesterDisplay ?? EmployeeDisplayText.Format(null, item.ParsedReason?.UserEmployeeNo ?? "")));
        rows.Add(new("覆核管理員", item.ReviewerDisplay ?? EmployeeDisplayText.Format(null, item.ParsedReason?.ReviewerEmployeeNo ?? "")));
        rows.Add(new("作廢原因", item.ParsedReason?.Reason is { Length: > 0 } reason ? reason : "本次資料未取得"));
        Build(rows);
    }

    private void Build(IReadOnlyList<KeyValuePair<string, string>> rows)
    {
        var body = HistoryDetailLayout(rows, Font);
        var close = UiControls.StandardButton("關閉");
        close.Width = 90;
        close.DialogResult = DialogResult.OK;
        var actions = CenteredActions(close);
        var root = new TableLayoutPanel { Dock = DockStyle.Fill, RowCount = 2, Padding = new Padding(12) };
        root.RowStyles.Add(new RowStyle(SizeType.Percent, 100));
        root.RowStyles.Add(new RowStyle(SizeType.Absolute, 42));
        root.Controls.Add(body, 0, 0);
        root.Controls.Add(actions, 0, 1);
        Controls.Add(root);
        AcceptButton = close;
        CancelButton = close;
    }

    internal static Panel HistoryDetailLayout(IReadOnlyList<KeyValuePair<string, string>> rows, Font font, int valueWidth = 220)
    {
        var table = new TableLayoutPanel { Dock = DockStyle.Top, AutoSize = true, ColumnCount = 2, RowCount = 0, Margin = Padding.Empty };
        table.ColumnStyles.Add(new ColumnStyle(SizeType.Absolute, 96));
        table.ColumnStyles.Add(new ColumnStyle(SizeType.AutoSize));
        foreach (var row in rows)
        {
            var index = table.RowCount++;
            table.RowStyles.Add(new RowStyle(SizeType.AutoSize));
            table.Controls.Add(new Label { Text = row.Key, AutoSize = true, Font = new Font(font, FontStyle.Bold), ForeColor = Color.DimGray, Margin = new Padding(0, 5, 8, 5) }, 0, index);
            table.Controls.Add(new Label { Text = row.Value, AutoSize = true, MaximumSize = new Size(valueWidth, 0), Margin = new Padding(0, 5, 0, 5) }, 1, index);
        }
        var panel = new Panel { Dock = DockStyle.Fill, AutoScroll = true, BorderStyle = BorderStyle.FixedSingle, Padding = new Padding(10), BackColor = Color.White };
        panel.Controls.Add(table);
        return panel;
    }

    internal static FlowLayoutPanel CenteredActions(params Button[] buttons)
    {
        var panel = new FlowLayoutPanel { Dock = DockStyle.Fill, FlowDirection = FlowDirection.LeftToRight, WrapContents = false, Margin = Padding.Empty };
        foreach (var button in buttons) panel.Controls.Add(button);
        panel.SizeChanged += (_, _) =>
        {
            var width = panel.Controls.Cast<Control>().Sum(control => control.Width + control.Margin.Horizontal);
            panel.Padding = new Padding(Math.Max(0, (panel.ClientSize.Width - width) / 2), 4, 0, 0);
        };
        return panel;
    }
}

internal sealed class AllowanceHistoryDetailForm : Form
{
    private readonly InvoiceRecord record;
    private readonly InvoiceAllowanceResult allowance;
    private readonly LocalRepository repository;
    private readonly AllowancePdfService pdfService;
    private readonly EmployeeAllowanceVoidWorkflowService voidWorkflow;
    private readonly Button viewPdf = UiControls.StandardButton("檢視 PDF");
    private readonly Button voidAllowance = UiControls.DangerButton("折讓作廢");
    private readonly bool canVoid;
    private bool busy;

    public AllowanceHistoryDetailForm(
        InvoiceRecord record,
        InvoiceAllowanceResult allowance,
        LocalRepository repository,
        IReadOnlyList<KeyValuePair<string,string>>? requestRows = null,
        DateTimeOffset? observedUtc = null, IReadOnlyList<BusinessDetailTable>? requestTables = null)
    {
        this.record = record ?? throw new ArgumentNullException(nameof(record));
        this.allowance = allowance ?? throw new ArgumentNullException(nameof(allowance));
        this.repository = repository ?? throw new ArgumentNullException(nameof(repository));
        pdfService = new AllowancePdfService(repository);
        voidWorkflow = new EmployeeAllowanceVoidWorkflowService(repository);
        canVoid = allowance.InvoiceStatus == UploadStatuses.Complete && allowance.CancelDate == 0;

        Text = "折讓詳細資訊";
        StartPosition = FormStartPosition.CenterParent;
        ClientSize = new Size(840, 700);
        MinimumSize = new Size(720,500);
        FormBorderStyle = FormBorderStyle.Sizable;
        MaximizeBox = true;
        MinimizeBox = false;
        ShowInTaskbar = false;
        ShowIcon = false;
        Font = new Font("Microsoft JhengHei UI", 10F);

        var rows = new List<KeyValuePair<string, string>>
        {
            new("折讓單號", allowance.AllowanceNumber),
            new("折讓日期", InvoiceOperationHistoryControl.FormatAllowanceDate(allowance.AllowanceDate)),
            new("狀態", allowance.CancelDate > 0 ? "已作廢" : allowance.InvoiceStatus == UploadStatuses.Complete ? "已完成" : "待核對"),
            new("未稅金額", Money(allowance.TotalAmount)),
            new("稅額", Money(allowance.TaxAmount)),
            new("含稅總額", Money(InvoiceOperationHistoryControl.InclusiveAmount(allowance))),
        };
        if (requestRows is not null) rows.AddRange(requestRows);
        else
        {
            var review = new EmployeeAllowanceWorkflowService(repository).HandledReviewFor(record);
            var matched = review is not null && string.Equals(review.ConfirmedAllowanceNumber, allowance.AllowanceNumber, StringComparison.OrdinalIgnoreCase);
            rows.Add(new("申請員工", EmployeeDisplayText.Format(repository, matched ? review!.RequesterEmployeeNo : "", matched ? review!.RequesterName : null)));
            rows.Add(new("覆核主管", EmployeeDisplayText.Format(repository, matched ? review!.LocalApproverEmployeeNo : "", matched ? review!.LocalApproverName : null)));
            rows.Add(new("折讓原因", matched ? review!.Reason : "未取得對應申請"));
            if(matched&&review!.DraftItems is { } draft)requestTables=[..requestTables??[],AllowanceDetailPresentation.Draft(draft)];
        }
        if(repository.IdentityProvider.Kind==IdentityProviderKind.Local&&record.ExtensionData is { } metadata) {
            var voidReview=metadata.Where(entry=>entry.Key.StartsWith("cyinvoice_allowance_void_handled_",StringComparison.Ordinal))
                .Select(entry=>entry.Value.Deserialize<InvoiceAllowanceVoidManualReview>()).Where(review=>review?.AllowanceNumber==allowance.AllowanceNumber)
                .OrderByDescending(review=>review!.RequestedUtc).FirstOrDefault();
            if(voidReview is not null) {
                rows.AddRange([new("作廢申請員工",EmployeeDisplayText.Format(repository,voidReview.RequesterEmployeeNo,voidReview.RequesterName)),
                    new("作廢申請時間",voidReview.RequestedUtc.ToLocalTime().ToString("yyyy/MM/dd HH:mm:ss")),new("作廢原因",voidReview.Reason),
                    new("作廢覆核主管",EmployeeDisplayText.Format(repository,voidReview.ReviewerEmployeeNo,voidReview.ReviewerName)),
                    new("作廢核准時間",voidReview.ApprovedUtc?.ToLocalTime().ToString("yyyy/MM/dd HH:mm:ss")??"未取得")]);
                if(voidReview.ReturnedUtc is { } returned){rows.Add(new("作廢退回原因",voidReview.ReturnReason));rows.Add(new("作廢退回時間",returned.ToLocalTime().ToString("yyyy/MM/dd HH:mm:ss")));}
            }
        }
        rows.Add(new("官方類型", allowance.InvoiceType));
        rows.Add(new("官方狀態碼", allowance.InvoiceStatus.ToString(CultureInfo.InvariantCulture)));
        rows.Add(new("官方作廢日期", allowance.CancelDate > 0 ? allowance.CancelDate.ToString(CultureInfo.InvariantCulture) : "尚未觀察到"));
        if (observedUtc is { } observed)
            rows.Add(new("系統查證時間", observed.ToLocalTime().ToString("yyyy/MM/dd HH:mm:ss", CultureInfo.InvariantCulture)));
        var data=AllowanceDetailPresentation.Build(record,rows,requestTables??[]);
        var body=new AllowanceDetailControl(data.Fields,data.Tables);
        var close = UiControls.StandardButton("關閉");
        close.Width = 90;
        close.DialogResult = DialogResult.OK;
        viewPdf.Width = 100;
        voidAllowance.Width = 100;
        voidAllowance.Enabled = canVoid;
        viewPdf.Click += async (_, _) => await ViewPdfAsync();
        voidAllowance.Click += async (_, _) => await RequestVoidAsync();

        var root = new TableLayoutPanel { Dock = DockStyle.Fill, RowCount = 2, Padding = new Padding(12) };
        root.RowStyles.Add(new RowStyle(SizeType.Percent, 100));
        root.RowStyles.Add(new RowStyle(SizeType.Absolute, 42));
        root.Controls.Add(body, 0, 0);
        root.Controls.Add(VoidHistoryDetailForm.CenteredActions(viewPdf, voidAllowance, close), 0, 1);
        Controls.Add(root);
        AcceptButton = close;
        CancelButton = close;
    }

    private async Task ViewPdfAsync()
    {
        if (busy) return;
        var styles = AllowancePdfStyles.Official
            .Select(style => new InvoicePdfStyle(style.Code, style.Name))
            .ToArray();
        using var selector = new PdfStyleSelectionForm(styles, "折讓單", "檢視");
        if (selector.ShowDialog(this) != DialogResult.OK || selector.SelectedStyle is null) return;

        SetBusy(true, "取得 PDF 中…");
        try
        {
            var document = await pdfService.GetAsync(allowance.AllowanceNumber, selector.SelectedStyle.Code);
            using var viewer = new InvoicePdfViewerForm(document, Path.Combine(repository.CacheDirectory, "WebView2"));
            viewer.ShowDialog(this);
        }
        catch (Exception error)
        {
            CYInvoice.Core.Storage.IssueDiagnosticLog.RecordProblem(error,"InvoiceOperationHistoryControl");
            MessageBox.Show(this, error.Message, "取得折讓 PDF 失敗", MessageBoxButtons.OK, MessageBoxIcon.Error);
        }
        finally
        {
            if (!IsDisposed) SetBusy(false, "檢視 PDF");
        }
    }

    private async Task RequestVoidAsync()
    {
        if (busy) return;
        using var request = new AllowanceVoidRequestForm();
        if (request.ShowDialog(this) != DialogResult.OK) return;

        SetBusy(true, "申請中…");
        try
        {
            var result = await voidWorkflow.SubmitAsync(
                record,
                allowance.AllowanceNumber,
                request.EmployeeNo,
                request.Password,
                request.Reason);
            MessageBox.Show(
                this,
                result.AlreadyQueued
                    ? result.Message
                    : "折讓作廢申請已建立。\n\n請通知管理員查看並完成操作。",
                "折讓作廢人工處理",
                MessageBoxButtons.OK,
                MessageBoxIcon.Information);
        }
        catch (EmployeeVoidAuthenticationDelayException error)
        {
            CYInvoice.Core.Storage.IssueDiagnosticLog.RecordProblem(error,"InvoiceOperationHistoryControl");
            MessageBox.Show(this, error.Message, "驗證暫停", MessageBoxButtons.OK, MessageBoxIcon.Warning);
        }
        catch (InvalidOperationException error) when (error.Message == "員工編號或密碼錯誤")
        {
            CYInvoice.Core.Storage.IssueDiagnosticLog.RecordProblem(error,"InvoiceOperationHistoryControl");
            MessageBox.Show(this, error.Message, "驗證失敗", MessageBoxButtons.OK, MessageBoxIcon.Warning);
        }
        catch (Exception error)
        {
            CYInvoice.Core.Storage.IssueDiagnosticLog.RecordProblem(error,"InvoiceOperationHistoryControl");
            MessageBox.Show(this, error.Message, "折讓作廢申請未完成", MessageBoxButtons.OK, MessageBoxIcon.Error);
        }
        finally
        {
            if (!IsDisposed) SetBusy(false, "檢視 PDF");
        }
    }

    private void SetBusy(bool value, string viewText)
    {
        busy = value;
        viewPdf.Enabled = !value;
        voidAllowance.Enabled = !value && canVoid;
        viewPdf.Text = value ? viewText : "檢視 PDF";
        if (!value) voidAllowance.Text = "折讓作廢";
    }

    private static string Money(string value)
    {
        try { return MoneyFormatter.Decimal(FixedDecimal.Parse(value).ToString()); }
        catch (Exception error) when (error is FormatException or OverflowException)
        {
            CYInvoice.Core.Storage.IssueDiagnosticLog.RecordProblem(error,"InvoiceOperationHistoryControl"); return value; }
    }
}
