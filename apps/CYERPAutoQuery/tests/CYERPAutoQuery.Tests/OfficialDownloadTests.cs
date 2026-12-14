using System.Net;
using System.Text.Json.Nodes;
using Xunit;

namespace CYERPAutoQuery.Tests;

/// <summary>官方檔案代下載 (OFFICIAL_DOWNLOAD, user 2026-12-12), against a fake site.</summary>
public class OfficialDownloadTests
{
    private sealed class Site(Func<Uri, HttpResponseMessage> answer) : HttpMessageHandler
    {
        public readonly List<HttpRequestMessage> Requests = [];
        protected override Task<HttpResponseMessage> SendAsync(HttpRequestMessage request, CancellationToken ct)
        {
            Requests.Add(request);
            return Task.FromResult(answer(request.RequestUri!));
        }
    }

    private static HttpResponseMessage Redirect(string to) =>
        new(HttpStatusCode.Found) { Headers = { Location = new Uri(to, UriKind.RelativeOrAbsolute) } };

    private static readonly byte[] Csv = [0xEF, 0xBB, 0xBF, (byte)'a', (byte)',', (byte)'b', (byte)'\r', (byte)'\n'];

    [Fact]
    public async Task FollowsAllowedRedirectsAndKeepsTheBytes()
    {
        var site = new Site(u => u.AbsolutePath == "/a"
            ? Redirect("/api/iode0000s01/Dataset?rId=1")
            : new HttpResponseMessage(HttpStatusCode.OK) { Content = new ByteArrayContent(Csv) { Headers = { { "Content-Type", "text/csv" } } } });
        var file = await OfficialDownload.FetchAsync(OfficialDownload.Check("https://info.nhi.gov.tw/a"), 100, "V1.4.6", default, site);
        Assert.Equal(Csv, file.Body);   // BOM kept
        Assert.Equal("https://info.nhi.gov.tw/api/iode0000s01/Dataset?rId=1", file.FinalUrl);
        Assert.Equal("CYERPAutoQuery/1.4.6", site.Requests[0].Headers.UserAgent.ToString());

        var job = ErpAgentProtocol.ParseClaim("""{"ok":true,"data":{"job":{"id":"j","queryType":"OFFICIAL_DOWNLOAD","url":"https://info.nhi.gov.tw/a","purpose":"HR_HEALTH_PREMIUM","maxBytes":2000000}},"requestId":"r"}""")!;
        var body = JsonNode.Parse(ErpAgentProtocol.DownloadBody(job, file, 5, "V1.4.6"))!;
        Assert.Equal("FOUND", body["outcome"]!.GetValue<string>());
        Assert.Equal(Csv, Convert.FromBase64String(body["download"]!["bodyBase64"]!.GetValue<string>()));
        Assert.Equal(file.Sha256, body["download"]!["sha256"]!.GetValue<string>());
        Assert.Equal(64, file.Sha256.Length);
    }

    [Fact]
    public void LaborLawsSiteIsAllowed() =>
        Assert.Equal("laws.mol.gov.tw", OfficialDownload.Check("https://laws.mol.gov.tw/FLAW/FLAWDAT01.aspx?id=FL072875").Host);

    [Theory]
    [InlineData("http://info.nhi.gov.tw/a")]
    [InlineData("https://example.com/a")]
    [InlineData("https://info.nhi.gov.tw:8443/a")]
    public void OnlyHttpsToTheListedHosts(string url) =>
        Assert.Equal(ErpAgentErrorCode.DOWNLOAD_REJECTED, Assert.Throws<QueryFailure>(() => OfficialDownload.Check(url)).Code);

    [Fact]
    public async Task RedirectElsewhereErrorStatusAndSizeFail()
    {
        var away = new Site(_ => Redirect("https://example.com/x"));
        var rejected = await Assert.ThrowsAsync<QueryFailure>(() => OfficialDownload.FetchAsync(new Uri("https://www.nhi.gov.tw/a"), 100, "V1", default, away));
        Assert.Equal(ErpAgentErrorCode.DOWNLOAD_REJECTED, rejected.Code);

        var missing = new Site(_ => new HttpResponseMessage(HttpStatusCode.Forbidden));
        var failed = await Assert.ThrowsAsync<QueryFailure>(() => OfficialDownload.FetchAsync(new Uri("https://www.nhi.gov.tw/a"), 100, "V1", default, missing));
        Assert.Equal((ErpAgentErrorCode.DOWNLOAD_FAILED, "HTTP 403"), (failed.Code, failed.Message));
        var body = JsonNode.Parse(ErpAgentProtocol.DownloadFailedBody(failed, 1, "V1"))!;
        Assert.Equal(("DOWNLOAD_FAILED", "HTTP 403"), (body["errorCode"]!.GetValue<string>(), body["errorMessage"]!.GetValue<string>()));

        var big = new Site(_ => new HttpResponseMessage(HttpStatusCode.OK) { Content = new ByteArrayContent(new byte[101]) });
        Assert.Equal(ErpAgentErrorCode.DOWNLOAD_FAILED,
            (await Assert.ThrowsAsync<QueryFailure>(() => OfficialDownload.FetchAsync(new Uri("https://www.nhi.gov.tw/a"), 100, "V1", default, big))).Code);
    }
}
