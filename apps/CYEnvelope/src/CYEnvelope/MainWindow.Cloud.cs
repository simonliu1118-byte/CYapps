using System.Diagnostics;
using System.Windows;
using System.Windows.Input;
using System.Windows.Threading;

namespace CYEnvelope;

// CY ID sign-in is required (no local mode). The computer is bound once to the CYEnvelope cloud
// address; after that the sign-in page is the first thing shown. Offline lock: the session lives only
// in memory, so nothing can be used without a successful sign-in, and a lost connection, a revoked
// session or a removed permission shows the sign-in page again. The CYID consumer standard
// (apps/CYCloudIdentity/docs/CONSUMER_INTEGRATION_STANDARD.md) is the authority for the identity rules.
public partial class MainWindow
{
    // Seams: the visual review replaces these so no network call or browser can be started from CI.
    public static Func<string, ICloudClient> CloudClientFactory { get; set; } = url => new HttpCloudClient(url);
    public static Action<string> OpenBrowser { get; set; } = url => Process.Start(new ProcessStartInfo(url) { UseShellExecute = true });

    private static readonly TimeSpan RecheckInterval = TimeSpan.FromMinutes(5);
    private ICloudClient? _cloud;
    private CloudSession? _session;
    private DispatcherTimer? _recheck;
    private bool _locked = true, _busy;
    private string? _portalUrl;
    // A session given up because the cloud could not be reached; revoked after the next sign-in.
    private string? _staleToken;

    public bool IsLocked => _locked;
    public CloudSession? CurrentSession => _session;

    private void InitCloud()
    {
        RememberEmployee.IsChecked = _settings.RememberEmployeeNo;
        if (CloudUrl.TryNormalize(_settings.CloudUrl, out var url))
        {
            _cloud = CloudClientFactory(url);
            ShowSignIn(null);
        }
        else ShowBind(null, rebinding: false);
        Closed += (_, _) => RevokeQuietly(_session?.Token, wait: true);
    }

    // --- Pages -------------------------------------------------------------------------------

    private void ShowSignIn(string? notice)
    {
        EnterLockedState(notice);
        BindPanel.Visibility = Visibility.Collapsed;
        LoginPanel.Visibility = Visibility.Visible;
        BindButton.IsDefault = false; LoginButton.IsDefault = true;
        LoginEmployee.Text = _settings.RememberEmployeeNo ? _settings.LastEmployeeNo : "";
        LoginPassword.Clear();
        LoginError.Text = "";
        LoginEndpoint.Text = Uri.TryCreate(_settings.CloudUrl, UriKind.Absolute, out var uri) ? $"雲端：{uri.Host}" : "";
        FocusLater(LoginEmployee.Text.Length == 4 ? LoginPassword : LoginEmployee);
    }

    private void ShowBind(string? notice, bool rebinding)
    {
        EnterLockedState(notice);
        LoginPanel.Visibility = Visibility.Collapsed;
        BindPanel.Visibility = Visibility.Visible;
        BindCancel.Visibility = rebinding ? Visibility.Visible : Visibility.Collapsed;
        LoginButton.IsDefault = false; BindButton.IsDefault = true;
        BindUrl.Text = rebinding ? _settings.CloudUrl : "";
        BindError.Text = "";
        FocusLater(BindUrl);
    }

    private void EnterLockedState(string? notice)
    {
        _locked = true; _session = null;
        _recheck?.Stop();
        AccountPanel.Visibility = Visibility.Collapsed;
        SignInNotice.Text = notice ?? "";
        SignInNotice.Visibility = string.IsNullOrEmpty(notice) ? Visibility.Collapsed : Visibility.Visible;
        SignInPage.Visibility = Visibility.Visible;
    }

    private void Unlock()
    {
        _locked = false;
        SignInPage.Visibility = Visibility.Collapsed;
        LoginButton.IsDefault = BindButton.IsDefault = false;
        ShowAccount();
        _recheck ??= new DispatcherTimer { Interval = RecheckInterval };
        _recheck.Tick -= RecheckTick; _recheck.Tick += RecheckTick;
        _recheck.Start();
        FocusLater(RecipientBox);
    }

    private void FocusLater(UIElement element) =>
        Dispatcher.BeginInvoke(DispatcherPriority.Input, () => element.Focus());

    private void ShowAccount()
    {
        if (_session is null) return;
        AccountText.Text = $"{_session.Principal.DisplayName}（{_session.Principal.RoleLabel}）";
        AccountPanel.Visibility = Visibility.Visible;
    }

    private void SetBusy(bool busy)
    {
        _busy = busy;
        LoginButton.IsEnabled = BindButton.IsEnabled = BindCancel.IsEnabled = !busy;
        LoginEmployee.IsEnabled = LoginPassword.IsEnabled = BindUrl.IsEnabled = RememberEmployee.IsEnabled = !busy;
        LoginButton.Content = busy ? "登入中…" : "登入";
        BindButton.Content = busy ? "連線中…" : "連線";
        Mouse.OverrideCursor = busy ? Cursors.Wait : null;
    }

    // --- Binding this computer to the cloud --------------------------------------------------

    private async void BindClick(object sender, RoutedEventArgs e) => await BindAsync();

    // Used by the button and by checks; returns whether the computer is now bound.
    public async Task<bool> BindAsync()
    {
        if (_busy) return false;
        if (!CloudUrl.TryNormalize(BindUrl.Text, out var url))
        {
            BindError.Text = "請輸入有效的 https 網址（例如 https://…）。"; BindUrl.Focus(); return false;
        }
        var client = CloudClientFactory(url);
        SetBusy(true);
        CloudResult<CloudHealth> health;
        try { health = await client.HealthAsync(); }
        finally { SetBusy(false); }
        if (!health.Succeeded || health.Value is not { } answer)
        {
            BindError.Text = health.Failure == CloudFailure.Unavailable
                ? "連不到這個網址，請確認網址與網路。" : "這個網址不是 CYEnvelope 雲端服務。";
            return false;
        }
        if (!answer.IsCyEnvelope) { BindError.Text = "這個網址不是 CYEnvelope 雲端服務。"; return false; }
        if (!answer.IdentityConfigured) { BindError.Text = "雲端服務尚未完成 CY ID 設定，請洽管理員。"; return false; }
        _settings.CloudUrl = url;
        _repository.SaveSettings(_settings);
        _cloud = client;
        _portalUrl = answer.AccountPortalUrl;
        ShowSignIn(null);
        return true;
    }

    private void BindCancelClick(object sender, RoutedEventArgs e) => ShowSignIn(null);

    // --- Signing in ---------------------------------------------------------------------------

    private void LoginEmployeeKeyDown(object sender, KeyEventArgs e)
    {
        if (e.Key != Key.Enter) return;
        LoginPassword.Focus(); e.Handled = true;
    }

    private async void LoginClick(object sender, RoutedEventArgs e) => await SignInAsync();

    // Used by the button and by checks; returns whether someone is now signed in.
    public async Task<bool> SignInAsync()
    {
        if (_busy || _cloud is null) return false;
        var employeeNo = LoginEmployee.Text.Trim();
        if (!CloudInput.EmployeeNoOk(employeeNo))
        {
            LoginError.Text = "請輸入 4 碼員工編號。"; LoginEmployee.Focus(); return false;
        }
        if (!CloudInput.PasswordLengthOk(LoginPassword.Password))
        {
            LoginError.Text = LoginPassword.Password.Length == 0 ? "請輸入密碼。" : "密碼為 8–16 個字元。";
            LoginPassword.Focus(); return false;
        }
        SetBusy(true);
        CloudResult<CloudSession> result;
        try { result = await _cloud.LoginAsync(employeeNo, LoginPassword.Password); }
        finally { SetBusy(false); }
        LoginPassword.Clear();
        if (!result.Succeeded || result.Value is not { } session)
        {
            LoginError.Text = CloudMessages.For(result.Failure, result.RetryAfterSeconds);
            LoginPassword.Focus();
            return false;
        }
        _session = session;
        _settings.RememberEmployeeNo = RememberEmployee.IsChecked == true;
        _settings.LastEmployeeNo = _settings.RememberEmployeeNo ? session.Principal.EmployeeNo : "";
        _repository.SaveSettings(_settings);
        RevokeQuietly(Interlocked.Exchange(ref _staleToken, null));
        Unlock();
        return true;
    }

    // Password recovery belongs to CY Web / CYID (standard section 14): open CY Web when its address is known.
    private async void ForgotPasswordClick(object sender, RoutedEventArgs e)
    {
        if (_portalUrl is null && _cloud is not null && await _cloud.HealthAsync() is { Value: { } health })
            _portalUrl = health.AccountPortalUrl;
        if (_portalUrl is null)
        {
            LoginError.Text = "請到 CY Web 登入頁按「忘記密碼？」重設，或洽管理員。";
            return;
        }
        try { OpenBrowser(_portalUrl); LoginError.Text = "已開啟 CY Web，請在登入頁按「忘記密碼？」重設密碼。"; }
        catch (Exception error) when (error is System.ComponentModel.Win32Exception or InvalidOperationException)
        {
            LoginError.Text = $"請到 CY Web（{_portalUrl}）重設密碼。";
        }
    }

    // --- Keeping the session honest -------------------------------------------------------------

    // Locks with the reason a failed check gives; returns whether the session is still good.
    private bool Accept(CloudResult<CloudPrincipal> result)
    {
        if (result.Succeeded && result.Value is { } principal && _session is not null)
        {
            if (principal != _session.Principal) { _session = _session with { Principal = principal }; ShowAccount(); }
            return true;
        }
        switch (result.Failure)
        {
            case CloudFailure.SessionInvalid:
                ShowSignIn("登入已失效（可能已登出、改了密碼或帳號被停用），請重新登入。"); break;
            case CloudFailure.AccessDenied:
                ShowSignIn("這個帳號已沒有 CYEnvelope 使用權限，請洽管理員。"); break;
            default:
                _staleToken = _session?.Token;
                ShowSignIn("無法連線到雲端服務，已鎖定。連線恢復後請重新登入。"); break;
        }
        return false;
    }

    // Cloud authority decides: asked again before every print (the answer may have changed since sign-in).
    // The check runs off the UI thread but is waited for, bounded by the client's timeout.
    private bool EnsureSignedIn()
    {
        if (_cloud is null || _locked || _session is null) return false;
        var (client, token) = (_cloud, _session.Token);
        Mouse.OverrideCursor = Cursors.Wait;
        try { return Accept(Task.Run(() => client.ResolveAsync(token)).GetAwaiter().GetResult()); }
        finally { Mouse.OverrideCursor = null; }
    }

    private async void RecheckTick(object? sender, EventArgs e)
    {
        if (_cloud is null || _session is null || _locked) return;
        var token = _session.Token;
        var result = await _cloud.ResolveAsync(token);
        if (!_locked && _session?.Token == token) Accept(result);
    }

    private void LogoutClick(object sender, RoutedEventArgs e)
    {
        var token = _session?.Token;
        ShowSignIn("已登出。");
        RevokeQuietly(token, wait: true);
    }

    // Provider logout is the authority action (standard section 13); best effort, bounded.
    private void RevokeQuietly(string? token, bool wait = false)
    {
        if (token is null || _cloud is null) return;
        var client = _cloud;
        var task = Task.Run(() => client.LogoutAsync(token));
        if (wait) task.Wait(TimeSpan.FromSeconds(3));
    }

    // Settings: an administrator may bind this computer to another cloud address (signs out first).
    private void RequestRebind()
    {
        var token = _session?.Token;
        RevokeQuietly(token, wait: true);
        ShowBind("變更雲端網址後需要重新登入。", rebinding: true);
    }
}
