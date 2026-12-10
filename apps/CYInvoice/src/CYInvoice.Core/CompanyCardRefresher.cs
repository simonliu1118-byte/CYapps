using CYInvoice.Core.Cloud;

namespace CYInvoice.Core.Storage;

// Single owner of WHEN the company card is fetched. The card is event-driven
// only: Cloud (re)connection, first use of a business operation, opening or
// editing the settings. Nothing polls it on a timer.
public sealed class CompanyCardRefresher(SettingsStore settings, Func<ServiceConnectionState?> connection, HttpClient? http = null)
{
    // Explicit user event (open or edit the settings): always asks the cloud.
    public async Task<CloudCompanySettingsStatus?> RefreshAsync(CancellationToken cancellationToken = default)
    {
        var current = settings.LoadOrCreate();
        if (current.CloudMode != CloudModes.CloudPreferred || current.CloudIdentityProvider != "CYID" ||
            !current.CloudEmployeeAuthorityReady) return null;
        var owned = http is null ? new HttpClient(new HttpClientHandler { AllowAutoRedirect = false }) : null;
        try
        {
            var client = new CloudCompanySettingsClient(http ?? owned!, new Uri(current.CloudBaseUrl), settings.CloudDeviceToken(current));
            return await client.SynchronizeAsync(settings, cancellationToken).ConfigureAwait(false);
        }
        finally { owned?.Dispose(); }
    }

    // Called after every runtime connection round (including the 60-second one).
    // Only the offline-to-online edge fetches; a steady connection never does.
    // Returns true when a fetch was attempted.
    public async Task<bool> RefreshOnConnectionRoundAsync(bool wasConnected, ServiceConnectionState state,
        CancellationToken cancellationToken = default)
    {
        if (!state.CloudAvailable || wasConnected) return false;
        await RefreshAsync(cancellationToken).ConfigureAwait(false);
        return true;
    }

    // Before a business operation uses the card. Local mode and the test
    // environment (unless the MO password is needed) never ask. Returns false
    // when skipped; an incomplete card throws; an existing 503/transport
    // fallback keeps the protected offline rules in charge of the operation.
    public async Task<bool> RefreshForUseAsync(bool requiresMoPassword = false, CancellationToken cancellationToken = default)
    {
        var before = settings.LoadOrCreate();
        if (before.CloudMode == CloudModes.LocalOnly || before.Environment == Environments.Test && !requiresMoPassword) return false;
        try
        {
            var card = await RefreshAsync(cancellationToken).ConfigureAwait(false);
            if (card is not null && (!card.HasAmegoAppKey || !card.HasMoExcelPassword))
                throw new InvalidOperationException("公司卡尚未完整設定，請由超管補齊。");
        }
        catch (Exception error) when (connection() is { UsesExistingFallback: true } &&
            (error is HttpRequestException or TaskCanceledException || error is CloudApiException { StatusCode: >= System.Net.HttpStatusCode.InternalServerError }))
        {
            IssueDiagnosticLog.RecordProblem(error, "CompanyCardRefresher"); /* Existing protected offline rules still authorize the operation itself. */
        }
        return true;
    }
}
