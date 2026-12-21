using CYEnvelope;
using System.IO;
using System.Net.Http;

static void Check(bool condition, string message)
{
    if (!condition) throw new Exception(message);
}

Check(Postal.Infer("高雄市新興區中正三路") == "800", "高雄新興區");
Check(Postal.Infer("臺北市大安區復興南路") == "106", "臺北大安區");
Check(Postal.Infer("台北市中正區") == "100", "台/臺 variants");
Check(Postal.Infer("未知的地址") is null, "unknown postal code should remain unchanged");
foreach (var (address, expected) in new[]
{
    ("彰化縣員林市中山路", "510"), ("彰化縣彰化市中山路", "500"), ("臺北市中山區中正路", "104"),
    ("臺南市東區大學路", "701"), ("嘉義市西區中山路", "600"), ("新竹市東區光復路", "300"),
    ("連江縣南竿鄉", "209"), ("金門縣金城鎮", "893"), ("10617臺北市大安區", "106"),
    ("彰化縣某某路", null), ("東區中山路", null)
})
    Check(Postal.Infer(address) == expected, $"postal {address} -> {Postal.Infer(address)}, want {expected}");
Check(Postal.SameAddress("台北市 中正區　重慶南路", "臺北市中正區重慶南路"), "address comparison ignores 台/臺 and spaces");
foreach (var (input, expected) in new[]
{
    ("0912345678", "0912-345-678"),
    ("02 2345 6789 分機123", "02-23456789 #123"),
    ("07-1234567", "07-1234567"),
    ("03 431 3366", "03-4313366"),
    ("04-22223333", "04-22223333"),
    ("04-7222151", "04-7222151"),
    ("037-322150", "037-322150"),
    ("049-2222106", "049-2222106"),
    ("089-322216", "089-322216"),
    ("0836-22381", "0836-22381"),
    ("0800-000-123", "0800-000-123"),
    ("+886 2 2381 0435", "02-23810435"),
    ("(02)23810435#9", "02-23810435 #9"),
    ("12345", "12345")
})
    Check(PhoneFormatting.Format(input) == expected, $"phone {input} -> {PhoneFormatting.Format(input)}, want {expected}");

var path = Path.Combine(Path.GetTempPath(), "CYEnvelope-tests-" + Guid.NewGuid().ToString("N"), "Data", "CYEnvelope.db");
try
{
    var repository = new Repository(path);
    Check(repository.Formats().Count == 1, "initial format");
    var contact = new Contact { Name = "測試對象" };
    contact.Addresses.Add(new ContactAddress { Label = "公司", Value = "高雄市新興區", PostalCode = "800" });
    contact.Addresses.Add(new ContactAddress { Label = "住家", Value = "台北市中正區", PostalCode = "100" });
    contact.Phones.Add(new ContactPhone { Number = "0912-345-678", Extension = "9" });
    contact.LastAddressId = contact.Addresses[1].Id;
    contact.Addresses[1].LastPhoneId = contact.Phones[0].Id;
    contact.LastDeliveryIds.Add("delivery-1");
    repository.SaveContact(contact);
    var reloaded = new Repository(path).Contacts().Single();
    Check(reloaded.Addresses.Count == 2 && reloaded.Phones.Count == 1, "multiple addresses and phones");
    Check(reloaded.Addresses[1].LastPhoneId == reloaded.Phones[0].Id, "last phone per address");
    Check(reloaded.LastDeliveryIds.SequenceEqual(["delivery-1"]), "last mail option");
    var format = repository.Formats().Single();
    var originalRecipient = (format.Recipient.Rect.X, format.Recipient.Rect.Y,
        format.Recipient.Rect.Width, format.Recipient.Rect.Height);
    FormatGeometry.Rotate(format);
    Check(format.Landscape && format.WidthMm == 222 && format.HeightMm == 105,
        "landscape rotates the sheet dimensions");
    FormatGeometry.Rotate(format);
    Check(!format.Landscape && format.WidthMm == 105 && format.HeightMm == 222 &&
        originalRecipient == (format.Recipient.Rect.X, format.Recipient.Rect.Y,
            format.Recipient.Rect.Width, format.Recipient.Rect.Height),
        "portrait roundtrip preserves the recipient coordinates");
    var originalPostal = (format.PostalCode.Rect.X, format.PostalCode.Rect.Y, format.PostalCode.Rect.Width, format.PostalCode.Rect.Height);
    FormatGeometry.Rotate(format); FormatGeometry.Rotate(format);
    Check(originalPostal == (format.PostalCode.Rect.X, format.PostalCode.Rect.Y, format.PostalCode.Rect.Width, format.PostalCode.Rect.Height),
        "portrait roundtrip preserves postal boxes");
    format.Recipient.Rect.X += 1;
    repository.SaveFormat(format);
    var reopened = new Repository(path).Formats().Single();
    Check(reopened.Recipient.Rect.X == format.Recipient.Rect.X, "user-adjusted built-in format survives reopening");
    var preview = EnvelopeRenderer.Draw(format, new PrintData { Recipient = "測試對象", PostalCode = "800" }, true);
    var output = EnvelopeRenderer.Draw(format, new PrintData { Recipient = "測試對象", PostalCode = "800" }, false);
    Check(preview.ContentBounds.Width > 0 && output.ContentBounds.Width > 0, "shared renderer output");
    // Default 15K layout, left to right: recipient in the printed frame, then phone, then address.
    var fresh = new EnvelopeFormat();
    const double MmPerPoint = 25.4 / 72;
    var recipientLayout = EnvelopeRenderer.Layout("王小明", fresh.Recipient).Glyphs;
    var recipientCentre = recipientLayout.Average(g => g.X) + 24 * MmPerPoint / 2;
    Check(Math.Abs(recipientCentre - 53) < .5, $"recipient centred in the printed frame (centre {recipientCentre:0.0} mm, frame 53 mm)");
    var addressLayout = EnvelopeRenderer.Layout("高雄市新興區中正三路一號", fresh.Address).Glyphs;
    Check(addressLayout.Min(g => g.Y) - recipientLayout.Min(g => g.Y) >= 4,
        "first address glyph starts lower than the first recipient glyph");
    Check(recipientLayout.Min(g => g.Y) < 111, "recipient stays in the upper half of the frame");
    var phoneLayout = EnvelopeRenderer.Layout("0912-345-678", fresh.Phone).Glyphs;
    Check(phoneLayout.Min(g => g.X) >= 69 && phoneLayout.Max(g => g.X) + 10 * MmPerPoint <= addressLayout.Min(g => g.X),
        "phone sits right of the recipient frame and left of the address");
    Check(phoneLayout.Min(g => g.Y) == addressLayout.Min(g => g.Y), "phone shares the address's top edge");
    Check(EnvelopeRenderer.Overflows(fresh, new PrintData { Recipient = "王小明", Address = "高雄市新興區中正三路一號", Phone = "0912-345-678 #123" }).Count == 0,
        "default layout fits ordinary data");

    Check(EnvelopeRenderer.DrawCalibration(fresh).ContentBounds.Width > 0, "calibration sheet renders");

    // Customer-name search: contains, prefix matches first, whitespace-tolerant.
    string Db(string folder) => Path.Combine(Path.GetDirectoryName(path)!, folder, "CYEnvelope.db");
    var search = new Repository(Db("search"));
    foreach (var customer in new[] { "美好高美", "高美中醫診所", "高雄大學", "美好公司" })
        search.SaveContact(new Contact { Name = customer });
    Check(search.SearchContacts("高美").Select(c => c.Name).SequenceEqual(["高美中醫診所", "美好高美"]),
        "search: names containing the text, prefix matches first");
    Check(search.SearchContacts("  高美 ").Count == 2 && search.SearchContacts("").Count == 0, "search: whitespace and empty query");
    Check(search.FindByName(" 高雄大學 ").Count == 1, "exact lookup ignores surrounding whitespace");

    // Printing saves the customer; a new address/phone for a known customer asks add / overwrite / cancel.
    var savePath = Db("save");
    var saving = new Repository(savePath);
    SaveChoice Never(SaveRequest request) => throw new Exception("unexpected prompt: " + request);
    var first = ContactSaver.Save(saving, null, null, null,
        new PrintData { Recipient = "  王  小明 ", Address = "台北市 中正區重慶南路1號", PostalCode = "100", Phone = "02-23810435", DeliveryIds = ["delivery-3"] }, Never);
    Check(first.Contact.Name == "王 小明" && first.Contact.Addresses.Count == 1 && first.Contact.Phones.Count == 1, "first print saves a new customer without asking");
    Check(saving.Contacts().Single().LastDeliveryIds.SequenceEqual(["delivery-3"]), "mail type is saved with the customer");
    var again = ContactSaver.Save(saving, null, null, null,
        new PrintData { Recipient = "王 小明", Address = "臺北市中正區重慶南路1號", PostalCode = "100", Phone = "(02) 2381-0435" }, Never);
    Check(saving.Contacts().Single().Addresses.Count == 1 && saving.Contacts().Single().Phones.Count == 1,
        "same customer typed by hand and same address/phone (台/臺, spacing) never asks or duplicates");
    SaveRequest? asked = null;
    var added = ContactSaver.Save(saving, null, null, null,
        new PrintData { Recipient = "王 小明", Address = "高雄市新興區中正三路2號", PostalCode = "800", Phone = "02-23810435" },
        request => { asked = request; return SaveChoice.Add; });
    Check(asked is { IsAddress: true, ExistingCount: 1 } && added.Contact.Addresses.Count == 2 && added.Address.Label == "地址2",
        "a new address for a known customer asks, and Add keeps both");
    var overwritten = ContactSaver.Save(saving, null, null, null,
        new PrintData { Recipient = "王 小明", Address = "臺南市中西區民權路3號", PostalCode = "700" },
        request => SaveChoice.Overwrite);
    Check(overwritten.Contact.Addresses.Count == 2 && overwritten.Contact.Addresses.Count(a => a.Value.StartsWith("臺南市")) == 1
          && saving.Contacts().Single().Addresses.All(a => !a.Value.StartsWith("高雄市")), "Overwrite replaces the last-used address");
    var phoneAsked = new List<bool>();
    ContactSaver.Save(saving, null, null, null,
        new PrintData { Recipient = "王 小明", Address = "臺南市中西區民權路3號", PostalCode = "700", Phone = "0912-345-678" },
        request => { phoneAsked.Add(request.IsAddress); return SaveChoice.Add; });
    Check(phoneAsked.SequenceEqual([false]) && saving.Contacts().Single().Phones.Count == 2, "a new phone asks once and Add keeps both");
    var before = saving.Contacts().Single().Addresses.Count;
    var cancelled = false;
    try
    {
        ContactSaver.Save(saving, null, null, null, new PrintData { Recipient = "王 小明", Address = "花蓮縣花蓮市中山路4號" },
            request => SaveChoice.Cancel);
    }
    catch (OperationCanceledException) { cancelled = true; }
    Check(cancelled && saving.Contacts().Single().Addresses.Count == before, "Cancel stops printing and saves nothing");
    Check(saving.Contacts().Count == 1, "one customer name is never saved twice");

    // Daily backup, damage detection and atomic default format.
    Check(!Directory.Exists(Path.Combine(Path.GetDirectoryName(savePath)!, "Backups")),
        "no backup is made while the database is still empty at opening");
    _ = new Repository(savePath);
    var backups = Directory.GetFiles(Path.Combine(Path.GetDirectoryName(savePath)!, "Backups"), "CYEnvelope-*.db");
    Repository.EnsureReadable(backups[0]);
    Check(backups.Length == 1 && new FileInfo(backups[0]).Length > 0, "opening with data makes one readable daily backup");
    var damaged = Db("damaged");
    Directory.CreateDirectory(Path.GetDirectoryName(damaged)!);
    File.WriteAllBytes(damaged, Enumerable.Range(0, 4096).Select(i => (byte)(i * 31)).ToArray());
    var detected = false;
    try { Repository.EnsureReadable(damaged); }
    catch (Repository.CorruptDatabaseException) { detected = true; }
    Check(detected, "a damaged database is detected before it is opened");
    var twoFormats = new Repository(Db("formats"));
    twoFormats.SaveFormat(new EnvelopeFormat { Id = "second", Name = "第二格式", IsDefault = false });
    twoFormats.SetDefaultFormat("second");
    Check(twoFormats.Formats().Count(f => f.IsDefault) == 1 && twoFormats.Formats().Single(f => f.IsDefault).Id == "second",
        "exactly one default format after SetDefaultFormat");
    twoFormats.SaveFormat(new EnvelopeFormat { Id = "third", Name = "第三格式", IsDefault = false, FontFamily = "Noto Serif TC" });
    Check(twoFormats.Formats().Single(f => f.Id == "third").FontFamily == "Noto Serif TC" &&
          twoFormats.Formats().Single(f => f.Id == "second").FontFamily == "DFKai-SB",
        "each format keeps its own font");

    // Layouts shipped by earlier builds upgrade only while unedited.
    var legacyPath = Path.Combine(Path.GetDirectoryName(path)!, "legacy", "CYEnvelope.db");
    EnvelopeFormat Build3() => new()
    {
        Id = "format-15k",
        Recipient = new() { Rect = new(39, 62, 26, 134), FontSize = 24 },
        Address = new() { Rect = new(72, 60, 27, 140), FontSize = 14, Columns = 2 },
        Phone = new() { Rect = new(28, 98, 8, 104), FontSize = 10 },
        PostalCode = new() { Rect = new(49, 31, 24, 9), FontSize = 12, Vertical = false }
    };
    var legacy = new Repository(legacyPath);
    legacy.SaveFormat(Build3());
    Check(new Repository(legacyPath).Formats().Single().Recipient.CenterHorizontally, "unedited Build 3 layout upgrades to the current defaults");
    var edited = Build3(); edited.Address.Rect.X += 1;
    legacy.SaveFormat(edited);
    Check(new Repository(legacyPath).Formats().Single().Address.Rect.X == 73, "edited layout is kept as the user left it");

    var builtIn = new EnvelopeFormat();
    Check(EnvelopeRenderer.Overflows(builtIn, new PrintData { Recipient = "王小明", Address = "高雄市新興區中正三路1號" }).Count == 0,
        "ordinary envelope fits");
    var longAddress = string.Concat(Enumerable.Repeat("高雄市新興區中正三路", 8));
    Check(EnvelopeRenderer.Overflows(builtIn, new PrintData { Recipient = "王小明", Address = longAddress })
        .SequenceEqual(["地址"]), "overflowing address is reported instead of silently cut");
    var shifted = EnvelopeRenderer.Draw(builtIn, new PrintData { Recipient = "王小明" }, false,
        printerOrigin: new System.Windows.Vector(20, 10));
    var unshifted = EnvelopeRenderer.Draw(builtIn, new PrintData { Recipient = "王小明" }, false);
    Check(Math.Abs(unshifted.ContentBounds.X - shifted.ContentBounds.X - 20) < .01 &&
          Math.Abs(unshifted.ContentBounds.Y - shifted.ContentBounds.Y - 10) < .01,
        "printer imageable origin is removed from paper coordinates");
}
finally
{
    try { Directory.Delete(Path.GetDirectoryName(Path.GetDirectoryName(path)!)!, true); } catch (IOException) { }
}
// Cloud sign-in client against a scripted server (no network).
{
    Check(CloudUrl.TryNormalize(" https://env.example.workers.dev/ ", out var normalizedUrl) && normalizedUrl == "https://env.example.workers.dev", "cloud URL is trimmed and loses its trailing slash");
    Check(!CloudUrl.TryNormalize("http://env.example.com", out _), "plain http to a remote host is refused");
    Check(CloudUrl.TryNormalize("http://localhost:8787", out _), "plain http is allowed for a Worker on this computer");
    Check(!CloudUrl.TryNormalize("https://user:pw@env.example.com", out _) && !CloudUrl.TryNormalize("https://env.example.com/?a=1", out _) && !CloudUrl.TryNormalize("not a url", out _),
        "credentials, query strings and non-URLs are refused");

    var seen = new List<(string Method, string Path, string? Auth, string Body)>();
    HttpCloudClient Client(Func<string, HttpResponseMessage> reply) => new("https://env.example.com", new HttpClient(new FakeHandler(async request =>
    {
        seen.Add((request.Method.Method, request.RequestUri!.AbsolutePath, request.Headers.Authorization?.ToString(), request.Content is null ? "" : await request.Content.ReadAsStringAsync()));
        return reply(request.RequestUri.AbsolutePath);
    })));
    HttpResponseMessage Json(System.Net.HttpStatusCode code, string body, int? retryAfter = null)
    {
        var response = new HttpResponseMessage(code) { Content = new StringContent(body, System.Text.Encoding.UTF8, "application/json") };
        if (retryAfter is { } seconds) response.Headers.RetryAfter = new System.Net.Http.Headers.RetryConditionHeaderValue(TimeSpan.FromSeconds(seconds));
        return response;
    }
    const string principalJson = "{\"employeeNo\":\"0007\",\"displayName\":\"王小明\",\"workspaceRole\":\"ADMIN\",\"canAdminister\":true,\"isSuperAdmin\":false}";
    var token = "cyid_" + new string('a', 64);

    var login = await Client(_ => Json(System.Net.HttpStatusCode.OK,
        $"{{\"ok\":true,\"principal\":{principalJson},\"session\":{{\"token\":\"{token}\",\"expiresAt\":\"2026-12-22T00:00:00Z\"}}}}")).LoginAsync("0007", "p@ss\"word");
    Check(login.Succeeded && login.Value!.Token == token && login.Value.Principal.DisplayName == "王小明" && login.Value.Principal.CanAdminister
          && login.Value.Principal.RoleLabel == "管理員" && login.Value.ExpiresAt == DateTimeOffset.Parse("2026-12-22T00:00:00Z"), "login result is read from the Worker answer");
    Check(seen[0].Method == "POST" && seen[0].Path == "/v1/auth/login" && seen[0].Auth is null &&
          System.Text.Json.JsonDocument.Parse(seen[0].Body).RootElement.GetProperty("password").GetString() == "p@ss\"word", "login posts the employee number and password as JSON");

    foreach (var (status, code, expected) in new[]
    {
        (System.Net.HttpStatusCode.Unauthorized, "LOGIN_FAILED", CloudFailure.LoginFailed),
        (System.Net.HttpStatusCode.Forbidden, "ACCESS_DENIED", CloudFailure.AccessDenied),
        (System.Net.HttpStatusCode.Forbidden, "FIRST_LOGIN_REQUIRED", CloudFailure.FirstLoginRequired),
        (System.Net.HttpStatusCode.BadRequest, "INVALID_LOGIN_REQUEST", CloudFailure.InvalidInput),
        (System.Net.HttpStatusCode.ServiceUnavailable, "IDENTITY_UNAVAILABLE", CloudFailure.Unavailable),
        (System.Net.HttpStatusCode.BadGateway, "IDENTITY_UNAVAILABLE", CloudFailure.Unavailable)
    })
    {
        var failed = await Client(_ => Json(status, $"{{\"ok\":false,\"error\":{{\"code\":\"{code}\",\"message\":\"provider text\"}}}}")).LoginAsync("0007", "p");
        Check(!failed.Succeeded && failed.Failure == expected, $"login {code} maps to {expected}, got {failed.Failure}");
        Check(!CloudMessages.For(failed.Failure).Contains("provider text") && CloudMessages.For(failed.Failure).Length > 0, $"{expected} has its own message");
    }
    var limited = await Client(_ => Json((System.Net.HttpStatusCode)429, "{\"ok\":false,\"error\":{\"code\":\"LOGIN_RATE_LIMITED\"}}", 30)).LoginAsync("0007", "p");
    Check(limited.Failure == CloudFailure.RateLimited && limited.RetryAfterSeconds == 30 && CloudMessages.For(limited.Failure, 30).Contains("30"), "rate limit keeps the wait time");
    var html = await Client(_ => new HttpResponseMessage(System.Net.HttpStatusCode.BadGateway) { Content = new StringContent("<html>") }).LoginAsync("0007", "p");
    Check(html.Failure == CloudFailure.Unavailable, "a non-JSON 5xx page is an outage");
    var odd = await Client(_ => Json(System.Net.HttpStatusCode.OK, "{\"ok\":true,\"principal\":{\"workspaceRole\":\"ROOT\"}}")).LoginAsync("0007", "p");
    Check(odd.Failure == CloudFailure.InvalidResponse, "an unknown role or missing session is not trusted");
    var offline = await new HttpCloudClient("https://env.example.com", new HttpClient(new FakeHandler(_ => throw new HttpRequestException("no network")))).LoginAsync("0007", "p");
    Check(offline.Failure == CloudFailure.Unavailable && CloudMessages.For(offline.Failure).Contains("離線"), "no network is reported as unavailable (offline lock)");

    seen.Clear();
    var resolved = await Client(_ => Json(System.Net.HttpStatusCode.OK, $"{{\"ok\":true,\"principal\":{principalJson},\"session\":{{\"expiresAt\":\"x\"}}}}")).ResolveAsync(token);
    Check(resolved.Succeeded && resolved.Value!.WorkspaceRole == "ADMIN" && seen[0].Method == "GET" && seen[0].Path == "/v1/session" && seen[0].Auth == $"Bearer {token}",
        "session check sends the bearer token and reads the principal");
    var revoked = await Client(_ => Json(System.Net.HttpStatusCode.Unauthorized, "{\"ok\":false,\"error\":{\"code\":\"AUTH_INVALID\"}}")).ResolveAsync(token);
    Check(revoked.Failure == CloudFailure.SessionInvalid, "a revoked session is SessionInvalid, not an outage");
    seen.Clear();
    Check(await Client(_ => Json(System.Net.HttpStatusCode.OK, "{\"ok\":true,\"loggedOut\":true}")).LogoutAsync(token) && seen[0].Path == "/v1/auth/logout" && seen[0].Auth == $"Bearer {token}",
        "logout revokes the session at the Worker");
    var required = await Client(_ => Json(System.Net.HttpStatusCode.Unauthorized, "{\"ok\":false,\"error\":{\"code\":\"AUTH_REQUIRED\"}}")).ResolveAsync(token);
    Check(required.Failure == CloudFailure.SessionInvalid, "AUTH_REQUIRED means sign in again");
    var health = await Client(_ => Json(System.Net.HttpStatusCode.OK, "{\"ok\":true,\"service\":\"cyenvelope-cloud\",\"identityConfigured\":true,\"accountPortalUrl\":\"https://admin.example.com\"}")).HealthAsync();
    Check(health.Succeeded && health.Value!.IsCyEnvelope && health.Value.IdentityConfigured && health.Value.AccountPortalUrl == "https://admin.example.com/",
        "health identifies a CYEnvelope cloud and its account portal");
    var stranger = await Client(_ => Json(System.Net.HttpStatusCode.OK, "{\"ok\":true,\"service\":\"something-else\",\"accountPortalUrl\":\"http://plain.example.com\"}")).HealthAsync();
    Check(stranger.Succeeded && !stranger.Value!.IsCyEnvelope && !stranger.Value.IdentityConfigured && stranger.Value.AccountPortalUrl is null,
        "another service is not taken for CYEnvelope, and a plain-http portal is ignored");
    Check(CloudInput.PasswordLengthOk("12345678") && CloudInput.PasswordLengthOk("志遠企業管理系統") && !CloudInput.PasswordLengthOk("1234567")
          && !CloudInput.PasswordLengthOk(new string('x', 17)) && CloudInput.PasswordLengthOk("😀😀😀😀😀😀😀😀"), "password length counts Unicode characters (8-16)");
    Check(CloudInput.EmployeeNoOk("0007") && !CloudInput.EmployeeNoOk("７７７７") && !CloudInput.EmployeeNoOk("12345"), "employee number is 4 ASCII digits");
    var role = new CloudPrincipal("0001", "A", "SUPER_ADMIN", true, true);
    Check(role.RoleLabel == "超級管理員" && new CloudPrincipal("0002", "B", "USER", false, false).RoleLabel == "使用者", "role labels");
}
// Automatic update: which GitHub Release counts (no network).
{
    const string repo = "https://github.com/simonliu1118-byte/CYapps/releases/download/";
    string Release(string tag, bool draft = false, bool pre = false, string? zip = null, bool checksum = true, string? host = null)
    {
        var version = tag.Replace("cyenvelope-v", "");
        var name = zip ?? $"CYEnvelope_V{version}_Windows_x64.zip";
        var assets = $"{{\"name\":\"{name}\",\"browser_download_url\":\"{host ?? repo}{tag}/{name}\"}}" +
            (checksum ? $",{{\"name\":\"{name}.sha256\",\"browser_download_url\":\"{host ?? repo}{tag}/{name}.sha256\"}}" : "");
        return $"{{\"tag_name\":\"{tag}\",\"draft\":{draft.ToString().ToLowerInvariant()},\"prerelease\":{pre.ToString().ToLowerInvariant()},\"assets\":[{assets}]}}";
    }
    var current = new Version(0, 3, 1);
    var list = "[" + string.Join(",", Release("cyenvelope-v0.3.2"), Release("cyenvelope-v0.4.0"), Release("cyenvelope-v0.5.0", draft: true),
        Release("cyenvelope-v0.6.0", pre: true), Release("cyinvoice-v9.9.9"), Release("cyenvelope-v0.7.0", checksum: false),
        Release("cyenvelope-v0.8.0", host: "https://example.com/"), Release("cyenvelope-v0.3.0")) + "]";
    var offer = UpdateCheck.Newest(list, current);
    Check(offer?.Version == new Version(0, 4, 0) && offer.ZipName == "CYEnvelope_V0.4.0_Windows_x64.zip" && offer.Tag == "cyenvelope-v0.4.0",
        $"newest formal release with zip and checksum from this repository wins, got {offer?.Version}");
    Check(UpdateCheck.Newest("[" + Release("cyenvelope-v0.3.1") + "]", current) is null, "the same version is not an update (a Build waits for a higher X.Y.Z)");
    Check(UpdateCheck.Newest("{}", current) is null, "an unexpected answer is no update");
    Check(UpdateCheck.ExpectedSha256(new string('A', 64) + "  CYEnvelope_V0.4.0_Windows_x64.zip\n", "CYEnvelope_V0.4.0_Windows_x64.zip") == new string('a', 64)
          && UpdateCheck.ExpectedSha256(new string('a', 64) + " *other.zip", "CYEnvelope_V0.4.0_Windows_x64.zip") is null
          && UpdateCheck.ExpectedSha256("short  CYEnvelope_V0.4.0_Windows_x64.zip", "CYEnvelope_V0.4.0_Windows_x64.zip") is null, "checksum file is read for the right zip only");
    Check(UpdateCheck.ParseVersion("0.3.1\n") == current && UpdateCheck.ParseVersion("0.3") is null, "VERSION parses as X.Y.Z");
    var done = UpdateOutcome.Parse("\uFEFFok\r\n0.4.0\r\n\r\n");
    var failed = UpdateOutcome.Parse("failed\n0.4.0\n複製失敗\n已還原");
    Check(done is { Ok: true, Version: "0.4.0" } && failed is { Ok: false, Detail: "複製失敗 已還原" } && UpdateOutcome.Parse("maybe\n0.4.0") is null,
        "update outcome file is read back");
}
Console.WriteLine("CYEnvelope core checks passed.");

sealed class FakeHandler(Func<HttpRequestMessage, Task<HttpResponseMessage>> reply) : HttpMessageHandler
{
    protected override Task<HttpResponseMessage> SendAsync(HttpRequestMessage request, CancellationToken cancel) => reply(request);
}
