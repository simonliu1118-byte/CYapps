using System.Net;
using System.Text;
using System.Text.Json;
using CYInvoice.Core.Cloud;

// Cross-machine invoice void client: route, request shape, strict reply checks, Chinese error text.
internal static class CloudInvoiceVoidClientTests
{
    private const string Token = "cydev_aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
    private const string Id = "invoicevoid_synthetic_01";
    private const string Host = "https://example.invalid/";

    private sealed class Handler : HttpMessageHandler
    {
        public List<(string Path, JsonElement Body)> Sent { get; } = [];
        public Func<string, HttpResponseMessage> Reply { get; set; } = _ => throw new InvalidOperationException("unexpected request");
        protected override Task<HttpResponseMessage> SendAsync(HttpRequestMessage request, CancellationToken cancellationToken)
        {
            if (request.Method != HttpMethod.Post || request.Headers.Authorization?.Parameter != Token)
                throw new InvalidOperationException("Device token or method invalid.");
            var path = request.RequestUri!.AbsoluteUri[Host.Length..];
            using var document = JsonDocument.Parse(request.Content!.ReadAsStringAsync(cancellationToken).GetAwaiter().GetResult());
            Sent.Add((path, document.RootElement.Clone()));
            return Task.FromResult(Reply(path));
        }
    }

    private static HttpResponseMessage Json(HttpStatusCode code, object body) =>
        new(code) { Content = new StringContent(JsonSerializer.Serialize(body), Encoding.UTF8, "application/json") };

    private static void Check(bool value, string message) { if (!value) throw new InvalidOperationException(message); }

    private static async Task<T> Fail<T>(Func<Task> work) where T : Exception
    {
        try { await work(); } catch (T error) { return error; }
        throw new InvalidOperationException("Expected " + typeof(T).Name);
    }

    public static async Task RunAsync()
    {
        var handler = new Handler();
        using var http = new HttpClient(handler);
        var api = new CloudAllowanceClient(http, new Uri(Host), Token, Path.Combine(Path.GetTempPath(), "cyinvoice-void-client-" + Guid.NewGuid().ToString("N")));
        var draft = new CloudInvoiceVoidDraft(Id, "test", "AA12345678", "重複開立", "electronic");

        handler.Reply = _ => Json(HttpStatusCode.OK, new { ok = true, applicationId = Id, status = "approved", revision = 2, executionState = "processing" });
        var receipt = await api.CreateInvoiceVoidAsync(draft, "3015", "Employee1");
        Check(receipt is { Status: "approved", ExecutionState: "processing" }, "receipt");
        var create = handler.Sent.Single();
        Check(create.Path == "v1/invoice-voids/create", "create route: " + create.Path);
        var keys = create.Body.EnumerateObject().Select(p => p.Name).OrderBy(x => x, StringComparer.Ordinal).ToArray();
        Check(keys.SequenceEqual(["applicationId", "employeeNo", "environment", "invoiceNumber", "paperReceiptState", "password", "reason"]),
            "exact create body: " + string.Join(",", keys));
        Check(create.Body.GetProperty("environment").GetString() == "test" && create.Body.GetProperty("paperReceiptState").GetString() == "electronic", "values");

        // Local validation: never reaches the network.
        handler.Sent.Clear();
        await Fail<ArgumentException>(() => api.CreateInvoiceVoidAsync(draft with { Reason = "十一個字的作廢原因超過限制" }, "3015", "Employee1"));
        await Fail<ArgumentException>(() => api.CreateInvoiceVoidAsync(draft with { PaperReceiptState = "other" }, "3015", "Employee1"));
        await Fail<ArgumentException>(() => api.CreateInvoiceVoidAsync(draft with { InvoiceNumber = "bad" }, "3015", "Employee1"));
        await Fail<ArgumentException>(() => api.CreateInvoiceVoidAsync(draft, "30", "Employee1"));
        Check(handler.Sent.Count == 0, "invalid input sends nothing");

        // A reply for another application is never trusted.
        handler.Reply = _ => Json(HttpStatusCode.OK, new { ok = true, applicationId = "other_application_01", status = "open", executionState = "processing" });
        await Fail<InvalidDataException>(() => api.CreateInvoiceVoidAsync(draft, "3015", "Employee1"));

        // Server refusals carry the Chinese text the person must read.
        foreach (var (code, text) in new[] {
            ("INVOICE_VOID_BLOCKED_BY_ALLOWANCE", "這張發票有折讓或折讓作廢尚未結案，不能作廢"),
            ("INVOICE_VOID_UPDATE_REQUIRED", "雲端資料庫尚未更新到支援發票作廢的版本，請聯絡系統管理員。"),
            ("INVOICE_VOID_ALREADY_ACTIVE", "這張發票已有作廢申請尚未結案") })
        {
            handler.Reply = _ => Json(code == "INVOICE_VOID_UPDATE_REQUIRED" ? HttpStatusCode.ServiceUnavailable : HttpStatusCode.Conflict,
                new { ok = false, error = new { code } });
            var error = await Fail<CloudApiException>(() => api.CreateInvoiceVoidAsync(draft, "3015", "Employee1"));
            Check(error.Code == code && error.Message == text, code + " -> " + error.Message);
        }

        // The allowance routes report the opposite refusal with its own text.
        handler.Reply = _ => Json(HttpStatusCode.Conflict, new { ok = false, error = new { code = "ALLOWANCE_BLOCKED_BY_INVOICE_VOID" } });
        var allowance = await Fail<CloudApiException>(() => api.CreateVoidApplicationAsync(
            new CloudAllowanceVoidDraft("void_synthetic_00000001", "test", "AB12345678", "AA12345678", "reason"), "3015", "Employee1"));
        Check(allowance.Code == "ALLOWANCE_BLOCKED_BY_INVOICE_VOID" && allowance.Message == "這張發票有作廢申請尚未結案，不能折讓", "allowance message: " + allowance.Message);

        // detail / view / approve / withdraw / acknowledge
        handler.Sent.Clear();
        handler.Reply = path => path.EndsWith("/detail") ? Json(HttpStatusCode.OK, new {
            ok = true, applicationId = Id, operation = "invoice_void", status = "open", revision = 1, executionState = "processing",
            canApprove = true, canWithdraw = true, requestHash = "", officialSnapshotHash = "",
            rows = new[] { new { label = "發票號碼", value = "AA12345678" }, new { label = "作廢原因", value = "重複開立" } } })
            : Json(HttpStatusCode.OK, new { ok = true });
        var detail = await api.OpenInvoiceVoidAsync(Id, "2000", "AdminPass1");
        Check(detail.Operation == "invoice_void" && detail.CanApprove == true && detail.CanWithdraw && detail.Rows[0].Value == "AA12345678", "detail parsed");
        Check(handler.Sent[0].Path == "v1/invoice-voids/detail", "detail route");

        handler.Reply = _ => Json(HttpStatusCode.OK, new { ok = true, applicationId = Id, operation = "issue", status = "open", revision = 1,
            requestHash = "", officialSnapshotHash = "", rows = Array.Empty<object>() });
        await Fail<InvalidDataException>(() => api.OpenInvoiceVoidAsync(Id, "2000", "AdminPass1"));

        handler.Sent.Clear();
        handler.Reply = _ => Json(HttpStatusCode.OK, new { ok = true, applicationId = Id, operation = "invoice_void", status = "approved", revision = 2,
            executionState = "processing", requestHash = "", officialSnapshotHash = "", rows = Array.Empty<object>() });
        Check(await api.ViewInvoiceVoidAsync(Id) is { Status: "approved" }, "view");
        Check(handler.Sent.Single().Path == "v1/invoice-voids/view" && handler.Sent.Single().Body.EnumerateObject().Count() == 1, "view carries no credentials");

        handler.Sent.Clear();
        handler.Reply = _ => Json(HttpStatusCode.OK, new { ok = true, applicationId = Id, status = "approved", revision = 2, executionState = "problem", errorCode = "AMEGO_UPLOAD_FAILED" });
        var approved = await api.ApproveInvoiceVoidAsync(Id, "2000", "AdminPass1");
        Check(approved.ExecutionState == "problem" && approved.ErrorCode == "AMEGO_UPLOAD_FAILED", "approve outcome");
        Check(handler.Sent.Single().Path == "v1/invoice-voids/approve" &&
            handler.Sent.Single().Body.EnumerateObject().Select(p => p.Name).Order().SequenceEqual(["applicationId", "employeeNo", "password"]), "approve body is credentials + ID only");

        handler.Sent.Clear();
        handler.Reply = _ => Json(HttpStatusCode.OK, new { ok = true, applicationId = Id, status = "withdrawn" });
        await api.WithdrawInvoiceVoidAsync(Id, "2000", "AdminPass1", "申請有誤");
        Check(handler.Sent.Single().Path == "v1/invoice-voids/withdraw" && handler.Sent.Single().Body.GetProperty("reason").GetString() == "申請有誤", "withdraw body");
        await Fail<InvalidOperationException>(() => api.WithdrawInvoiceVoidAsync(Id, "2000", "AdminPass1", " "));
        await Fail<InvalidOperationException>(() => api.WithdrawInvoiceVoidAsync(Id, "2000", "AdminPass1", new string('字', 21)));

        handler.Sent.Clear();
        handler.Reply = _ => Json(HttpStatusCode.OK, new { ok = true, applicationId = Id, operation = "invoice_void", acknowledged = true });
        await api.AcknowledgeInvoiceVoidReturnAsync(Id, "2000", "AdminPass1");
        Check(handler.Sent.Single().Path == "v1/invoice-voids/return-acknowledge", "ack route");
        handler.Reply = _ => Json(HttpStatusCode.OK, new { ok = true, applicationId = Id, operation = "void", acknowledged = true });
        await Fail<InvalidDataException>(() => api.AcknowledgeInvoiceVoidReturnAsync(Id, "2000", "AdminPass1"));

        handler.Reply = _ => Json(HttpStatusCode.Conflict, new { ok = false, error = new { code = "RETURN_ACK_NOT_PENDING" } });
        var notPending = await Fail<CloudApiException>(() => api.AcknowledgeInvoiceVoidReturnAsync(Id, "2000", "AdminPass1"));
        Check(notPending.Code == "RETURN_ACK_NOT_PENDING", "idempotent acknowledgement code reaches the caller");

        handler.Reply = _ => Json(HttpStatusCode.OK, new { ok = true, applicationId = Id, status = "open", executionState = "processing" });
        Check((await api.InvoiceVoidStatusAsync(Id, "3015", "Employee1")).Status == "open", "status readback");
    }
}
