using System.Globalization;
using System.Text.Json;
using CYInvoice.Core;
using CYInvoice.Core.Amego;
using CYInvoice.Core.Cloud;
using CYInvoice.Core.Invoicing;
using CYInvoice.Core.Storage;

namespace CYInvoice.WinForms;

internal sealed class SyncIssuesForm : Form
{
    internal const string ReadStateScope = "upload-issues-read";
    private static readonly int[] DefaultWidths = [145, 130, 110, 150, 0, 90];

    private readonly bool processing;
    private readonly List<CloudWorkItemSummary> cloudWorkItems = [];
    private readonly CancellationTokenSource lifetime = new();
    private readonly Button moreWorkItems = UiControls.StandardButton("載入更多");
    private CloudWorkItemCursor? nextWorkItemCursor;
    private Settings? cloudReadSettings;
    private string cloudReadNotice = string.Empty;
    private string allowanceReadNotice = string.Empty;
    private readonly LocalRepository repository;
    private readonly InvoiceSyncIssueStore issueStore;
    private readonly InvoiceSyncStateStore stateStore;
    private readonly FailedInvoiceRecordStore failedStore;
    private readonly EmployeeVoidWorkflowService voidWorkflow;
    private readonly EmployeeAllowanceWorkflowService allowanceWorkflow;
    private readonly EmployeeAllowanceVoidWorkflowService allowanceVoidWorkflow;
    private readonly InvoiceAdministrativeClosureService administrativeClosure;
    private readonly string accountKey;
    private DateTimeOffset? lastRead;
    private bool manualReviewBusy;
    private bool settingColumnWidths;
    private readonly ToolTip contentToolTip = new();
    private string visibleToolTip = string.Empty;

    private readonly bool startupSmokeTest;
    private const int MaximumVisibleRows = 12;
    private readonly NativeListViewHost listHost = new(fontSize: 10F, rowHeight: 22);
    private ListView list => listHost.List;
    private readonly Panel body = new() { Dock = DockStyle.Fill, Margin = Padding.Empty };
    private readonly Label empty = new()
    {
        Text = "無資料", Dock = DockStyle.Fill, TextAlign = ContentAlignment.MiddleCenter,
        ForeColor = Color.DimGray, BorderStyle = BorderStyle.FixedSingle, Margin = Padding.Empty,
    };
    private TableLayoutPanel root = null!;
    private readonly Label summary = new()
    {
        AutoSize = true,
        ForeColor = Color.DimGray,
        Anchor = AnchorStyles.Left,
    };
    private readonly Button deleteFailed = UiControls.StandardButton("刪除勾選");
    private readonly Button clearFailed = UiControls.StandardButton("清除開立失敗紀錄");
    private readonly Button reportCrossDevice = UiControls.StandardButton("回報跨機");

    private readonly Panel loading = new() { Dock=DockStyle.Fill, BackColor=Color.White, Visible=false };
    private bool loadingRows;

    private void SetLoading(bool value)
    {
        loadingRows=value;
        if (!value) ReloadAll();
        loading.Visible=value;
        if (value) { loading.BringToFront(); summary.Text="載入中…"; }
        listHost.Visible=!value && list.Items.Count>0;
        empty.Visible=!value && list.Items.Count==0;
        list.Enabled=!value;
    }

    public SyncIssuesForm(LocalRepository repository, bool processing = false, bool startupSmokeTest = false)
    {
        this.processing = processing;
        this.startupSmokeTest = startupSmokeTest;
        this.repository = repository ?? throw new ArgumentNullException(nameof(repository));
        issueStore = new InvoiceSyncIssueStore(repository.DataDirectory);
        stateStore = new InvoiceSyncStateStore(repository.DataDirectory);
        failedStore = new FailedInvoiceRecordStore(repository.DataDirectory);
        voidWorkflow = new EmployeeVoidWorkflowService(repository);
        allowanceWorkflow = new EmployeeAllowanceWorkflowService(repository);
        allowanceVoidWorkflow = new EmployeeAllowanceVoidWorkflowService(repository);
        administrativeClosure = new InvoiceAdministrativeClosureService(repository);
        accountKey = CurrentAccountKey();
        lastRead = stateStore.LastSuccess(accountKey, ReadStateScope);

        Text = processing ? "處理中" : "上傳問題";
        StartPosition = FormStartPosition.CenterParent;
        MinimumSize = new Size(900, 0);
        FormBorderStyle = FormBorderStyle.FixedDialog;
        MaximizeBox = false;
        MinimizeBox = false;
        ClientSize = new Size(960, 520);
        Font = new Font("Microsoft JhengHei UI", 10F);
        BackColor = Color.White;
        ShowIcon = false;

        BuildLayout();
        if (!processing) MarkVisibleIssuesRead();
        if (processing && !startupSmokeTest) SetLoading(true);
        ReloadAll();
        Shown += async (_, _) =>
        {
            FitToRows();
            if (!startupSmokeTest) await RefreshQueueAsync(reset: true, synchronize: true);
        };
        FormClosing += (_, _) => lifetime.Cancel();
    }

    private void BuildLayout()
    {
        list.CheckBoxes = !processing;
        list.MultiSelect = true;
        list.HideSelection = false;
        list.GridLines = true;
        list.HeaderStyle = ColumnHeaderStyle.Nonclickable;
        ConfigureList();
        var reload = UiControls.StandardButton("重新整理");
        reload.Click += async (_, _) =>
        {
            if (manualReviewBusy) return;
            await RefreshQueueAsync(reset: true, synchronize: true);
        };
        reportCrossDevice.Click += async (_, _) => await ReportCrossDeviceAsync();
        list.DoubleClick += async (_, _) => await ShowSelectedIssueDetailsAsync();
        list.ItemCheck += (_, eventArgs) =>
        {
            if (eventArgs.Index < 0 || eventArgs.Index >= list.Items.Count) return;
            if (eventArgs.NewValue == CheckState.Checked && (processing || list.Items[eventArgs.Index].Tag is not InvoiceRecord))
                eventArgs.NewValue = CheckState.Unchecked;
        };
        list.ItemChecked += (_, _) => BeginInvoke((Action)UpdateFailedButtons);
        list.SelectedIndexChanged += (_, _) => { UpdateCrossDeviceButton();  };
        list.ClientSizeChanged += (_, _) => LayoutColumns();
        list.ColumnWidthChanging += (_, eventArgs) =>
        {
            if (settingColumnWidths) return;
            eventArgs.Cancel = true;
            eventArgs.NewWidth = list.Columns[eventArgs.ColumnIndex].Width;
        };
        list.MouseMove += ShowClippedContentToolTip;
        list.MouseLeave += (_, _) => ClearContentToolTip();

        deleteFailed.Enabled = false;
        deleteFailed.Click += (_, _) => DeleteCheckedFailed();
        clearFailed.Enabled = false;
        clearFailed.Click += (_, _) => ClearAllFailed();

        var close = UiControls.StandardButton("關閉");
        close.Click += (_, _) => Close();

        var header = new TableLayoutPanel { Dock = DockStyle.Fill, ColumnCount = 4, Margin = Padding.Empty };
        header.ColumnStyles.Add(new ColumnStyle(SizeType.Percent, 100));
        header.ColumnStyles.Add(new ColumnStyle(SizeType.AutoSize));
        header.ColumnStyles.Add(new ColumnStyle(SizeType.AutoSize));
        header.ColumnStyles.Add(new ColumnStyle(SizeType.AutoSize));
        header.Controls.Add(summary, 0, 0);
        reportCrossDevice.Margin = new Padding(0, 0, 6, 0);
        header.Controls.Add(reportCrossDevice, 1, 0);
        reload.Anchor = AnchorStyles.Right | AnchorStyles.Top;
        header.Controls.Add(reload, 3, 0);

        var bottom = new TableLayoutPanel { Dock = DockStyle.Fill, ColumnCount = 2, Margin = Padding.Empty };
        bottom.ColumnStyles.Add(new ColumnStyle(SizeType.Percent, 100));
        bottom.ColumnStyles.Add(new ColumnStyle(SizeType.AutoSize));
        var failedActions = new FlowLayoutPanel
        {
            Dock = DockStyle.Fill,
            FlowDirection = FlowDirection.LeftToRight,
            WrapContents = false,
            Margin = Padding.Empty,
            Padding = new Padding(0, 4, 0, 0),
        };
        if (!processing)
        {
            failedActions.Controls.Add(deleteFailed);
            failedActions.Controls.Add(clearFailed);
        }
        else
        {
            moreWorkItems.Visible = false;
            moreWorkItems.Click += async (_, _) => await RefreshQueueAsync(reset: false);
            failedActions.Controls.Add(moreWorkItems);
            var menu = new ContextMenuStrip();
            menu.Items.Add("依工作項目 ID 查回", null, async (_, _) => await LookupCloudWorkItemAsync());
            menu.Opening += (_, eventArgs) => eventArgs.Cancel = !CanReadCloudWorkItems(repository.Settings.LoadOrCreate());
            list.ContextMenuStrip = menu;
            empty.ContextMenuStrip = menu;
        }
        close.Anchor = AnchorStyles.Top | AnchorStyles.Right;
        close.Margin = new Padding(0, 4, 0, 0);
        bottom.Controls.Add(failedActions, 0, 0);
        bottom.Controls.Add(close, 1, 0);

        root = new TableLayoutPanel
        {
            Dock = DockStyle.Fill,
            ColumnCount = 1,
            RowCount = 3,
            Padding = new Padding(12),
            Tag = "upload-issues-root",
        };
        root.RowStyles.Add(new RowStyle(SizeType.Absolute, 38));
        root.RowStyles.Add(new RowStyle(SizeType.Percent, 100));
        root.RowStyles.Add(new RowStyle(SizeType.Absolute, 44));
        root.Controls.Add(header, 0, 0);
        body.Controls.Add(listHost);
        body.Controls.Add(empty);
        loading.Controls.Add(new ProgressBar { Dock=DockStyle.Top, Height=8, Style=ProgressBarStyle.Marquee, MarqueeAnimationSpeed=25 });
        loading.Controls.Add(new Label { Text="正在載入待辦…", Dock=DockStyle.Fill, TextAlign=ContentAlignment.MiddleCenter });
        body.Controls.Add(loading);
        root.Controls.Add(body, 0, 1);
        root.Controls.Add(bottom, 0, 2);
        Controls.Add(root);
        Resize += (_, _) => LayoutColumns();
    }

    private static bool CanReadCloudWorkItems(Settings value) =>
        value.CloudMode != CloudModes.LocalOnly && value.CloudIdentityProvider == "CYID" &&
        value.CloudEmployeeAuthorityReady && value.CloudWorkspaceId.Length != 0 && value.CloudDeviceId.Length != 0;

    private bool SameWorkItemScope(Settings requested) =>
        ServiceConnectivity.SameCloudScope(requested, repository.Settings.LoadOrCreate());

    internal void ApplyAllowanceSyncResult(ServiceConnectionState state)
    {
        if (IsDisposed || lifetime.IsCancellationRequested) return;
        allowanceReadNotice = state.CloudRequired && !state.CloudAvailable ? "待核准折讓未能更新" : string.Empty;
        if (!manualReviewBusy) ReloadAll();
    }

    private void ClearCloudWorkItems(string notice)
    {
        cloudWorkItems.Clear();
        cloudReadSettings = null;
        nextWorkItemCursor = null;
        cloudReadNotice = notice;
    }

    private async Task RefreshQueueAsync(bool reset, bool synchronize = false)
    {
        if ((!processing && !synchronize) || manualReviewBusy || lifetime.IsCancellationRequested || !reset && nextWorkItemCursor is null) return;
        var requested = repository.Settings.LoadOrCreate();
        if (!CanReadCloudWorkItems(requested))
        {
            allowanceReadNotice = string.Empty;
            ClearCloudWorkItems(string.Empty);
            SetLoading(false);
            return;
        }
        if (!reset && cloudReadSettings is not null && !SameWorkItemScope(cloudReadSettings))
        {
            ClearCloudWorkItems("雲端待辦需重新確認");
            ReloadAll();
            return;
        }
        var cursor = reset ? null : nextWorkItemCursor;
        if (processing && reset) ClearCloudWorkItems("讀取雲端待辦中");
        SetManualReviewBusy(true);
        SetLoading(true);
        var checkingAllowances = synchronize;
        try
        {
            if (synchronize)
            {
                allowanceReadNotice = string.Empty;
                var state = await repository.Connections.CheckAsync(lifetime.Token);
                if (!state.CloudAvailable && SameWorkItemScope(requested)) allowanceReadNotice = "待核准折讓未能更新";
                checkingAllowances = false;
            }
            if (!processing || IsDisposed || lifetime.IsCancellationRequested || !SameWorkItemScope(requested)) return;
            using var http = new HttpClient(new HttpClientHandler { AllowAutoRedirect = false });
            var client = new CloudWorkItemClient(http, new Uri(requested.CloudBaseUrl),
                repository.Settings.CloudDeviceToken(requested), requested.CloudWorkspaceId);
            var page = await client.ListAsync(limit: 20, cursor: cursor, cancellationToken: lifetime.Token);
            if (IsDisposed || lifetime.IsCancellationRequested) return;
            if (!SameWorkItemScope(requested))
            {
                ClearCloudWorkItems("雲端待辦需重新確認");
                return;
            }
            cloudReadSettings = requested;
            foreach (var item in page.Items)
            {
                cloudWorkItems.RemoveAll(previous => previous.ItemId == item.ItemId);
                cloudWorkItems.Add(item);
            }
            nextWorkItemCursor = page.NextCursor;
            cloudReadNotice = page.NextCursor is null ? string.Empty : "尚有待辦可載入";
        }
        catch (OperationCanceledException diagnosticError1) when (lifetime.IsCancellationRequested)
        {
            CYInvoice.Core.Storage.IssueDiagnosticLog.RecordProblem(diagnosticError1,"SyncIssuesForm"); }
        catch (Exception error)
        {
            CYInvoice.Core.Storage.IssueDiagnosticLog.RecordProblem(error,"SyncIssuesForm");
            if (checkingAllowances) allowanceReadNotice = "待核准折讓未能更新";
            ClearCloudWorkItems(error is CloudApiException api ? api.Code switch {
                "WORK_ITEMS_NOT_READY" => "雲端待辦尚未啟用",
                "INVALID_LOGIN_REQUEST" or "EMPLOYEE_AUTH_REQUIRED" => "雲端待辦功能待更新",
                "ACCESS_DENIED" => "雲端待辦讀取權限不足",
                "DEVICE_INVALID" => "目前裝置授權已失效",
                _ => "雲端待辦讀取失敗，請重新整理",
            } : "雲端待辦讀取失敗，請重新整理");
        }
        finally
        {
            if (!IsDisposed && !lifetime.IsCancellationRequested)
            {
                SetManualReviewBusy(false);
                SetLoading(false);
            }
        }
    }


    private async Task ShowCloudWorkItemDetailsAsync(CloudWorkItemSummary item)
    {
        using var login = new EmployeeAdminLoginForm(repository, requireOnline: true);
        if (login.ShowDialog(this) != DialogResult.OK) return;
        using var detail = new ManualReviewDetailForm("跨機待辦詳情", [
            new("建立時間", item.CreatedAtUtc.ToLocalTime().ToString("yyyy/MM/dd HH:mm:ss")),
            new("類型", item.Kind == "VOID" ? "紙本作廢覆核" : "上傳問題"),
            new("環境", item.Environment == "production" ? "正式" : "測試"),
            new("工作項目 ID", item.ItemId),
            new("回報內容", item.IssueCode is null ? "紙本作廢覆核" : DisplayType(item.IssueCode)),
            new("人工狀態", item.Status == "open" ? "待處理" : "覆核中"),
            new("說明", "此為跨機人工追蹤；封存不代表發票已作廢或上傳成功。")
        ], "人工封存");
        if (detail.ShowDialog(this) == DialogResult.OK && detail.SelectedAction == ManualReviewDetailAction.Primary)
            await ArchiveCloudWorkItemAsync(item, login);
    }

    private async Task ArchiveCloudWorkItemAsync(CloudWorkItemSummary chosen, EmployeeAdminLoginForm login)
    {
        if (manualReviewBusy || chosen.Status is not ("open" or "review") ||
            cloudReadSettings is null || !SameWorkItemScope(cloudReadSettings)) return;
        var employeeNo = login.EnteredEmployeeNo;
        var password = login.AuthenticatedPassword;
        var requested = cloudReadSettings;
        SetManualReviewBusy(true);
        using var http = new HttpClient(new HttpClientHandler { AllowAutoRedirect = false });
        CloudWorkItemClient? client = null;
        string? outcome = null;
        try
        {
            client = new CloudWorkItemClient(http, new Uri(requested.CloudBaseUrl),
                repository.Settings.CloudDeviceToken(requested), requested.CloudWorkspaceId);
            var current = await client.GetAsync(chosen.ItemId, employeeNo, password, lifetime.Token);
            if (IsDisposed || lifetime.IsCancellationRequested) return;
            if (!SameWorkItemScope(requested) || current is null || current.Environment != chosen.Environment ||
                current.Kind != chosen.Kind || current.Revision != chosen.Revision || current.Status != chosen.Status)
            {
                outcome = "工作項目已變更，未封存。";
                return;
            }
            var reason = current.Kind == "UPLOAD_ISSUE" ? AskResolutionCode() : null;
            if (current.Kind == "UPLOAD_ISSUE" && reason is null) return;
            if (MessageBox.Show(this, "確認人工處置並封存這筆回報？\n這不代表原發票已作廢或上傳成功。",
                "確認人工處置", MessageBoxButtons.YesNo, MessageBoxIcon.Question,
                MessageBoxDefaultButton.Button2) != DialogResult.Yes) return;
            if (!SameWorkItemScope(requested)) { outcome = "裝置或環境已變更，未封存。"; return; }
            if (current.Status == "open")
            {
                await client.TransitionManualAsync(current, "review", employeeNo, password, cancellationToken: lifetime.Token);
                current = current with { Status = "review", Revision = current.Revision + 1 };
            }
            await client.TransitionManualAsync(current, "closed", employeeNo, password, reason, lifetime.Token);
            outcome = "已人工封存；原發票仍以官方查證結果為準。";
        }
        catch (OperationCanceledException diagnosticError2) when (lifetime.IsCancellationRequested)
        {
            CYInvoice.Core.Storage.IssueDiagnosticLog.RecordProblem(diagnosticError2,"SyncIssuesForm"); }
        catch (Exception diagnosticError3)
        {
            CYInvoice.Core.Storage.IssueDiagnosticLog.RecordProblem(diagnosticError3,"SyncIssuesForm");
            try
            {
                if (client is null) throw new InvalidOperationException();
                var latest = await client.GetAsync(chosen.ItemId, employeeNo, password, lifetime.Token);
                outcome = latest is null ? "查無原工作項目；未重送操作。" :
                    $"已查回原項目：{(latest.Status == "closed" ? "已人工封存" : "尚未封存")}；未重送操作。";
            }
            catch (Exception diagnosticError4)
        {
            CYInvoice.Core.Storage.IssueDiagnosticLog.RecordProblem(diagnosticError4,"SyncIssuesForm"); outcome = "結果尚未確認；請依原工作項目 ID 查回，程式沒有重送。"; }
        }
        finally
        {
            if (!IsDisposed && !lifetime.IsCancellationRequested)
            {
                SetManualReviewBusy(false);
                if (SameWorkItemScope(requested)) await RefreshQueueAsync(reset: true);
                else { ClearCloudWorkItems("雲端待辦需重新確認"); ReloadAll(); }
                if (!IsDisposed && outcome is not null)
                    MessageBox.Show(this, outcome, "跨機待辦", MessageBoxButtons.OK, MessageBoxIcon.Information);
            }
        }
    }

    private async Task LookupCloudWorkItemAsync()
    {
        if (manualReviewBusy || lifetime.IsCancellationRequested) return;
        var requested = repository.Settings.LoadOrCreate();
        if (!CanReadCloudWorkItems(requested)) return;
        using var dialog = new Form { Text = "依工作項目 ID 查回", StartPosition = FormStartPosition.CenterParent,
            ClientSize = new Size(420,100), FormBorderStyle = FormBorderStyle.FixedDialog,
            MaximizeBox = false, MinimizeBox = false, ShowIcon = false, ShowInTaskbar = false, Font = Font };
        var id = new TextBox { Dock = DockStyle.Top, MaxLength = 100, PlaceholderText = "wi_ 開頭的工作項目 ID" };
        var lookup = UiControls.StandardButton("查回");
        lookup.DialogResult = DialogResult.OK;
        var actions = new FlowLayoutPanel { Dock = DockStyle.Bottom, Height = 40, FlowDirection = FlowDirection.RightToLeft };
        actions.Controls.Add(lookup); dialog.Controls.Add(id); dialog.Controls.Add(actions);
        dialog.AcceptButton = lookup;
        if (dialog.ShowDialog(this) != DialogResult.OK || string.IsNullOrWhiteSpace(id.Text)) return;
        using var login = new EmployeeAdminLoginForm(repository, requireOnline: true);
        if (login.ShowDialog(this) != DialogResult.OK) return;
        var employeeNo = login.EnteredEmployeeNo;
        var password = login.AuthenticatedPassword;
        SetManualReviewBusy(true);
        try
        {
            using var http = new HttpClient(new HttpClientHandler { AllowAutoRedirect = false });
            var client = new CloudWorkItemClient(http, new Uri(requested.CloudBaseUrl),
                repository.Settings.CloudDeviceToken(requested), requested.CloudWorkspaceId);
            var item = await client.GetAsync(id.Text.Trim(), employeeNo, password, lifetime.Token);
            if (IsDisposed || lifetime.IsCancellationRequested) return;
            if (!SameWorkItemScope(requested)) throw new InvalidOperationException();
            MessageBox.Show(this, item is null ? "查無此工作項目。" :
                $"工作項目：{item.ItemId}\n狀態：{(item.Status == "closed" ? "已封存" : item.Status == "open" ? "待處理" : "覆核中")}\n版次：{item.Revision}\n僅人工追蹤，不代表官方發票狀態。",
                "原項目查回", MessageBoxButtons.OK, MessageBoxIcon.Information);
        }
        catch (OperationCanceledException diagnosticError5) when (lifetime.IsCancellationRequested)
        {
            CYInvoice.Core.Storage.IssueDiagnosticLog.RecordProblem(diagnosticError5,"SyncIssuesForm"); }
        catch (Exception diagnosticError6)
        {
            CYInvoice.Core.Storage.IssueDiagnosticLog.RecordProblem(diagnosticError6,"SyncIssuesForm");
            ClearCloudWorkItems("雲端待辦需重新確認");
            if (!IsDisposed) MessageBox.Show(this, "查回失敗；請檢查 ID、權限與連線。程式沒有重送。", "原項目查回");
        }
        finally
        {
            if (!IsDisposed && !lifetime.IsCancellationRequested) { SetManualReviewBusy(false); ReloadAll(); }
        }
    }

    private string? AskResolutionCode()
    {
        using var dialog = new Form { Text = "上傳問題封存原因", StartPosition = FormStartPosition.CenterParent,
            ClientSize = new Size(320, 130), FormBorderStyle = FormBorderStyle.FixedDialog,
            MaximizeBox = false, MinimizeBox = false, ShowIcon = false,
            Font = new Font("Microsoft JhengHei UI", 10F) };
        var reasons = new ComboBox { Dock = DockStyle.Top, DropDownStyle = ComboBoxStyle.DropDownList,
            Margin = new Padding(10) };
        reasons.Items.AddRange(["已於本機解決", "已確認官方狀態", "重複報告",
            "不需處理", "仍需追蹤"]);
        reasons.SelectedIndex = 4;
        var ok = UiControls.StandardButton("確定");
        ok.DialogResult = DialogResult.OK;
        var panel = new FlowLayoutPanel { Dock = DockStyle.Bottom, Height = 42,
            FlowDirection = FlowDirection.RightToLeft };
        panel.Controls.Add(ok);
        dialog.Controls.Add(new Label { Dock = DockStyle.Top, Height = 40,
            Text = "請選擇人工封存原因（不改變官方狀態）", TextAlign = ContentAlignment.MiddleLeft });
        dialog.Controls.Add(reasons);
        dialog.Controls.Add(panel);
        dialog.AcceptButton = ok;
        if (dialog.ShowDialog(this) != DialogResult.OK) return null;
        return reasons.SelectedIndex switch
        {
            0 => "resolved_locally", 1 => "checked_official", 2 => "duplicate_report",
            3 => "not_actionable", _ => "needs_followup"
        };
    }

    private void ConfigureList()
    {
        list.Columns.Add("日期/時間", DefaultWidths[0], HorizontalAlignment.Left);
        list.Columns.Add("類型", DefaultWidths[1], HorizontalAlignment.Left);
        list.Columns.Add("發票號碼", DefaultWidths[2], HorizontalAlignment.Left);
        list.Columns.Add("訂單編號", DefaultWidths[3], HorizontalAlignment.Left);
        list.Columns.Add("內容", DefaultWidths[4], HorizontalAlignment.Left);
        list.Columns.Add("狀態", DefaultWidths[5], HorizontalAlignment.Center);
    }

    private void ReloadAll()
    {
        try
        {
            var selectedTag = list.SelectedItems.Count == 1 ? list.SelectedItems[0].Tag : null;
            if (cloudReadSettings is not null && !SameWorkItemScope(cloudReadSettings))
                ClearCloudWorkItems("雲端待辦需重新確認。 ");
            lastRead = stateStore.LastSuccess(accountKey, ReadStateScope);
            var queue = new InvoiceWorkQueue(repository).Load();
            var issues = processing ? queue.ProcessingIssues : queue.UploadIssues;
            var failed = processing ? Array.Empty<InvoiceRecord>() : CurrentFailedRecords();
            var rows = new List<(string SortKey, ListViewItem Row)>();

            var invoiceRecords = repository.Invoices.LoadOrCreate().Where(r => r.Environment + "|" + r.SellerInvoice == accountKey).ToArray();
            var pendingRecords = invoiceRecords
                .Where(CloudAllowanceSubmissionService.HasPending)
                .GroupBy(r => CloudAllowanceSubmissionService.PendingApplicationId(r)!)
                .Where(g => g.Count() == 1).ToDictionary(g => g.Key, g => g.Single(), StringComparer.Ordinal);
            foreach (var issue in issues)
            {
                var state = IssueState(issue);
                var time = issue.CreatedUtc.ToLocalTime().ToString("yyyy/MM/dd HH:mm:ss");
                var row = new ListViewItem(ShortIssueTime(time));
                var approvalProblem = CloudApprovalProblem(issue);
                row.SubItems.Add(approvalProblem?.Label ?? (processing && IsAllowanceManualReview(issue) ? "折讓處理中" :
                    processing && IsAllowanceVoidManualReview(issue) ? "折讓作廢待主管" :
                    processing && IsVoidManualReview(issue) ? "紙本作廢待主管" : DisplayType(issue.IssueType)));
                var cloudAllowance = IsCloudAllowance(issue);
                var identity = cloudAllowance ? CloudInvoiceIdentity(issue, pendingRecords.GetValueOrDefault(issue.OrderId), invoiceRecords) : (issue.InvoiceNumber, issue.OrderId);
                row.SubItems.Add(identity.Item1.Length == 0 ? "尚未取得" : identity.Item1);
                row.SubItems.Add(identity.Item2.Length == 0 ? "尚未取得" : identity.Item2);
                var summary = issue.Message;
                if (processing && cloudAllowance && !issue.IssueType.Contains("_void_", StringComparison.Ordinal))
                {
                    var projection = issueStore.CloudProjection(accountKey, issue.OrderId);
                    var applicant = projection?.DetailRows.FirstOrDefault(r => r.Key == "申請員工").Value;
                    var reason = projection?.DetailRows.FirstOrDefault(r => r.Key == "折讓原因").Value;
                    summary = $"{(string.IsNullOrWhiteSpace(applicant) ? "提出者未取得" : applicant)}：" +
                              (string.IsNullOrWhiteSpace(reason) ? "原因未取得" : reason);
                }
                if (processing && IsAllowanceManualReview(issue))
                {
                    var original = invoiceRecords.FirstOrDefault(record =>
                        record.InvoiceNumber == issue.InvoiceNumber && record.OrderId == issue.OrderId);
                    var review = original is null ? null : allowanceWorkflow.ManualReviewFor(original);
                    if (review is not null)
                        summary = $"{EmployeeDisplayText.Format(repository, review.RequesterEmployeeNo, review.RequesterName)}：{review.Reason}";
                }
                row.SubItems.Add(summary);
                row.SubItems.Add(state);
                row.Tag = issue;
                var stateCell = row.SubItems[5];
                stateCell.ForeColor = state switch
                {
                    "未讀" or "待主管核准" or "待處理" or "覆核中" or "人工確認" or "等待確認" or "可結案" => Color.Firebrick,
                    "已解決" or "已人工處理" => Color.FromArgb(0, 132, 72),
                    _ => Color.DimGray,
                };
                if (state is "人工確認" or "等待確認" or "可結案")
                    stateCell.Font = new Font(list.Font, FontStyle.Bold);
                rows.Add((time, row));
            }

            if (processing)
            {
                foreach (var item in queue.ProcessingItems)
                {
                    var time = FullIssueTime(item.Record);
                    var row = new ListViewItem(ShortIssueTime(time));
                    row.SubItems.Add(item.Kind == InvoiceProcessingKind.Void ? "作廢處理中" : "發票上傳處理中");
                    row.SubItems.Add(item.Record.InvoiceNumber);
                    row.SubItems.Add(item.Record.OrderId);
                    row.SubItems.Add(item.Message);
                    row.SubItems.Add(item.Kind == InvoiceProcessingKind.Void && administrativeClosure.CanClose(item.Record) ? "可結案" : "處理中");
                    row.Tag = item;
                    row.SubItems[5].ForeColor = row.SubItems[5].Text == "可結案" ? Color.Firebrick : Color.FromArgb(190, 120, 0);
                    rows.Add((time, row));
                }
            }

            if (processing)
            {
                var localReports = new HashSet<string>(StringComparer.Ordinal);
                if (cloudWorkItems.Count != 0 && cloudReadSettings is not null)
                {
                    var token = repository.Settings.CloudDeviceToken(cloudReadSettings);
                    foreach (var issue in issues.Where(issue => CloudLocalWorkItemReferences.IsSupportedIssueType(issue.IssueType)))
                        if (token.Length != 0) localReports.Add(CloudLocalWorkItemReferences.FromLocalIssue(issue, token).ItemId);
                }
                var environment = repository.Settings.LoadOrCreate().Environment == Environments.Test ? "test" : "production";
                foreach (var item in cloudWorkItems.Where(item => item.Environment == environment &&
                    item.Status is "open" or "review" && !localReports.Contains(item.ItemId)))
                {
                    var time = item.CreatedAtUtc.ToLocalTime().ToString("yyyy/MM/dd HH:mm:ss");
                    var row = new ListViewItem(ShortIssueTime(time));
                    row.SubItems.Add(item.Kind == "VOID" ? "跨機作廢覆核" : "跨機上傳問題");
                    row.SubItems.Add(string.Empty);
                    row.SubItems.Add(string.Empty);
                    row.SubItems.Add((item.IssueCode is null ? "紙本作廢覆核" : DisplayType(item.IssueCode)) + "｜僅人工追蹤");
                    row.SubItems.Add(item.Status == "open" ? "待處理" : "覆核中");
                    row.SubItems[5].ForeColor = Color.Firebrick;
                    row.Tag = item;
                    rows.Add((time, row));
                }
            }

            foreach (var record in failed)
            {
                var time = FullIssueTime(record);
                var content = FriendlyFailureReason(record.ErrorMessage);
                if (record.BuyerName.Trim().Length != 0) content = record.BuyerName.Trim() + "｜" + content;
                var row = new ListViewItem(ShortIssueTime(time));
                row.SubItems.Add("開立失敗");
                row.SubItems.Add(record.InvoiceNumber);
                row.SubItems.Add(record.OrderId);
                row.SubItems.Add(content);
                row.SubItems.Add("開立失敗");
                row.Tag = record;
                row.SubItems[5].ForeColor = Color.Firebrick;
                rows.Add((time, row));
            }

            list.BeginUpdate();
            try
            {
                list.Items.Clear();
                var index = 0;
                foreach (var row in rows.OrderByDescending(item => item.SortKey, StringComparer.Ordinal))
                {
                    ApplyZebra(row.Row, index++);
                    list.Items.Add(row.Row);
                }
            }
            finally
            {
                list.EndUpdate();
            }

            if (selectedTag is not null)
                foreach (ListViewItem row in list.Items)
                    row.Selected = (selectedTag, row.Tag) switch
                    {
                        (InvoiceSyncIssue before, InvoiceSyncIssue after) => before.Id == after.Id,
                        (InvoiceProcessingItem before, InvoiceProcessingItem after) => before.Record.Id == after.Record.Id && before.Kind == after.Kind,
                        (CloudWorkItemSummary before, CloudWorkItemSummary after) => before.ItemId == after.ItemId,
                        _ => false,
                    };
            var unresolved = issues.Count(issue => issue.ResolvedUtc is null);
            summary.Text = (processing ? $"處理中：{list.Items.Count} 項" +
                (cloudReadNotice.Length == 0 ? string.Empty : "｜" + cloudReadNotice)
                : $"尚未解決：{unresolved} 項｜開立失敗：{failed.Count} 筆") +
                (allowanceReadNotice.Length == 0 ? string.Empty : "｜" + allowanceReadNotice);
            moreWorkItems.Visible = processing && nextWorkItemCursor is not null;
            moreWorkItems.Enabled = !manualReviewBusy;
            UpdateFailedButtons();
            UpdateCrossDeviceButton();

            FitToRows();
            LayoutColumns();
            if (loadingRows) SetLoading(true);
        }
        catch (Exception error)
        {
            CYInvoice.Core.Storage.IssueDiagnosticLog.RecordProblem(error,"SyncIssuesForm");
            if (startupSmokeTest) throw;
            MessageBox.Show(this, "讀取" + Text + "失敗：" + error.Message, "讀取失敗", MessageBoxButtons.OK, MessageBoxIcon.Error);
        }
    }

    private void FitToRows()
    {
        if (loadingRows)
        {
            listHost.Visible=empty.Visible=false;
            ClientSize=new Size(ClientSize.Width,root.Padding.Vertical+82+80);
            return;
        }
        var hasRows = list.Items.Count > 0;
        empty.Visible = !hasRows;
        listHost.Visible = hasRows;
        var chrome = root.Padding.Vertical + (int)Math.Ceiling(root.RowStyles[0].Height + root.RowStyles[2].Height);
        var workArea = Screen.FromControl(this).WorkingArea;
        var maximumBodyHeight = Math.Max(listHost.HeightForRows(1), workArea.Height - (Height - ClientSize.Height) - chrome - 40);
        var visibleRows = Math.Min(MaximumVisibleRows, list.Items.Count);
        while (visibleRows > 1 && listHost.HeightForRows(visibleRows) > maximumBodyHeight) visibleRows--;
        var bodyHeight = hasRows ? listHost.HeightForRows(visibleRows) : Math.Max(40, empty.Font.Height + 16);
        ClientSize = new Size(ClientSize.Width, chrome + bodyHeight);
        root.PerformLayout();
        if (Visible && Bottom > workArea.Bottom) Top = Math.Max(workArea.Top, workArea.Bottom - Height);
    }

    internal void VerifySmokeRowSizing()
    {
        var original = list.Items.Cast<ListViewItem>().ToArray();
        try
        {
            foreach (var count in new[] { 0, 1, 4, 20, 1, 0 })
            {
                list.Items.Clear();
                for (var index = 0; index < count; index++)
                    list.Items.Add(new ListViewItem(["2026/10/09", "合成測試", "AA00000000", "synthetic", "測試資料", "處理中"]));
                FitToRows();
                Application.DoEvents();
                if (count == 0)
                {
                    if (!empty.Visible || listHost.Visible || empty.Text != "無資料")
                        throw new InvalidOperationException("空待辦清單必須只顯示無資料");
                }
                else if (listHost.VisibleRowCapacity() != Math.Min(count, MaximumVisibleRows))
                    throw new InvalidOperationException($"Issue viewport: items={count}, capacity={listHost.VisibleRowCapacity()}, height={listHost.Height}; expected actual rows capped at {MaximumVisibleRows}.");
                if (body.Bottom > root.ClientSize.Height || body.Height <= 0)
                    throw new InvalidOperationException("待辦動態高度超出視窗");
            }
        }
        finally
        {
            list.Items.Clear();
            list.Items.AddRange(original);
            FitToRows();
        }
    }

    internal static void VerifyMixedProcessingSmoke()
    {
        var directory = Path.Combine(Path.GetTempPath(), "CYInvoice.MixedProcessingSmoke", Guid.NewGuid().ToString("N"));
        Directory.CreateDirectory(directory);
        try
        {
            var sampleRepository = LocalRepository.Open(directory, new DpapiSecretProtector());
            var settings = sampleRepository.Settings.LoadOrCreate();
            settings.Environment = Environments.Test;
            var token = "cydev_" + new string('1', 64);
            sampleRepository.Settings.SetCloudDeviceToken(settings, token);
            sampleRepository.Settings.Save(settings);
            var now = DateTimeOffset.UtcNow;
            foreach (var number in new[] { "AA00000001", "AA00000002" })
                sampleRepository.Invoices.Append(new InvoiceRecord {
                    Id = number, InvoiceNumber = number, OrderId = number, Environment = Environments.Test,
                    SellerInvoice = AmegoDefaults.TestInvoice, InvoiceState = InvoiceStates.Opened,
                    UploadStatus = UploadStatuses.Pending, SentAt = now.ToString("O"),
                });
            var store = new InvoiceSyncIssueStore(sampleRepository.DataDirectory);
            store.Record("test|12345678", "AA00000001", "AA00000001", InvoiceVoidIssueTypes.ManualReview, "等待主管", now);
            var issue = store.Unresolved("test|12345678").Single();
            var reportedId = CloudLocalWorkItemReferences.FromLocalIssue(issue, token).ItemId;
            using var sample = new SyncIssuesForm(sampleRepository, processing: true, startupSmokeTest: true);
            sample.cloudReadSettings = settings;
            sample.cloudWorkItems.AddRange([
                new(reportedId, "test", "VOID", null, "open", 1, now, now),
                new("wi_synthetic_first", "test", "UPLOAD_ISSUE", "query_failed", "open", 1, now, now),
                new("wi_synthetic_second", "test", "UPLOAD_ISSUE", "query_failed", "review", 2, now, now),
                new("wi_synthetic_closed", "test", "VOID", null, "closed", 2, now, now),
                new("wi_synthetic_other_environment", "production", "VOID", null, "open", 1, now, now),
            ]);
            sample.Show();
            sample.ReloadAll();
            Application.DoEvents();
            sample.VerifySmokeLayout();
            sample.SetLoading(true);
            sample.ReloadAll();
            if (!sample.loading.Visible || sample.listHost.Visible || sample.empty.Visible)
                throw new InvalidOperationException("載入中不得顯示未完成的清單。");
            sample.SetLoading(false);
            if (sample.loading.Visible || !sample.listHost.Visible || sample.summary.Text.Contains("載入中"))
                throw new InvalidOperationException("載入結束必須一次呈現完成清單。");
            if (sample.list.Items.Count != 4 || sample.listHost.VisibleRowCapacity() != 4 ||
                sample.list.Items.Cast<ListViewItem>().Count(row => row.Tag is InvoiceSyncIssue) != 1 ||
                sample.list.Items.Cast<ListViewItem>().Count(row => row.Tag is InvoiceProcessingItem) != 1 ||
                sample.list.Items.Cast<ListViewItem>().Count(row => row.Tag is CloudWorkItemSummary) != 2)
                throw new InvalidOperationException("本機待辦、官方處理中與跨機回報必須同列原生清單；只依原回報 ID 去重，不能合併不同操作或混入已封存／其他環境。");
            foreach (ListViewItem row in sample.list.Items)
                if (row.Tag is InvoiceSyncIssue or CloudWorkItemSummary && row.SubItems[5].ForeColor != Color.Firebrick)
                    throw new InvalidOperationException("需人工處理的待辦狀態必須顯示紅字。");
            foreach (var verifyPending in new[] { false, true })
            {
                foreach (ListViewItem row in sample.list.Items) row.Selected = false;
                sample.list.Items.Cast<ListViewItem>().Single(row => verifyPending ? row.Tag is InvoiceSyncIssue : row.Tag is InvoiceProcessingItem).Selected = true;
                var passwordOpened = false;
                var detailsOpened = false;
                using var dismiss = new System.Windows.Forms.Timer { Interval = 20 };
                dismiss.Tick += (_, _) =>
                {
                    if (Application.OpenForms.OfType<EmployeeAdminLoginForm>().FirstOrDefault() is { } login)
                    { passwordOpened = true; login.DialogResult = DialogResult.Cancel; dismiss.Stop(); }
                    else if (Application.OpenForms.OfType<ManualReviewDetailForm>().FirstOrDefault() is { } detail)
                    { detailsOpened = true; detail.DialogResult = DialogResult.Cancel; dismiss.Stop(); }
                };
                dismiss.Start();
                var show = sample.ShowSelectedIssueDetailsAsync();
                if (!show.IsCompleted) throw new InvalidOperationException("已取消的合成詳情檢查不得保留背景請求。");
                show.GetAwaiter().GetResult();
                dismiss.Stop();
                if (passwordOpened != verifyPending || detailsOpened == verifyPending)
                    throw new InvalidOperationException("只有待辦開啟詳情須驗證管理員；一般處理中資料直接唯讀開啟。");
            }
            foreach (ListViewItem row in sample.list.Items) row.Selected = false;
            var selected = sample.list.Items.Cast<ListViewItem>().Single(row => row.Tag is CloudWorkItemSummary { ItemId: "wi_synthetic_second" });
            selected.Selected = true;
            sample.ReloadAll();
            if (sample.list.SelectedItems.Count != 1 || sample.list.SelectedItems[0].Tag is not CloudWorkItemSummary { ItemId: "wi_synthetic_second" })
                throw new InvalidOperationException("合併清單重新整理不得遺失所選原待辦。");
            sample.ClearCloudWorkItems("雲端待辦讀取失敗");
            sample.ReloadAll();
            Application.DoEvents();
            if (sample.list.Items.Count != 2 || sample.listHost.VisibleRowCapacity() != 2 || !sample.summary.Text.Contains("雲端待辦讀取失敗"))
                throw new InvalidOperationException("雲端待辦讀取失敗必須清除舊雲端結果，保留本機清單並明示未確認。");
            store.ApplyCloudAllowance("test|12345678", "application_synthetic_cloud", "issue", "processing", "open", "",
                originalInvoiceNumber: "AA00000001", originalOrderId: "SYNTHETIC_ORDER");
            sample.ReloadAll();
            var cloudRow = sample.list.Items.Cast<ListViewItem>().Single(row => row.Tag is InvoiceSyncIssue x && x.OrderId == "application_synthetic_cloud");
            if (cloudRow.SubItems[1].Text != "折讓申請" || cloudRow.SubItems[2].Text != "AA00000001" || cloudRow.SubItems[3].Text != "AA00000001")
                throw new InvalidOperationException("Cloud 申請 ID 不得冒充訂單號，清單類型必須為業務文字。");
            if (cloudRow.SubItems[4].Text != "提出者未取得：原因未取得")
                throw new InvalidOperationException("Cloud 折讓摘要沒有本機明細時，必須分別標示兩個欄位。");
            var cloudIssue = (InvoiceSyncIssue)cloudRow.Tag!;
            foreach (var (applicant, reason, expected) in new[]
            {
                ("合成提出者", "", "合成提出者：原因未取得"),
                (" ", "合成原因", "提出者未取得：合成原因"),
                ("合成提出者", "合成原因", "合成提出者：合成原因"),
            })
            {
                store.SaveCloudDetail("test|12345678", new(cloudIssue.OrderId, "issue", "open", 1,
                    [new("申請員工", applicant), new("折讓原因", reason)], "", ""));
                sample.ReloadAll();
                var updatedRow = sample.list.Items.Cast<ListViewItem>().Single(row =>
                    row.Tag is InvoiceSyncIssue item && item.Id == cloudIssue.Id);
                if (updatedRow.SubItems[4].Text != expected || updatedRow.SubItems[5].Text != "待主管核准")
                    throw new InvalidOperationException("Cloud 折讓摘要必須保留已知欄位，並獨立顯示狀態。");
            }
            store.UpdateMessage(cloudIssue.Id, "SYNTHETIC_ERROR_MESSAGE_CHANGED");
            sample.ReloadAll();
            var changed = store.All("test|12345678").Single(x => x.Id == cloudIssue.Id);
            if (!sample.NeedsManagerApproval(changed) || sample.IssueState(changed) != "待主管核准")
                throw new InvalidOperationException("待核准判斷不得依賴訊息字串。");
            var detailRows = sample.CommonDetailRows(changed).ToDictionary(x => x.Key, x => x.Value);
            if (detailRows["發票號碼"] != "AA00000001" || detailRows["訂單編號"] != "AA00000001")
                throw new InvalidOperationException("清單與詳情必須顯示同一原發票及訂單。");
            const string approvalProblemId = "application_approval_problem_smoke";
            store.ApplyCloudAllowance("test|12345678", approvalProblemId, "issue", "problem", "open", "OFFICIAL_QUERY_FAILED",
                originalInvoiceNumber: "AA00000002", approvalProblem: new("核准未完成", "向光貿查詢原發票",
                    "請先確認原單資料與光貿連線。", "可由任一主管重新核准。"));
            sample.ReloadAll();
            if (sample.list.Items.Cast<ListViewItem>().Any(row => row.Tag is InvoiceSyncIssue item && item.OrderId == approvalProblemId))
                throw new InvalidOperationException("核准問題應保留在上傳問題。");
            using var uploadIssues = new SyncIssuesForm(sampleRepository, startupSmokeTest: true);
            uploadIssues.Show();
            var problemRow = uploadIssues.list.Items.Cast<ListViewItem>().Single(row =>
                row.Tag is InvoiceSyncIssue item && item.OrderId == approvalProblemId);
            if (problemRow.SubItems[1].Text != "核准未完成" || problemRow.SubItems[5].Text != "核准未完成" ||
                !problemRow.SubItems[4].Text.Contains("向光貿查詢原發票") || problemRow.SubItems[4].Text.Contains("待查證"))
                throw new InvalidOperationException("未送出的核准問題應顯示失敗步驟，且不應標為待查證。");
            // A system return stays in 上傳問題 until an administrator acknowledges it.
            const string returnedId = "application_system_return_smoke";
            store.ApplyCloudAllowance("test|12345678", returnedId, "issue", "completed", "withdrawn", "AMEGO_4040171",
                originalInvoiceNumber: "AA00000003", progress: "光貿拒絕，系統已退回結案：光貿回覆 4040171",
                returnAcknowledgementRequired: true);
            uploadIssues.ReloadAll();
            var returnedRow = uploadIssues.list.Items.Cast<ListViewItem>().SingleOrDefault(row =>
                row.Tag is InvoiceSyncIssue item && item.OrderId == returnedId);
            if (returnedRow is null || returnedRow.SubItems[5].Text != "待管理員確認" || !returnedRow.SubItems[4].Text.Contains("光貿拒絕"))
                throw new InvalidOperationException("系統退回結案在管理員確認前必須留在上傳問題並顯示原因。");
            store.ApplyCloudAllowance("test|12345678", returnedId, "issue", "completed", "withdrawn", "");
            uploadIssues.ReloadAll();
            // The list keeps resolved history; the acknowledged return must be closed
            // and no longer await an administrator.
            var acknowledged = uploadIssues.list.Items.Cast<ListViewItem>().SingleOrDefault(row =>
                row.Tag is InvoiceSyncIssue item && item.OrderId == returnedId);
            if (store.All("test|12345678").Any(item => item.OrderId == returnedId && item.ResolvedUtc is null) ||
                acknowledged?.SubItems[5].Text == "待管理員確認")
                throw new InvalidOperationException("管理員確認後，退回結案必須結案且不再待管理員確認。");
            uploadIssues.Close();
            sample.Close();
        }
        finally { Directory.Delete(directory, recursive: true); }
    }

    private void MarkVisibleIssuesRead()
    {
        try
        {
            var openedAt = DateTimeOffset.Now;
            stateStore.SetLastSuccess(accountKey, ReadStateScope, openedAt);
            lastRead = openedAt;
        }
        catch (Exception error)
        {
            CYInvoice.Core.Storage.IssueDiagnosticLog.RecordProblem(error,"SyncIssuesForm");
            MessageBox.Show(this, "更新上傳問題已讀狀態失敗：" + error.Message, "狀態更新失敗", MessageBoxButtons.OK, MessageBoxIcon.Warning);
        }
    }

    private async Task ShowSelectedIssueDetailsAsync()
    {
        if (manualReviewBusy) return;
        if (list.SelectedItems.Count == 1 && list.SelectedItems[0].Tag is CloudWorkItemSummary workItem)
        {
            await ShowCloudWorkItemDetailsAsync(workItem);
            return;
        }
        if (list.SelectedItems.Count == 1 && list.SelectedItems[0].Tag is InvoiceProcessingItem item)
        {
            ShowProcessingDetails(item);
            return;
        }
        if (SelectedIssue() is not { } issue) return;
        var needsManager = NeedsManagerApproval(issue) || IssueState(issue) is "人工確認" or "等待確認" or "可結案";
        if(RequiresReturnAcknowledgement(issue)) { await ShowReturnAcknowledgementAsync(issue); return; }
        if(IsCloudAllowance(issue)&&!NeedsManagerApproval(issue)) { await ShowCloudProgressAsync(issue); return; }
        if (processing && !needsManager && !IsCloudAllowance(issue))
        {
            var rows = IsAllowanceVoidManualReview(issue) ? AllowanceVoidDetailRows(issue) :
                IsAllowanceManualReview(issue) ? AllowanceDetailRows(issue) :
                IsVoidManualReview(issue) ? VoidDetailRows(issue) :
                CommonDetailRows(issue).Append(new("處理狀態", IssueState(issue)));
            var presentation=LocalAllowancePresentation(issue,rows);
            using var status = new ManualReviewDetailForm("處理中", presentation.Fields,tables:presentation.Tables,
                allowanceDetails: IsAllowanceManualReview(issue) || IsAllowanceVoidManualReview(issue));
            status.ShowDialog(this);
            return;
        }
        // A system return-and-close is closed only by an administrator.
        using var authorization = needsManager || IsCloudAllowance(issue) || issue.ResolvedUtc is null && (IsManualReview(issue) || IsLocalSystemReturn(issue))
            ? new EmployeeAdminLoginForm(repository,
                requiredRole: IsAllowanceManualReview(issue) ||
                    IsCloudAllowance(issue) && !issue.IssueType.Contains("_void_", StringComparison.Ordinal)
                    ? null : AppRole.Admin,
                requireOnline: repository.Settings.LoadOrCreate().CloudMode != CloudModes.LocalOnly)
            : null;
        if (authorization is not null && authorization.ShowDialog(this) != DialogResult.OK) return;
        if (IsCloudAllowance(issue)) { await OpenCloudAllowanceAsync(issue, authorization!, readOnly: processing && !needsManager); return; }
        // A non-manager may view only their own unapproved LOCAL G0401 request,
        // with a withdraw button and no approval or other administrative action.
        // Cloud G0401 separately requires server-verified owner authorization.
        if (IsAllowanceManualReview(issue) && authorization?.AuthenticatedPrincipal is { } principal &&
            !AppRoles.CanManageAccounts(principal.Role))
        {
            var selected = TryFindIssueRecord(issue);
            var review = selected is null ? null : allowanceWorkflow.ManualReviewFor(selected);
            if (review is null || review.RequesterEmployeeNo != principal.EmployeeNo)
            {
                MessageBox.Show(this, "只能查看及撤回自己提出的待核准折讓申請。", "權限不足");
                return;
            }
            var presentation = LocalAllowancePresentation(issue, AllowanceDetailRows(issue));
            using var detail = new ManualReviewDetailForm("折讓開立詳情", presentation.Fields,
                allowCancelReturn: issue.ResolvedUtc is null &&
                    review.LocalApprovedUtc is null && !review.AwaitingConfirmation,
                tables: presentation.Tables, allowanceDetails: true);
            if (detail.ShowDialog(this) == DialogResult.OK &&
                detail.SelectedAction == ManualReviewDetailAction.CancelReturn)
                CancelManualReview(issue, authorization);
            return;
        }
        if (issue.ResolvedUtc is null && repository.IdentityProvider.Kind == IdentityProviderKind.Local &&
            repository.Settings.LoadOrCreate().CloudMode == CloudModes.LocalOnly)
        {
            if (IsAllowanceManualReview(issue) && TryFindIssueRecord(issue) is { } allowanceRecord &&
                allowanceWorkflow.ManualReviewFor(allowanceRecord) is { LocalApprovedUtc: null, DraftItems.Count: > 0 })
            { await ApproveLocalAllowanceDraftAsync(issue, authorization!); return; }
            if (IsAllowanceVoidManualReview(issue) && allowanceVoidWorkflow.LocalApprovalFor(issue) is null)
            { await ProcessLocalAllowanceVoidAsync(issue, authorization!); return; }
        }
        try
        {
            var manual = IsManualReview(issue);
            var rows = IsAllowanceVoidManualReview(issue)
                ? AllowanceVoidDetailRows(issue)
                : IsAllowanceManualReview(issue)
                    ? AllowanceDetailRows(issue)
                    : IsVoidManualReview(issue)
                        ? VoidDetailRows(issue)
                        : CommonDetailRows(issue).Append(new("處理狀態", issue.ResolvedUtc is null ? IssueState(issue) : "已解決")).ToArray();

            var primaryText = string.Empty;
            var allowCancel = false;
            var allowAdministrativeClose = false;
            var primaryDanger = false;
            var secondaryText = string.Empty;

            if (issue.ResolvedUtc is null)
            {
                if (administrativeClosure.IsActiveWorkIssue(issue))
                {
                    try { allowAdministrativeClose = administrativeClosure.CanClose(issue); }
                    catch (Exception diagnosticError7)
        {
            CYInvoice.Core.Storage.IssueDiagnosticLog.RecordProblem(diagnosticError7,"SyncIssuesForm"); allowAdministrativeClose = false; }
                }
                if (IsAllowanceVoidManualReview(issue) && allowanceVoidWorkflow.LocalApprovalFor(issue)?.Claimed == true)
                    allowAdministrativeClose = false;

                if (!allowAdministrativeClose && IsVoidManualReview(issue))
                {
                    primaryText = "確認送出作廢";
                    primaryDanger = true;
                    allowCancel = true;
                }
                else if (IsAllowanceVoidManualReview(issue) && (!allowAdministrativeClose ||
                    (repository.IdentityProvider.Kind == IdentityProviderKind.Local &&
                     repository.Settings.LoadOrCreate().CloudMode == CloudModes.LocalOnly)))
                {
                    var local = repository.IdentityProvider.Kind == IdentityProviderKind.Local &&
                        repository.Settings.LoadOrCreate().CloudMode == CloudModes.LocalOnly;
                    var approval = local ? allowanceVoidWorkflow.LocalApprovalFor(issue) : null;
                    primaryText = !local ? HistoricalReadbackAction :
                        approval is not null ? string.Empty : "核准並作廢";
                    primaryDanger = local && approval?.Claimed != true;
                    allowCancel = !allowAdministrativeClose && approval is null;
                }
                else if (!allowAdministrativeClose && IsAllowanceManualReview(issue))
                {
                    var record = FindIssueRecord(issue);
                    var review = allowanceWorkflow.ManualReviewFor(record);
                    if (review is not null)
                    {
                        if (review.LocalApprovedUtc is not null)
                        {
                            var local = repository.IdentityProvider.Kind == IdentityProviderKind.Local &&
                                repository.Settings.LoadOrCreate().CloudMode == CloudModes.LocalOnly;
                            var reservation = local ? allowanceWorkflow.LocalReservationFor(issue) : null;
                            primaryText = string.Empty;
                            primaryDanger = false;
                            allowCancel = false;
                        }
                        else if (!review.AwaitingConfirmation)
                        {
                            var local = repository.IdentityProvider.Kind == IdentityProviderKind.Local &&
                                repository.Settings.LoadOrCreate().CloudMode == CloudModes.LocalOnly;
                            primaryText = local && review.DraftItems is { Count: > 0 }
                                ? "核准並開立折讓"
                                : HistoricalReadbackAction;
                            allowCancel = true;
                        }
                        else
                        {
                            var candidates = NewAllowanceCandidates(record, review);
                            if (candidates.Count > 1 && candidates.All(item => !IsPendingAllowanceStatus(item.InvoiceStatus)))
                                primaryText = "確認折讓單號";
                        }
                    }
                }
                else if (!allowAdministrativeClose && !manual && !administrativeClosure.IsActiveWorkIssue(issue))
                {
                    primaryText = "標記已解決";
                }
            }

            using var detail = new ManualReviewDetailForm(
                DisplayType(issue.IssueType),
                rows,
                primaryText,
                allowCancel,
                allowAdministrativeClose,
                primaryDanger,
                secondaryText, originalItems: TryFindIssueRecord(issue)?.Items);
            if (detail.ShowDialog(this) != DialogResult.OK) return;

            switch (detail.SelectedAction)
            {
                case ManualReviewDetailAction.AdministrativeClose:
                    CloseAdministrativeWork(issue, authorization!);
                    break;
                case ManualReviewDetailAction.CancelReturn:
                    CancelManualReview(issue, authorization!);
                    break;
                case ManualReviewDetailAction.Primary:
                    if (manual) await ProcessManualReviewAsync(issue, authorization!);
                    else ResolveIssue(issue);
                    break;
                case ManualReviewDetailAction.Secondary:
                    break;
            }
        }
        catch (Exception error)
        {
            CYInvoice.Core.Storage.IssueDiagnosticLog.RecordProblem(error,"SyncIssuesForm");
            MessageBox.Show(this, error.Message, "讀取待辦明細失敗", MessageBoxButtons.OK, MessageBoxIcon.Error);
        }
    }

    private static bool IsCloudAllowance(InvoiceSyncIssue issue) =>
        issue.IssueType.StartsWith("cloud_allowance_", StringComparison.Ordinal);

    private CloudAllowanceClient CloudAllowanceApi(HttpClient http)
    {
        var settings = repository.Settings.LoadOrCreate();
        if (settings.CloudMode == CloudModes.LocalOnly || repository.IdentityProvider.Kind != IdentityProviderKind.CyId)
            throw new InvalidOperationException("請連回原 CYID 公司與裝置查證此申請");
        return new CloudAllowanceClient(http, new Uri(settings.CloudBaseUrl), repository.Settings.CloudDeviceToken(settings), repository.DataDirectory);
    }

    private async Task OpenCloudAllowanceAsync(InvoiceSyncIssue issue, EmployeeAdminLoginForm authorization, bool readOnly = false)
    {
        var login = authorization;
        SetManualReviewBusy(true);
        using var http = new HttpClient(new HttpClientHandler { AllowAutoRedirect = false });
        CloudAllowanceClient? api = null;
        var operation = "detail";
        var isVoid = issue.IssueType.Contains("_void_", StringComparison.Ordinal);
        try
        {
            api = CloudAllowanceApi(http);
            var data = await api.OpenOperationAsync(issue.OrderId, isVoid, login.EnteredEmployeeNo, login.AuthenticatedPassword);
            string Detail(string label) => data.Rows.FirstOrDefault(row => row.Key == label).Value ?? "";
            issueStore.ApplyCloudAllowance(accountKey, issue.OrderId, isVoid ? "void" : "issue",
                data.ExecutionState, data.Status, "",
                originalInvoiceNumber: Detail("原發票"), originalOrderId: Detail("訂單編號"));
            issueStore.SaveCloudDetail(accountKey,data);
            if (IsDisposed) return;
            var pending = !readOnly && data.Status is ("open" or "review");
            var canApprove = pending && (data.CanApprove ?? (login.AuthenticatedPrincipal is { } actor && AppRoles.CanManageAccounts(actor.Role)));
            var presentation=AllowanceDetailPresentation.Build(TryFindIssueRecord(issue),issueStore.CloudProjection(accountKey,data.ApplicationId,data.Operation)?.DetailRows??data.Rows,issueStore.CloudProjection(accountKey,data.ApplicationId,data.Operation)?.Tables??data.Tables);
            using var detail = new ManualReviewDetailForm(isVoid ? "折讓作廢詳情" : "折讓開立詳情",
                presentation.Fields, canApprove ? isVoid ? "核准並作廢" : "核准並開立" : "", allowCancelReturn: pending && data.CanWithdraw, primaryDanger: isVoid, tables:presentation.Tables, allowanceDetails:true);
            if (detail.ShowDialog(this) != DialogResult.OK) return;
            if(detail.SelectedAction == ManualReviewDetailAction.CancelReturn)
            {
                using var returned=new ReturnReasonForm();
                if(returned.ShowDialog(this)!=DialogResult.OK)return;
                operation = "withdraw";
                await api.WithdrawOperationAsync(data,login.EnteredEmployeeNo,login.AuthenticatedPassword,returned.Reason);
                issueStore.ApplyCloudAllowance(accountKey,issue.OrderId,isVoid?"void":"issue","completed","withdrawn","");
                RefreshOpenInvoiceDetails();
                ReloadAll();return;
            }
            if(detail.SelectedAction != ManualReviewDetailAction.Primary || !canApprove)return;
            operation = "approve";
            var result = await api.ApproveOperationAsync(data, login.EnteredEmployeeNo, login.AuthenticatedPassword);
            var state = result.ExecutionState == "completed" ? "已完成" : result.ExecutionState == "processing" ? "處理中" : "上傳問題";
            issueStore.ApplyCloudAllowance(accountKey, issue.OrderId, isVoid ? "void" : "issue",
                result.ExecutionState, "approved", result.ErrorCode);
            RefreshOpenInvoiceDetails();
            if (!IsDisposed) { ReloadAll(); await ShowCloudProgressAsync(issue); }
        }
        catch (Exception error)
        {
            CYInvoice.Core.Storage.IssueDiagnosticLog.RecordProblem(error,"SyncIssuesForm");
            var saved = issueStore.CloudProjection(accountKey, issue.OrderId, isVoid ? "void" : "issue");
            var status = saved?.Status ?? "unknown";
            var state = "problem";
            var code = error is CloudApiException cloud ? cloud.Code : error.GetType().Name;
            var diagnosticProblem = "";
            try { IssueDiagnosticLog.Record(repository.DataDirectory, issue.Id, "manager_" + operation + "_failed", issue.IssueType,
                error: error, responseReceived: error.Data["ResponseReceived"] as bool?, requestId: error.Data["CloudRequestId"] as string); }
            catch (Exception logError) when (logError is IOException or UnauthorizedAccessException)
        {
            CYInvoice.Core.Storage.IssueDiagnosticLog.RecordProblem(logError,"SyncIssuesForm");
                diagnosticProblem = "\n單筆 log 寫入失敗，請確認資料夾權限與磁碟空間。";
            }
            if (operation != "detail" && api is not null && !isVoid) {
                try {
                    var original = await api.StatusAsync(issue.OrderId, login.EnteredEmployeeNo, login.AuthenticatedPassword);
                    status = original.Status;
                    state = original.Status == "approved" ? original.ExecutionState : "problem";
                } catch (Exception diagnosticError8)
        {
            CYInvoice.Core.Storage.IssueDiagnosticLog.RecordProblem(diagnosticError8,"SyncIssuesForm"); /* Original-ID readback failed; never retry the approval. HTTP evidence is already logged. */ }
            }
            if (operation != "detail" && api is not null) {
                try { await api.ReadOperationDiagnosticsToLogAsync(issue.OrderId, isVoid, login.EnteredEmployeeNo, login.AuthenticatedPassword, maxPages:1); }
                catch (Exception diagnosticError9)
        {
            CYInvoice.Core.Storage.IssueDiagnosticLog.RecordProblem(diagnosticError9,"SyncIssuesForm"); /* The bounded HTTP failure is recorded locally; never repeat a financial operation. */ }
            }
            // Viewing details is read-only. A failed read cannot turn an open
            // application into a failed approval or overwrite its known state.
            if (operation != "detail")
            {
                var approvalProblem = error.Data["CloudApprovalProblem"] as CloudAllowanceApprovalProblem;
                if (code != "ALLOWANCE_APPROVAL_REVIEWER_REQUIRED")
                    issueStore.ApplyCloudAllowance(accountKey, issue.OrderId, isVoid ? "void" : "issue", state, status, code,
                        approvalProblem: approvalProblem);
                RefreshOpenInvoiceDetails();
            }
            if (!IsDisposed) {
                ReloadAll();
                var title = operation == "detail" ? "讀取折讓詳情失敗" : operation == "withdraw" ? "取消退回未完成" : "折讓核准未完成";
                var message = operation == "detail" ? "尚未開啟詳情，本次未送出核准或取消。原申請狀態保留。" :
                    "原申請已保留。" + (status == "approved" ? "主管核准已保存，系統會接續處理。" : operation == "withdraw" ? "尚未確認取消結果，請查看上傳問題。" : "尚未確認完成核准，請查看上傳問題。");
                MessageBox.Show(this, message + "\n" + error.Message + "\n診斷位於程式同目錄 log 資料夾。" + diagnosticProblem + (api?.DiagnosticWriteProblem ?? ""), title);
            }
        }
        finally { if (!IsDisposed) SetManualReviewBusy(false); }
    }

    // AMEGO refused an approved request and the system returned it. The issue
    // stays here until an administrator confirms it; the confirmation is stored
    // in the cloud so every machine clears it.
    private bool RequiresReturnAcknowledgement(InvoiceSyncIssue issue) =>
        IsCloudAllowance(issue) && issue.ResolvedUtc is null &&
        issueStore.CloudProjection(accountKey, issue.OrderId, issue.IssueType.Contains("_void_", StringComparison.Ordinal) ? "void" : "issue")
            ?.ReturnAcknowledgementRequired == true;

    private async Task ShowReturnAcknowledgementAsync(InvoiceSyncIssue issue)
    {
        var isVoid = issue.IssueType.Contains("_void_", StringComparison.Ordinal);
        var operation = isVoid ? "void" : "issue";
        var saved = issueStore.CloudProjection(accountKey, issue.OrderId, operation);
        var fields = saved?.DetailRows ?? [];
        var tables = saved?.Tables ?? [];
        try
        {
            using var http = new HttpClient(new HttpClientHandler { AllowAutoRedirect = false });
            var data = await CloudAllowanceApi(http).ViewAsync(issue.OrderId, isVoid, lifetime.Token);
            if (data is not null)
            {
                issueStore.SaveCloudDetail(accountKey, data);
                var projection = issueStore.CloudProjection(accountKey, data.ApplicationId, data.Operation);
                fields = projection?.DetailRows ?? data.Rows;
                tables = data.Tables.Count > 0 ? data.Tables : projection?.Tables ?? [];
            }
        }
        catch (Exception error)
        {
            CYInvoice.Core.Storage.IssueDiagnosticLog.RecordProblem(error, "SyncIssuesForm");
            IssueDiagnosticLog.Record(repository.DataDirectory, issue.Id, "detail_read_failed", issue.IssueType, error: error);
            fields = fields.Concat(new KeyValuePair<string, string>[] { new("讀取狀態", "最新進度暫未取得，以下保留已知資料") }).ToArray();
        }
        if (IsDisposed) return;
        if (fields.Count == 0)
            fields = CommonDetailRows(issue).Append(new("處理狀態", saved?.Progress.Length > 0 ? saved.Progress : issue.Message)).ToArray();
        fields = fields.Append(new("退回確認", "待管理員確認")).ToArray();
        var view = AllowanceDetailPresentation.Build(TryFindIssueRecord(issue), fields, tables);
        using var detail = new ManualReviewDetailForm(isVoid ? "折讓作廢退回結案" : "折讓退回結案", view.Fields, "確認退回結案",
            tables: view.Tables, allowanceDetails: true);
        if (detail.ShowDialog(this) != DialogResult.OK || detail.SelectedAction != ManualReviewDetailAction.Primary) return;
        using var login = new EmployeeAdminLoginForm(repository, requiredRole: AppRole.Admin,
            requireOnline: repository.Settings.LoadOrCreate().CloudMode != CloudModes.LocalOnly);
        if (login.ShowDialog(this) != DialogResult.OK) return;
        SetManualReviewBusy(true);
        try
        {
            using var http = new HttpClient(new HttpClientHandler { AllowAutoRedirect = false });
            var api = CloudAllowanceApi(http);
            try { await api.AcknowledgeReturnAsync(issue.OrderId, operation, login.EnteredEmployeeNo, login.AuthenticatedPassword, lifetime.Token); }
            catch (CloudApiException already) when (already.Code == "RETURN_ACK_NOT_PENDING")
            {
                CYInvoice.Core.Storage.IssueDiagnosticLog.RecordProblem(already, "SyncIssuesForm");
                MessageBox.Show(this, already.Message, "退回確認", MessageBoxButtons.OK, MessageBoxIcon.Information);
            }
            issueStore.ApplyCloudAllowance(accountKey, issue.OrderId, operation, "completed", "withdrawn", "");
            RefreshOpenInvoiceDetails();
            if (!IsDisposed) ReloadAll();
        }
        catch (Exception error)
        {
            CYInvoice.Core.Storage.IssueDiagnosticLog.RecordProblem(error, "SyncIssuesForm");
            if (!IsDisposed)
                MessageBox.Show(this, error.Message + "\n這筆申請仍保留在上傳問題，請稍後再確認。", "退回確認未完成", MessageBoxButtons.OK, MessageBoxIcon.Warning);
        }
        finally { if (!IsDisposed) SetManualReviewBusy(false); }
    }

    private async Task ShowCloudProgressAsync(InvoiceSyncIssue issue)
    {
        var isVoid=issue.IssueType.Contains("_void_",StringComparison.Ordinal);
        var saved=issueStore.CloudProjection(accountKey,issue.OrderId,isVoid?"void":"issue");
        var fields=saved?.DetailRows??[]; var tables=saved?.Tables??[];
        try {
            using var http=new HttpClient(new HttpClientHandler { AllowAutoRedirect=false });
            var data=await CloudAllowanceApi(http).ViewAsync(issue.OrderId,isVoid,lifetime.Token);
            if(data is not null) { issueStore.SaveCloudDetail(accountKey,data);fields=issueStore.CloudProjection(accountKey,data.ApplicationId,data.Operation)?.DetailRows??data.Rows;tables=data.Tables.Count>0?data.Tables:issueStore.CloudProjection(accountKey,data.ApplicationId,data.Operation)?.Tables??[]; }
        } catch (Exception error)
        {
            CYInvoice.Core.Storage.IssueDiagnosticLog.RecordProblem(error,"SyncIssuesForm");
            IssueDiagnosticLog.Record(repository.DataDirectory,issue.Id,"detail_read_failed",issue.IssueType,error:error);
            fields=fields.Concat(new KeyValuePair<string,string>[] {new("讀取狀態","最新進度暫未取得，以下保留已知資料"),new("目前訊息",issue.Message)}).ToArray();
        }
        if(IsDisposed)return;
        if(fields.Count==0)fields=CommonDetailRows(issue).Append(new("處理狀態",saved?.Progress.Length>0?saved.Progress:issue.Message)).ToArray();
        var dataView=AllowanceDetailPresentation.Build(TryFindIssueRecord(issue),fields,tables);
        using var detail=new ManualReviewDetailForm(isVoid?"折讓作廢詳情":"折讓詳情",dataView.Fields,tables:dataView.Tables,allowanceDetails:true);
        using var refreshTimer=new System.Windows.Forms.Timer { Interval=1500 };
        var refreshing=false;
        var previous=System.Text.Json.JsonSerializer.Serialize(new { dataView.Fields,dataView.Tables });
        refreshTimer.Tick+=async(_,_)=> {
            if(refreshing||detail.IsDisposed)return;
            refreshing=true;
            try {
                using var http=new HttpClient(new HttpClientHandler { AllowAutoRedirect=false });
                var update=await CloudAllowanceApi(http).ViewAsync(issue.OrderId,isVoid,lifetime.Token);
                if(update is null||detail.IsDisposed)return;
                issueStore.SaveCloudDetail(accountKey,update);
                var next=AllowanceDetailPresentation.Build(TryFindIssueRecord(issue),issueStore.CloudProjection(accountKey,update.ApplicationId,update.Operation)?.DetailRows??update.Rows,
                    issueStore.CloudProjection(accountKey,update.ApplicationId,update.Operation)?.Tables??update.Tables);
                var fingerprint=System.Text.Json.JsonSerializer.Serialize(new { next.Fields,next.Tables });
                if(fingerprint!=previous) { detail.UpdateContent(next.Fields,next.Tables);previous=fingerprint; }
                if(update.ExecutionState=="completed")refreshTimer.Stop();
            } catch(Exception error) { IssueDiagnosticLog.RecordProblem(error,"SyncIssuesForm");refreshTimer.Stop(); }
            finally { refreshing=false; }
        };
        detail.Shown+=(_,_)=>refreshTimer.Start();
        detail.FormClosed+=(_,_)=>refreshTimer.Stop();
        detail.ShowDialog(this);
    }

    private void ShowProcessingDetails(InvoiceProcessingItem item)
    {
        try
        {
            var canClose = item.Kind == InvoiceProcessingKind.Void && administrativeClosure.CanClose(item.Record);
            using var detail = new ManualReviewDetailForm("處理中", new KeyValuePair<string,string>[] {
                new("發票號碼", item.Record.InvoiceNumber), new("訂單編號", item.Record.OrderId),
                new("開立時間", FullIssueTime(item.Record)), new("目前訊息", item.Message),
                new("官方上傳狀態", item.Record.UploadStatusText), new("最後回查", item.Record.LastChecked),
            }.Concat(VoidParticipantRows(item.Record)), string.Empty, false, canClose);
            if (detail.ShowDialog(this) == DialogResult.OK && detail.SelectedAction == ManualReviewDetailAction.AdministrativeClose)
            {
                using var login = new EmployeeAdminLoginForm(repository,
                    requireOnline: repository.Settings.LoadOrCreate().CloudMode != CloudModes.LocalOnly);
                if (login.ShowDialog(this) != DialogResult.OK) return;
                CloseAdministrativeWork("作廢", (employee, password) => administrativeClosure.Close(item.Record, employee, password), login);
            }
        }
        catch (Exception error)
        {
            CYInvoice.Core.Storage.IssueDiagnosticLog.RecordProblem(error,"SyncIssuesForm");
            MessageBox.Show(this, error.Message, "讀取處理中明細失敗", MessageBoxButtons.OK, MessageBoxIcon.Error);
        }
    }

    private void ResolveIssue(InvoiceSyncIssue issue)
    {
        if (issue.ResolvedUtc is not null || IsManualReview(issue) || administrativeClosure.IsActiveWorkIssue(issue)) return;
        try
        {
            issueStore.Resolve(issue.Id, DateTimeOffset.Now);
            RefreshOpenInvoiceDetails();
            ReloadAll();
        }
        catch (Exception error)
        {
            CYInvoice.Core.Storage.IssueDiagnosticLog.RecordProblem(error,"SyncIssuesForm");
            MessageBox.Show(this, "標記上傳問題失敗：" + error.Message, "操作失敗", MessageBoxButtons.OK, MessageBoxIcon.Error);
        }
    }

    private void CloseAdministrativeWork(InvoiceSyncIssue issue, EmployeeAdminLoginForm authorization)
    {
        if (manualReviewBusy || !administrativeClosure.CanClose(issue)) return;
        var operation = IsAllowanceManualReview(issue) ? "折讓" : "作廢";
        CloseAdministrativeWork(operation, (employee, password) => administrativeClosure.Close(issue, employee, password), authorization);
    }

    private void CloseAdministrativeWork(string operation, Action<string, string> closeWork, EmployeeAdminLoginForm authorization)
    {
        if (MessageBox.Show(
                this,
                $"這筆{operation}待處理作業已超過系統保留的兩期。\n\n管理員結案後，CYInvoice 會停止追蹤這筆作業、清除本機等待標記，之後可依舊資料保留規則清除。\n\n此操作不會呼叫光貿 API，也不代表光貿已完成{operation}。確定結案？",
                "管理員結案",
                MessageBoxButtons.YesNo,
                MessageBoxIcon.Warning,
                MessageBoxDefaultButton.Button2) != DialogResult.Yes)
            return;

        var login = authorization;
        SetManualReviewBusy(true);
        try
        {
            closeWork(login.EnteredEmployeeNo, login.AuthenticatedPassword);
            MessageBox.Show(this, "已由管理員手動結案。CYInvoice 不會再自動追蹤這筆待處理作業。", "結案完成",
                MessageBoxButtons.OK, MessageBoxIcon.Information);
            ReloadAll();
        }
        catch (Exception error)
        {
            CYInvoice.Core.Storage.IssueDiagnosticLog.RecordProblem(error,"SyncIssuesForm");
            MessageBox.Show(this, error.Message, "管理員結案失敗", MessageBoxButtons.OK, MessageBoxIcon.Error);
        }
        finally { SetManualReviewBusy(false); }
    }

    private async Task ProcessManualReviewAsync(InvoiceSyncIssue issue, EmployeeAdminLoginForm authorization)
    {
        if (issue.ResolvedUtc is not null || manualReviewBusy) return;
        if (IsVoidManualReview(issue))
        {
            await ApproveVoidManualReviewAsync(issue, authorization!);
            return;
        }
        if (IsAllowanceVoidManualReview(issue))
        {
            if (repository.IdentityProvider.Kind == IdentityProviderKind.Local &&
                repository.Settings.LoadOrCreate().CloudMode == CloudModes.LocalOnly)
                await ProcessLocalAllowanceVoidAsync(issue, authorization!);
            else await CheckHistoricalAllowanceVoidAsync(issue, authorization!);
            return;
        }

        InvoiceRecord record;
        InvoiceAllowanceManualReview review;
        try
        {
            record = FindIssueRecord(issue);
            review = allowanceWorkflow.ManualReviewFor(record)
                ?? throw new InvalidOperationException("這筆折讓人工處理已沒有申請資料");
        }
        catch (Exception error)
        {
            CYInvoice.Core.Storage.IssueDiagnosticLog.RecordProblem(error,"SyncIssuesForm");
            MessageBox.Show(this, error.Message, "折讓人工處理無法繼續", MessageBoxButtons.OK, MessageBoxIcon.Error);
            return;
        }

        if (review.LocalApprovedUtc is not null) return;
        else if (!review.AwaitingConfirmation)
        {
            if (repository.IdentityProvider.Kind == IdentityProviderKind.Local &&
                repository.Settings.LoadOrCreate().CloudMode == CloudModes.LocalOnly &&
                review.DraftItems is { Count: > 0 })
                await ApproveLocalAllowanceDraftAsync(issue, authorization!);
            else await CheckHistoricalAllowanceAsync(issue, authorization!);
        }
        else await ConfirmAllowanceCandidateAsync(issue, record, review, authorization);
    }

    private async Task ProcessLocalAllowanceVoidAsync(InvoiceSyncIssue issue, EmployeeAdminLoginForm authorization)
    {
        if(allowanceVoidWorkflow.LocalApprovalFor(issue) is not null)return;
        var login = authorization;
        SetManualReviewBusy(true);
        try
        {
            var preview = await allowanceVoidWorkflow.PreviewLocalVoidAsync(issue,
                login.EnteredEmployeeNo, login.AuthenticatedPassword);
            if (IsDisposed) return;
            var rows=AllowanceVoidDetailRows(issue).Concat(new[] {
                new KeyValuePair<string,string>("原折讓買受人", preview.BuyerName),
                new KeyValuePair<string,string>("原折讓未稅額", preview.NetAmount),
                new KeyValuePair<string,string>("原折讓稅額", preview.TaxAmount),
                new KeyValuePair<string,string>("原折讓商品", FormatAllowanceItems(preview.OriginalAllowance?.ProductItems)) });
            var display=LocalAllowancePresentation(issue,rows);
            using var detail=new ManualReviewDetailForm("折讓作廢詳情", display.Fields, "核准並作廢",allowCancelReturn:true,primaryDanger:true,tables:display.Tables,allowanceDetails:true);
            if(detail.ShowDialog(this)!=DialogResult.OK)return;
            if(detail.SelectedAction==ManualReviewDetailAction.CancelReturn){SetManualReviewBusy(false);CancelManualReview(issue,login);return;}
            if(detail.SelectedAction!=ManualReviewDetailAction.Primary)return;
            var result = await allowanceVoidWorkflow.ApproveAndExecuteLocalVoidAsync(
                issue, login.EnteredEmployeeNo, login.AuthenticatedPassword,
                preview.OfficialSnapshotHash);
            if (!IsDisposed) MessageBox.Show(this, result.Message, "折讓作廢查證",
                MessageBoxButtons.OK, MessageBoxIcon.Information);
            if (!IsDisposed) ReloadAll();
        }
        catch (Exception error)
        {
            CYInvoice.Core.Storage.IssueDiagnosticLog.RecordProblem(error,"SyncIssuesForm");
            if (!IsDisposed) MessageBox.Show(this, error.Message +
                "\n\n若核准或送出回覆遺失，先依原號查證；不要重新建立申請。",
                "折讓作廢尚待確認", MessageBoxButtons.OK, MessageBoxIcon.Warning);
        }
        finally { if (!IsDisposed) SetManualReviewBusy(false); }
    }

    private async Task CheckHistoricalAllowanceVoidAsync(InvoiceSyncIssue issue,EmployeeAdminLoginForm authorization)
    {
        SetManualReviewBusy(true);
        try
        {
            var result=await allowanceVoidWorkflow.CheckHistoricalAsync(issue,authorization.EnteredEmployeeNo,authorization.AuthenticatedPassword);
            if (!IsDisposed) { ReloadAll(); MessageBox.Show(this,result.Message,"官方查證"); }
        }
        catch (Exception error)
        {
            CYInvoice.Core.Storage.IssueDiagnosticLog.RecordProblem(error,"SyncIssuesForm"); if(!IsDisposed)MessageBox.Show(this,error.Message,"官方查證未完成"); }
        finally { if(!IsDisposed)SetManualReviewBusy(false); }
    }

    private async Task ApproveVoidManualReviewAsync(InvoiceSyncIssue issue, EmployeeAdminLoginForm authorization)
    {
        if (MessageBox.Show(this,
                "這筆作廢申請的紙本電子發票證明聯先前尚未收回。\n\n確認後，CYInvoice 會重新查詢光貿最新狀態，再送出作廢。",
                "確認送出作廢", MessageBoxButtons.YesNo, MessageBoxIcon.Warning, MessageBoxDefaultButton.Button2) != DialogResult.Yes)
            return;
        var login = authorization;
        SetManualReviewBusy(true);
        try
        {
            var result = await voidWorkflow.ApproveManualReviewAsync(issue, login.EnteredEmployeeNo, login.AuthenticatedPassword);
            switch (result.Outcome)
            {
                case InvoiceVoidOutcome.Confirmed:
                case InvoiceVoidOutcome.AlreadyVoided:
                    MessageBox.Show(this, "光貿已確認發票作廢完成。", "作廢完成", MessageBoxButtons.OK, MessageBoxIcon.Information);
                    break;
                case InvoiceVoidOutcome.PendingConfirmation:
                    MessageBox.Show(this, "作廢已送出，等待光貿處理。",
                        "作廢結果待確認", MessageBoxButtons.OK, MessageBoxIcon.Warning);
                    break;
                case InvoiceVoidOutcome.Rejected:
                    MessageBox.Show(this, result.Message + "\n\n人工確認仍保留，尚未標記完成。", "作廢未完成", MessageBoxButtons.OK, MessageBoxIcon.Warning);
                    break;
                case InvoiceVoidOutcome.RetryReady:
                    MessageBox.Show(this, "先前等待作廢狀態已解除，本次沒有自動重送。\n人工確認仍保留，可重新確認後再次送出。", "請重新確認",
                        MessageBoxButtons.OK, MessageBoxIcon.Information);
                    break;
            }
            ReloadAll();
        }
        catch (Exception error)
        {
            CYInvoice.Core.Storage.IssueDiagnosticLog.RecordProblem(error,"SyncIssuesForm");
            MessageBox.Show(this, error.Message, "人工確認未完成", MessageBoxButtons.OK, MessageBoxIcon.Error);
        }
        finally { SetManualReviewBusy(false); }
    }

    private void ShowLocalAllowanceSendResult(LocalAllowanceSendResult result)
    {
        MessageBox.Show(this,
            $"原折讓單號：{result.AllowanceNumber}\n{result.Message}\n\n" +
            "系統會依原申請自動追蹤；問題已自動記錄在程式同目錄 log。",
            result.Outcome == LocalAllowanceSendOutcome.OfficiallyConfirmed ? "折讓完成" : "折讓處理結果", MessageBoxButtons.OK,
            result.Outcome == LocalAllowanceSendOutcome.Problem ? MessageBoxIcon.Warning : MessageBoxIcon.Information);
    }

    private async Task ApproveLocalAllowanceDraftAsync(InvoiceSyncIssue issue, EmployeeAdminLoginForm authorization)
    {
        if (manualReviewBusy || issue.ResolvedUtc is not null) return;
        var login = authorization;
        SetManualReviewBusy(true);
        try
        {
            // The manager sees a fresh official snapshot before signing off.
            var preview = await allowanceWorkflow.PreviewLocalDraftAsync(issue,
                login.EnteredEmployeeNo, login.AuthenticatedPassword);
            if (IsDisposed) return;
            var display=LocalAllowancePresentation(issue,AllowanceDetailRows(issue).Concat(new[] {
                    new KeyValuePair<string,string>("最新可折含稅額", preview.OfficialRemainingGross),
                    new KeyValuePair<string,string>("官方折讓歷史", FormatAllowances(preview.OfficialHistory)) }));
            using var approvalDetail = new ManualReviewDetailForm("折讓開立詳情",display.Fields,
                "核准並開立",allowCancelReturn:true,tables:display.Tables,allowanceDetails:true);
            if (approvalDetail.ShowDialog(this) != DialogResult.OK)return;
            if(approvalDetail.SelectedAction==ManualReviewDetailAction.CancelReturn){SetManualReviewBusy(false);CancelManualReview(issue,login);return;}
            if(approvalDetail.SelectedAction != ManualReviewDetailAction.Primary) return;
            using var progressWindow = new Form
            {
                Text = "折讓開立進度",
                ClientSize = new Size(570, 148),
                StartPosition = FormStartPosition.CenterParent,
                FormBorderStyle = FormBorderStyle.FixedDialog,
                MaximizeBox = false, MinimizeBox = false, ShowIcon = false,
                ShowInTaskbar = false, Font = Font,
                ControlBox = false
            };
            var progressText = new Label
            {
                Dock = DockStyle.Top, Height = 75, Padding = new Padding(12),
                Text = "主管核准後由程式連續配號及送交光貿，不再提供取消退回。"
            };
            progressWindow.Controls.Add(progressText);
            progressWindow.Show(this);
            try
            {
                var result = await allowanceWorkflow.ApproveAndIssueLocalDraftAsync(
                    issue, login.EnteredEmployeeNo, login.AuthenticatedPassword,
                    preview.OfficialSnapshotHash,
                    message =>
                    {
                        if (progressWindow.IsDisposed || !progressWindow.IsHandleCreated) return;
                        progressWindow.BeginInvoke((Action)(() =>
                        {
                            if (!progressWindow.IsDisposed) progressText.Text = message;
                        }));
                    },
                    lifetime.Token);
                if (!IsDisposed) ShowLocalAllowanceSendResult(result);
            }
            finally { progressWindow.Close(); }
            if (!IsDisposed) ReloadAll();
        }
        catch (Exception error)
        {
            CYInvoice.Core.Storage.IssueDiagnosticLog.RecordProblem(error,"SyncIssuesForm");
            if (!IsDisposed)
                MessageBox.Show(this, error.Message,
                    "Local 折讓核准未完成", MessageBoxButtons.OK, MessageBoxIcon.Error);
        }
        finally { if (!IsDisposed) SetManualReviewBusy(false); }
    }

    private async Task CheckHistoricalAllowanceAsync(InvoiceSyncIssue issue,EmployeeAdminLoginForm authorization)
    {
        SetManualReviewBusy(true);
        try
        {
            var result=await allowanceWorkflow.CheckHistoricalAsync(issue,authorization.EnteredEmployeeNo,authorization.AuthenticatedPassword);
            if(!IsDisposed) { ShowAllowanceResult(result); ReloadAll(); }
        }
        catch (Exception error)
        {
            CYInvoice.Core.Storage.IssueDiagnosticLog.RecordProblem(error,"SyncIssuesForm"); if(!IsDisposed)MessageBox.Show(this,error.Message,"官方查證未完成"); }
        finally { if(!IsDisposed)SetManualReviewBusy(false); }
    }

    private async Task ConfirmAllowanceCandidateAsync(InvoiceSyncIssue issue, InvoiceRecord record, InvoiceAllowanceManualReview review, EmployeeAdminLoginForm authorization)
    {
        var candidates = NewAllowanceCandidates(record, review);
        if (candidates.Count <= 1)
        {
            MessageBox.Show(this, "目前沒有多筆可供人工選擇的折讓候選。系統會在每次正常同步時繼續查詢。", "等待折讓確認",
                MessageBoxButtons.OK, MessageBoxIcon.Information);
            return;
        }
        var login = authorization;
        using var selector = new AllowanceCandidateForm(candidates);
        if (selector.ShowDialog(this) != DialogResult.OK || selector.SelectedAllowanceNumber.Length == 0) return;
        SetManualReviewBusy(true);
        try
        {
            var result = await allowanceWorkflow.ConfirmCandidateAsync(issue, selector.SelectedAllowanceNumber,
                login.EnteredEmployeeNo, login.AuthenticatedPassword);
            ShowAllowanceResult(result);
            ReloadAll();
        }
        catch (Exception error)
        {
            CYInvoice.Core.Storage.IssueDiagnosticLog.RecordProblem(error,"SyncIssuesForm");
            MessageBox.Show(this, error.Message, "折讓單號確認未完成", MessageBoxButtons.OK, MessageBoxIcon.Error);
        }
        finally { SetManualReviewBusy(false); }
    }

    private void ShowAllowanceResult(InvoiceAllowanceReconcileResult result)
    {
        switch (result.Outcome)
        {
            case InvoiceAllowanceReconcileOutcome.Confirmed:
                MessageBox.Show(this, result.Message, "折讓確認完成", MessageBoxButtons.OK, MessageBoxIcon.Information);
                break;
            case InvoiceAllowanceReconcileOutcome.PendingConfirmation:
                MessageBox.Show(this, result.Message + "\n\n系統會在既有同步時依原申請繼續查證。",
                    "折讓等待確認", MessageBoxButtons.OK, MessageBoxIcon.Warning);
                break;
            case InvoiceAllowanceReconcileOutcome.Problem:
                MessageBox.Show(this, result.Message + "\n\n這筆申請仍保留在「上傳問題」，不會自動誤結案。",
                    "折讓資料需要確認", MessageBoxButtons.OK, MessageBoxIcon.Warning);
                break;
        }
    }

    private void CancelManualReview(InvoiceSyncIssue issue, EmployeeAdminLoginForm authorization)
    {
        if (issue.ResolvedUtc is not null || manualReviewBusy || !IsManualReview(issue)) return;
        var allowance = IsAllowanceManualReview(issue);
        var allowanceVoid = IsAllowanceVoidManualReview(issue);
        using var returned=allowance||allowanceVoid?new ReturnReasonForm():null;
        if(returned is not null&&returned.ShowDialog(this)!=DialogResult.OK)return;
        var prompt = allowanceVoid
            ? "確定取消並退回這筆折讓作廢申請？\n\n不會對光貿執行折讓作廢。"
            : allowance
                ? "確定取消並退回這筆折讓申請？\n\n不會對光貿執行任何折讓操作。"
                : "確定取消並退回這筆作廢申請？\n\n不會向光貿送出作廢，發票會維持「已開立」。";
        if (MessageBox.Show(this, prompt, "取消退回", MessageBoxButtons.YesNo, MessageBoxIcon.Question, MessageBoxDefaultButton.Button2) != DialogResult.Yes)
            return;
        var login = authorization;
        SetManualReviewBusy(true);
        try
        {
            if (allowanceVoid)
            {
                allowanceVoidWorkflow.CancelManualReview(issue, login.EnteredEmployeeNo, login.AuthenticatedPassword,returned!.Reason);
                MessageBox.Show(this, "已取消退回；未對光貿執行折讓作廢。", "已取消", MessageBoxButtons.OK, MessageBoxIcon.Information);
            }
            else if (allowance)
            {
                allowanceWorkflow.CancelManualReview(issue, login.EnteredEmployeeNo, login.AuthenticatedPassword,returned!.Reason);
                MessageBox.Show(this, "已取消退回；未對光貿執行折讓。", "已取消", MessageBoxButtons.OK, MessageBoxIcon.Information);
            }
            else
            {
                voidWorkflow.CancelManualReview(issue, login.EnteredEmployeeNo, login.AuthenticatedPassword);
                MessageBox.Show(this, "已取消退回；未向光貿送出作廢。", "已取消", MessageBoxButtons.OK, MessageBoxIcon.Information);
            }
            RefreshOpenInvoiceDetails();
            ReloadAll();
        }
        catch (Exception error)
        {
            CYInvoice.Core.Storage.IssueDiagnosticLog.RecordProblem(error,"SyncIssuesForm");
            MessageBox.Show(this, error.Message, "取消退回失敗", MessageBoxButtons.OK, MessageBoxIcon.Error);
        }
        finally { SetManualReviewBusy(false); }
    }

    private static void RefreshOpenInvoiceDetails()
    {
        // Only reread the local invoice projection; no new Cloud request.
        foreach (var detail in Application.OpenForms.OfType<RecordDetailForm>().ToArray())
            detail.RefreshAllowanceState();
    }

    private void UpdateCrossDeviceButton()
    {
        if (IsDisposed) return;
        var settings = repository.Settings.LoadOrCreate();
        var selected = SelectedIssue();
        // Paper/manager waits moved from Upload Issues to Processing; keep
        // the original non-allowance cross-device report capability reachable.
        reportCrossDevice.Visible = settings.CloudMode != CloudModes.LocalOnly &&
            settings.CloudIdentityProvider == "CYID" &&
            (!processing || selected is { ResolvedUtc: null } &&
                CloudLocalWorkItemReferences.IsSupportedIssueType(selected.IssueType));
        reportCrossDevice.Enabled = reportCrossDevice.Visible && !manualReviewBusy &&
            settings.CloudEmployeeAuthorityReady &&
            settings.CloudWorkspaceId.Length > 0 && settings.CloudDeviceId.Length > 0 &&
            selected is { ResolvedUtc: null } &&
            CloudLocalWorkItemReferences.IsSupportedIssueType(selected.IssueType);
    }

    private async Task ReportCrossDeviceAsync()
    {
        var issue = SelectedIssue();
        if (manualReviewBusy || issue is null || issue.ResolvedUtc is not null ||
            !CloudLocalWorkItemReferences.IsSupportedIssueType(issue.IssueType)) return;
        var settings = repository.Settings.LoadOrCreate();
        if (settings.CloudMode == CloudModes.LocalOnly || settings.CloudIdentityProvider != "CYID" ||
            !settings.CloudEmployeeAuthorityReady || settings.CloudWorkspaceId.Length == 0 ||
            settings.CloudDeviceId.Length == 0 || string.IsNullOrWhiteSpace(settings.CloudBaseUrl)) return;
        if (!issueStore.Unresolved(accountKey).Any(x => x.Id == issue.Id && x.IssueType == issue.IssueType))
        {
            MessageBox.Show(this, "這筆異常已更新或結案，請重新整理。", "回報跨機",
                MessageBoxButtons.OK, MessageBoxIcon.Information);
            return;
        }
        var token = repository.Settings.CloudDeviceToken(settings);
        CloudLocalWorkItemReference source;
        try { source = CloudLocalWorkItemReferences.FromLocalIssue(issue, token); }
        catch (ArgumentException diagnosticError10)
        {
            CYInvoice.Core.Storage.IssueDiagnosticLog.RecordProblem(diagnosticError10,"SyncIssuesForm");
            MessageBox.Show(this, "此筆不是 3.1 支援的非折讓例外，無法回報跨機。", "回報跨機",
                MessageBoxButtons.OK, MessageBoxIcon.Information);
            return;
        }
        var purpose = source.Kind == "VOID" ? "未收回紙本作廢覆核" : "上傳問題";
        if (MessageBox.Show(this,
                $"是否回報「{purpose}」給其他 CYID 管理員？\n\n" +
                "僅傳問題類型與不可反查的摘要，不傳發票、買方或訂單資料。\n" +
                "不會執行光貿作廢、重送上傳或變更官方狀態。",
                "回報跨機", MessageBoxButtons.YesNo, MessageBoxIcon.Question,
                MessageBoxDefaultButton.Button2) != DialogResult.Yes) return;
        using var login = new EmployeeAdminLoginForm(repository, requiredRole: null, requireOnline: true);
        if (login.ShowDialog(this) != DialogResult.OK) return;
        SetManualReviewBusy(true);
        UpdateCrossDeviceButton();
        try
        {
            using var http = new HttpClient(new HttpClientHandler { AllowAutoRedirect = false });
            var client = new CloudWorkItemClient(http,
                new Uri(settings.CloudBaseUrl, UriKind.Absolute), token, settings.CloudWorkspaceId);
            var environment = settings.Environment == Environments.Test ? "test" : "production";
            if (source.Kind == "VOID")
                await client.SubmitVoidReviewAsync(new CloudVoidReviewRequest(
                    source.ItemId, environment, source.ReferenceHash),
                    login.EnteredEmployeeNo, login.AuthenticatedPassword);
            else
                await client.ReportUploadIssueAsync(new CloudUploadIssueReport(
                    source.ItemId, environment, source.ReferenceHash, source.IssueCode!),
                    login.EnteredEmployeeNo, login.AuthenticatedPassword);
            MessageBox.Show(this,
                "已建立跨機人工待辦（非官方作廢／上傳成功）。\n工作項目 ID：" + source.ItemId,
                "回報完成", MessageBoxButtons.OK, MessageBoxIcon.Information);
        }
        catch (Exception error)
        {
            CYInvoice.Core.Storage.IssueDiagnosticLog.RecordProblem(error,"SyncIssuesForm");
            // Network/DB reply unknown: do NOT send another mutation.
            // The same HMAC-derived ID is available for manager readback.
            var notReady = error is CloudApiException cloud && cloud.Code == "WORK_ITEMS_NOT_READY";
            MessageBox.Show(this,
                notReady ? "3.1 跨機功能尚未啟用，等待本機 MCP 最後升級。"
                    : "結果尚未確認或來源重複，請由管理員依原 ID 查回，勿重送：\n" + source.ItemId,
                "回報跨機", MessageBoxButtons.OK, MessageBoxIcon.Warning);
        }
        finally
        {
            SetManualReviewBusy(false);
            UpdateCrossDeviceButton();
        }
    }

    private InvoiceSyncIssue? SelectedIssue() =>
        list.SelectedItems.Count == 1 ? list.SelectedItems[0].Tag as InvoiceSyncIssue : null;

    private void SetManualReviewBusy(bool busy)
    {
        manualReviewBusy = busy;
        list.Enabled = !busy;
        moreWorkItems.Enabled = !busy && nextWorkItemCursor is not null;
    }

    private IReadOnlyList<KeyValuePair<string, string>> VoidDetailRows(InvoiceSyncIssue issue)
    {
        var rows = CommonDetailRows(issue).ToList();
        var record = TryFindIssueRecord(issue);
        var review = record is null ? null : voidWorkflow.ManualReviewFor(record);
        var handled = record is null ? null : voidWorkflow.HandledReviewFor(record);
        var parsed = VoidOperationSessionCache.Parse(VoidOperationSessionCache.ReasonFor(issue.InvoiceNumber));
        var requester = review?.RequesterEmployeeNo ?? handled?.RequesterEmployeeNo ?? parsed?.UserEmployeeNo ?? "";
        var requested = review?.RequestedUtc ?? handled?.RequestedUtc;
        rows.Add(new("申請員工", EmployeeDisplay(requester, review?.RequesterName ?? handled?.RequesterName)));
        rows.Add(new("申請時間", requested is null ? "－" : requested.Value.ToLocalTime().ToString("yyyy/MM/dd HH:mm:ss")));
        rows.Add(new("作廢原因", review?.Reason ?? handled?.Reason ?? parsed?.Reason ?? "－"));
        rows.Add(new("處理管理員", EmployeeDisplay(handled?.ReviewerEmployeeNo ?? parsed?.ReviewerEmployeeNo ?? "", handled?.ReviewerName)));
        rows.Add(new("處理狀態", issue.ResolvedUtc is not null ? "已解決" : "等待管理員人工確認"));
        return rows;
    }

    private IReadOnlyList<KeyValuePair<string, string>> AllowanceDetailRows(InvoiceSyncIssue issue)
    {
        var rows = CommonDetailRows(issue).ToList();
        var record = TryFindIssueRecord(issue);
        var review = record is null ? null :
            allowanceWorkflow.ManualReviewFor(record) ??
            (issue.ResolvedUtc is null ? null : allowanceWorkflow.HandledReviewFor(record));
        if (review is not null && Math.Abs((review.RequestedUtc - issue.CreatedUtc).TotalMinutes) > 5)
            review = null;
        rows.Add(new("申請員工", EmployeeDisplay(review?.RequesterEmployeeNo ?? "", review?.RequesterName)));
        rows.Add(new("申請時間", review is null ? "－" : review.RequestedUtc.ToLocalTime().ToString("yyyy/MM/dd HH:mm:ss")));
        rows.Add(new("折讓原因", review?.Reason ?? "－"));
        if (review?.DraftItems is { } items)
            rows.Add(new("本次折讓明細", string.Join("\n", items.Select(i =>
                $"{i.OriginalDescription}　數量 {i.Quantity}　單價 {i.UnitPrice}　未稅 {i.Amount}　稅 {i.Tax}"))));
        if (review?.LocalApprovedUtc is { } approved)
        {
            rows.Add(new("覆核主管", EmployeeDisplay(review.LocalApproverEmployeeNo, review.LocalApproverName)));
            rows.Add(new("核准時間", approved.ToLocalTime().ToString("yyyy/MM/dd HH:mm:ss")));
            var reservation = issue.ResolvedUtc is null
                ? allowanceWorkflow.LocalReservationFor(issue) : null;
            rows.Add(new("折讓單號", reservation?.AllowanceNumber ?? "配號中"));
            rows.Add(new("正式送出", reservation?.Status switch
            {
                null => "主管已核准，程式自動處理中",
                "reserved" => "已配號，正在送交光貿",
                "sending" => "系統已送出，正依原號自動查回",
                "confirmed" => "已依官方原號及完整明細核對完成",
                "occupied_external" => "官方明確拒絕佔號，程式會自動改配下一號",
                _ => "未知狀態，禁止操作"
            }));
        }
        if(review?.CancelledUtc is { } returned) {
            rows.Add(new("退回原因",review.ReturnReason));rows.Add(new("退回主管",EmployeeDisplay(review.CancelledByEmployeeNo,review.ReturnedByName)));
            rows.Add(new("退回時間",returned.ToLocalTime().ToString("yyyy/MM/dd HH:mm:ss")));
        }
        rows.Add(new("處理管理員", EmployeeDisplay(review?.HandlerEmployeeNo ?? "")));
        rows.Add(new("人工處理時間", review?.ManualCompletedUtc is { } completed
            ? completed.ToLocalTime().ToString("yyyy/MM/dd HH:mm:ss") : "－"));
        if (review is not null)
        {
            var taxInclusive = review.TaxInclusiveAmount;
            var tax = review.DraftItems?.Sum(item=>item.Tax);
            var untaxed = review.DraftItems?.Sum(item=>item.Amount);
            rows.Add(new("未稅折讓金額",untaxed is { } net?MoneyFormatter.Decimal(net.ToString(CultureInfo.InvariantCulture)):"未取得原申請金額"));
            rows.Add(new("稅額",tax is { } value?MoneyFormatter.Decimal(value.ToString(CultureInfo.InvariantCulture)):"未取得原申請金額"));
            rows.Add(new("含稅折讓總額", MoneyFormatter.Integer(taxInclusive)));
        }
        else
        {
            rows.Add(new("未稅折讓金額", "－"));
            rows.Add(new("含稅折讓總額", "－"));
        }
        rows.Add(new("處理狀態", issue.ResolvedUtc is not null
            ? "已人工處理"
            : review?.LocalApprovedUtc is not null ? "主管已核准，程式自動處理中"
            : review?.AwaitingConfirmation == true ? "等待光貿確認" : "等待管理員人工處理"));
        if (record is not null)
        {
            rows.Add(new("官方折讓資料", FormatAllowances(InvoiceAllowanceMetadata.ReadOfficial(record))));
            if (review is not null && review.AwaitingConfirmation)
                rows.Add(new("本次新增候選", FormatAllowances(NewAllowanceCandidates(record, review))));
        }
        return rows;
    }

    private (IReadOnlyList<KeyValuePair<string,string>> Fields,IReadOnlyList<BusinessDetailTable> Tables) LocalAllowancePresentation(
        InvoiceSyncIssue issue,IEnumerable<KeyValuePair<string,string>> fields)
    {
        var record=TryFindIssueRecord(issue);
        var tables=new List<BusinessDetailTable>();
        if(record is not null&&(allowanceWorkflow.ManualReviewFor(record)??(issue.ResolvedUtc is null?null:allowanceWorkflow.HandledReviewFor(record)))?.DraftItems is { } items)
            tables.Add(AllowanceDetailPresentation.Draft(items));
        if(record is not null) {
            var voidReview=allowanceVoidWorkflow.ManualReviewFor(record);
            if(issue.ResolvedUtc is not null&&record.ExtensionData?.TryGetValue("cyinvoice_allowance_void_handled_"+issue.Id,out var handled)==true)
                voidReview=handled.Deserialize<InvoiceAllowanceVoidManualReview>();
            if(voidReview?.OriginalAllowance is { } originalAllowance)tables.Add(AllowanceDetailPresentation.Official(originalAllowance));
        }
        return AllowanceDetailPresentation.Build(record,fields.Where(row=>row.Key is not ("原折讓商品" or "原發票商品" or "本次折讓明細" or "原發票官方折讓" or "官方折讓資料" or "原買受人")).ToArray(),tables);
    }

    private IReadOnlyList<KeyValuePair<string, string>> AllowanceVoidDetailRows(InvoiceSyncIssue issue)
    {
        var rows = CommonDetailRows(issue).ToList();
        var record = TryFindIssueRecord(issue);
        var review = record is null ? null : allowanceVoidWorkflow.ManualReviewFor(record);
        if (issue.ResolvedUtc is not null && record?.ExtensionData?.TryGetValue("cyinvoice_allowance_void_handled_" + issue.Id, out var handled) == true)
            review = handled.Deserialize<InvoiceAllowanceVoidManualReview>();
        rows.Add(new("折讓單號", review?.AllowanceNumber ?? "－"));
        rows.Add(new("申請員工", EmployeeDisplay(review?.RequesterEmployeeNo ?? "", review?.RequesterName)));
        rows.Add(new("申請時間", review is null ? "－" : review.RequestedUtc.ToLocalTime().ToString("yyyy/MM/dd HH:mm:ss")));
        rows.Add(new("折讓作廢原因", review?.Reason ?? "－"));
        if(review?.ReturnedUtc is { } returned) {
            rows.Add(new("退回原因",review.ReturnReason));rows.Add(new("退回主管",EmployeeDisplay(review.ReviewerEmployeeNo,review.ReviewerName)));
            rows.Add(new("退回時間",returned.ToLocalTime().ToString("yyyy/MM/dd HH:mm:ss")));
        }
        var api = allowanceVoidWorkflow.LocalApprovalFor(issue);
        rows.Add(new("處理狀態", api?.Claimed == true ? "主管已核准，系統正依原號自動查證與處理" :
            review?.ReturnedUtc is not null?"已退回":issue.ResolvedUtc is not null ? "已完成" : api is not null ? "主管已核准，系統自動處理中" : "等待主管核准"));
        if (api is not null)
        {
            rows.Add(new("覆核主管", EmployeeDisplay(api.ManagerEmployeeNo, review?.ReviewerName)));
            rows.Add(new("核准時間",review?.ApprovedUtc?.ToLocalTime().ToString("yyyy/MM/dd HH:mm:ss")??"未取得"));
            // Existing expires_utc is retained only for compatibility with old approvals.
            rows.Add(new("官方作廢查回", api.LastObservation == "official_void_observed_unattributed"
                ? "原號 D0501／99；尚無法歸因於本次送出" : api.Claimed ? "尚未取得可確認的官方作廢證據" : "尚未送出"));
        }
        return rows;
    }

    private static string FormatAllowanceItems(JsonElement? items)
    {
        if(items is not {ValueKind:JsonValueKind.Array} lines)return "－";
        string Value(JsonElement item,string key)=>item.TryGetProperty(key,out var value)?value.ToString():"－";
        return string.Join("\n",lines.EnumerateArray().Select(i=>
            $"{Value(i,"original_description")}　數量 {Value(i,"quantity")}　單價 {Value(i,"unit_price")}　未稅 {Value(i,"amount")}　稅 {Value(i,"tax")}"));
    }

    private (string, string) CloudInvoiceIdentity(InvoiceSyncIssue issue, InvoiceRecord? pending = null, IReadOnlyList<InvoiceRecord>? loadedRecords = null)
    {
        var projection = issueStore.CloudProjection(accountKey, issue.OrderId,
            issue.IssueType.Contains("_void_", StringComparison.Ordinal) ? "void" : "issue");
        var records = loadedRecords ?? repository.Invoices.LoadOrCreate().Where(r => r.Environment + "|" + r.SellerInvoice == accountKey).ToArray();
        var pendingMatches = records.Where(r => CloudAllowanceSubmissionService.HasPending(r) &&
            CloudAllowanceSubmissionService.PendingApplicationId(r) == issue.OrderId).ToArray();
        pending ??= pendingMatches.Length == 1 ? pendingMatches[0] : null;
        var number = pending?.InvoiceNumber ?? projection?.OriginalInvoiceNumber ?? issue.InvoiceNumber;
        var matching = records.Where(r => number.Length != 0 && r.InvoiceNumber == number).ToArray();
        var local = pending ?? (matching.Length == 1 ? matching[0] : null);
        var order = local?.OrderId ?? projection?.OriginalOrderId ?? "";
        return (number, local is null && accountKey.StartsWith("test|", StringComparison.Ordinal)
            ? TestOrderIdPrefix.StripIfPresent(order) : order);
    }

    private IEnumerable<KeyValuePair<string, string>> CommonDetailRows(InvoiceSyncIssue issue)
    {
        yield return new("類型", DisplayType(issue.IssueType));
        var identity = IsCloudAllowance(issue) ? CloudInvoiceIdentity(issue) : (issue.InvoiceNumber, issue.OrderId);
        yield return new("發票號碼", identity.Item1.Length == 0 ? "尚未取得" : identity.Item1);
        yield return new("訂單編號", identity.Item2.Length == 0 ? "尚未取得" : identity.Item2);
        yield return new("待辦建立時間", issue.CreatedUtc.ToLocalTime().ToString("yyyy/MM/dd HH:mm:ss"));
        yield return new("目前訊息", issue.Message);
        var record = TryFindIssueRecord(issue);
        if (record is null) yield break;
        yield return new("原發票日期", record.InvoiceDate.ToString());
        yield return new("原買受人", record.BuyerName + "／" + record.BuyerIdentifier);
        yield return new("原發票含稅金額", MoneyFormatter.Integer(record.Amount));
        yield return new("原發票商品", string.Join("\n", record.Items.Select(i =>
            $"{i.Description}　數量 {i.QuantityDecimal}　單價 {i.UnitPriceDecimal}")));
        yield return new("原發票官方折讓", FormatAllowances(InvoiceAllowanceMetadata.ReadOfficial(record)));
        string remaining;
        try { remaining=InvoiceAllowanceMetadata.RemainingGross(record).ToString(); }
        catch(InvalidOperationException error) { IssueDiagnosticLog.RecordProblem(error,"SyncIssuesForm");remaining="尚未取得完整官方摘要"; }
        yield return new("目前可折含稅額",remaining);
    }

    private IEnumerable<KeyValuePair<string,string>> VoidParticipantRows(InvoiceRecord record)
    {
        var request=voidWorkflow.ManualReviewFor(record);
        var handled=voidWorkflow.HandledReviewFor(record);
        if (request is null && handled is null) yield break;
        yield return new("申請作廢",EmployeeDisplay(request?.RequesterEmployeeNo ?? handled!.RequesterEmployeeNo,request?.RequesterName ?? handled!.RequesterName));
        if (handled is not null) yield return new("核准管理員",EmployeeDisplay(handled.ReviewerEmployeeNo,handled.ReviewerName));
    }

    private string EmployeeDisplay(string employeeNo, string? savedName = null) =>
        EmployeeDisplayText.Format(repository, employeeNo, savedName);

    private InvoiceRecord FindIssueRecord(InvoiceSyncIssue issue) =>
        TryFindIssueRecord(issue) ?? throw new InvalidOperationException("本機找不到這筆人工確認對應的發票");

    private InvoiceRecord? TryFindIssueRecord(InvoiceSyncIssue issue)
    {
        var settings = repository.Settings.LoadOrCreate();
        var sellerInvoice = settings.Environment == Environments.Test ? AmegoDefaults.TestInvoice : settings.ProductionInvoice.Trim();
        var cloud=IsCloudAllowance(issue)?CloudInvoiceIdentity(issue):("","");
        var number=cloud.Item1.Length>0?cloud.Item1:issue.InvoiceNumber;
        var order=cloud.Item2.Length>0?cloud.Item2:issue.OrderId;
        var matches = repository.Invoices.LoadOrCreate()
            .Where(record => string.Equals(record.Environment, settings.Environment, StringComparison.Ordinal))
            .Where(record => record.SellerInvoice.Trim().Length == 0 || string.Equals(record.SellerInvoice.Trim(), sellerInvoice, StringComparison.Ordinal))
            .Where(record =>
                (number.Trim().Length != 0 && string.Equals(record.InvoiceNumber.Trim(), number.Trim(), StringComparison.OrdinalIgnoreCase)) ||
                (order.Trim().Length != 0 && string.Equals(EffectiveOrderId(record), order.Trim(), StringComparison.Ordinal)))
            .ToArray();
        if (matches.Length > 1) throw new InvalidDataException("人工確認對到多筆本機發票，已停止處理");
        return matches.SingleOrDefault();
    }

    private static IReadOnlyList<InvoiceAllowanceResult> NewAllowanceCandidates(InvoiceRecord record, InvoiceAllowanceManualReview review)
    {
        var baseline = new HashSet<string>(review.BaselineAllowanceNumbers ?? [], StringComparer.OrdinalIgnoreCase);
        return InvoiceAllowanceMetadata.ReadOfficial(record)
            .Where(item => item.AllowanceNumber.Trim().Length != 0)
            .Where(item => !baseline.Contains(item.AllowanceNumber.Trim()))
            .ToArray();
    }

    private static string FormatAllowances(IReadOnlyList<InvoiceAllowanceResult> values)
    {
        if (values.Count == 0) return "無";
        return string.Join("\r\n", values.Select(item =>
        {
            var amount = "?";
            try { amount = FixedDecimal.Add(FixedDecimal.Parse(item.TotalAmount), FixedDecimal.Parse(item.TaxAmount)).ToString(); }
            catch (Exception error) when (error is FormatException or OverflowException)
        {
            CYInvoice.Core.Storage.IssueDiagnosticLog.RecordProblem(error,"SyncIssuesForm"); }
            return $"{item.AllowanceNumber}｜{item.AllowanceDate}｜{item.InvoiceType}｜狀態 {item.InvoiceStatus}｜含稅 {amount}";
        }));
    }

    private static string EffectiveOrderId(InvoiceRecord record) =>
        record.ApiOrderId.Trim().Length != 0 ? record.ApiOrderId.Trim() :
        record.OrderId.Trim().Length != 0 ? record.OrderId.Trim() : record.OriginalOrderId.Trim();

    private void DeleteCheckedFailed()
    {
        var records = list.CheckedItems.Cast<ListViewItem>().Select(item => item.Tag).OfType<InvoiceRecord>().ToArray();
        if (records.Length == 0 || !ConfirmFailedDeletion(records.Length, clearAll: false)) return;
        DeleteFailedRecords(records);
    }

    private void ClearAllFailed()
    {
        var records = CurrentFailedRecords().ToArray();
        if (records.Length == 0 || !ConfirmFailedDeletion(records.Length, clearAll: true)) return;
        DeleteFailedRecords(records);
    }

    private bool ConfirmFailedDeletion(int count, bool clearAll) => MessageBox.Show(
        this,
        clearAll
            ? $"確定清除全部 {count} 筆開立失敗紀錄？\n\n此操作只清除 CYInvoice 本機的開立失敗紀錄，不影響上傳問題及光貿資料。"
            : $"確定刪除勾選的 {count} 筆開立失敗紀錄？\n\n此操作只刪除 CYInvoice 本機紀錄，不會影響光貿資料。",
        clearAll ? "清除開立失敗紀錄" : "刪除開立失敗紀錄",
        MessageBoxButtons.YesNo,
        MessageBoxIcon.Warning,
        MessageBoxDefaultButton.Button2) == DialogResult.Yes;

    private void DeleteFailedRecords(IReadOnlyCollection<InvoiceRecord> records)
    {
        try
        {
            failedStore.Delete(records);
            ReloadAll();
        }
        catch (Exception error)
        {
            CYInvoice.Core.Storage.IssueDiagnosticLog.RecordProblem(error,"SyncIssuesForm");
            MessageBox.Show(this, "刪除開立失敗紀錄失敗：" + error.Message, "刪除失敗", MessageBoxButtons.OK, MessageBoxIcon.Error);
        }
    }

    private IReadOnlyList<InvoiceRecord> CurrentFailedRecords()
    {
        var settings = repository.Settings.LoadOrCreate();
        var sellerInvoice = settings.Environment == Environments.Test ? AmegoDefaults.TestInvoice : settings.ProductionInvoice.Trim();
        return repository.Invoices.LoadOrCreate()
            .Where(record => string.Equals(record.Environment, settings.Environment, StringComparison.Ordinal))
            .Where(record => record.SellerInvoice.Trim().Length == 0 || string.Equals(record.SellerInvoice.Trim(), sellerInvoice, StringComparison.Ordinal))
            .Where(record => string.Equals(record.InvoiceState, InvoiceStates.Failed, StringComparison.Ordinal))
            .OrderByDescending(record => FullIssueTime(record), StringComparer.Ordinal)
            .ToArray();
    }

    private static bool IsPendingAllowanceStatus(int status) => status is
        UploadStatuses.Pending or UploadStatuses.Uploading or UploadStatuses.Uploaded or UploadStatuses.Processing or UploadStatuses.Confirming;

    private void UpdateFailedButtons()
    {
        if (IsDisposed) return;
        var count = list.CheckedItems.Cast<ListViewItem>().Count(item => item.Tag is InvoiceRecord);
        deleteFailed.Text = count == 0 ? "刪除勾選" : $"刪除勾選 ({count})";
        deleteFailed.Enabled = count > 0;
        clearFailed.Enabled = list.Items.Cast<ListViewItem>().Any(item => item.Tag is InvoiceRecord);
    }

    private CloudAllowanceApprovalProblem? CloudApprovalProblem(InvoiceSyncIssue issue) =>
        IsCloudAllowance(issue) && issue.IssueType.EndsWith("_problem", StringComparison.Ordinal)
            ? issueStore.CloudProjection(accountKey,issue.OrderId,issue.IssueType.Contains("_void_",StringComparison.Ordinal)?"void":"issue")?.ApprovalProblem
            : null;

    private string IssueState(InvoiceSyncIssue issue)
    {
        if(IsCloudAllowance(issue)) {
            var projection=issueStore.CloudProjection(accountKey,issue.OrderId,issue.IssueType.Contains("_void_",StringComparison.Ordinal)?"void":"issue");
            if(projection?.ReturnAcknowledgementRequired==true&&issue.ResolvedUtc is null)return "待管理員確認";
            if(projection?.Status=="withdrawn")return "已退回";
            if(projection?.ExecutionState=="completed")return "已完成";
            if(projection?.ApprovalProblem is { } problem)return problem.Label;
            if(projection?.Status is "open" or "review")return "待主管核准";
            if(projection?.ExecutionState=="problem")return "處理未完成";
            return projection?.Progress.Length>0?projection.Progress:"程式處理中";
        }
        if (issue.ResolvedUtc is not null)
            return IsAllowanceManualReview(issue) || IsAllowanceVoidManualReview(issue) ? "已人工處理" : "已解決";
        if (processing && NeedsManagerApproval(issue)) return "待主管核准";
        if (processing && (IsCloudAllowance(issue) || IsAllowanceManualReview(issue) || IsAllowanceVoidManualReview(issue)))
            return "系統處理中";
        if (administrativeClosure.IsActiveWorkIssue(issue))
        {
            try { if (administrativeClosure.CanClose(issue)) return "可結案"; }
            catch (Exception diagnosticError11)
        {
            CYInvoice.Core.Storage.IssueDiagnosticLog.RecordProblem(diagnosticError11,"SyncIssuesForm"); }
        }
        if (IsAllowanceManualReview(issue))
        {
            try
            {
                var record = FindIssueRecord(issue);
                return allowanceWorkflow.ManualReviewFor(record)?.AwaitingConfirmation == true ? "等待確認" : "人工確認";
            }
            catch (Exception diagnosticError12)
        {
            CYInvoice.Core.Storage.IssueDiagnosticLog.RecordProblem(diagnosticError12,"SyncIssuesForm"); return "人工確認"; }
        }
        if (IsVoidManualReview(issue) || IsAllowanceVoidManualReview(issue)) return "人工確認";
        return lastRead is not null && issue.CreatedUtc <= lastRead.Value ? "已讀" : "未讀";
    }

    // Display status only; business execution and authority stay with the original workflows.
    private bool NeedsManagerApproval(InvoiceSyncIssue issue)
    {
        if (IsCloudAllowance(issue)) {
            var projection = issueStore.CloudProjection(accountKey, issue.OrderId,
                issue.IssueType.Contains("_void_", StringComparison.Ordinal) ? "void" : "issue");
            return projection?.Status is "open" or "review";
        }
        if (IsAllowanceVoidManualReview(issue))
            return allowanceVoidWorkflow.LocalApprovalFor(issue) is null;
        if (IsAllowanceManualReview(issue))
        {
            var record=TryFindIssueRecord(issue);
            var review=record is null?null:allowanceWorkflow.ManualReviewFor(record);
            if (review is null || review.LocalApprovedUtc is not null) return false;
            if (!review.AwaitingConfirmation) return true;
            var candidates = NewAllowanceCandidates(record!, review);
            return candidates.Count > 1 && candidates.All(item => !IsPendingAllowanceStatus(item.InvoiceStatus));
        }
        if (IsVoidManualReview(issue) && TryFindIssueRecord(issue) is { } pending && InvoiceVoidService.IsOfficiallyPending(pending))
            return false;
        return IsVoidManualReview(issue);
    }

    private static bool IsManualReview(InvoiceSyncIssue issue) =>
        IsVoidManualReview(issue) || IsAllowanceManualReview(issue) || IsAllowanceVoidManualReview(issue);

    private static bool IsVoidManualReview(InvoiceSyncIssue issue) =>
        string.Equals(issue.IssueType, InvoiceVoidIssueTypes.ManualReview, StringComparison.Ordinal);

    private static bool IsAllowanceManualReview(InvoiceSyncIssue issue) =>
        string.Equals(issue.IssueType, InvoiceAllowanceIssueTypes.ManualReview, StringComparison.Ordinal);

    private static bool IsAllowanceVoidManualReview(InvoiceSyncIssue issue) =>
        string.Equals(issue.IssueType, InvoiceAllowanceVoidIssueTypes.ManualReview, StringComparison.Ordinal);

    private string CurrentAccountKey()
    {
        var settings = repository.Settings.LoadOrCreate();
        var sellerInvoice = settings.Environment == Environments.Test ? AmegoDefaults.TestInvoice : settings.ProductionInvoice.Trim();
        if (sellerInvoice.Length == 0) throw new InvalidOperationException("目前環境缺少可識別的公司統編");
        return settings.Environment + "|" + sellerInvoice;
    }

    private void LayoutColumns()
    {
        if (list.Columns.Count != DefaultWidths.Length || list.ClientSize.Width <= 0) return;
        var widths = DefaultWidths.ToArray();
        var available = Math.Max(1, list.ClientSize.Width - SystemInformation.VerticalScrollBarWidth - 4);
        widths[4] = Math.Max(60, available - widths.Where((_, index) => index != 4).Sum());
        settingColumnWidths = true;
        try
        {
            for (var index = 0; index < widths.Length; index++)
                if (list.Columns[index].Width != widths[index]) list.Columns[index].Width = widths[index];
        }
        finally { settingColumnWidths = false; }
    }

    private void ShowClippedContentToolTip(object? sender, MouseEventArgs eventArgs)
    {
        var hit = list.HitTest(eventArgs.Location);
        var content = hit.Item is { } item && item.SubItems.Count > 4 &&
            ReferenceEquals(hit.SubItem, item.SubItems[4])
            ? item.SubItems[4].Text : string.Empty;
        var available = list.Columns[4].Width - 12;
        if (content.Length == 0 || TextRenderer.MeasureText(content, list.Font).Width <= available)
            content = string.Empty;
        if (content == visibleToolTip) return;
        visibleToolTip = content;
        contentToolTip.SetToolTip(list, content);
    }

    private void ClearContentToolTip()
    {
        visibleToolTip = string.Empty;
        contentToolTip.SetToolTip(list, string.Empty);
    }

    protected override void Dispose(bool disposing)
    {
        if (disposing && !IsDisposed)
        {
            lifetime.Cancel();
            lifetime.Dispose();
            list.ContextMenuStrip?.Dispose();
            contentToolTip.Dispose();
        }
        base.Dispose(disposing);
    }

    private static void ApplyZebra(ListViewItem row, int index)
    {
        row.UseItemStyleForSubItems = false;
        var background = index % 2 == 0 ? Color.White : Color.FromArgb(238, 244, 250);
        foreach (ListViewItem.ListViewSubItem subItem in row.SubItems)
        {
            subItem.BackColor = background;
            if (subItem.ForeColor == Color.Empty) subItem.ForeColor = SystemColors.ControlText;
        }
    }

    private static string FullIssueTime(InvoiceRecord record) =>
        record.InvoiceDate.Trim().Length != 0 ? (record.InvoiceDate.Trim() + " " + record.InvoiceTime.Trim()).Trim() : record.SentAt.Trim();

    private static string ShortIssueTime(string value) => value.Length >= 16 ? value[..16] : value;

    private static string FriendlyFailureReason(string raw)
    {
        var message = raw.Trim();
        if (message.Length == 0) return "光貿未提供失敗原因";
        if (message.StartsWith("API code ", StringComparison.OrdinalIgnoreCase))
        {
            var colon = message.IndexOf(':');
            if (colon >= 0 && colon + 1 < message.Length) message = message[(colon + 1)..].Trim();
        }
        var field = FailureField(message);
        if (field.Length != 0)
        {
            if (ContainsAny(message, "required", "empty", "blank", "不可空", "不得空", "不能空")) return field + "不可空白";
            if (ContainsAny(message, "length", "長度")) return field + "長度不正確";
            if (ContainsAny(message, "duplicate", "already exists", "重複", "已存在")) return field + "重複";
            return field + "資料格式不正確";
        }
        if (message.Any(IsCjk)) return message;
        return "光貿拒絕此筆開立資料，請檢查發票內容";
    }

    private static string FailureField(string message)
    {
        var fields = new (string Technical, string Display)[]
        {
            ("BuyerIdentifier", "買受人統編"), ("BuyerName", "買受人名稱"), ("BuyerAddress", "買受人地址"),
            ("BuyerTelephoneNumber", "買受人電話"), ("BuyerEmailAddress", "買受人電子郵件"),
            ("OrderId", "訂單編號"), ("OrderID", "訂單編號"), ("SalesAmount", "銷售額"),
            ("TaxAmount", "稅額"), ("TotalAmount", "發票總額"), ("ProductItem", "商品明細"),
            ("Description", "商品名稱"), ("Quantity", "商品數量"), ("UnitPrice", "商品單價"),
            ("CarrierType", "載具類型"), ("CarrierId1", "載具號碼"), ("CarrierId2", "載具號碼"),
            ("NPOBAN", "捐贈碼"), ("MainRemark", "備註"), ("DetailVat", "明細含稅設定"),
        };
        foreach (var field in fields)
            if (message.Contains(field.Technical, StringComparison.OrdinalIgnoreCase)) return field.Display;
        return string.Empty;
    }

    private static bool ContainsAny(string value, params string[] terms) =>
        terms.Any(term => value.Contains(term, StringComparison.OrdinalIgnoreCase));

    private static bool IsCjk(char value) => value is >= '\u3400' and <= '\u9fff';

    internal void VerifySmokeFailedRecord(string recordId)
    {
        if (!list.Items.Cast<ListViewItem>().Any(row => row.Tag is InvoiceRecord record && record.Id == recordId))
            throw new InvalidOperationException("開立失敗紀錄未保留在上傳問題清單");
    }

    internal void VerifySmokeLayout()
    {
        if (Text != (processing ? "處理中" : "上傳問題") || ShowIcon || Math.Abs(Font.SizeInPoints - 10F) > 0.1F)
            throw new InvalidOperationException("上傳問題視窗標題、圖示或字級不正確");
        if (Controls.Count != 1 || Controls[0] != root || Descendants(this).OfType<TabControl>().Any() ||
            Descendants(this).OfType<ComboBox>().Any())
            throw new InvalidOperationException("處理中必須沿用單一清單，不得依來源或狀態再新增頁籤與篩選。");
        if (!listHost.UsesOnlyNativeScrollBar || list.CheckBoxes == processing || list.Columns.Count != 6 || !list.GridLines || !list.Scrollable)
            throw new InvalidOperationException("上傳問題單一清單結構不正確");
        if (list.Columns[5].Text != "狀態" || clearFailed.Text != "清除開立失敗紀錄")
            throw new InvalidOperationException("上傳問題欄位或開立失敗清除按鈕不正確");
        if (Descendants(this).OfType<Button>().Any(button => button.Text is "標記已解決" or "查看明細" or "確認送出作廢" or "取消退回"))
            throw new InvalidOperationException("上傳問題主視窗仍保留待辦操作按鈕，操作應位於雙擊後的詳細視窗");
        if (FriendlyFailureReason("API code 3040122: BuyerIdentifier invalid") != "買受人統編資料格式不正確")
            throw new InvalidOperationException("開立失敗原因未轉為可理解中文");
        if (HistoricalReadbackAction != "查證官方資料")
            throw new InvalidOperationException("舊待辦僅提供原號唯讀查證。");
        if (DisplayType(InvoiceVoidIssueTypes.ManualReview) != "紙本作廢確認" ||
            DisplayType(InvoiceVoidSyncIssueTypes.PendingConfirmation) != "作廢結果待確認" ||
            DisplayType(InvoiceAllowanceIssueTypes.ManualReview) != "折讓人工處理" ||
            DisplayType(InvoiceAllowanceVoidIssueTypes.ManualReview) != "折讓作廢人工處理")
            throw new InvalidOperationException("人工確認問題類型顯示不正確");
    }

    private static IEnumerable<Control> Descendants(Control parent)
    {
        foreach (Control child in parent.Controls)
        {
            yield return child;
            foreach (var nested in Descendants(child)) yield return nested;
        }
    }

    // Keep old website paths visibly distinct from the new authorized
    // g0401/g0501 workflow until real financial acceptance permits removal.
    // These labels do not authorize a financial send or mark AMEGO success.
    internal const string HistoricalReadbackAction = "查證官方資料";

    private static string DisplayType(string type) => type switch
    {
        "cloud_allowance_issue_processing" => "折讓申請",
        "cloud_allowance_issue_problem" => "折讓申請待查證",
        "cloud_allowance_void_processing" => "折讓作廢申請",
        "cloud_allowance_void_problem" => "折讓作廢申請待查證",
        InvoiceSyncIssueTypes.InvoiceListFailed => "發票清單查詢失敗",
        InvoiceSyncIssueTypes.AllowanceLimitExceeded => "折讓每日查詢超限",
        InvoiceSyncIssueTypes.QueryFailed => "發票回查失敗",
        InvoiceSyncIssueTypes.RemoteNotFound => "光貿查無發票",
        InvoiceSyncIssueTypes.UnknownRemoteNotFound => "結果不明且光貿查無",
        InvoiceSyncIssueTypes.ReconciliationFailed => "同步比對失敗",
        InvoiceSyncIssueTypes.AmbiguousMatch => "本機資料無法唯一對應",
        InvoiceSyncIssueTypes.LocalWriteFailed => "本機資料庫寫入失敗",
        InvoiceVoidIssueTypes.ManualReview => "紙本作廢確認",
        InvoiceVoidSyncIssueTypes.PendingConfirmation => "作廢結果待確認",
        InvoiceAllowanceIssueTypes.ManualReview => "折讓人工處理",
        InvoiceAllowanceVoidIssueTypes.ManualReview => "折讓作廢人工處理",
        InvoiceSyncIssueTypes.AllowanceSystemReturned => "折讓退回結案（光貿拒絕）",
        InvoiceSyncIssueTypes.AllowanceVoidSystemReturned => "折讓作廢退回結案（光貿拒絕）",
        _ => type,
    };

    private static bool IsLocalSystemReturn(InvoiceSyncIssue issue) =>
        issue.IssueType is InvoiceSyncIssueTypes.AllowanceSystemReturned or InvoiceSyncIssueTypes.AllowanceVoidSystemReturned;

}
