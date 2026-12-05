using CYInvoice.Core;
using CYInvoice.Core.Cloud;
using CYInvoice.Core.Storage;

namespace CYInvoice.WinForms;

internal sealed partial class MainForm
{
    private Settings? allowanceNotificationScope;
    private CancellationTokenSource? allowanceNotificationLifetime;

    private void UpdateAllowanceNotifications(Settings settings, bool cloudAvailable)
    {
        if (shuttingDown || !cloudAvailable || settings.CloudMode != CloudModes.CloudPreferred ||
            settings.CloudIdentityProvider != "CYID" || !settings.CloudEmployeeAuthorityReady ||
            !Uri.TryCreate(settings.CloudBaseUrl, UriKind.Absolute, out var cloudUri) ||
            cloudUri.Scheme != Uri.UriSchemeHttps || cloudUri.UserInfo.Length != 0)
        {
            StopAllowanceNotifications();
            return;
        }

        if (allowanceNotificationScope is { } scope && ServiceConnectivity.SamePendingAllowanceScope(scope, settings)) return;
        StopAllowanceNotifications();
        var endpoint = new UriBuilder(new Uri(cloudUri, "v1/allowance-notifications"))
        {
            Scheme = "wss",
            Query = "environment=" + Environments.ToCloud(settings.Environment)
        }.Uri;
        allowanceNotificationScope = settings;
        var lifetime = CancellationTokenSource.CreateLinkedTokenSource(syncLifetime.Token);
        allowanceNotificationLifetime = lifetime;
        _ = RunAllowanceNotificationsAsync(endpoint, settings, lifetime);
    }

    private async Task RunAllowanceNotificationsAsync(Uri endpoint, Settings scope, CancellationTokenSource lifetime)
    {
        try
        {
            repository.Settings.CyIdConfiguration(scope);
            var deviceToken = repository.Settings.CloudDeviceToken(scope);
            await CloudAllowanceNotifications.ListenAsync(endpoint, deviceToken, async cancellation =>
            {
                cancellation.ThrowIfCancellationRequested();
                if (!ServiceConnectivity.SamePendingAllowanceScope(scope, repository.Settings.LoadOrCreate()))
                    return;
                await repository.Connections.RefreshPendingCloudAllowancesAsync(cancellation).ConfigureAwait(false);
                if (cancellation.IsCancellationRequested || IsDisposed || !IsHandleCreated) return;
                BeginInvoke((Action)(() =>
                {
                    if (shuttingDown || cancellation.IsCancellationRequested ||
                        !ServiceConnectivity.SamePendingAllowanceScope(scope, repository.Settings.LoadOrCreate())) return;
                    foreach (var form in Application.OpenForms.OfType<SyncIssuesForm>().ToArray()) form.ApplyAllowanceNotification();
                    foreach (var detail in Application.OpenForms.OfType<RecordDetailForm>().ToArray()) detail.RefreshAllowanceState();
                }));
            }, live => repository.Connections.SetPendingAllowanceLive(scope, live), lifetime.Token);
        }
        catch (OperationCanceledException) when (lifetime.IsCancellationRequested) { }
        catch (Exception error)
        {
            IssueDiagnosticLog.RecordProblem(error, "MainForm.AllowanceNotifications");
        }
        finally
        {
            if (ReferenceEquals(allowanceNotificationLifetime, lifetime))
            {
                allowanceNotificationLifetime = null;
                allowanceNotificationScope = null;
            }
            lifetime.Dispose();
        }
    }

    private void StopAllowanceNotifications()
    {
        var lifetime = allowanceNotificationLifetime;
        if (allowanceNotificationScope is { } scope) repository.Connections.SetPendingAllowanceLive(scope, false);
        allowanceNotificationLifetime = null;
        allowanceNotificationScope = null;
        lifetime?.Cancel();
    }
}
