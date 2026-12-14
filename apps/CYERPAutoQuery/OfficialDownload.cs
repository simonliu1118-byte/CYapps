using System.Net;
using System.Security.Cryptography;

namespace CYERPAutoQuery;

/// <summary>A file from a government site, byte for byte, with where it really came from.</summary>
internal sealed record OfficialFile(int HttpStatus, string FinalUrl, string ContentType, byte[] Body)
{
    public string Sha256 => Convert.ToHexString(SHA256.HashData(Body)).ToLowerInvariant();
}

/// <summary>
/// OFFICIAL_DOWNLOAD (user 2026-12-12): 健保署 (and 勞動部法規, 2026-12-14) only answer Taiwan IP addresses, so CY Web asks the Agent on the
/// company's PC in Taiwan to fetch the official file and send its raw bytes back. No ERP, no UI. Only https and only
/// the hosts below, written here and never taken from CY Web; every redirect is checked the same way. Nothing is
/// converted: no decoding, no BOM removed.
/// </summary>
internal static class OfficialDownload
{
    // 健保署 (2026-12-12); 勞動部法規 laws.mol.gov.tw refuses cloud connections too (user 2026-12-14).
    public static readonly IReadOnlySet<string> AllowedHosts =
        new HashSet<string>(["info.nhi.gov.tw", "www.nhi.gov.tw", "laws.mol.gov.tw"], StringComparer.OrdinalIgnoreCase);
    public const int DefaultMaxBytes = 2_000_000;
    public const int MaxMaxBytes = 5_000_000;
    public const int MaxRedirects = 4;
    public static readonly TimeSpan Timeout = TimeSpan.FromSeconds(30);

    public static bool IsAllowed(Uri url) => url.Scheme == Uri.UriSchemeHttps && url.IsDefaultPort && AllowedHosts.Contains(url.Host);

    /// <summary>The job's url when it may be fetched; otherwise DOWNLOAD_REJECTED.</summary>
    public static Uri Check(string? url) =>
        Uri.TryCreate(url, UriKind.Absolute, out var uri) && IsAllowed(uri) ? uri
            : throw new QueryFailure(ErpAgentErrorCode.DOWNLOAD_REJECTED, "網址不是 https 或主機不在允許清單");

    public static async Task<OfficialFile> FetchAsync(Uri url, int maxBytes, string agentVersion, CancellationToken cancellationToken,
        HttpMessageHandler? handler = null)
    {
        using var http = new HttpClient(handler ?? new HttpClientHandler { AllowAutoRedirect = false, UseCookies = false }) { Timeout = Timeout };
        http.DefaultRequestHeaders.UserAgent.ParseAdd($"CYERPAutoQuery/{agentVersion.TrimStart('V').Split(' ')[0]}");
        var current = url;
        for (var hop = 0; ; hop++)
        {
            HttpResponseMessage response;
            try
            {
                response = await http.GetAsync(current, HttpCompletionOption.ResponseHeadersRead, cancellationToken);
            }
            catch (TaskCanceledException) when (!cancellationToken.IsCancellationRequested)
            {
                throw new QueryFailure(ErpAgentErrorCode.DOWNLOAD_FAILED, "連線逾時");
            }
            catch (HttpRequestException ex)
            {
                throw new QueryFailure(ErpAgentErrorCode.DOWNLOAD_FAILED, $"連線錯誤 {ex.HttpRequestError}");
            }
            using (response)
            {
                var status = (int)response.StatusCode;
                if (status is >= 300 and < 400 && response.Headers.Location is { } location)
                {
                    if (hop >= MaxRedirects) throw new QueryFailure(ErpAgentErrorCode.DOWNLOAD_FAILED, $"重新導向超過 {MaxRedirects} 次");
                    var next = location.IsAbsoluteUri ? location : new Uri(current, location);
                    if (!IsAllowed(next)) throw new QueryFailure(ErpAgentErrorCode.DOWNLOAD_REJECTED, "重新導向到允許清單以外的主機");
                    current = next;
                    continue;
                }
                if (status is < 200 or >= 300) throw new QueryFailure(ErpAgentErrorCode.DOWNLOAD_FAILED, $"HTTP {status}");
                if (response.Content.Headers.ContentLength > maxBytes)
                    throw new QueryFailure(ErpAgentErrorCode.DOWNLOAD_FAILED, $"檔案超過 {maxBytes} bytes");
                await using var stream = await response.Content.ReadAsStreamAsync(cancellationToken);
                using var body = new MemoryStream();
                var buffer = new byte[81920];
                int read;
                while ((read = await stream.ReadAsync(buffer, cancellationToken)) > 0)
                {
                    body.Write(buffer, 0, read);
                    if (body.Length > maxBytes) throw new QueryFailure(ErpAgentErrorCode.DOWNLOAD_FAILED, $"檔案超過 {maxBytes} bytes");
                }
                return new OfficialFile(status, current.AbsoluteUri, response.Content.Headers.ContentType?.ToString() ?? "", body.ToArray());
            }
        }
    }
}
