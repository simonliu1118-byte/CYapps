using System.Windows;
using System.Windows.Threading;

namespace CYEnvelope;

// Cloud mode (CY ID sign-in). Local mode is the default and does none of this.
// Offline lock: the session lives only in memory, so nothing can be used without a successful sign-in,
// and a lost connection or a revoked session locks the window again.
public partial class MainWindow
{
    // Seams: the visual review replaces these so no network call or dialog can block it.
    public static Func<AppSettings, ICloudClient?> CloudClientFactory { get; set; } =
        settings => CloudUrl.TryNormalize(settings.CloudUrl, out var url) ? new HttpCloudClient(url) : null;
    public static Func<Window, ICloudClient, string, string?, CloudSession?> LoginPrompt { get; set; } = LoginWindow.Prompt;

    private static readonly TimeSpan RecheckInterval = TimeSpan.FromMinutes(5);
    private ICloudClient? _cloud;
    private CloudSession? _session;
    private DispatcherTimer? _recheck;
    private bool _locked;

    private void InitCloud()
    {
        if (!_settings.UseCloud) return;
        _cloud = CloudClientFactory(_settings);
        if (_cloud is null)
        {
            Lock("雲端設定不完整", "雲端網址無效，無法登入。可以改用本機模式，或離開後請管理員重新設定。", canSignIn: false);
            return;
        }
        Lock("請登入", "請使用 CY ID 員工帳號登入後再使用。");
        Loaded += (_, _) => SignIn(null);
    }

    public bool IsLocked => _locked;
    public CloudSession? CurrentSession => _session;

    private void SignIn(string? notice)
    {
        if (_cloud is null) return;
        var session = LoginPrompt(this, _cloud, _settings.LastEmployeeNo, notice);
        if (session is null) return; // stays locked; the lock screen offers sign-in again
        _session = session;
        if (_settings.LastEmployeeNo != session.Principal.EmployeeNo)
        {
            _settings.LastEmployeeNo = session.Principal.EmployeeNo;
            _repository.SaveSettings(_settings);
        }
        Unlock();
    }

    private void Lock(string title, string message, bool canSignIn = true)
    {
        _locked = true; _session = null;
        _recheck?.Stop();
        LockTitle.Text = title; LockMessage.Text = message;
        LockSignIn.Visibility = canSignIn ? Visibility.Visible : Visibility.Collapsed;
        LockUseLocal.Visibility = canSignIn ? Visibility.Collapsed : Visibility.Visible;
        AccountPanel.Visibility = Visibility.Collapsed;
        LockOverlay.Visibility = Visibility.Visible;
        (canSignIn ? LockSignIn : LockExit).Focus();
    }

    private void Unlock()
    {
        _locked = false;
        LockOverlay.Visibility = Visibility.Collapsed;
        ShowAccount();
        _recheck ??= new DispatcherTimer { Interval = RecheckInterval };
        _recheck.Tick -= RecheckTick; _recheck.Tick += RecheckTick;
        _recheck.Start();
        RecipientBox.Focus();
    }

    private void ShowAccount()
    {
        if (_session is null) return;
        AccountText.Text = $"{_session.Principal.DisplayName}（{_session.Principal.RoleLabel}）";
        AccountPanel.Visibility = Visibility.Visible;
    }

    // Locks with the reason a failed check gives; returns whether the session is still good.
    private bool Accept(CloudResult<CloudPrincipal> result)
    {
        if (result.Succeeded && result.Value is { } principal && _session is not null)
        {
            if (principal != _session.Principal) { _session = _session with { Principal = principal }; ShowAccount(); }
            return true;
        }
        if (result.Failure == CloudFailure.SessionInvalid)
            Lock("登入已失效", CloudMessages.For(CloudFailure.SessionInvalid));
        else
            Lock("已鎖定", CloudMessages.For(result.Failure == CloudFailure.None ? CloudFailure.Unavailable : result.Failure, result.RetryAfterSeconds));
        return false;
    }

    // Cloud authority decides: asked again before every print (the answer may have changed since sign-in).
    // The check runs off the UI thread but is waited for, bounded by the client's timeout.
    private bool EnsureSignedIn()
    {
        if (_cloud is null) return !_settings.UseCloud;
        if (_locked || _session is null) { Notifier(this, "已鎖定", "請先登入。"); return false; }
        var token = _session.Token;
        return Accept(Task.Run(() => _cloud.ResolveAsync(token)).GetAwaiter().GetResult());
    }

    private async void RecheckTick(object? sender, EventArgs e)
    {
        if (_cloud is null || _session is null || _locked) return;
        var token = _session.Token;
        var result = await _cloud.ResolveAsync(token);
        if (!_locked && _session?.Token == token) Accept(result);
    }

    private void LockSignInClick(object sender, RoutedEventArgs e) => SignIn(null);

    private void LogoutClick(object sender, RoutedEventArgs e)
    {
        if (_cloud is not null && _session is { } session)
            Task.Run(() => _cloud.LogoutAsync(session.Token)).Wait(TimeSpan.FromSeconds(3));
        Lock("已登出", "已登出。要繼續使用請重新登入。");
    }

    private void LockExitClick(object sender, RoutedEventArgs e) => Close();

    private void LockUseLocalClick(object sender, RoutedEventArgs e)
    {
        _settings.UseCloud = false;
        _repository.SaveSettings(_settings);
        _locked = false;
        LockOverlay.Visibility = Visibility.Collapsed;
    }
}
