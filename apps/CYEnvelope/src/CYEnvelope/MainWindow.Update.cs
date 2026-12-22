using System.IO;
using System.Windows;
using System.Windows.Media;
using System.Windows.Threading;

namespace CYEnvelope;

/// <summary>
/// Updating itself from GitHub Releases, as the other CY desktop programs do: checked about 20 seconds
/// after start and every four hours, or at once with 「檢查更新」. A newer formal Release is downloaded and
/// verified (SHA-256) in the background with a banner; when the program is idle (nothing typed, no other
/// window open) a 10-second countdown closes it, a PowerShell window replaces the files and the program
/// starts again. Busy: it waits; on close it is put in place without restarting. After the restart the
/// banner says 「已更新」 or, when files could not be replaced, 「更新失敗」 with the old version running
/// and another try in 8 hours. A failed check only goes to Logs\update.log.
/// </summary>
public partial class MainWindow
{
    // The visual review turns this off so CI never reaches GitHub or closes the window.
    public static bool AutoUpdateEnabled { get; set; } = true;

    private const int UpdateCountdownSeconds = 10;
    private static readonly TimeSpan UpdateLater = TimeSpan.FromMinutes(30);
    private static readonly TimeSpan UpdateRetryAfterFailure = TimeSpan.FromHours(8);
    private static readonly Brush BannerInfo = new SolidColorBrush(Color.FromRgb(0xEF, 0xF6, 0xFF));
    private static readonly Brush BannerGood = new SolidColorBrush(Color.FromRgb(0xEC, 0xFD, 0xF3));
    private static readonly Brush BannerBad = new SolidColorBrush(Color.FromRgb(0xFE, 0xF3, 0xF2));

    private readonly DispatcherTimer _updateTimer = new() { Interval = TimeSpan.FromSeconds(30) };
    private readonly DispatcherTimer _bannerHide = new();
    private AppUpdater? _updater;
    private Version? _currentVersion;
    private DateTime _nextUpdateCheck = DateTime.Now.AddSeconds(20);
    private DateTime _updateNotBefore = DateTime.MinValue;
    private (string Folder, Version Version)? _updateReady;
    private bool _updating;

    private void StartUpdateChecks(string appRoot, string versionText)
    {
        _currentVersion = UpdateCheck.ParseVersion(versionText);
        _bannerHide.Tick += (_, _) => { _bannerHide.Stop(); UpdateBanner.Visibility = Visibility.Collapsed; };
        if (!AutoUpdateEnabled || _currentVersion is null) { CheckUpdateLink.IsEnabled = false; return; }
        _updater = new AppUpdater(appRoot, _currentVersion);
        ShowUpdateOutcome(_updater.TakeOutcome());
        _updateTimer.Tick += async (_, _) => await UpdateTickAsync();
        _updateTimer.Start();
        Closing += (_, _) =>
        {
            _updateTimer.Stop();
            if (_updateReady is { } ready && !_updating) TryApply(ready, restart: false);
        };
    }

    public enum BannerKind { Progress, Success, Failure }

    public void ShowUpdateBanner(BannerKind kind, string text, TimeSpan? hideAfter = null)
    {
        UpdateBanner.Background = kind switch { BannerKind.Success => BannerGood, BannerKind.Failure => BannerBad, _ => BannerInfo };
        UpdateBannerProgress.Visibility = kind == BannerKind.Progress ? Visibility.Visible : Visibility.Collapsed;
        UpdateBannerText.Text = (kind switch { BannerKind.Success => "✓ ", BannerKind.Failure => "! ", _ => "" }) + text;
        UpdateBanner.Visibility = Visibility.Visible;
        _bannerHide.Stop();
        if (hideAfter is { } after) { _bannerHide.Interval = after; _bannerHide.Start(); }
    }

    private void UpdateBannerCloseClick(object sender, RoutedEventArgs e) => UpdateBanner.Visibility = Visibility.Collapsed;

    private void ShowUpdateOutcome(UpdateOutcome? outcome)
    {
        if (outcome is null || _currentVersion is null) return;
        if (outcome.Ok && outcome.Version == _currentVersion.ToString(3))
        {
            ShowUpdateBanner(BannerKind.Success, $"已更新到 V{outcome.Version}。", TimeSpan.FromSeconds(10));
            return;
        }
        _updater?.Log($"update to V{outcome.Version} failed: {outcome.Detail}");
        _nextUpdateCheck = DateTime.Now + UpdateRetryAfterFailure;
        ShowUpdateBanner(BannerKind.Failure,
            $"更新到 V{outcome.Version} 失敗，目前仍是 V{_currentVersion.ToString(3)}；8 小時後會再試，也可以手動更新（{UpdateCheck.ReleasesPage} 下載 zip，解壓後覆蓋程式資料夾，保留 Data）。");
    }

    // Nothing would be lost by closing now: no other window, nothing typed in the entry, not signing in.
    private bool IdleForUpdate() =>
        !_busy && !OwnedWindows.Cast<Window>().Any(w => w.IsVisible)
        && RecipientBox.Text.Length == 0 && AddressBox.Text.Length == 0 && PhoneBox.Text.Length == 0
        && LoginPassword.Password.Length == 0;

    private async Task UpdateTickAsync(bool manual = false)
    {
        if (_updating || _updater is null) return;
        if (_updateReady is null)
        {
            if (DateTime.Now < _nextUpdateCheck) return;
            _nextUpdateCheck = DateTime.Now.AddHours(4);
            _updating = true;
            try
            {
                if (await _updater.FindAsync(CancellationToken.None) is not { } offer)
                {
                    if (manual) StatusText.Text = $"目前已是最新版 V{_currentVersion!.ToString(3)}。";
                    return;
                }
                ShowUpdateBanner(BannerKind.Progress, $"發現新版 V{offer.Version.ToString(3)}，下載中…");
                var folder = await _updater.PrepareAsync(offer, CancellationToken.None);
                _updateReady = (folder, offer.Version);
                ShowUpdateBanner(BannerKind.Progress, $"新版 V{offer.Version.ToString(3)} 已下載，程式閒置時會自動更新。");
            }
            catch (Exception error) // an update must never stop the program; the next check tries again
            {
                _updater.Log($"update check failed: {error.GetType().Name}: {error.Message}");
                UpdateBanner.Visibility = Visibility.Collapsed;
                if (manual) StatusText.Text = "無法檢查更新（請確認網路），稍後會再自動檢查。";
            }
            finally { _updating = false; }
        }
        if (_updateReady is not { } update || DateTime.Now < _updateNotBefore || !IdleForUpdate()) return;

        _updating = true;
        var countdown = new UpdateCountdownWindow(update.Version.ToString(3), UpdateCountdownSeconds, () => !IdleForUpdate()) { Owner = this };
        countdown.ShowDialog();
        _updater.Log($"countdown answer={countdown.Answer}");
        if (countdown.Answer == UpdateAnswer.Later)
        {
            _updateNotBefore = DateTime.Now + UpdateLater;
            ShowUpdateBanner(BannerKind.Progress, $"新版 V{update.Version.ToString(3)} 已延後，{_updateNotBefore:HH:mm} 後程式閒置時會自動更新。");
        }
        if (countdown.Answer == UpdateAnswer.Now && IdleForUpdate() && TryApply(update, restart: true))
        {
            StatusText.Text = "正在更新到新版，程式會自動重新開啟…";
            Close();
            return;
        }
        _updating = false;
    }

    // 「檢查更新」: checks now in the usual way; an update already downloaded is applied as soon as the program is idle.
    private async void CheckUpdateClick(object sender, RoutedEventArgs e)
    {
        if (_updating || _updater is null) return;
        if (_updateReady is { } ready)
        {
            StatusText.Text = $"新版 V{ready.Version.ToString(3)} 已下載，程式閒置時會自動更新。";
            _updateNotBefore = DateTime.MinValue;
        }
        else
        {
            StatusText.Text = "正在檢查更新…";
            _nextUpdateCheck = DateTime.MinValue;
        }
        await UpdateTickAsync(manual: true);
    }

    private bool TryApply((string Folder, Version Version) update, bool restart)
    {
        try
        {
            _updater!.ApplyAfterExit(update.Folder, update.Version, restart);
            return true;
        }
        catch (Exception error) when (error is IOException or UnauthorizedAccessException or System.ComponentModel.Win32Exception or InvalidOperationException)
        {
            _updater?.Log($"update not applied: {error.GetType().Name}: {error.Message}");
            _updateReady = null;
            UpdateBanner.Visibility = Visibility.Collapsed;
            return false;
        }
    }
}
