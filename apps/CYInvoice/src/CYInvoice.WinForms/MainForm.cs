using CYInvoice.Core;
using CYInvoice.Core.Amego;
using CYInvoice.Core.Cloud;
using CYInvoice.Core.Invoicing;
using CYInvoice.Core.Storage;

namespace CYInvoice.WinForms;

internal sealed partial class MainForm : Form
{
    private static readonly Size DefaultClientSize = new(1264, 760);
    private const int WmNcHitTest = 0x0084;
    private const int WmSysCommand = 0x0112;
    private const int ScSize = 0xF000;
    private const int HtLeft = 10;
    private const int HtBottomRight = 17;
    private const int HtBorder = 18;
    private const int SyncIntervalMilliseconds = 5 * 60 * 1000;
    private const int HeaderButtonGap = 6;
    private const int EnvironmentTagWidth = 210;
    private const int EnvironmentTagHeight = 34;
    private const int BannerSideWidth = 450;
    private readonly LocalRepository repository;
    private readonly InvoiceService service;
    private readonly AutoInputPipeServer autoInputPipe;
    private readonly InvoiceSyncCoordinator syncCoordinator;
    private readonly HttpClient cloudHealthHttpClient = new();
    private readonly CancellationTokenSource syncLifetime = new();
    private readonly System.Windows.Forms.Timer syncTimer = new() { Interval = SyncIntervalMilliseconds };
    private readonly System.Windows.Forms.Timer connectionTimer = new() { Interval = 60_000 };
    private bool checkingConnections;
    private ConnectionBlockForm? connectionBlocker;
    private readonly InvoiceEntryControl invoicePage;
    private readonly RecordsControl recordsPage;
    private readonly Panel banner = new();
    private readonly TableLayoutPanel bannerLayout = new();
    private readonly FlowLayoutPanel environmentTags = new();
    private readonly Label environmentBadgeLabel = new();
    private readonly Label environmentWarningLabel = new();
    private readonly Label environmentCompanyLabel = new();
    private readonly TableLayoutPanel runtimeStatusLayout = new();
    private readonly Label runtimeModeLabel = new();
    private readonly Label runtimeSeparatorLabel = new() { Text = "/" };
    private readonly Label apiLabel = new();
    private readonly BusySpinner startupSpinner = new(22) { Visible = false, AccessibleName = "啟動處理中" };
    private readonly ToolTip apiToolTip = new();
    private readonly ToolTip runtimeModeToolTip = new();
    private readonly ToolTip environmentToolTip = new();
    private readonly TabControl tabs = new NoFocusCueTabControl();
    private readonly Panel tabHost = new();
    private readonly TabPage invoiceTab = new("開立發票");
    private readonly TabPage recordsTab = new("已開立發票清單");
    private readonly Button forgotPasswordButton = UiControls.StandardButton("忘記密碼");
    private bool ownsAccountManagement = true;
    // V3 allows app-owned account management only in Local mode.
    // A historical Built-in Cloud setting is preserved but cannot revive its retired account UI.
    private readonly Button accountManagementButton = UiControls.StandardButton("帳號管理");
    private readonly Button settingsButton = UiControls.StandardButton("設定");
    private readonly Label copyrightLabel = new()
    {
        Text = "Copyright © 2026 C.C. Liu, Chihyuan Co. All Rights Reserved.",
        AutoSize = true,
        Anchor = AnchorStyles.Right,
        ForeColor = Color.FromArgb(128, 128, 128),
        TextAlign = ContentAlignment.MiddleRight,
        Margin = new Padding(0, 0, 6, 0),
    };
    private bool shuttingDown;
    // Only set by the startup smoke to observe the real Settings login dialog.
    private Action<EmployeeAdminLoginForm>? settingsSmokeLoginShown;

    public MainForm(bool startupSmokeTest = false)
    {
        Text = $"CY 電子發票 V{ApplicationVersion.ReadDisplay()}";
        StartPosition = FormStartPosition.CenterScreen;
        ClientSize = DefaultClientSize;
        Font = new Font("Microsoft JhengHei UI", 12F);
        FormBorderStyle = FormBorderStyle.Sizable;
        MaximizeBox = true;
        MinimizeBox = true;
        SizeGripStyle = SizeGripStyle.Hide;
        ShowIcon = true;
        Icon = ApplicationIcon.Load();
        BackColor = Color.FromArgb(245, 245, 245);
        ResizeEnd += (_, _) =>
        {
            if (WindowState == FormWindowState.Normal && ClientSize != DefaultClientSize)
                ClientSize = DefaultClientSize;
        };

        repository = LocalRepository.Open(AppContext.BaseDirectory, new DpapiSecretProtector());
        service = new InvoiceService(repository);
        autoInputPipe = new AutoInputPipeServer(new AutoInputProcessor(repository, service), () =>
        {
            if (!IsDisposed && IsHandleCreated)
                BeginInvoke((Action)(() => { if (!IsDisposed) recordsPage?.Reload(); }));
        });
        var syncService = new InvoiceSyncService(repository);
        var automaticSyncService = new InvoiceAutomaticSyncService(repository, syncService);
        syncCoordinator = new InvoiceSyncCoordinator(syncService, automaticService: automaticSyncService);
        recordsPage = new RecordsControl(repository, service, syncCoordinator, syncLifetime.Token);
        invoicePage = new InvoiceEntryControl(repository, service, recordsPage.Reload);
        recordsPage.SyncCompleted += invoicePage.RefreshAutomaticOrder;
        syncTimer.Tick += async (_, _) => await RunScheduledSyncAsync();
        connectionTimer.Tick += async (_, _) => await RefreshConnectionsAsync();
        FormClosing += (_, eventArgs) =>
        {
            if (autoInputPipe.IsProcessing &&
                !LocalResetCoordinator.IsRevokedDeviceResetPending(AppContext.BaseDirectory))
            {
                eventArgs.Cancel = true;
                MessageBox.Show(this, "外部批次發票正在處理中，為避免遺失開立結果，完成前不能關閉。",
                    "AutoInput 正在處理", MessageBoxButtons.OK, MessageBoxIcon.Information);
                return;
            }
            StopBackgroundSync();
            autoInputPipe.Dispose();
        };
        BuildShell();
        SetAmegoConnectionState("啟動檢查中", Color.FromArgb(128, 128, 128), "正在確認連線與裝置狀態，完成後自動開放操作。");
        UpdateEnvironment();
        // Render the native pages immediately, but use the existing connection
        // gate until the first check completes. Slow I/O must not leave a blank page.
        ApplyConnectionControls(new(false, false, true));
        if (!startupSmokeTest) Shown += async (_, _) =>
        {
            // One indicator covers the whole startup sequence (connection, setup, runtime
            // mode, device report and startup sync). Shown runs before the first WM_PAINT,
            // so paint once before work starts or the window stays unpainted meanwhile.
            startupSpinner.Start();
            Refresh();
            try
            {
                // Existing bound devices are checked before an empty Employee cache
                // can send startup into initial setup. Fresh installs retain the wizard.
                var initial = repository.Settings.LoadOrCreate();
                var checkedBoundDevice = initial.CloudMode != CloudModes.LocalOnly && initial.CloudDeviceId.Length != 0;
                if (checkedBoundDevice)
                {
                    // The startup blocker also needs the existing recovery timer.
                    connectionTimer.Start();
                    await RefreshConnectionsAsync();
                    if (shuttingDown) return;
                }
                if (!EnsureInitialSetup()) return;
                autoInputPipe.Start();
                StartUpdateChecks();
                UpdateEnvironment();
                invoicePage.RefreshEnvironment();
                connectionTimer.Start();
                if (!checkedBoundDevice) await RefreshConnectionsAsync();
                if (shuttingDown) return;
                await Task.WhenAll(RefreshRuntimeModeAsync(), RefreshApiAsync(), ReportDeviceStartupAsync());
                if (shuttingDown) return;
                await RunStartupSyncAsync();
                if (!shuttingDown) syncTimer.Start();
            }
            finally
            {
                startupSpinner.Stop();
                if (!startupSpinner.IsDisposed) startupSpinner.Visible = false;
            }
        };
    }

    private void BuildShell()
    {
        var root = new TableLayoutPanel { Dock = DockStyle.Fill, ColumnCount = 1, RowCount = 3, Padding = new Padding(20, 2, 20, 2) };
        root.RowStyles.Add(new RowStyle(SizeType.Absolute, 50));
        root.RowStyles.Add(new RowStyle(SizeType.Percent, 100));
        root.RowStyles.Add(new RowStyle(SizeType.Absolute, 18));
        copyrightLabel.Font = new Font(Font.FontFamily, 8F);

        banner.Dock = DockStyle.Fill;
        banner.BackColor = Color.FromArgb(236, 246, 255);
        bannerLayout.Dock = DockStyle.Fill;
        bannerLayout.Margin = Padding.Empty;
        bannerLayout.Padding = Padding.Empty;
        bannerLayout.ColumnCount = 3;
        bannerLayout.RowCount = 1;
        bannerLayout.ColumnStyles.Add(new ColumnStyle(SizeType.Absolute, BannerSideWidth));
        bannerLayout.ColumnStyles.Add(new ColumnStyle(SizeType.Percent, 100));
        bannerLayout.ColumnStyles.Add(new ColumnStyle(SizeType.Absolute, BannerSideWidth));
        bannerLayout.RowStyles.Add(new RowStyle(SizeType.Percent, 100));

        environmentTags.Dock = DockStyle.Fill;
        environmentTags.FlowDirection = FlowDirection.LeftToRight;
        environmentTags.WrapContents = false;
        environmentTags.Margin = Padding.Empty;
        environmentTags.Padding = new Padding(12, 6, 0, 0);
        ConfigureEnvironmentTag(environmentBadgeLabel);
        ConfigureEnvironmentTag(environmentWarningLabel);
        environmentBadgeLabel.Margin = Padding.Empty;
        environmentWarningLabel.Margin = new Padding(6, 0, 0, 0);
        environmentWarningLabel.Text = "⚠ 正式設定異常";
        environmentWarningLabel.BackColor = Color.FromArgb(255, 245, 210);
        environmentWarningLabel.ForeColor = Color.FromArgb(166, 92, 0);
        environmentWarningLabel.Visible = false;
        environmentTags.Controls.Add(environmentBadgeLabel);
        environmentTags.Controls.Add(environmentWarningLabel);

        environmentCompanyLabel.Dock = DockStyle.Fill;
        environmentCompanyLabel.Margin = Padding.Empty;
        environmentCompanyLabel.TextAlign = ContentAlignment.MiddleCenter;
        environmentCompanyLabel.Font = new Font(Font.FontFamily, 14F, FontStyle.Bold);
        environmentCompanyLabel.ForeColor = Color.FromArgb(0, 72, 170);
        environmentCompanyLabel.AutoEllipsis = false;

        runtimeStatusLayout.Dock = DockStyle.Fill;
        runtimeStatusLayout.Margin = Padding.Empty;
        runtimeStatusLayout.Padding = new Padding(0, 0, 14, 0);
        runtimeStatusLayout.ColumnCount = 4;
        runtimeStatusLayout.RowCount = 1;
        ConfigureRuntimeText(runtimeModeLabel);
        ConfigureRuntimeText(runtimeSeparatorLabel);
        ConfigureRuntimeText(apiLabel);
        runtimeSeparatorLabel.ForeColor = SystemColors.ControlText;
        runtimeSeparatorLabel.Margin = new Padding(6, 0, 6, 0);
        runtimeStatusLayout.ColumnStyles.Add(new ColumnStyle(SizeType.Percent, 100));
        runtimeStatusLayout.ColumnStyles.Add(new ColumnStyle(SizeType.AutoSize));
        runtimeStatusLayout.ColumnStyles.Add(new ColumnStyle(SizeType.AutoSize));
        runtimeStatusLayout.ColumnStyles.Add(new ColumnStyle(SizeType.AutoSize));
        runtimeStatusLayout.RowStyles.Add(new RowStyle(SizeType.Percent, 100));
        runtimeStatusLayout.Controls.Add(runtimeModeLabel, 1, 0);
        runtimeStatusLayout.Controls.Add(runtimeSeparatorLabel, 2, 0);
        runtimeStatusLayout.Controls.Add(apiLabel, 3, 0);
        startupSpinner.Anchor = AnchorStyles.Right;
        startupSpinner.Margin = new Padding(0, 0, 8, 0);
        startupSpinner.BackColor = banner.BackColor;
        runtimeStatusLayout.Controls.Add(startupSpinner, 0, 0);

        bannerLayout.Controls.Add(environmentTags, 0, 0);
        bannerLayout.Controls.Add(environmentCompanyLabel, 1, 0);
        bannerLayout.Controls.Add(runtimeStatusLayout, 2, 0);
        banner.Controls.Add(bannerLayout);

        tabHost.Dock = DockStyle.Fill;
        tabHost.Margin = Padding.Empty;
        tabs.Dock = DockStyle.Fill;
        tabs.Appearance = TabAppearance.Normal;
        tabs.DrawMode = TabDrawMode.Normal;
        tabs.SizeMode = TabSizeMode.Normal;
        tabs.Padding = new Point(18, 7);
        tabs.Multiline = false;
        invoiceTab.BackColor = Color.White;
        recordsTab.BackColor = Color.White;
        invoiceTab.Controls.Add(invoicePage);
        recordsTab.Controls.Add(recordsPage);
        tabs.TabPages.Add(invoiceTab);
        tabs.TabPages.Add(recordsTab);
        tabs.SelectedIndexChanged += (_, _) =>
        {
            UiControls.HideFocusCue(tabs);
            if (tabs.SelectedTab == recordsTab) recordsPage.Reload();
        };

        ConfigureHeaderButton(forgotPasswordButton, OpenPasswordRecovery);
        ConfigureHeaderButton(accountManagementButton, OpenAccountManagement);
        ConfigureHeaderButton(settingsButton, OpenSettings);
        tabHost.Controls.Add(tabs);
        tabHost.Controls.Add(forgotPasswordButton);
        tabHost.Controls.Add(accountManagementButton);
        tabHost.Controls.Add(settingsButton);
        tabHost.Resize += (_, _) => PositionHeaderButtons();
        tabHost.Layout += (_, _) => PositionHeaderButtons();
        root.Controls.Add(banner, 0, 0);
        root.Controls.Add(tabHost, 0, 1);
        var footer = new TableLayoutPanel { Dock = DockStyle.Fill, Margin = Padding.Empty, RowCount = 1, ColumnCount = 3 };
        footer.ColumnStyles.Add(new ColumnStyle(SizeType.AutoSize));
        footer.ColumnStyles.Add(new ColumnStyle(SizeType.AutoSize));
        footer.ColumnStyles.Add(new ColumnStyle(SizeType.Percent, 100));
        footer.Controls.Add(new Label { AutoSize = true, Anchor = AnchorStyles.Left, Font = copyrightLabel.Font,
            Text = $"V{ApplicationVersion.ReadDisplay()}", Margin = new Padding(8, 0, 0, 0) }, 0, 0);
        checkUpdateLink.Font = copyrightLabel.Font;
        checkUpdateLink.LinkClicked += async (_, _) => await CheckForUpdateAsync(updater, manual: true);
        footer.Controls.Add(checkUpdateLink, 1, 0);
        footer.Controls.Add(copyrightLabel, 2, 0);
        root.Controls.Add(footer, 0, 2);
        Controls.Add(root);
        PositionHeaderButtons();
    }

    private void ConfigureEnvironmentTag(Label label)
    {
        label.AutoSize = false;
        label.Size = new Size(EnvironmentTagWidth, EnvironmentTagHeight);
        label.BorderStyle = BorderStyle.FixedSingle;
        label.TextAlign = ContentAlignment.MiddleCenter;
        label.Font = new Font(Font.FontFamily, 10F, FontStyle.Bold);
    }

    private void ConfigureRuntimeText(Label label)
    {
        label.AutoSize = true;
        label.Anchor = AnchorStyles.None;
        label.BorderStyle = BorderStyle.None;
        label.BackColor = Color.Transparent;
        label.TextAlign = ContentAlignment.MiddleCenter;
        label.Font = new Font(Font.FontFamily, 10F, FontStyle.Bold);
        label.Margin = Padding.Empty;
    }

    private static void ConfigureHeaderButton(Button button, Action action)
    {
        button.Margin = Padding.Empty;
        button.TextAlign = ContentAlignment.MiddleCenter;
        button.ForeColor = SystemColors.ControlText;
        button.UseVisualStyleBackColor = true;
        button.Click += (_, _) => action();
    }

    private void PositionHeaderButtons()
    {
        var headerHeight = settingsButton.Height;
        if (tabs.IsHandleCreated && tabs.TabCount > 0)
            headerHeight = Math.Max(settingsButton.Height, tabs.GetTabRect(0).Height);
        var top = Math.Max(0, (headerHeight - settingsButton.Height) / 2);
        var right = Math.Max(0, tabHost.ClientSize.Width - settingsButton.Width - HeaderButtonGap);
        settingsButton.SetBounds(right, top, settingsButton.Width, settingsButton.Height);
        accountManagementButton.SetBounds(
            Math.Max(0, settingsButton.Left - accountManagementButton.Width - HeaderButtonGap),
            top,
            accountManagementButton.Width,
            accountManagementButton.Height);
        forgotPasswordButton.SetBounds(
            Math.Max(0, (ownsAccountManagement ? accountManagementButton.Left : settingsButton.Left) - forgotPasswordButton.Width - HeaderButtonGap),
            top,
            forgotPasswordButton.Width,
            forgotPasswordButton.Height);
        forgotPasswordButton.BringToFront();
        accountManagementButton.BringToFront();
        settingsButton.BringToFront();
    }

    protected override void WndProc(ref Message message)
    {
        if (message.Msg == WmSysCommand && ((long)message.WParam & 0xFFF0L) == ScSize)
            return;

        base.WndProc(ref message);
        if (message.Msg == WmNcHitTest && WindowState == FormWindowState.Normal)
        {
            var hit = message.Result.ToInt32();
            if (hit >= HtLeft && hit <= HtBottomRight) message.Result = (IntPtr)HtBorder;
        }
    }

    private void OpenSettings()
    {
        using var login = new EmployeeAdminLoginForm(repository, requiredRole: AppRole.SuperAdmin);
        if (settingsSmokeLoginShown is { } onShown)
            login.Shown += (_, _) => onShown(login);
        if (login.ShowDialog(this) != DialogResult.OK) return;
        using var form = new SettingsForm(repository, login);
        if (form.ShowDialog(this) != DialogResult.OK) return;
        UpdateEnvironment();
        invoicePage.RefreshEnvironment();
        recordsPage.Reload();
        _ = RefreshRuntimeModeAsync();
        _ = RefreshApiAsync();
    }

    private void OpenAccountManagement()
    {
        // A retained V2 Built-in Cloud profile is data, not a supported V3
        // authority. Do not open account-management mutation UI for it.
        if (!AllowsLocalAccountManagement(repository.Settings.LoadOrCreate())
            || !repository.IdentityProvider.OwnsAccountManagement) return;
        if (!repository.HasAuthorityEmployees())
        {
            MessageBox.Show(this, "尚未建立可用的員工帳戶，請先完成首次設定或雲端帳號同步。", "密碼驗證",
                MessageBoxButtons.OK, MessageBoxIcon.Warning);
            return;
        }
        using var login = new EmployeeAdminLoginForm(repository, requiredRole: null);
        if (login.ShowDialog(this) != DialogResult.OK || login.AuthenticatedEmployee is null) return;
        if (EmployeeRoles.CanManageAccounts(login.AuthenticatedEmployee.Role))
        {
            using var adminForm = new AccountManagementForm(repository.Employees, login.AuthenticatedEmployee);
            adminForm.ShowDialog(this);
        }
        else
        {
            using var selfForm = new SelfAccountManagementForm(repository.Employees, login.AuthenticatedEmployee);
            selfForm.ShowDialog(this);
        }
    }

    private void OpenPasswordRecovery()
    {
        if (repository.IdentityProvider.Kind == IdentityProviderKind.CyId)
        {
            MessageBox.Show(this, "CYID 帳號的密碼復原與帳號設定請至 CY Web 辦理。", "忘記密碼",
                MessageBoxButtons.OK, MessageBoxIcon.Information);
            return;
        }
        if (repository.Settings.LoadOrCreate() is { CloudMode: not CloudModes.LocalOnly })
        {
            MessageBox.Show(this,
                "CYInvoice 3.0 已停用舊 Built-in Cloud 密碼復原。既有設定與歷史資料會保留，" +
                "請由管理員確認 CYID 雲端加入；程式不會將舊雲端帳密當成 CYID 帳密。",
                "不支援的舊雲端模式", MessageBoxButtons.OK, MessageBoxIcon.Warning);
            return;
        }
        if (!repository.Employees.HasEmployees())
        {
            MessageBox.Show(this, "尚未建立員工帳戶，請先完成首次設定。", "無法復原密碼",
                MessageBoxButtons.OK, MessageBoxIcon.Warning);
            return;
        }
        using var form = new SuperAdminRecoveryForm(repository.Employees);
        form.ShowDialog(this);
    }

    private bool EnsureInitialSetup()
    {
        if (repository.HasAuthorityEmployees()) return true;
        var settings = repository.Settings.LoadOrCreate();
        if (settings.CloudMode != CloudModes.LocalOnly || settings.CloudWorkspaceId.Length != 0)
        {
            MessageBox.Show(this, "這台電腦已綁定雲端，但目前沒有可用的中央員工帳號快取。請檢查連線並完成帳號同步；不會重新建立本機超管。",
                "雲端帳號尚未就緒", MessageBoxButtons.OK, MessageBoxIcon.Warning);
            Close();
            return false;
        }
        if (!repository.Employees.HasEmployees())
        {
            var pending = repository.Settings.CloudPendingDeviceJoin(settings);
            if (pending is null)
            {
                using var choice = new FirstRunModeForm();
                if (choice.ShowDialog(this) != DialogResult.OK) { Close(); return false; }
                if (!choice.DirectCloud) return RunLocalInitialSetup();
            }
            using var cloud = new CloudDirectJoinForm(repository);
            if (cloud.ShowDialog(this) == DialogResult.OK && cloud.IdentityCompleted) return true;
            Close();
            return false;
        }
        return RunLocalInitialSetup();
    }

    private bool RunLocalInitialSetup()
    {
        using var setup = new InitialSetupForm(repository);
        if (setup.ShowDialog(this) == DialogResult.OK) return true;
        Close();
        return false;
    }

    internal void VerifySmokeLayout(Action<string>? stage = null)
    {
        stage?.Invoke("main smoke: begin checks");
        // Exercise the real constructor's pending state while the native UI
        // pumps messages, before any successful connection state is supplied.
        foreach (var pair in new[] { (Tab: invoiceTab, Page: (Control)invoicePage), (Tab: recordsTab, Page: (Control)recordsPage) })
        {
            tabs.SelectedTab = pair.Tab;
            Application.DoEvents();
            if (!pair.Page.Visible || pair.Page.Width <= 0 || pair.Page.Height <= 0 || pair.Page.Enabled || settingsButton.Enabled
                || accountManagementButton.Enabled || forgotPasswordButton.Enabled)
                throw new InvalidOperationException("啟動檢查完成前，原生頁面必須已呈現且受保護操作仍停用。");
        }
        stage?.Invoke("main smoke: initial tabs");
        tabs.SelectedTab = invoiceTab;
        ApplyConnectionControls(new(true, true, true));

        // V3 retains historical Built-in settings without exposing any old
        // Cloud Employee account mutation entrypoint.
        if (!AllowsLocalAccountManagement(new Settings { CloudMode = CloudModes.LocalOnly })
            || AllowsLocalAccountManagement(new Settings {
                CloudMode = CloudModes.CloudPreferred, CloudIdentityProvider = "BUILT_IN"
            })
            || AllowsLocalAccountManagement(new Settings {
                CloudMode = CloudModes.CloudTransition, CloudIdentityProvider = "BUILT_IN"
            })
            || AllowsLocalAccountManagement(new Settings {
                CloudMode = CloudModes.CloudPreferred, CloudIdentityProvider = "CYID"
            }))
            throw new InvalidOperationException("V3 account management must be Local-only.");

        if (tabs.TabPages.Count != 2 || tabs.TabPages[0] != invoiceTab || tabs.TabPages[1] != recordsTab ||
            tabs.DrawMode != TabDrawMode.Normal || tabs.TabStop)
            throw new InvalidOperationException("主頁籤未使用無焦點虛線的原生 TabControl");
        if (Math.Abs(Font.SizeInPoints - 12F) > 0.1F ||
            Math.Abs(environmentCompanyLabel.Font.SizeInPoints - 14F) > 0.1F)
            throw new InvalidOperationException("主畫面與環境標題字級不正確");
        if (copyrightLabel.Text != "Copyright © 2026 C.C. Liu, Chihyuan Co. All Rights Reserved." ||
            Math.Abs(copyrightLabel.Font.SizeInPoints - 8F) > 0.1F ||
            copyrightLabel.Parent is null)
            throw new InvalidOperationException("主畫面 Copyright footer 文字或樣式不正確");
        if (EnvironmentCompanyText(Environments.Test, AmegoDefaults.TestInvoice, string.Empty) != "光貿測試公司 12345678" ||
            EnvironmentCompanyText(Environments.Production, "12345675", "志遠醫療器材行") != "志遠醫療器材行 12345675" ||
            EnvironmentCompanyText(Environments.Production, "12345675", string.Empty) != "公司名稱查詢中 12345675" ||
            EnvironmentCompanyText(Environments.Production, "12345675", string.Empty, lookupCompleted: true) != "公司名稱查無資料 12345675" ||
            EnvironmentCompanyText(Environments.Production, "12345675", string.Empty, lookupFailed: true) != "公司名稱查詢失敗 12345675")
            throw new InvalidOperationException("測試／正式環境公司標題文字不正確");
        if (syncTimer.Interval != SyncIntervalMilliseconds || syncTimer.Enabled)
            throw new InvalidOperationException("背景同步 Timer 未維持 5 分鐘且 startup smoke 不應自動啟動");
        if (Icon is null) throw new InvalidOperationException("主視窗未載入內嵌程式圖示");
        var bannerCenter = banner.ClientSize.Width / 2;
        var companyCenter = environmentCompanyLabel.PointToScreen(new Point(environmentCompanyLabel.Width / 2, 0)).X -
            banner.PointToScreen(Point.Empty).X;
        if (Math.Abs(bannerCenter - companyCenter) > 1 ||
            bannerLayout.GetColumnWidths()[0] != bannerLayout.GetColumnWidths()[2] ||
            bannerLayout.GetColumn(environmentTags) != 0 ||
            bannerLayout.GetColumn(environmentCompanyLabel) != 1 ||
            bannerLayout.GetColumn(runtimeStatusLayout) != 2 ||
            runtimeStatusLayout.GetColumn(runtimeModeLabel) != 1 ||
            runtimeStatusLayout.GetColumn(runtimeSeparatorLabel) != 2 ||
            runtimeStatusLayout.GetColumn(apiLabel) != 3 ||
            runtimeStatusLayout.GetColumn(startupSpinner) != 0 || startupSpinner.Visible || startupSpinner.IsSpinning ||
            runtimeStatusLayout.GetRow(runtimeModeLabel) != 0 ||
            runtimeStatusLayout.GetRow(runtimeSeparatorLabel) != 0 ||
            runtimeStatusLayout.GetRow(apiLabel) != 0 ||
            environmentBadgeLabel.Width != environmentWarningLabel.Width ||
            environmentBadgeLabel.Width != EnvironmentTagWidth ||
            Math.Abs(runtimeModeLabel.Font.SizeInPoints - 10F) > 0.1F ||
            Math.Abs(apiLabel.Font.SizeInPoints - 10F) > 0.1F ||
            runtimeModeLabel.BorderStyle != BorderStyle.None || apiLabel.BorderStyle != BorderStyle.None ||
            runtimeModeLabel.Text != "單機模式" || runtimeSeparatorLabel.Text != "/" || apiLabel.Text != "啟動檢查中")
            throw new InvalidOperationException("標題列環境標籤、執行模式、連線狀態或公司名稱未依指定方式排列");
        stage?.Invoke("main smoke: main header");
        PositionHeaderButtons();
        var tabHeader = tabs.GetTabRect(0);
        if (settingsButton.Right != tabHost.ClientSize.Width - HeaderButtonGap ||
            accountManagementButton.Right + HeaderButtonGap != settingsButton.Left ||
            forgotPasswordButton.Right + HeaderButtonGap != accountManagementButton.Left ||
            Math.Abs((settingsButton.Top + settingsButton.Height / 2) - (tabHeader.Top + tabHeader.Height / 2)) > 2 ||
            !UiControls.HasLogicalSize(settingsButton, UiControls.StandardButtonWidth, UiControls.StandardButtonHeight) ||
            !UiControls.HasLogicalSize(accountManagementButton, UiControls.StandardButtonWidth, UiControls.StandardButtonHeight) ||
            !UiControls.HasLogicalSize(forgotPasswordButton, UiControls.StandardButtonWidth, UiControls.StandardButtonHeight))
            throw new InvalidOperationException("主畫面帳戶／復原／設定按鈕未以標準尺寸對齊頁籤標頭右側");
        tabs.SelectedTab = invoiceTab;
        tabs.PerformLayout();
        Application.DoEvents();
        stage?.Invoke("main smoke: invoice page");
        if (checkUpdateLink.Parent is null || checkUpdateLink.Text != "檢查更新")
            throw new InvalidOperationException("狀態列缺少檢查更新連結");
        checkingUpdate = true;
        try
        {
            if (!CheckForUpdateAsync(updater, manual: true).IsCompletedSuccessfully || !checkingUpdate)
                throw new InvalidOperationException("檢查中不應重複檢查");
        }
        finally { checkingUpdate = false; }
        invoicePage.VerifySmokeLayout();
        invoicePage.VerifySmokeAutomaticOrderRefresh();
        if (ExcelComRows.AutomationLcid != 1033)
            throw new InvalidOperationException("Excel COM 未使用相容的 en-US LCID 1033");
        tabs.SelectedTab = recordsTab;
        tabs.PerformLayout();
        Application.DoEvents();
        stage?.Invoke("main smoke: records page");
        recordsPage.VerifySmokeLayout();
        recordsPage.VerifySmokeFailedRecords();
        tabs.SelectedTab = invoiceTab;
        Application.DoEvents();

        stage?.Invoke("main smoke: initial setup");
        using var firstSetup = new InitialSetupForm(repository);
        firstSetup.Show(this);
        firstSetup.PerformLayout();
        Application.DoEvents();
        firstSetup.VerifySmokeLayout();
        firstSetup.Close();

        stage?.Invoke("main smoke: employee login");
        using var employeeLogin = new EmployeeAdminLoginForm(repository.Employees);
        employeeLogin.Show(this);
        employeeLogin.PerformLayout();
        Application.DoEvents();
        employeeLogin.VerifySmokeLayout();
        employeeLogin.Close();
        stage?.Invoke("main smoke: employee auth verification");
        EmployeeAdminLoginForm.VerifyAuthenticationSmoke(this);

        stage?.Invoke("main smoke: settings");
        using var settings = new SettingsForm(repository, startupSmokeTest: true);
        settings.Show(this);
        settings.PerformLayout();
        Application.DoEvents();
        settings.VerifySmokeLayout();
        settings.Close();

        var now = DateTimeOffset.UtcNow;
        var smokeAdmin = new EmployeeAccount("0000", "測試超管", string.Empty, EmployeeRoles.SuperAdmin, true, now, now);
        stage?.Invoke("main smoke: account management");
        using var management = new AccountManagementForm(repository.Employees, smokeAdmin);
        management.Show(this);
        management.PerformLayout();
        Application.DoEvents();
        management.VerifySmokeLayout();
        management.Close();

        using var employeeEdit = new EmployeeEditForm();
        employeeEdit.Show(this);
        employeeEdit.PerformLayout();
        Application.DoEvents();
        employeeEdit.VerifySmokeLayout();
        employeeEdit.Close();

        stage?.Invoke("main smoke: password and recovery forms");
        using var passwordReset = new EmployeePasswordResetForm("0001", "測試員工");
        passwordReset.Show(this);
        passwordReset.PerformLayout();
        Application.DoEvents();
        passwordReset.VerifySmokeLayout();
        passwordReset.Close();

        using var passwordChange = new EmployeeChangePasswordForm(repository.Employees, smokeAdmin);
        passwordChange.Show(this);
        passwordChange.PerformLayout();
        Application.DoEvents();
        passwordChange.VerifySmokeLayout();
        passwordChange.Close();

        using var rotateRecovery = new RotateRecoveryCodeForm(repository.Employees, smokeAdmin);
        rotateRecovery.Show(this);
        rotateRecovery.PerformLayout();
        Application.DoEvents();
        rotateRecovery.VerifySmokeLayout();
        rotateRecovery.Close();

        using var recoveryCode = new RecoveryCodeForm("CYR-2345-6789-ABCD-EFGH-JKLM");
        recoveryCode.Show(this);
        recoveryCode.PerformLayout();
        Application.DoEvents();
        recoveryCode.VerifySmokeLayout();
        recoveryCode.Close();

        using var recovery = new SuperAdminRecoveryForm(repository.Employees);
        recovery.Show(this);
        recovery.PerformLayout();
        Application.DoEvents();
        recovery.VerifySmokeLayout();
        recovery.Close();

        stage?.Invoke("main smoke: import confirmation");
        ImportConfirmationForm.VerifySmokeLayout(repository, service);
        stage?.Invoke("main smoke: record detail");
        RecordDetailForm.VerifySmokeLayout(repository, service);
        if (connectionTimer.Interval != 60_000 || connectionTimer.Enabled)
            throw new InvalidOperationException("連線恢復檢查必須由主視窗的 60 秒 Timer 管理，smoke 不啟動網路檢查");
        foreach (var ame in new[] { false, true })
        foreach (var cloud in new[] { false, true })
        {
            var state = new ServiceConnectionState(ame, cloud, true);
            ApplyConnectionControls(state);
            if (invoicePage.Enabled != ame || recordsPage.Enabled != ame ||
                accountManagementButton.Enabled != cloud || settingsButton.Enabled != (ame || cloud))
                throw new InvalidOperationException("光貿／雲端四種狀態的可用功能不正確");
        }
        ApplyConnectionControls(new(true, false, true, CloudRejected: true));
        if (invoicePage.Enabled || recordsPage.Enabled || accountManagementButton.Enabled || settingsButton.Enabled)
            throw new InvalidOperationException("已知授權拒絕不能開放功能");
        stage?.Invoke("main smoke: connection block");
        ConnectionBlockForm.VerifySmoke(this);
        ApplyConnectionControls(new(true, false, false));
        stage?.Invoke("main smoke: settings authentication");
        VerifySettingsAuthenticationSmoke();
        stage?.Invoke("main smoke: completed");
    }

    private void VerifySettingsAuthenticationSmoke()
    {
        var prompted = false;
        var exposedSettings = false;
        // Observe the actual dialog's Shown event instead of polling OpenForms
        // with a timer while the button handler is inside ShowDialog.
        settingsSmokeLoginShown = login =>
        {
            prompted = true;
            exposedSettings |= Application.OpenForms.OfType<SettingsForm>().Any();
            login.BeginInvoke((Action)(() => login.DialogResult = DialogResult.Cancel));
        };
        try { settingsButton.PerformClick(); }
        finally { settingsSmokeLoginShown = null; }
        if (!prompted || exposedSettings || Application.OpenForms.OfType<SettingsForm>().Any())
            throw new InvalidOperationException("開啟設定必須先驗證超管；取消驗證不得開啟設定或同步公司卡。");
    }

    private void UpdateEnvironment()
    {
        var settings = repository.Settings.LoadOrCreate();
        UpdateRuntimeModeInitial(settings);
        if (settings.Environment == Environments.Production)
        {
            environmentBadgeLabel.Text = "正式環境｜將開立正式發票";
            environmentBadgeLabel.BackColor = Color.FromArgb(255, 238, 238);
            environmentBadgeLabel.ForeColor = Color.FromArgb(166, 32, 32);
            var problem = ProductionConfigurationProblem(settings);
            SetProductionWarning(problem);
            environmentCompanyLabel.Text = problem.Length == 0
                ? EnvironmentCompanyText(settings.Environment, settings.ProductionInvoice, string.Empty)
                : "正式公司設定未完成";
        }
        else
        {
            environmentBadgeLabel.Text = "測試環境｜不會開立正式發票";
            environmentBadgeLabel.BackColor = Color.FromArgb(255, 247, 221);
            environmentBadgeLabel.ForeColor = Color.FromArgb(166, 92, 0);
            SetProductionWarning(string.Empty);
            environmentCompanyLabel.Text = "光貿測試公司 12345678";
        }
    }

    private static bool AllowsLocalAccountManagement(Settings settings) =>
        settings.CloudMode == CloudModes.LocalOnly && settings.CloudIdentityProvider != "CYID";

    private void UpdateRuntimeModeInitial(Settings settings)
    {
        ownsAccountManagement = AllowsLocalAccountManagement(settings);
        accountManagementButton.Visible = ownsAccountManagement;
        PositionHeaderButtons();
        if (settings.CloudMode == CloudModes.LocalOnly)
        {
            SetRuntimeModeState(
                "單機模式",
                SystemColors.ControlText,
                "CYInvoice 目前使用單機模式，不會呼叫 CYInvoice Cloud API。");
            return;
        }

        // Old CYInvoice Cloud company accounts were retired in 3.0. Never
        // mistake a preserved V2 profile for another supported online mode.
        if (settings.CloudIdentityProvider != "CYID")
        {
            SetRuntimeModeState(
                "不支援的舊雲端模式",
                Color.FromArgb(180, 0, 0),
                "CYInvoice 3.0 只支援 Local／CYID Cloud。舊 Built-in Cloud 帳號已停用；" +
                "裝置資料與歷史紀錄會保留，請先確認 CYID 裝置加入與帳號授權。",
                showToolTip: true);
            return;
        }

        if (settings.CloudMode == CloudModes.CloudTransition)
        {
            SetRuntimeModeState(
                "雲端轉換中",
                Color.FromArgb(166, 92, 0),
                "Cloud Device 已加入，但 Employee 主資料尚未完成切換；轉換完成前仍使用原本 Local Employee 權限。",
                showToolTip: true);
            return;
        }

        if (string.IsNullOrWhiteSpace(settings.CloudBaseUrl))
        {
            SetRuntimeModeState(
                "雲端離線",
                Color.FromArgb(180, 0, 0),
                "這台電腦仍是 Cloud Mode，但目前缺少可用的 Cloud API 網址。帳號驗證只會使用最後同步的 Cloud Employee 離線快取。",
                showToolTip: true);
            return;
        }

        SetRuntimeModeState(
            "雲端模式",
            SystemColors.ControlText,
            settings.CloudIdentityProvider == "CYID"
                ? "CYID 為員工身分來源，正在確認 CYInvoice Cloud API 與裝置綁定。"
                : "Cloud Employee 是唯一帳號主資料，正在確認 CYInvoice Cloud API 與中央帳號快取狀態。");
    }

    private async Task RefreshRuntimeModeAsync()
    {
        var requested = repository.Settings.LoadOrCreate();
        ownsAccountManagement = AllowsLocalAccountManagement(requested);
        accountManagementButton.Visible = ownsAccountManagement;
        PositionHeaderButtons();
        var requestedMode = requested.CloudMode;
        var requestedUrl = requested.CloudBaseUrl.Trim();

        if (requestedMode == CloudModes.LocalOnly || requested.CloudIdentityProvider != "CYID")
        {
            UpdateRuntimeModeInitial(requested);
            return;
        }

        if (requestedUrl.Length == 0)
        {
            UpdateRuntimeModeInitial(requested);
            return;
        }

        try
        {
            var client = new CloudClient(cloudHealthHttpClient, new Uri(requestedUrl, UriKind.Absolute));
            var health = await client.CheckHealthAsync(syncLifetime.Token);
            if (!CurrentCloudSettingsMatch(requestedMode, requestedUrl)) return;
            var problem = CloudCompatibility.Problem(health);
            if (problem.Length != 0)
            {
                SetCloudUnavailableState(requested, problem);
                return;
            }

            var onboarding = await client.GetOnboardingStatusAsync(syncLifetime.Token);
            if (!CurrentCloudSettingsMatch(requestedMode, requestedUrl)) return;

            var onboardingText = onboarding.WorkspaceInitialized ? "已建立雲端空間" : "尚未建立雲端空間";
            var modeText = requestedMode == CloudModes.CloudTransition ? "雲端轉換中" : "雲端模式";
            var detail = requested.CloudIdentityProvider == "CYID"
                ? "CYID 為員工身分來源；每次受保護操作取最新權限，帳號設定請至 CY Web。\n"
                : requestedMode == CloudModes.CloudTransition
                ? "Cloud Device identity 已連線，但 Employee authority 尚未切換。\n"
                : "Cloud Employee 為唯一帳號主資料；本機已同步可供暫時離線驗證的安全快取。\n";
            SetRuntimeModeState(
                modeText,
                requestedMode == CloudModes.CloudTransition ? Color.FromArgb(166, 92, 0) : SystemColors.ControlText,
                detail + $"{CloudCompatibility.SuccessSummary(health)}\n{onboardingText}");
        }
        catch (OperationCanceledException diagnosticError1) when (syncLifetime.IsCancellationRequested)
        {
            CYInvoice.Core.Storage.IssueDiagnosticLog.RecordProblem(diagnosticError1,"MainForm");
        }
        catch (Exception error)
        {
            CYInvoice.Core.Storage.IssueDiagnosticLog.RecordProblem(error,"MainForm");
            if (!CurrentCloudSettingsMatch(requestedMode, requestedUrl)) return;
            SetCloudUnavailableState(requested, ExceptionDetails(error));
        }
    }

    private async Task ReportDeviceStartupAsync()
    {
        var settings = repository.Settings.LoadOrCreate();
        if (settings.CloudMode == CloudModes.LocalOnly || settings.CloudBaseUrl.Length == 0
            || settings.CloudDeviceId.Length == 0) return;
        try
        {
            var token = repository.Settings.CloudDeviceToken(settings);
            if (token.Length == 0) return;
            var client = new CloudDeviceLifecycleClient(cloudHealthHttpClient,
                new Uri(settings.CloudBaseUrl, UriKind.Absolute), token);
            await client.ReportUsageAsync(settings.CloudDeviceId, ApplicationVersion.ReadDisplay(), syncLifetime.Token);
        }
        catch (OperationCanceledException diagnosticError2) when (syncLifetime.IsCancellationRequested)
        {
            CYInvoice.Core.Storage.IssueDiagnosticLog.RecordProblem(diagnosticError2,"MainForm"); }
        catch (Exception diagnosticError3)
        {
            CYInvoice.Core.Storage.IssueDiagnosticLog.RecordProblem(diagnosticError3,"MainForm");
            // Usage metadata is best-effort. Its failure must not replace service availability checks,
            // overwrite the last confirmed server timestamp, or change authority/cache state.
        }
    }

    private void SetCloudUnavailableState(Settings settings, string details)
    {
        if (settings.CloudMode == CloudModes.CloudTransition)
        {
            SetRuntimeModeState(
                "雲端轉換中(離線)",
                Color.FromArgb(180, 0, 0),
                "帳號轉換目前無法連線 Cloud；切換尚未完成，因此原本 Local Employee 權限仍有效。\n\n" + details,
                showToolTip: true);
            return;
        }

        SetRuntimeModeState(
            "雲端離線",
            Color.FromArgb(180, 0, 0),
            (settings.CloudIdentityProvider == "CYID"
                ? "這台電腦使用 CYID。連線失敗、逾時或 503 暫時不可用且光貿正常時，已在線驗證的員工可沿用原裝置最後加密快取；重新連線採最新權限。\n\n"
                : "這台電腦仍維持 Cloud Mode，不會切回舊 Local 帳號系統。需要權限的操作會使用最後一次成功同步的 Cloud Employee 離線快取。\n\n") + details,
            showToolTip: true);
    }

    private void SetRuntimeModeState(string text, Color foreground, string details, bool showToolTip = false)
    {
        runtimeModeLabel.Text = text;
        runtimeModeLabel.BackColor = Color.Transparent;
        runtimeModeLabel.ForeColor = foreground;
        runtimeModeLabel.AccessibleDescription = details;
        runtimeModeToolTip.SetToolTip(runtimeModeLabel, showToolTip ? details : string.Empty);
    }

    private async Task RefreshApiAsync()
    {
        var requestedSettings = repository.Settings.LoadOrCreate();
        var requestedEnvironment = requestedSettings.Environment;
        var requestedInvoice = requestedEnvironment == Environments.Production
            ? requestedSettings.ProductionInvoice.Trim()
            : AmegoDefaults.TestInvoice;
        SetAmegoConnectionState(
            "光貿連線中",
            Color.FromArgb(128, 128, 128),
            "正在檢查光貿 API 服務連線");

        try
        {
            await repository.Connections.RequireAmegoAsync(syncLifetime.Token);
        }
        catch (OperationCanceledException diagnosticError4) when (syncLifetime.IsCancellationRequested)
        {
            CYInvoice.Core.Storage.IssueDiagnosticLog.RecordProblem(diagnosticError4,"MainForm");
            return;
        }
        catch (Exception error)
        {
            CYInvoice.Core.Storage.IssueDiagnosticLog.RecordProblem(error,"MainForm");
            if (!CurrentEnvironmentMatches(requestedEnvironment, requestedInvoice)) return;
            var details = ExceptionDetails(error);
            SetAmegoConnectionState(
                "光貿連線異常",
                Color.FromArgb(180, 0, 0),
                "光貿 API 連線異常\n" + details,
                showToolTip: true);
            return;
        }

        if (!CurrentEnvironmentMatches(requestedEnvironment, requestedInvoice)) return;
        SetAmegoConnectionState(
            "光貿連線正常",
            Color.FromArgb(0, 120, 60),
            "光貿 API 服務連線正常");

        if (requestedEnvironment != Environments.Production)
        {
            environmentCompanyLabel.Text = "光貿測試公司 12345678";
            return;
        }

        var configurationProblem = ProductionConfigurationProblem(requestedSettings);
        if (configurationProblem.Length != 0)
        {
            SetProductionWarning(configurationProblem);
            environmentCompanyLabel.Text = "正式公司設定未完成";
            return;
        }

        try
        {
            var companyName = await service.HealthCheckAsync(syncLifetime.Token);
            if (!CurrentEnvironmentMatches(requestedEnvironment, requestedInvoice)) return;
            environmentCompanyLabel.Text = EnvironmentCompanyText(
                requestedEnvironment,
                requestedInvoice,
                companyName,
                lookupCompleted: true);
            SetProductionWarning(companyName.Trim().Length == 0
                ? "公司統編查詢完成，但光貿未回傳公司名稱。請確認正式環境統編與 App Key。"
                : string.Empty);
        }
        catch (OperationCanceledException diagnosticError5) when (syncLifetime.IsCancellationRequested)
        {
            CYInvoice.Core.Storage.IssueDiagnosticLog.RecordProblem(diagnosticError5,"MainForm");
        }
        catch (Exception error)
        {
            CYInvoice.Core.Storage.IssueDiagnosticLog.RecordProblem(error,"MainForm");
            if (!CurrentEnvironmentMatches(requestedEnvironment, requestedInvoice)) return;
            environmentCompanyLabel.Text = EnvironmentCompanyText(
                requestedEnvironment,
                requestedInvoice,
                string.Empty,
                lookupFailed: true);
            SetProductionWarning("正式公司資料查詢失敗。\n" + ExceptionDetails(error));
        }
    }

    private void SetAmegoConnectionState(string text, Color foreground, string details, bool showToolTip = false)
    {
        apiLabel.Text = text;
        apiLabel.BackColor = Color.Transparent;
        apiLabel.ForeColor = foreground;
        apiLabel.AccessibleDescription = details;
        apiToolTip.SetToolTip(apiLabel, showToolTip ? details : string.Empty);
    }

    private string ProductionConfigurationProblem(Settings settings)
    {
        if (settings.Environment != Environments.Production) return string.Empty;
        var invoice = settings.ProductionInvoice.Trim();
        if (invoice.Length != 8 || !invoice.All(character => character is >= '0' and <= '9'))
            return "正式公司統編尚未設定或不是 8 碼數字。";
        if (settings.ProductionAppKeyEncrypted.Length == 0)
            return "正式環境尚未設定 App Key。";
        try
        {
            if (string.IsNullOrWhiteSpace(repository.Settings.ProductionAppKey(settings)))
                return "正式環境 App Key 為空白。";
        }
        catch (Exception error)
        {
            CYInvoice.Core.Storage.IssueDiagnosticLog.RecordProblem(error,"MainForm");
            return "正式環境 App Key 無法解密。\n" + ExceptionDetails(error);
        }
        return string.Empty;
    }

    private void SetProductionWarning(string details)
    {
        details = details.Trim();
        environmentWarningLabel.Visible = details.Length != 0;
        environmentWarningLabel.AccessibleDescription = details;
        environmentToolTip.SetToolTip(environmentWarningLabel, details);
    }

    private static string ExceptionDetails(Exception error)
    {
        var lines = new List<string>();
        for (Exception? current = error; current is not null; current = current.InnerException)
        {
            var text = current.Message.Trim();
            if (text.Length != 0 && !lines.Contains(text, StringComparer.Ordinal)) lines.Add(text);
        }
        return lines.Count == 0 ? error.GetType().Name : string.Join(Environment.NewLine, lines);
    }

    private async Task RefreshConnectionsAsync()
    {
        if (checkingConnections || shuttingDown) return;
        checkingConnections = true;
        var wasConnected = repository.Connections.Current?.CloudAvailable == true;
        ServiceConnectionState state;
        try { state = await repository.Connections.CheckAsync(syncLifetime.Token); }
        catch (OperationCanceledException diagnosticError6) when (syncLifetime.IsCancellationRequested)
        {
            CYInvoice.Core.Storage.IssueDiagnosticLog.RecordProblem(diagnosticError6,"MainForm"); return; }
        finally { checkingConnections = false; }
        if (shuttingDown || IsDisposed) return;
        if (LocalResetCoordinator.IsRevokedDeviceResetPending(AppContext.BaseDirectory))
        {
            StopBackgroundSync();
            foreach (Form form in Application.OpenForms) form.Enabled = false;
            LocalResetApplication.ScheduleRevokedDeviceRestart();
            return;
        }
        {
            try { if (await repository.CompanyCards.RefreshOnConnectionRoundAsync(wasConnected, state, syncLifetime.Token)) { UpdateEnvironment(); invoicePage.RefreshEnvironment(); } }
            catch (Exception diagnosticError7)
        {
            CYInvoice.Core.Storage.IssueDiagnosticLog.RecordProblem(diagnosticError7,"MainForm"); SetRuntimeModeState("公司卡同步待確認", Color.FromArgb(166,107,16), "保留本機設定，正式操作前會再確認公司卡。"); }
        }
        var identitySettings = repository.Settings.LoadOrCreate();
        ownsAccountManagement = AllowsLocalAccountManagement(identitySettings);
        accountManagementButton.Visible = ownsAccountManagement;
        PositionHeaderButtons();
        ApplyConnectionControls(state);
        foreach (var queue in Application.OpenForms.OfType<SyncIssuesForm>().ToArray()) queue.ApplyAllowanceSyncResult(state);
        foreach (var detail in Application.OpenForms.OfType<RecordDetailForm>().ToArray()) detail.ApplyServiceState();
        foreach (var import in Application.OpenForms.OfType<ImportConfirmationForm>().ToArray()) import.ApplyServiceState();
        SetAmegoConnectionState(state.AmegoAvailable ? "光貿連線正常" : "光貿連線異常",
            state.AmegoAvailable ? Color.FromArgb(0, 120, 60) : Color.FromArgb(180, 0, 0), state.AmegoProblem,
            showToolTip: !state.AmegoAvailable);
        if (state.CloudRequired)
            SetRuntimeModeState(state.CloudRejected ? "雲端授權拒絕" : state.CloudAvailable ? "雲端模式" : state.UsesExistingFallback ? "雲端離線（原有單機備援）" : "雲端離線",
                state.CloudAvailable ? SystemColors.ControlText : Color.FromArgb(180, 0, 0),
                state.CloudRejected ? "目前裝置／綁定已被拒絕，不能降級；請確認授權後重新檢查。\n" + state.CloudProblem
                    : state.CloudAvailable ? "雲端可連線；權限操作仍依當次驗證。"
                    : "雲端暫時不可用。光貿正常時沿用原有可信快取驗證；中央帳號／裝置異動須等待雲端恢復。\n" + state.CloudProblem,
                showToolTip: !state.CloudAvailable);
        if (!state.BlockAll)
        {
            connectionBlocker?.RestoreConnection();
            return;
        }
        if (connectionBlocker is not null) { connectionBlocker.UpdateState(state); return; }
        using var blocker = new ConnectionBlockForm(state, RefreshConnectionsAsync);
        connectionBlocker = blocker;
        try { blocker.ShowDialog(Form.ActiveForm ?? this); }
        finally { connectionBlocker = null; }
        if (blocker.ExitRequested && !shuttingDown) Close();
    }

    private void ApplyConnectionControls(ServiceConnectionState state)
    {
        invoicePage.Enabled = state.AmegoAvailable && !state.BlockAll;
        recordsPage.Enabled = state.AmegoAvailable && !state.BlockAll;
        accountManagementButton.Enabled = !state.BlockAll && (!state.CloudRequired || state.CloudAvailable);
        forgotPasswordButton.Enabled = accountManagementButton.Enabled;
        settingsButton.Enabled = !state.BlockAll;
    }

    private async Task RunStartupSyncAsync()
    {
        if (repository.Connections.Current is { AmegoAvailable: false }) return;
        try
        {
            var run = await syncCoordinator.RunStartupAsync(syncLifetime.Token);
            if (run.Status == InvoiceSyncRunStatus.Completed && !shuttingDown)
            {
                recordsPage.Reload();
                invoicePage.RefreshAutomaticOrder();
            }
            if (run.Result is { Problems.Count: > 0 })
                apiLabel.AccessibleDescription = $"啟動同步有 {run.Result.Problems.Count} 項未完整更新";
        }
        catch (OperationCanceledException diagnosticError8) when (syncLifetime.IsCancellationRequested)
        {
            CYInvoice.Core.Storage.IssueDiagnosticLog.RecordProblem(diagnosticError8,"MainForm");
        }
        catch (Exception error)
        {
            CYInvoice.Core.Storage.IssueDiagnosticLog.RecordProblem(error,"MainForm");
            if (!shuttingDown) apiLabel.AccessibleDescription = "啟動同步失敗：" + error.Message;
        }
    }

    private async Task RunScheduledSyncAsync()
    {
        _ = RefreshRuntimeModeAsync();
        if (repository.Connections.Current is { AmegoAvailable: false }) return;
        try
        {
            var run = await syncCoordinator.RunScheduledAsync(syncLifetime.Token);
            if (run.Status == InvoiceSyncRunStatus.Completed && !shuttingDown)
            {
                recordsPage.Reload();
                invoicePage.RefreshAutomaticOrder();
            }
            if (run.Result is { Problems.Count: > 0 })
                apiLabel.AccessibleDescription = $"背景同步有 {run.Result.Problems.Count} 項未完整更新";
        }
        catch (OperationCanceledException diagnosticError9) when (syncLifetime.IsCancellationRequested)
        {
            CYInvoice.Core.Storage.IssueDiagnosticLog.RecordProblem(diagnosticError9,"MainForm");
        }
        catch (Exception error)
        {
            CYInvoice.Core.Storage.IssueDiagnosticLog.RecordProblem(error,"MainForm");
            if (!shuttingDown) apiLabel.AccessibleDescription = "背景同步失敗：" + error.Message;
        }
    }

    private void StopBackgroundSync()
    {
        if (shuttingDown) return;
        shuttingDown = true;
        syncTimer.Stop();
        connectionTimer.Stop();
        syncLifetime.Cancel();
    }

    private bool CurrentEnvironmentMatches(string environment, string invoice)
    {
        var current = repository.Settings.LoadOrCreate();
        var currentInvoice = current.Environment == Environments.Production
            ? current.ProductionInvoice.Trim()
            : AmegoDefaults.TestInvoice;
        return current.Environment == environment && currentInvoice == invoice;
    }

    private bool CurrentCloudSettingsMatch(string mode, string baseUrl)
    {
        var current = repository.Settings.LoadOrCreate();
        return current.CloudMode == mode
            && string.Equals(current.CloudBaseUrl.Trim(), baseUrl, StringComparison.OrdinalIgnoreCase);
    }

    private static string EnvironmentCompanyText(
        string environment,
        string invoice,
        string companyName,
        bool lookupCompleted = false,
        bool lookupFailed = false)
    {
        if (environment != Environments.Production) return "光貿測試公司 12345678";
        companyName = companyName.Trim();
        if (companyName.Length != 0) return $"{companyName} {invoice.Trim()}";
        var status = lookupFailed ? "公司名稱查詢失敗" : lookupCompleted ? "公司名稱查無資料" : "公司名稱查詢中";
        return $"{status} {invoice.Trim()}";
    }

    protected override void Dispose(bool disposing)
    {
        if (disposing)
        {
            StopBackgroundSync();
            autoInputPipe.Dispose();
            StopUpdateChecks();
            syncTimer.Dispose();
            connectionTimer.Dispose();
            cloudHealthHttpClient.Dispose();
            apiToolTip.Dispose();
            runtimeModeToolTip.Dispose();
            environmentToolTip.Dispose();
        }
        base.Dispose(disposing);
    }
}
