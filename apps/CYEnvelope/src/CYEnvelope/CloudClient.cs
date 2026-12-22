using System.Net;
using System.Net.Http;
using System.Net.Http.Headers;
using System.Text;
using System.Text.Json;

namespace CYEnvelope;

public enum CloudFailure
{
    None, InvalidInput, LoginFailed, AccessDenied, FirstLoginRequired, RateLimited, SessionInvalid, Unavailable, InvalidResponse
}

// What the desktop program learns about the signed-in employee; ids stay inside CY ID.
public sealed record CloudPrincipal(string EmployeeNo, string DisplayName, string WorkspaceRole, bool CanAdminister, bool IsSuperAdmin)
{
    public string RoleLabel => WorkspaceRole switch { "SUPER_ADMIN" => "超級管理員", "ADMIN" => "管理員", _ => "使用者" };
}

public sealed record CloudSession(CloudPrincipal Principal, string Token, DateTimeOffset ExpiresAt);

// What /v1/health says about an address: used when a computer is bound to the cloud.
public sealed record CloudHealth(bool IsCyEnvelope, bool IdentityConfigured, string? AccountPortalUrl);

public sealed record CloudResult<T>(T? Value, CloudFailure Failure, int? RetryAfterSeconds = null)
{
    public bool Succeeded => Failure == CloudFailure.None;
    public static CloudResult<T> Ok(T value) => new(value, CloudFailure.None);
    public static CloudResult<T> Fail(CloudFailure failure, int? retryAfter = null) => new(default, failure, retryAfter);
}

public interface ICloudClient
{
    Task<CloudResult<CloudSession>> LoginAsync(string employeeNo, string password, CancellationToken cancel = default);
    Task<CloudResult<CloudPrincipal>> ResolveAsync(string token, CancellationToken cancel = default);
    Task<bool> LogoutAsync(string token, CancellationToken cancel = default);
    Task<CloudResult<CloudHealth>> HealthAsync(CancellationToken cancel = default);
}

public static class CloudMessages
{
    // User-facing wording for each failure; provider text is never shown.
    public static string For(CloudFailure failure, int? retryAfter = null) => failure switch
    {
        CloudFailure.InvalidInput => "請輸入 4 碼員工編號與 8–16 個字元的密碼。",
        CloudFailure.LoginFailed => "員工編號或密碼不正確。",
        CloudFailure.AccessDenied => "這個帳號沒有 CYEnvelope 使用權限，請洽管理員。",
        CloudFailure.FirstLoginRequired => "請先到 CY Web 完成首次登入設定（設定正式密碼），再回來登入。",
        CloudFailure.RateLimited => retryAfter is > 0 ? $"嘗試次數過多，請 {retryAfter} 秒後再試。" : "嘗試次數過多，請稍後再試。",
        CloudFailure.SessionInvalid => "登入已失效，請重新登入。",
        CloudFailure.Unavailable => "無法連線到雲端服務，請確認網路。離線時無法使用。",
        CloudFailure.InvalidResponse => "雲端服務回應格式不正確，請稍後再試或洽管理員。",
        _ => ""
    };
}

public static class CloudInput
{
    public static bool EmployeeNoOk(string employeeNo) => employeeNo.Length == 4 && employeeNo.All(char.IsAsciiDigit);

    // Shared permanent-password boundary of the CYID consumer standard: 8-16 Unicode characters.
    public static bool PasswordLengthOk(string password) => password.EnumerateRunes().Count() is >= 8 and <= 16;
}

public static class CloudUrl
{
    // The cloud address is entered by the user (it is deployment specific and not stored in the repository).
    // Only https is accepted; plain http is allowed for a Worker running on this computer while developing.
    public static bool TryNormalize(string? text, out string url)
    {
        url = "";
        if (!Uri.TryCreate((text ?? "").Trim(), UriKind.Absolute, out var uri)) return false;
        var local = uri.IsLoopback;
        if (uri.Scheme != Uri.UriSchemeHttps && !(local && uri.Scheme == Uri.UriSchemeHttp)) return false;
        if (uri.UserInfo.Length > 0 || uri.Query.Length > 0 || uri.Fragment.Length > 0) return false;
        url = uri.GetLeftPart(UriPartial.Path).TrimEnd('/');
        return true;
    }
}

public sealed class HttpCloudClient : ICloudClient
{
    private readonly HttpClient _http;
    private readonly string _baseUrl;

    public HttpCloudClient(string baseUrl, HttpClient? http = null)
    {
        if (!CloudUrl.TryNormalize(baseUrl, out _baseUrl)) throw new ArgumentException("Invalid cloud URL", nameof(baseUrl));
        _http = http ?? new HttpClient { Timeout = TimeSpan.FromSeconds(8) };
    }

    public async Task<CloudResult<CloudSession>> LoginAsync(string employeeNo, string password, CancellationToken cancel = default)
    {
        var (status, root, retry) = await SendAsync(HttpMethod.Post, "/v1/auth/login", null,
            JsonSerializer.Serialize(new { employeeNo, password }), cancel);
        if (status == 0) return CloudResult<CloudSession>.Fail(CloudFailure.Unavailable);
        if (status == 200 && root is { } ok)
        {
            var principal = ReadPrincipal(ok);
            if (principal is not null && ok.TryGetProperty("session", out var session)
                && session.TryGetProperty("token", out var token) && token.ValueKind == JsonValueKind.String
                && session.TryGetProperty("expiresAt", out var expires) && expires.ValueKind == JsonValueKind.String
                && DateTimeOffset.TryParse(expires.GetString(), out var expiresAt))
                return CloudResult<CloudSession>.Ok(new(principal, token.GetString()!, expiresAt));
            return CloudResult<CloudSession>.Fail(CloudFailure.InvalidResponse);
        }
        return CloudResult<CloudSession>.Fail(Map(status, root), retry);
    }

    public async Task<CloudResult<CloudPrincipal>> ResolveAsync(string token, CancellationToken cancel = default)
    {
        var (status, root, retry) = await SendAsync(HttpMethod.Get, "/v1/session", token, null, cancel);
        if (status == 0) return CloudResult<CloudPrincipal>.Fail(CloudFailure.Unavailable);
        if (status == 200 && root is { } ok)
            return ReadPrincipal(ok) is { } principal
                ? CloudResult<CloudPrincipal>.Ok(principal)
                : CloudResult<CloudPrincipal>.Fail(CloudFailure.InvalidResponse);
        return CloudResult<CloudPrincipal>.Fail(Map(status, root), retry);
    }

    public async Task<CloudResult<CloudHealth>> HealthAsync(CancellationToken cancel = default)
    {
        var (status, root, _) = await SendAsync(HttpMethod.Get, "/v1/health", null, null, cancel);
        if (status == 0) return CloudResult<CloudHealth>.Fail(CloudFailure.Unavailable);
        if (status != 200 || root is not { ValueKind: JsonValueKind.Object } ok) return CloudResult<CloudHealth>.Fail(CloudFailure.InvalidResponse);
        var service = ok.TryGetProperty("service", out var s) && s.ValueKind == JsonValueKind.String ? s.GetString() : null;
        var configured = ok.TryGetProperty("identityConfigured", out var c) && c.ValueKind == JsonValueKind.True;
        string? portal = ok.TryGetProperty("accountPortalUrl", out var u) && u.ValueKind == JsonValueKind.String
            && Uri.TryCreate(u.GetString(), UriKind.Absolute, out var uri) && uri.Scheme == Uri.UriSchemeHttps ? uri.AbsoluteUri : null;
        return CloudResult<CloudHealth>.Ok(new(service == "cyenvelope-cloud", configured, portal));
    }

    public async Task<bool> LogoutAsync(string token, CancellationToken cancel = default)
    {
        var (status, _, _) = await SendAsync(HttpMethod.Post, "/v1/auth/logout", token, "{}", cancel);
        return status == 200;
    }

    // status 0: no answer (network, timeout, TLS). root: the JSON document when the body was JSON.
    private async Task<(int Status, JsonElement? Root, int? RetryAfter)> SendAsync(
        HttpMethod method, string path, string? token, string? json, CancellationToken cancel)
    {
        try
        {
            using var request = new HttpRequestMessage(method, _baseUrl + path);
            if (token is not null) request.Headers.Authorization = new AuthenticationHeaderValue("Bearer", token);
            if (json is not null) request.Content = new StringContent(json, Encoding.UTF8, "application/json");
            using var response = await _http.SendAsync(request, cancel).ConfigureAwait(false);
            int? retry = response.Headers.RetryAfter?.Delta is { } delta ? (int)Math.Ceiling(delta.TotalSeconds) : null;
            try
            {
                using var document = JsonDocument.Parse(await response.Content.ReadAsStringAsync(cancel).ConfigureAwait(false));
                return ((int)response.StatusCode, document.RootElement.Clone(), retry);
            }
            catch (JsonException)
            {
                return ((int)response.StatusCode, null, retry);
            }
        }
        catch (Exception error) when (error is HttpRequestException or TaskCanceledException or OperationCanceledException or InvalidOperationException)
        {
            return (0, null, null);
        }
    }

    private static CloudFailure Map(int status, JsonElement? root)
    {
        var code = root is { ValueKind: JsonValueKind.Object } r && r.TryGetProperty("error", out var error)
            && error.TryGetProperty("code", out var c) && c.ValueKind == JsonValueKind.String ? c.GetString() : null;
        return code switch
        {
            // Stable classes of the CYID consumer standard (section 15) plus FIRST_LOGIN_REQUIRED.
            "FIRST_LOGIN_REQUIRED" => CloudFailure.FirstLoginRequired,
            "LOGIN_FAILED" => CloudFailure.LoginFailed,
            "ACCESS_DENIED" => CloudFailure.AccessDenied,
            "AUTH_REQUIRED" or "AUTH_INVALID" => CloudFailure.SessionInvalid,
            "LOGIN_RATE_LIMITED" => CloudFailure.RateLimited,
            "INVALID_LOGIN_REQUEST" => CloudFailure.InvalidInput,
            "IDENTITY_UNAVAILABLE" => CloudFailure.Unavailable,
            _ => status switch
            {
                (int)HttpStatusCode.TooManyRequests => CloudFailure.RateLimited,
                >= 500 => CloudFailure.Unavailable,
                _ => CloudFailure.InvalidResponse
            }
        };
    }

    private static CloudPrincipal? ReadPrincipal(JsonElement root)
    {
        if (!root.TryGetProperty("principal", out var p) || p.ValueKind != JsonValueKind.Object) return null;
        string? Text(string name) => p.TryGetProperty(name, out var v) && v.ValueKind == JsonValueKind.String ? v.GetString() : null;
        bool Flag(string name) => p.TryGetProperty(name, out var v) && v.ValueKind == JsonValueKind.True;
        var role = Text("workspaceRole");
        if (Text("employeeNo") is not { } no || Text("displayName") is not { } name || role is not ("SUPER_ADMIN" or "ADMIN" or "USER")) return null;
        return new(no, name, role, Flag("canAdminister"), Flag("isSuperAdmin"));
    }
}
