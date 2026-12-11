using System.Net;
using System.Net.Http.Json;
using System.Text.Json;
using CYInvoice.Core;
using CYInvoice.Core.Cloud;
using CYInvoice.Core.Storage;

// Behavioral coverage of WHEN the company card is fetched (Core only, no WinForms).
internal static class CompanyCardRefresherTests
{
    public static async Task RunAsync()
    {
        using var temporary = new AuthorityTemporaryDirectory();
        var services = new Services();
        using var http = new HttpClient(services);
        var repository = LocalRepository.Open(temporary.Path, new TestProtector(), http);
        var settings = repository.Settings.LoadOrCreate();
        settings.CloudBaseUrl = "https://cloud.example.test/";
        settings.CloudWorkspaceId = "ws_services";
        settings.CloudDeviceId = "dev_services";
        repository.Settings.SetCloudDeviceToken(settings, "cydev_" + new string('a', 64));
        repository.Settings.ConfirmCyIdConfiguration(settings, new CyIdBinding(
            settings.CloudBaseUrl, settings.CloudWorkspaceId, settings.CloudDeviceId, "identity_services", "CYINVOICE", "1.0.3",
            CyIdGateway.TokenDigest(repository.Settings.CloudDeviceToken(settings))));
        repository.Settings.MarkCloudEmployeeAuthorityReady(settings);
        settings.Environment = Environments.Production;
        repository.Settings.Save(settings);
        var cards = repository.CompanyCards;
        var settingsFile = Path.Combine(repository.DataDirectory, "settings.json");

        // (a) A new device with no local card fetches it on first use, then only checks the revision.
        Check(repository.Settings.LoadOrCreate().CloudCompanyAppliedRevision == 0, "precondition: no local card");
        Check(await cards.RefreshForUseAsync(), "first use asks the cloud");
        Check(services.CardCalls == 1 && services.CredentialDownloads == 1, "first use downloads the complete card once");
        var applied = repository.Settings.LoadOrCreate();
        Check(applied.CloudCompanyAppliedRevision == 1 && applied.ProductionInvoice == "12345678" &&
            repository.Settings.MoPassword(applied) == "SYNTHETIC_MO_1", "the card is applied to the device");
        var bytes = File.ReadAllBytes(settingsFile);
        Check(await cards.RefreshForUseAsync(), "a later use still confirms the revision");
        Check(services.CardCalls == 2 && services.CredentialDownloads == 1 && bytes.SequenceEqual(File.ReadAllBytes(settingsFile)),
            "an already current card downloads no credentials and rewrites nothing");

        // Test environment skips the card unless the MO password is needed; local mode never asks.
        var current = repository.Settings.LoadOrCreate();
        current.Environment = Environments.Test;
        repository.Settings.Save(current);
        services.CardCalls = 0;
        Check(!await cards.RefreshForUseAsync() && services.CardCalls == 0, "test environment does not ask for an ordinary operation");
        Check(await cards.RefreshForUseAsync(requiresMoPassword: true) && services.CardCalls == 1, "MO import needs the card even in test");
        current = repository.Settings.LoadOrCreate();
        current.Environment = Environments.Production;
        repository.Settings.Save(current);

        // Settings open/edit are explicit events: each asks the cloud.
        services.CardCalls = 0;
        Check((await cards.RefreshAsync())?.Revision == 1 && (await cards.RefreshAsync())?.Revision == 1 && services.CardCalls == 2,
            "opening or editing the settings always asks");

        // (b) The periodic round never fetches the card; only the offline-to-online edge does.
        services.CardCalls = 0;
        var first = await repository.Connections.CheckAsync();
        var second = await repository.Connections.CheckAsync();
        var third = await repository.Connections.CheckAsync();
        Check(first.CloudAvailable && second.CloudAvailable && third.CloudAvailable && services.RuntimeCalls >= 3, "three runtime rounds ran");
        Check(services.CardCalls == 0, "the 60-second connection/permission round never fetches the company card");
        Check(!await cards.RefreshOnConnectionRoundAsync(true, third) && services.CardCalls == 0, "a steady connection never fetches");
        Check(await cards.RefreshOnConnectionRoundAsync(false, third) && services.CardCalls == 1, "reconnecting fetches once");
        services.Cloud = false;
        var down = await repository.Connections.CheckAsync();
        Check(!down.CloudAvailable && !await cards.RefreshOnConnectionRoundAsync(false, down) && services.CardCalls == 1,
            "an unavailable cloud never fetches");

        // (c) Existing failure rules. Cloud is down but AMEGO answers: the protected offline fallback keeps the operation allowed.
        Check(repository.Connections.Current is { UsesExistingFallback: true }, "precondition: existing fallback state");
        services.CardFailure = HttpStatusCode.ServiceUnavailable;
        Check(await cards.RefreshForUseAsync(), "a 503 during the fallback state does not block the operation");
        services.Cloud = true;
        await repository.Connections.CheckAsync();
        Check(repository.Connections.Current is { UsesExistingFallback: false }, "precondition: cloud recovered");
        await ThrowsAsync(() => cards.RefreshForUseAsync());
        services.CardFailure = null;
        services.Incomplete = true;
        await ThrowsAsync(() => cards.RefreshForUseAsync());
        services.Incomplete = false;
        using var localDirectory = new AuthorityTemporaryDirectory();
        var localRepository = LocalRepository.Open(localDirectory.Path, new TestProtector(), http);
        var local = localRepository.Settings.LoadOrCreate();
        local.CloudMode = CloudModes.LocalOnly;
        local.Environment = Environments.Production;
        localRepository.Settings.Save(local);
        services.CardCalls = 0;
        Check(!await localRepository.CompanyCards.RefreshForUseAsync() && await localRepository.CompanyCards.RefreshAsync() is null && services.CardCalls == 0,
            "local mode never asks the cloud");
    }

    private static void Check(bool value, string message) { if (!value) throw new InvalidOperationException(message); }
    private static async Task ThrowsAsync(Func<Task> work)
    {
        try { await work(); } catch (Exception) { return; }
        throw new InvalidOperationException("Expected failure");
    }

    private sealed class Services : HttpMessageHandler
    {
        public bool Cloud { get; set; } = true;
        public bool Incomplete { get; set; }
        public HttpStatusCode? CardFailure { get; set; }
        public int CardCalls { get; set; }
        public int RuntimeCalls { get; private set; }
        public int CredentialDownloads { get; private set; }
        protected override async Task<HttpResponseMessage> SendAsync(HttpRequestMessage request, CancellationToken cancellationToken)
        {
            var path = request.RequestUri!.AbsolutePath;
            if (path == "/json/time")
                return new HttpResponseMessage(HttpStatusCode.OK) { Content = JsonContent.Create(new { timestamp = 1791626400 }) };
            if (path == "/v1/runtime/sync")
            {
                RuntimeCalls++;
                if (!Cloud) return new HttpResponseMessage(HttpStatusCode.ServiceUnavailable)
                    { Content = JsonContent.Create(new { ok = false, error = new { code = "STORAGE_UNAVAILABLE" } }) };
                return new HttpResponseMessage(HttpStatusCode.OK) { Content = JsonContent.Create(new {
                    ok = true, device = new { workspaceId = "ws_services", deviceId = "dev_services", status = "active", workspaceStatus = "active" },
                    binding = new { provider = "CYID", workspaceId = "ws_services", identityWorkspaceId = "identity_services", applicationId = "CYINVOICE", consumerVersion = "1.0.3" },
                    permissions = new { ok = true, invalidated = Array.Empty<string>() } }) };
            }
            if (path != "/v1/company-settings/sync") throw new InvalidOperationException("unexpected request " + path);
            CardCalls++;
            if (CardFailure is { } failure) return new HttpResponseMessage(failure) { Content = JsonContent.Create(new { ok = false }) };
            using var body = JsonDocument.Parse(await request.Content!.ReadAsStringAsync(cancellationToken));
            var known = body.RootElement.GetProperty("knownRevision").GetInt32();
            var response = new Dictionary<string, object?> {
                ["ok"] = true,
                ["company"] = new { sellerInvoice = "12345678", companyName = "合成測試公司", revision = 1, hasAmegoAppKey = true, hasMoExcelPassword = !Incomplete }
            };
            if (known != 1 && !Incomplete)
            {
                CredentialDownloads++;
                response["credentials"] = new { sellerInvoice = "12345678", companyName = "合成測試公司", revision = 1,
                    amegoAppKey = "SYNTHETIC_APP_KEY", moExcelPassword = "SYNTHETIC_MO_1" };
            }
            return new HttpResponseMessage(HttpStatusCode.OK) { Content = JsonContent.Create(response) };
        }
    }
}
