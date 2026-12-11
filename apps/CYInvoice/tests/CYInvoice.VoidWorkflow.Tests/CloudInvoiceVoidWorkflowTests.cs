using System.Net;
using System.Text.Json;
using CYInvoice.Core;
using CYInvoice.Core.Amego;
using CYInvoice.Core.Cloud;
using CYInvoice.Core.Invoicing;
using CYInvoice.Core.Storage;

// Cross-machine invoice void (cloud mode): the desktop only creates the request and
// reads it back; the Cloud carries it out. Plus the local-only mutual exclusion.
internal static class CloudInvoiceVoidWorkflowTests
{
    private static readonly DateTimeOffset Clock = new(2026, 12, 10, 14, 0, 0, TimeSpan.FromHours(8));
    private static string Account => Environments.Test + "|" + AmegoDefaults.TestInvoice;

    private static void Check(bool value, string message) { if (!value) throw new InvalidOperationException(message); }

    private sealed class FakeCloud : ICloudInvoiceVoidGateway
    {
        public List<CloudInvoiceVoidDraft> Created { get; } = [];
        public int Reads { get; private set; }
        public Func<CloudInvoiceVoidDraft, CloudInvoiceVoidReceipt>? OnCreate { get; set; }
        public Func<string, CloudInvoiceVoidReceipt>? OnStatus { get; set; }
        public Task<CloudInvoiceVoidReceipt> CreateAsync(CloudInvoiceVoidDraft draft, string employeeNo, string password, CancellationToken token)
        {
            Created.Add(draft);
            try { return Task.FromResult(OnCreate!(draft)); } catch (Exception error) { return Task.FromException<CloudInvoiceVoidReceipt>(error); }
        }
        public Task<CloudInvoiceVoidReceipt> StatusAsync(string applicationId, string employeeNo, string password, CancellationToken token)
        {
            Reads++;
            try { return Task.FromResult(OnStatus!(applicationId)); } catch (Exception error) { return Task.FromException<CloudInvoiceVoidReceipt>(error); }
        }
    }

    private sealed record Setup(LocalRepository Repository, FakeCloud Cloud, FakeGateway Amego,
        EmployeeVoidWorkflowService Workflow, InvoiceRecord Record);

    private static Setup Create(string path, bool cloudMode, bool paper = false)
    {
        var protector = new TestProtector();
        var repository = TestRepository.Open(path, protector);
        repository.Employees.CreateFirstSuperAdmin("0001", "超管", "super@example.com", "SuperPass1");
        repository.Employees.CreateEmployee("0001", "3015", "員工", "employee@example.com", "Employee1");
        if (cloudMode)
        {
            var settings = repository.Settings.LoadOrCreate();
            settings.Environment = Environments.Test;
            settings.CloudBaseUrl = "https://cloud.example.test/";
            settings.CloudWorkspaceId = "ws_voidtest";
            settings.CloudDeviceId = "dev_voidtest";
            repository.Settings.SetCloudDeviceToken(settings, "cydev_" + new string('a', 64));
            var binding = new CyIdBinding(settings.CloudBaseUrl, settings.CloudWorkspaceId, settings.CloudDeviceId,
                "identity_voidtest", "CYINVOICE", "1.0.3", CyIdGateway.TokenDigest(repository.Settings.CloudDeviceToken(settings)));
            repository.Settings.ConfirmCyIdConfiguration(settings, binding);
            repository.Settings.MarkCloudEmployeeAuthorityReady(settings);
            repository.Settings.Save(settings);
            // The employee's offline proof; the provider falls back to it when Cloud login is unreachable.
            new CyIdOfflineCache(repository.DataDirectory, protector).Remember(binding,
                new AppPrincipal("emp_3015", "3015", "員工", "employee@example.com", AppRole.User, true, IdentityProviderKind.CyId, 1)
                    { WorkspaceId = "identity_voidtest" }, "Employee1");
        }
        var record = new InvoiceRecord
        {
            Id = Guid.NewGuid().ToString("N"), SellerInvoice = AmegoDefaults.TestInvoice, Environment = Environments.Test,
            Source = InvoiceSources.Manual, RecordOrigin = RecordOrigins.Local, OriginalOrderId = "M20261210001",
            OrderId = "M20261210001", ApiOrderId = "M20261210001", InvoiceNumber = "AA12345678", InvoiceState = InvoiceStates.Opened,
            Amount = 100, Delivery = paper ? InvoiceService.DeliveryPaper : "會員載具", UploadStatus = UploadStatuses.Complete,
            UploadStatusText = "完成", InvoiceDate = "2026/12/10", InvoiceTime = "14:00:00", Items = [],
        };
        repository.Invoices.Append(record);
        var amego = new FakeGateway();
        var cloud = new FakeCloud();
        var voidService = new InvoiceVoidService(repository, (_, _) => amego, () => Clock);
        var refresh = new InvoiceDetailRefreshService(repository, (_, _) => amego, () => Clock);
        return new Setup(repository, cloud, amego, new EmployeeVoidWorkflowService(repository, voidService, () => Clock, cloud, refresh), record);
    }

    private static QueryResponse Query(long cancelDate = 0)
    {
        using var products = JsonDocument.Parse("[]");
        return new(0, "", new QueryResult(
            "AA12345678", "A0401", UploadStatuses.Complete, "20261210", "140000", "", "消費者", "95", "5", "100", "", "", "", "",
            cancelDate, "M20261210001", 1789790000, products.RootElement.Clone(), 1, true) { AllowanceSummaryPresent = true });
    }

    private static InvoiceRecord Stored(LocalRepository repository) => repository.Invoices.LoadOrCreate().Single();

    public static async Task CreatesCloudRequestWithoutLocalOfficialVoidAsync()
    {
        using var temporary = new TemporaryDirectory();
        var setup = Create(temporary.Path, cloudMode: true);
        setup.Cloud.OnCreate = draft => new(draft.ApplicationId, "approved", "processing");
        var result = await setup.Workflow.SubmitAsync(setup.Record, "AA12345678", "3015", "Employee1", "重複開立", "ignored-for-electronic");
        Check(setup.Cloud.Created.Count == 1, "exactly one Cloud create");
        var draft = setup.Cloud.Created.Single();
        Check(draft.InvoiceNumber == "AA12345678" && draft.Reason == "重複開立" && draft.Environment == "test" &&
            draft.PaperReceiptState == "electronic", "draft carries invoice, reason, environment and electronic state: " + draft.PaperReceiptState);
        Check(setup.Amego.TotalCalls == 0, "no local AMEGO void or query in cloud mode");
        Check(!result.ManualReviewRequired && result.VoidResult is null && result.Message.Contains("處理中") && result.Message.Contains("所有電腦"),
            "result says processing and visible on all computers: " + result.Message);
        var stored = Stored(setup.Repository);
        Check(stored.InvoiceState == InvoiceStates.Opened, "the local invoice is never marked voided by the request");
        Check(CloudInvoiceVoidPending.ApplicationId(stored) == draft.ApplicationId, "pending marker holds the original application ID");
        var store = new InvoiceSyncIssueStore(setup.Repository.DataDirectory);
        var issue = store.Unresolved(Account).Single();
        Check(issue.OrderId == draft.ApplicationId && issue.IssueType == "cloud_invoice_void_processing", "projected as a processing issue");
        var gate = InvoiceActionGate.For(stored, store, Account);
        Check(gate.VoidBlocked && gate.VoidButtonText == "作廢處理中" && gate.AllowanceBlocked, "UI blocks 作廢 and 折讓 while pending");
        // Re-entry reads the original ID back and never creates a second request.
        setup.Cloud.OnStatus = _ => new(draft.ApplicationId, "approved", "processing");
        var again = await ThrowsOrResultAsync(() => setup.Workflow.SubmitAsync(Stored(setup.Repository), "AA12345678", "3015", "Employee1", "重複開立", ""));
        Check(setup.Cloud.Created.Count == 1, "a second submit never creates another request: " + again);
    }

    private static async Task<string> ThrowsOrResultAsync(Func<Task<EmployeeVoidWorkflowResult>> work)
    {
        try { return (await work()).Message; }
        catch (InvalidOperationException error) { return error.Message; }
    }

    public static async Task PaperUncollectedWaitsForManagerOnEveryMachineAsync()
    {
        using var temporary = new TemporaryDirectory();
        var setup = Create(temporary.Path, cloudMode: true, paper: true);
        setup.Cloud.OnCreate = draft => new(draft.ApplicationId, "open", "processing");
        var result = await setup.Workflow.SubmitAsync(setup.Record, "AA12345678", "3015", "Employee1", "退貨",
            PaperInvoiceReceiptStates.Uncollected);
        Check(setup.Cloud.Created.Single().PaperReceiptState == "uncollected", "paper state reaches the Cloud");
        Check(result.ManualReviewRequired && result.Message.Contains("主管核准") && result.Message.Contains("所有電腦"), "waits for a manager: " + result.Message);
        var store = new InvoiceSyncIssueStore(setup.Repository.DataDirectory);
        Check(store.Unresolved(Account).All(i => i.IssueType != InvoiceVoidIssueTypes.ManualReview), "no local legacy manual-review item in cloud mode");
        Check(store.CloudProjection(Account, setup.Cloud.Created.Single().ApplicationId, "invoice_void")?.Status == "open", "open projection");
    }

    public static async Task CompletionRereadsAmegoAndClearsMarkerAsync()
    {
        using var temporary = new TemporaryDirectory();
        var setup = Create(temporary.Path, cloudMode: true);
        setup.Amego.Queries.Enqueue(Query(cancelDate: 1789790000)); // official read after completion
        setup.Cloud.OnCreate = draft => new(draft.ApplicationId, "approved", "completed");
        var result = await setup.Workflow.SubmitAsync(setup.Record, "AA12345678", "3015", "Employee1", "重複開立", "");
        Check(result.Message.Contains("已作廢"), "completed message: " + result.Message);
        var stored = Stored(setup.Repository);
        Check(stored.InvoiceState == InvoiceStates.Voided, "state comes from the AMEGO readback");
        Check(!CloudInvoiceVoidPending.Has(stored), "marker cleared after the readback");
        Check(setup.Amego.VoidCalls == 0 && setup.Amego.QueryCalls == 1, "one read, never a local f0501");
        Check(new InvoiceSyncIssueStore(setup.Repository.DataDirectory).Unresolved(Account).Count == 0, "issue resolved");
    }

    public static async Task CompletionKeepsMarkerUntilAmegoIsReadableAsync()
    {
        using var temporary = new TemporaryDirectory();
        var setup = Create(temporary.Path, cloudMode: true);
        setup.Cloud.OnCreate = draft => new(draft.ApplicationId, "approved", "completed");
        // AMEGO queue is empty: the readback fails, which must not fabricate a voided invoice.
        await setup.Workflow.SubmitAsync(setup.Record, "AA12345678", "3015", "Employee1", "重複開立", "");
        var stored = Stored(setup.Repository);
        Check(stored.InvoiceState == InvoiceStates.Opened && CloudInvoiceVoidPending.Has(stored), "marker kept, state untouched");
        setup.Amego.Queries.Enqueue(Query(cancelDate: 1789790000));
        var completion = new CloudInvoiceVoidCompletion(setup.Repository, new InvoiceDetailRefreshService(setup.Repository, (_, _) => setup.Amego, () => Clock));
        await completion.RefreshCompletedAsync();
        stored = Stored(setup.Repository);
        Check(stored.InvoiceState == InvoiceStates.Voided && !CloudInvoiceVoidPending.Has(stored), "the next round finishes the refresh");
    }

    public static async Task CompletionOnAnotherMachineRereadsThisInvoiceAsync()
    {
        using var temporary = new TemporaryDirectory();
        var setup = Create(temporary.Path, cloudMode: true);
        var store = new InvoiceSyncIssueStore(setup.Repository.DataDirectory);
        var completion = new CloudInvoiceVoidCompletion(setup.Repository, new InvoiceDetailRefreshService(setup.Repository, (_, _) => setup.Amego, () => Clock));
        // Still pending on the other machine: nothing is read.
        store.ApplyCloudAllowance(Account, "invoicevoid_other_machine", "invoice_void", "processing", "approved", "",
            originalInvoiceNumber: "AA12345678");
        await completion.RefreshCompletedAsync();
        Check(setup.Amego.QueryCalls == 0, "an unfinished void elsewhere is not read");
        // Completed on the other machine (this one has no marker): this machine re-reads AMEGO.
        store.ApplyCloudAllowance(Account, "invoicevoid_other_machine", "invoice_void", "completed", "approved", "",
            originalInvoiceNumber: "AA12345678");
        setup.Amego.Queries.Enqueue(Query(cancelDate: 1789790000));
        await completion.RefreshCompletedAsync();
        Check(Stored(setup.Repository).InvoiceState == InvoiceStates.Voided && setup.Amego.QueryCalls == 1,
            "the voided state comes from this machine's own AMEGO readback");
        Check(setup.Amego.VoidCalls == 0, "never a local f0501");
        await completion.RefreshCompletedAsync();
        Check(setup.Amego.QueryCalls == 1, "a voided invoice is not read again");
    }

    public static async Task DefiniteRefusalReleasesTheInvoiceAsync()
    {
        using var temporary = new TemporaryDirectory();
        var setup = Create(temporary.Path, cloudMode: true);
        setup.Cloud.OnCreate = _ => throw new CloudApiException("INVOICE_VOID_BLOCKED_BY_ALLOWANCE",
            CloudInvoiceVoidErrors.Message("INVOICE_VOID_BLOCKED_BY_ALLOWANCE")!, HttpStatusCode.Conflict);
        CloudApiException? error = null;
        try { await setup.Workflow.SubmitAsync(setup.Record, "AA12345678", "3015", "Employee1", "重複開立", ""); }
        catch (CloudApiException refused) { error = refused; }
        Check(error?.Message == "這張發票有折讓或折讓作廢尚未結案，不能作廢", "Chinese refusal surfaced");
        Check(!CloudInvoiceVoidPending.Has(Stored(setup.Repository)), "marker removed after a definite refusal");
        Check(new InvoiceSyncIssueStore(setup.Repository.DataDirectory).Unresolved(Account).Count == 0, "no leftover issue");
        Check(setup.Cloud.Reads == 0, "a definite answer needs no readback");
    }

    public static async Task LostReplyReadsTheSameApplicationBackAsync()
    {
        using var temporary = new TemporaryDirectory();
        var setup = Create(temporary.Path, cloudMode: true);
        setup.Cloud.OnCreate = _ => throw new HttpRequestException("reply lost");
        setup.Cloud.OnStatus = id => new(id, "approved", "processing");
        var result = await setup.Workflow.SubmitAsync(setup.Record, "AA12345678", "3015", "Employee1", "重複開立", "");
        Check(setup.Cloud.Created.Count == 1 && setup.Cloud.Reads == 1, "one create, one original-ID readback");
        Check(result.Message.Contains("處理中"), "readback state reported");
        Check(CloudInvoiceVoidPending.Has(Stored(setup.Repository)), "marker retained");

        using var other = new TemporaryDirectory();
        var unreadable = Create(other.Path, cloudMode: true);
        unreadable.Cloud.OnCreate = _ => throw new TaskCanceledException("timeout");
        unreadable.Cloud.OnStatus = _ => throw new HttpRequestException("still down");
        await ThrowsInvalidAsync(() => unreadable.Workflow.SubmitAsync(unreadable.Record, "AA12345678", "3015", "Employee1", "重複開立", ""));
        var store = new InvoiceSyncIssueStore(unreadable.Repository.DataDirectory);
        Check(store.Unresolved(Account).Single().IssueType == "cloud_invoice_void_problem", "kept as an upload problem");
        Check(CloudInvoiceVoidPending.Has(Stored(unreadable.Repository)), "marker retained");
        // Later submit: never a second create (runtime sync reads the original ID back).
        await ThrowsInvalidAsync(() => unreadable.Workflow.SubmitAsync(Stored(unreadable.Repository), "AA12345678", "3015", "Employee1", "重複開立", ""));
        Check(unreadable.Cloud.Created.Count == 1, "the original ID is never recreated");
    }

    private static async Task ThrowsInvalidAsync(Func<Task> work)
    {
        try { await work(); } catch (InvalidOperationException) { return; }
        throw new InvalidOperationException("expected InvalidOperationException");
    }

    public static async Task SyncedAllowanceFromAnotherMachineBlocksVoidAsync()
    {
        using var temporary = new TemporaryDirectory();
        var setup = Create(temporary.Path, cloudMode: true);
        var store = new InvoiceSyncIssueStore(setup.Repository.DataDirectory);
        foreach (var operation in new[] { "issue", "void" })
        {
            store.ApplyCloudAllowance(Account, "application_other_pc_" + operation, operation, "processing", "open", "", originalInvoiceNumber: "AA12345678");
            ThrowsMessage(await CaptureAsync(() => setup.Workflow.SubmitAsync(setup.Record, "AA12345678", "3015", "Employee1", "重複開立", "")),
                "這張發票有折讓或折讓作廢尚未結案，不能作廢");
            store.ApplyCloudAllowance(Account, "application_other_pc_" + operation, operation, "completed", "withdrawn", "");
        }
        Check(setup.Cloud.Created.Count == 0, "blocked requests never reach the Cloud");
        setup.Cloud.OnCreate = draft => new(draft.ApplicationId, "approved", "processing");
        await setup.Workflow.SubmitAsync(setup.Record, "AA12345678", "3015", "Employee1", "重複開立", "");
        Check(setup.Cloud.Created.Count == 1, "allowed once the allowances are closed");
    }

    private static async Task<string> CaptureAsync(Func<Task<EmployeeVoidWorkflowResult>> work)
    {
        try { await work(); return ""; } catch (InvalidOperationException error) { return error.Message; }
    }

    private static void ThrowsMessage(string actual, string expected) =>
        Check(actual == expected, $"expected '{expected}', got '{actual}'");

    // Local-only mode keeps the single-machine flow and its two-way exclusion.
    public static async Task LocalVoidAndAllowanceExcludeEachOtherAsync()
    {
        using var temporary = new TemporaryDirectory();
        var setup = Create(temporary.Path, cloudMode: false);
        var store = new InvoiceSyncIssueStore(setup.Repository.DataDirectory);
        foreach (var type in new[] { InvoiceAllowanceIssueTypes.ManualReview, InvoiceAllowanceVoidIssueTypes.ManualReview })
        {
            var id = store.Record(Account, "AA12345678", "M20261210001", type, "synthetic allowance work", Clock);
            ThrowsMessage(await CaptureAsync(() => setup.Workflow.SubmitAsync(setup.Record, "AA12345678", "3015", "Employee1", "重複開立", "")),
                "這張發票有折讓或折讓作廢尚未結案，不能作廢");
            store.Resolve(id, Clock);
        }
        Check(setup.Amego.TotalCalls == 0, "blocked local void never reaches AMEGO");

        // A local void request (paper, waiting for the manager) blocks both allowance entries.
        using var other = new TemporaryDirectory();
        var paper = Create(other.Path, cloudMode: false, paper: true);
        await paper.Workflow.SubmitAsync(paper.Record, "AA12345678", "3015", "Employee1", "退貨", PaperInvoiceReceiptStates.Uncollected);
        var voidReview = new InvoiceSyncIssueStore(paper.Repository.DataDirectory).Unresolved(Account).Single();
        Check(voidReview.IssueType == InvoiceVoidIssueTypes.ManualReview, "local legacy request still works");
        var allowance = new EmployeeAllowanceWorkflowService(paper.Repository,
            new InvoiceDetailRefreshService(paper.Repository, (_, _) => paper.Amego, () => Clock), () => Clock);
        paper.Amego.Queries.Enqueue(Query());
        var blocked = await CaptureAsync2(() => allowance.SubmitAsync(Stored(paper.Repository), "3015", "Employee1", "部分退貨", 50,
            editedItems: [new() { OriginalInvoiceNumber = "AA12345678", OriginalInvoiceDate = 20261210, OriginalDescription = "部分折讓", Quantity = 1m, UnitPrice = 50m, Amount = 50m, Tax = 0m, TaxType = 3 }]));
        Check(blocked.Contains("作廢"), "local allowance is blocked by the local void request: " + blocked);
        var allowanceVoid = new EmployeeAllowanceVoidWorkflowService(paper.Repository,
            new InvoiceDetailRefreshService(paper.Repository, (_, _) => paper.Amego, () => Clock), () => Clock);
        paper.Amego.Queries.Enqueue(Query());
        var blockedVoid = await CaptureAsync2(() => allowanceVoid.SubmitAsync(Stored(paper.Repository), "A20261210001", "3015", "Employee1", "作廢折讓"));
        Check(blockedVoid.Contains("作廢申請尚未結案") || blockedVoid.Contains("作廢"), "local allowance void is blocked by the local void request: " + blockedVoid);
    }

    private static async Task<string> CaptureAsync2(Func<Task> work)
    {
        try { await work(); return ""; } catch (InvalidOperationException error) { return error.Message; }
    }
}
