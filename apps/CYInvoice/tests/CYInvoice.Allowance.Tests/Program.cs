using System.Net;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using CYInvoice.Core;
using CYInvoice.Core.Amego;
using CYInvoice.Core.Invoicing;
using CYInvoice.Core.Storage;

var tests = new (string Name, Func<Task> Run)[]
{
    ("Local g0501 signed transport never retries, and exact status decoder fails closed", TestG0501TransportAsync),
    ("Local g0501 approval, durable claim, lost reply, restart and official observation", TestLocalVoidLifecycleAsync),
    ("Local g0501 safe retry has no attempt cap, is spaced 60 s, and original-number readback completes", TestLocalVoidSafeRetryAsync),
    ("Local g0501 one supervisor confirmation closes on official proof", TestLocalOneClickVoidAsync),
    ("Local g0501 approval is the single decision: manager, credential and official changes do not block", TestLocalVoidPreconditionsAsync),
    ("Local g0501 concurrent sends and cancellation race permit at most one POST", TestLocalVoidRacesAsync),
    ("Local g0501 failed result audit retains permanent claim", TestLocalVoidAuditFailureAsync),
    ("Local g0501 AMEGO dispositions: wait, configuration, already voided, status follow", TestLocalVoidDispositionsAsync),
    ("Local g0501 refusal or missing allowance returns, closes and records an upload problem", TestLocalVoidReturnedClosesWithUploadProblemAsync),
    ("V3.3 Local ledger and void schema migrate idempotently and keep old rows", () => RunSync(TestBusinessSchemaV33Migration)),
    ("Local g0501 cancellation and account scope cannot claim", TestLocalVoidScopeAsync),
    ("current Local owner resumes its original approval despite historical Cloud settings", TestLocalVoidModeHandoffFenceAsync),
    ("Local g0501 original-number fence blocks competing issue IDs", TestLocalVoidCompetingIssueAsync),
    ("Local g0501 retention preserves pending and audit while pruning unrelated history", TestLocalVoidRetentionAsync),
    ("V3.2-B1 Local immutable approved-number ledger survives restart and blocks blind replay", () => RunSync(LocalAllowanceLedgerTests.Run)),
    ("V3.2-B2c one-shot Local sending CAS, ambiguous readback and official collision", LocalAllowanceOneShotTests.RunAsync),
    ("V3.2-B2c signed g0401 transport has exactly one POST even on time error", TestG0401SinglePostAsync),
    ("V3.2 remaining cap fails closed on unknown status and excludes voided allowances", () => RunSync(TestOfficialRemainingGross)),
    ("V3.2 net draft lines keep seven-decimal precision and reject client tampering", () => RunSync(TestDraftLineValidation)),
    ("V3.2 gross input safely converts to net AMEGO fields and rejects altered prices", () => RunSync(TestGrossPriceInput)),
    ("allowance PDF official styles are exact", () => RunSync(TestOfficialStyles)),
    ("allowance PDF signs request caches and fingerprints official data", TestPdfCacheAndFingerprintAsync),
    ("allowance PDF code 15 synchronizes time once", TestPdfTimeSyncAsync),
    ("allowance PDF rejects untrusted file URL", TestPdfRejectsUntrustedUrlAsync),
    ("allowance PDF rejects non PDF response", TestPdfRejectsInvalidContentAsync),
    ("allowance void wrong credentials query nothing", TestAllowanceVoidWrongCredentialsAsync),
    ("allowance void requires one completed official allowance", TestAllowanceVoidEligibilityAsync),
    ("allowance void duplicate request is idempotent", TestAllowanceVoidDuplicateAsync),
    ("ordinary employee cannot complete allowance void work", TestAllowanceVoidEmployeeCannotCompleteAsync),
    ("historical void requires official proof and never POSTs", TestAllowanceVoidManagerCompletesLocallyAsync),
    ("manager cancellation is local only", TestAllowanceVoidManagerCancelsLocallyAsync),
    ("expired allowance void work supports administrative closure", TestAllowanceVoidAdministrativeClosureAsync),
};

var failures = 0;
foreach (var test in tests)
{
    try
    {
        await test.Run();
        Console.WriteLine($"PASS {test.Name}");
    }
    catch (Exception error)
    {
        failures++;
        Console.Error.WriteLine($"FAIL {test.Name}: {error}");
    }
}
Console.WriteLine($"{tests.Length - failures}/{tests.Length} allowance tests passed");
return failures == 0 ? 0 : 1;

static Task RunSync(Action action)
{
    action();
    return Task.CompletedTask;
}

static async Task TestG0501TransportAsync()
{
    foreach (var reply in new[] { "{\"code\":15}", "{}", "[]", "{\"code\":null}" })
    {
        using var handler = new RecordingHttpHandler((_,_,_) => new HttpResponseMessage(HttpStatusCode.OK) {
            Content=new StringContent(reply) });
        var client = new AmegoClient(AmegoDefaults.TestInvoice,AmegoDefaults.TestAppKey,new HttpClient(handler));
        await ThrowsAsync<Exception>(() => client.VoidAllowanceOnceAsync("LEGACY-001"));
        Equal(1,handler.Requests.Count);
        Equal("/json/g0501",handler.Requests[0].Uri.AbsolutePath);
        var form=ParseForm(handler.Requests[0].Body);
        Equal("[{\"CancelAllowanceNumber\":\"LEGACY-001\"}]",form["data"]);
        var signature=Convert.ToHexString(MD5.HashData(Encoding.UTF8.GetBytes(
            form["data"]+form["time"]+AmegoDefaults.TestAppKey))).ToLowerInvariant();
        Equal(signature,form["sign"]);
    }
    foreach (var state in new[] { ("D0501","99",true), ("D0501","91",false),
        ("D0401","99",false), ("UNKNOWN","99",false), ("D0501","1",false) })
    {
        using var handler=new RecordingHttpHandler((_,_,_) => new HttpResponseMessage(HttpStatusCode.OK) {
            Content=new StringContent("{\"code\":0,\"data\":{\"LEGACY-001\":{\"type\":\""+state.Item1+
                "\",\"status\":\""+state.Item2+"\"}}}") });
        var client=new AmegoClient(AmegoDefaults.TestInvoice,AmegoDefaults.TestAppKey,new HttpClient(handler));
        Equal(state.Item3,(await client.ReadAllowanceVoidStatusAsync("LEGACY-001")).OfficiallyVoided);
        Equal("[{\"AllowanceNumber\":\"LEGACY-001\"}]",ParseForm(handler.Requests[0].Body)["data"]);
    }
    {
        using var handler=new RecordingHttpHandler((_,_,_) => new HttpResponseMessage(HttpStatusCode.OK) {
            Content=new StringContent("{\"code\":0,\"data\":[{\"allowance_number\":\"LEGACY-001\",\"type\":\"D0501\",\"status\":99}]}") });
        var client=new AmegoClient(AmegoDefaults.TestInvoice,AmegoDefaults.TestAppKey,new HttpClient(handler));
        Equal(true,(await client.ReadAllowanceVoidStatusAsync("LEGACY-001")).OfficiallyVoided);
    }
    foreach (var reply in new[] { "{\"code\":0,\"data\":{\"OTHER\":{\"type\":\"D0501\",\"status\":99}}}",
        "{\"code\":0,\"data\":{\"LEGACY-001\":{\"type\":\"D0501\"}}}",
        "{\"code\":0,\"data\":{\"LEGACY-001\":{\"type\":\"D0501\",\"status\":null}}}" })
    {
        using var handler=new RecordingHttpHandler((_,_,_)=>new HttpResponseMessage(HttpStatusCode.OK) { Content=new StringContent(reply) });
        var client=new AmegoClient(AmegoDefaults.TestInvoice,AmegoDefaults.TestAppKey,new HttpClient(handler));
        await ThrowsAsync<InvalidDataException>(()=>client.ReadAllowanceVoidStatusAsync("LEGACY-001"));
    }
}

static async Task<(VoidSetup Setup,InvoiceSyncIssue Issue,FakeAllowanceVoidApi Api)> CreateApiVoidAsync(string path)
{
    var setup=CreateVoidSetup(path,[Allowance(99)]);
    setup.Gateway.QueryResponse=setup.Gateway.QueryResponse with { Data=setup.Gateway.QueryResponse.Data! with {
        BuyerIdentifier="0000000000" } };
    await setup.Workflow.SubmitAsync(setup.Record,"ALW-001","3015","Employee1","合成作廢原因");
    return(setup,UnresolvedAllowanceVoidIssues(setup.Repository).Single(),new FakeAllowanceVoidApi());
}

static async Task ApproveApiVoidAsync(VoidSetup setup,InvoiceSyncIssue issue,FakeAllowanceVoidApi api)
{
    var preview=await setup.Workflow.PreviewLocalVoidAsync(issue,"2000","AdminPass1",api);
    await setup.Workflow.ApproveLocalVoidAsync(issue,"2000","AdminPass1",preview.OfficialSnapshotHash,api);
}

static async Task TestLocalOneClickVoidAsync()
{
    using var temporary = new TemporaryDirectory("g0501-one-click");
    var (setup, issue, api) = await CreateApiVoidAsync(temporary.Path);
    api.OnPost = () => api.Status = new("ALW-001", "D0501", 99);
    var preview = await setup.Workflow.PreviewLocalVoidAsync(issue,
        "2000", "AdminPass1", api);
    var result = await setup.Workflow.ApproveAndExecuteLocalVoidAsync(issue,
        "2000", "AdminPass1", preview.OfficialSnapshotHash, api);
    Equal(true, result.OfficialVoidObserved);
    Equal(1, api.PostCalls);
    Equal(0, UnresolvedAllowanceVoidIssues(setup.Repository).Count);
    Equal(true, setup.Workflow.LocalApprovalFor(issue)!.Claimed);
    await ThrowsAsync<InvalidOperationException>(() =>
        setup.Workflow.ExecuteApprovedLocalVoidAsync(issue,api));
    Equal(1, api.PostCalls);
    using var db = OpenVoidDatabase(setup.Repository);
    using var query = db.CreateCommand();
    query.CommandText = "SELECT COUNT(*) FROM allowance_void_local_observations";
    Equal(2L, Convert.ToInt64(query.ExecuteScalar()));
    var resolved = new InvoiceSyncIssueStore(setup.Repository.DataDirectory)
        .All(issue.AccountKey).Single(x => x.Id == issue.Id);
    using var kinds = db.CreateCommand();
    kinds.CommandText = "SELECT o.kind FROM allowance_void_local_claims c JOIN allowance_void_local_observations o ON o.approval_id=c.approval_id WHERE c.issue_id=$issue AND c.account_key=$account ORDER BY o.audit_id";
    kinds.Parameters.AddWithValue("$issue", resolved.Id);
    kinds.Parameters.AddWithValue("$account", resolved.AccountKey);
    var observed = new List<string>();
    using (var reader = kinds.ExecuteReader()) while (reader.Read()) observed.Add(reader.GetString(0));
    Equal(true, observed.Contains("accepted_unconfirmed"));
    Equal(true, observed.Contains("official_void_observed_unattributed"));
}

static async Task TestLocalVoidSafeRetryAsync()
{
    using var temporary=new TemporaryDirectory("g0501-safe-retry");var (setup,issue,api)=await CreateApiVoidAsync(temporary.Path);
    await ApproveApiVoidAsync(setup,issue,api);var current=setup.Workflow.LocalApprovalFor(issue)!.ExpiresUtc;
    api.LoseReply=true;
    var worker=new EmployeeAllowanceVoidWorkflowService(setup.Repository,now:()=>current,allowanceGateway:api);
    // No attempt cap: five lost replies in a row keep sending, but never faster than 60 s apart.
    for(var i=1;i<=5;i++)
    {
        await worker.ExecuteApprovedLocalVoidAsync(issue);Equal(i,api.PostCalls);
        current=current.AddSeconds(59);
        await worker.ExecuteApprovedLocalVoidAsync(issue);Equal(i,api.PostCalls); // Within 60 s: readback only.
        current=current.AddSeconds(2);
    }
    Equal(1,UnresolvedAllowanceVoidIssues(setup.Repository).Count);
    using var db=OpenVoidDatabase(setup.Repository);using var query=db.CreateCommand();query.CommandText="SELECT COUNT(*) FROM allowance_void_local_attempts";
    Equal(5L,Convert.ToInt64(query.ExecuteScalar()));
    api.Status=new("ALW-001","D0501",99);await worker.ExecuteApprovedLocalVoidAsync(issue);Equal(5,api.PostCalls);
    Equal(0,UnresolvedAllowanceVoidIssues(setup.Repository).Count);
}

static async Task TestLocalVoidLifecycleAsync()
{
    using var temporary=new TemporaryDirectory("g0501-lifecycle");
    var (setup,issue,api)=await CreateApiVoidAsync(temporary.Path);
    await ThrowsAsync<UnauthorizedAccessException>(()=>setup.Workflow.PreviewLocalVoidAsync(issue,"3015","Employee1",api));
    Equal(0,api.QueryCalls);
    await ApproveApiVoidAsync(setup,issue,api);
    Equal(0,api.PostCalls);
    // A second textual challenge is no longer part of manager approval.
    api.LoseReply=true;
    var result=await setup.Workflow.ExecuteApprovedLocalVoidAsync(issue,api);
    Equal(false,result.OfficialVoidObserved);
    Equal(1,api.PostCalls);
    Equal(true,setup.Workflow.LocalApprovalFor(issue)!.Claimed);
    var restarted=new EmployeeAllowanceVoidWorkflowService(setup.Repository, now: () => setup.Workflow.LocalApprovalFor(issue)!.ExpiresUtc);
    await restarted.ExecuteApprovedLocalVoidAsync(issue, api);
    Equal(1, api.PostCalls);
    Throws<InvalidOperationException>(()=>restarted.CancelManualReview(issue,"2000","AdminPass1","合成退回原因"));
    Throws<InvalidOperationException>(()=>restarted.CheckHistoricalAsync(issue,"2000","AdminPass1").GetAwaiter().GetResult());
    var closure=new InvoiceAdministrativeClosureService(setup.Repository,now:()=>DateTimeOffset.UtcNow.AddYears(1));
    Equal(false,closure.CanClose(issue));
    Throws<InvalidOperationException>(()=>closure.Close(issue,"2000","AdminPass1"));
    api.Status=new("ALW-001","D0501",91);
    Equal(false,(await restarted.ExecuteApprovedLocalVoidAsync(issue,api)).OfficialVoidObserved);
    api.Status=new("ALW-001","D0501",99);
    Equal(true,(await restarted.ExecuteApprovedLocalVoidAsync(issue,api)).OfficialVoidObserved);
    Equal(1,api.PostCalls);
    Equal(0,UnresolvedAllowanceVoidIssues(setup.Repository).Count);
    Equal(false,restarted.ManualReviewFor(setup.Repository.Invoices.LoadOrCreate().Single()) is not null);
    using var db=OpenVoidDatabase(setup.Repository);
    foreach(var table in new[]{"approvals","claims","observations"})
    {
        using var command=db.CreateCommand(); command.CommandText="DELETE FROM allowance_void_local_"+table;
        Throws<Microsoft.Data.Sqlite.SqliteException>(()=>command.ExecuteNonQuery());
    }
    using var audit=db.CreateCommand();
    audit.CommandText="SELECT actor_employee_no FROM allowance_void_local_observations ORDER BY audit_id DESC LIMIT 1";
    Equal("2000",audit.ExecuteScalar() as string);
}

static async Task TestLocalVoidPreconditionsAsync()
{
    using var temporary=new TemporaryDirectory("g0501-preflight");
    var (setup,issue,api)=await CreateApiVoidAsync(temporary.Path);
    var valid=api.Official;
    foreach(var invalid in new[]{valid with { BuyerIdentifier="OTHER" },valid with { InvoiceType="D0501" },
        valid with { InvoiceStatus=1 },valid with { CancelDate=1 },valid with { AllowanceNumber="OTHER" },
        valid with { ProductItems=JsonSerializer.SerializeToElement(new[]{new {original_invoice_number="BB12345678"}}) }})
    {
        api.Official=invalid;
        await ThrowsAsync<InvalidOperationException>(()=>setup.Workflow.PreviewLocalVoidAsync(issue,"2000","AdminPass1",api));
    }
    api.Official=valid;
    var preview=await setup.Workflow.PreviewLocalVoidAsync(issue,"2000","AdminPass1",api);
    api.Official=valid with {TotalAmount="96"};
    await ThrowsAsync<InvalidOperationException>(()=>setup.Workflow.ApproveLocalVoidAsync(issue,"2000","AdminPass1",preview.OfficialSnapshotHash,api));
    api.Official=valid;
    await ApproveApiVoidAsync(setup,issue,api);
    // Approval is the single decision: a changed official record, a disabled manager
    // or a changed credential after approval must not stop the approved void.
    api.Official=valid with {TaxAmount="6"};
    setup.Repository.Employees.SetEnabled("0001","2000",false);
    var result=await setup.Workflow.ExecuteApprovedLocalVoidAsync(issue,api);
    Equal(1,api.PostCalls);
    Equal(false,result.OfficialVoidObserved);

    using var expiredTemporary = new TemporaryDirectory("g0501-no-15min");
    var delayed = await CreateApiVoidAsync(expiredTemporary.Path);
    await ApproveApiVoidAsync(delayed.Setup, delayed.Issue, delayed.Api);
    var delayedManager = new EmployeeAllowanceVoidWorkflowService(
        delayed.Setup.Repository, now: () => DateTimeOffset.UtcNow.AddDays(2));
    await delayedManager.ExecuteApprovedLocalVoidAsync(delayed.Issue,delayed.Api);
    Equal(1, delayed.Api.PostCalls);
}

static async Task TestLocalVoidRacesAsync()
{
    using var temporary=new TemporaryDirectory("g0501-races");
    var (setup,issue,api)=await CreateApiVoidAsync(temporary.Path);
    await ApproveApiVoidAsync(setup,issue,api);
    var gate=new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
    var callers=0;
    api.BeforeQueryAsync=async()=> {if(Interlocked.Increment(ref callers)==2)gate.SetResult(); await gate.Task;};
    async Task<bool> TrySend()
    {
        try {await setup.Workflow.ExecuteApprovedLocalVoidAsync(issue,api); return true;}
        catch(InvalidOperationException){return false;}
    }
    await Task.WhenAll(TrySend(),TrySend());
    Equal(1,api.PostCalls); // The second caller sees the 60 s spacing and waits.
    using var cancelTemporary=new TemporaryDirectory("g0501-cancel-race");
    var cancel=await CreateApiVoidAsync(cancelTemporary.Path);
    await ApproveApiVoidAsync(cancel.Setup,cancel.Issue,cancel.Api);
    cancel.Api.OnStatus=()=>cancel.Setup.Workflow.CancelManualReview(cancel.Issue,"2000","AdminPass1","合成退回原因");
    await ThrowsAsync<InvalidOperationException>(()=>cancel.Setup.Workflow.ExecuteApprovedLocalVoidAsync(cancel.Issue,cancel.Api));
    Equal(0,cancel.Api.PostCalls);
}

static async Task TestLocalVoidDispositionsAsync()
{
    // 4050131 / 4050141 are "wait"; the same number is sent again 60 s later without a cap.
    foreach(var wait in new[]{4050131,4050141})
    {
        using var temporary=new TemporaryDirectory("g0501-wait-"+wait);var (setup,issue,api)=await CreateApiVoidAsync(temporary.Path);
        await ApproveApiVoidAsync(setup,issue,api);var current=DateTimeOffset.UtcNow;
        var worker=new EmployeeAllowanceVoidWorkflowService(setup.Repository,now:()=>current,allowanceGateway:api);
        for(var i=1;i<=4;i++)
        {
            api.VoidCodes.Enqueue(wait);
            var r=await worker.ExecuteApprovedLocalVoidAsync(issue);
            Equal(i,api.PostCalls);Equal(false,r.OfficialVoidObserved);
            Equal(true,r.Message.Contains("光貿回覆 "+wait));
            current=current.AddSeconds(61);
        }
        Equal(1,UnresolvedAllowanceVoidIssues(setup.Repository).Count);
    }
    // Configuration codes are a problem but the same number is sent again later.
    {
        using var temporary=new TemporaryDirectory("g0501-config");var (setup,issue,api)=await CreateApiVoidAsync(temporary.Path);
        await ApproveApiVoidAsync(setup,issue,api);var current=DateTimeOffset.UtcNow;
        var worker=new EmployeeAllowanceVoidWorkflowService(setup.Repository,now:()=>current,allowanceGateway:api);
        api.VoidCodes.Enqueue(12);
        var r=await worker.ExecuteApprovedLocalVoidAsync(issue);
        Equal(false,r.OfficialVoidObserved);Equal(true,r.Message.Contains("光貿回覆 12"));
        current=current.AddSeconds(61);
        await worker.ExecuteApprovedLocalVoidAsync(issue);
        Equal(2,api.PostCalls);Equal(1,UnresolvedAllowanceVoidIssues(setup.Repository).Count);
    }
    // 4050132 means AMEGO already voided it: completed.
    {
        using var temporary=new TemporaryDirectory("g0501-already");var (setup,issue,api)=await CreateApiVoidAsync(temporary.Path);
        await ApproveApiVoidAsync(setup,issue,api);
        api.VoidCodes.Enqueue(4050132);
        var r=await setup.Workflow.ExecuteApprovedLocalVoidAsync(issue,api);
        Equal(true,r.OfficialVoidObserved);Equal(0,UnresolvedAllowanceVoidIssues(setup.Repository).Count);
    }
    // Accepted (0) follows AMEGO status: pending, then 91 is a problem, then D0501/99 completes.
    {
        using var temporary=new TemporaryDirectory("g0501-follow");var (setup,issue,api)=await CreateApiVoidAsync(temporary.Path);
        await ApproveApiVoidAsync(setup,issue,api);
        var sent=await setup.Workflow.ExecuteApprovedLocalVoidAsync(issue,api);
        Equal(false,sent.OfficialVoidObserved);Equal(1,api.PostCalls);
        api.Status=new("ALW-001","D0501",1);
        var pending=await setup.Workflow.ExecuteApprovedLocalVoidAsync(issue,api);
        Equal(false,pending.OfficialVoidObserved);Equal(1,api.PostCalls);
        api.Status=new("ALW-001","D0501",91);
        var failed=await setup.Workflow.ExecuteApprovedLocalVoidAsync(issue,api);
        Equal(false,failed.OfficialVoidObserved);Equal(true,failed.Message.Contains("上傳財政部失敗"));Equal(1,api.PostCalls);
        api.Status=new("ALW-001","D0501",99);
        Equal(true,(await setup.Workflow.ExecuteApprovedLocalVoidAsync(issue,api)).OfficialVoidObserved);
        Equal(0,UnresolvedAllowanceVoidIssues(setup.Repository).Count);
    }
}

static async Task TestLocalVoidReturnedClosesWithUploadProblemAsync()
{
    foreach(var scenario in new[]{"refused","not_found"})
    {
        using var temporary=new TemporaryDirectory("g0501-return-"+scenario);var (setup,issue,api)=await CreateApiVoidAsync(temporary.Path);
        await ApproveApiVoidAsync(setup,issue,api);
        if(scenario=="refused")api.VoidCodes.Enqueue(4050135); else api.Status=new("ALW-001","NOT_FOUND",-1);
        var result=await setup.Workflow.ExecuteApprovedLocalVoidAsync(issue,api);
        Equal(false,result.OfficialVoidObserved);
        Equal(scenario=="refused"?1:0,api.PostCalls);
        // The void application is closed and the lock is released ...
        Equal(0,UnresolvedAllowanceVoidIssues(setup.Repository).Count);
        // ... and exactly one 上傳問題 stays until an admin closes it.
        var returned=new InvoiceSyncIssueStore(setup.Repository.DataDirectory)
            .Unresolved(Environments.Test+"|"+AmegoDefaults.TestInvoice)
            .Where(i=>i.IssueType==InvoiceSyncIssueTypes.AllowanceVoidSystemReturned).ToArray();
        Equal(1,returned.Length);
        Equal(true,returned[0].Message.Contains(scenario=="refused"?"光貿拒絕，系統已退回結案：光貿回覆 4050135":"光貿查無此折讓單"));
        Equal(true,returned[0].Message.Contains("請確認後結案"));
        // A new application for the same allowance can be created again.
        await setup.Workflow.SubmitAsync(setup.Record,"ALW-001","3015","Employee1","重新申請作廢");
        Equal(1,UnresolvedAllowanceVoidIssues(setup.Repository).Count);
        // The existing generic close path resolves the problem.
        new InvoiceSyncIssueStore(setup.Repository.DataDirectory).Resolve(returned[0].Id,DateTimeOffset.UtcNow);
        Equal(0,new InvoiceSyncIssueStore(setup.Repository.DataDirectory)
            .Unresolved(Environments.Test+"|"+AmegoDefaults.TestInvoice)
            .Count(i=>i.IssueType==InvoiceSyncIssueTypes.AllowanceVoidSystemReturned));
    }
}

static void TestBusinessSchemaV33Migration()
{
    using var temporary=new TemporaryDirectory("v33-migration");
    SqliteBootstrapper.EnsureMigrated(temporary.Path);
    var path=Path.Combine(temporary.Path,SqliteBootstrapper.DatabaseFileName);
    using(var db=new Microsoft.Data.Sqlite.SqliteConnection(new Microsoft.Data.Sqlite.SqliteConnectionStringBuilder{DataSource=path,Pooling=false}.ToString()))
    {
        db.Open();
        using var sql=db.CreateCommand();
        // Rebuild the pre-V3.3 shapes (ledger status CHECK, attempt cap, observation kinds).
        sql.CommandText="""
            PRAGMA foreign_keys=OFF;
            DROP TABLE allowance_number_ledger;
            CREATE TABLE allowance_number_ledger (
                seller_invoice TEXT NOT NULL, environment TEXT NOT NULL, allowance_date TEXT NOT NULL,
                sequence INTEGER NOT NULL, allowance_number TEXT NOT NULL, work_item_id TEXT NOT NULL,
                attempt INTEGER NOT NULL, template_json TEXT NOT NULL, payload_json TEXT NOT NULL,
                status TEXT NOT NULL CHECK(status IN ('reserved','sending','occupied_external','confirmed')),
                created_utc TEXT NOT NULL, approver_employee_no TEXT NOT NULL, approved_at_utc TEXT NOT NULL,
                PRIMARY KEY (seller_invoice, environment, allowance_date, sequence),
                UNIQUE (seller_invoice, environment, work_item_id, attempt),
                UNIQUE (seller_invoice, environment, allowance_number));
            INSERT INTO allowance_number_ledger VALUES
              ('S','test','20260101',1,'A20260101001','w1',1,'{}','{}','sending','2026-01-01T00:00:00Z','2000','2026-01-01T00:00:00Z'),
              ('S','test','20260101',2,'A20260101002','w2',1,'{}','{}','confirmed','2026-01-01T00:00:00Z','2000','2026-01-01T00:00:00Z'),
              ('S','test','20260101',3,'A20260101003','w3',1,'{}','{}','reserved','2026-01-01T00:00:00Z','2000','2026-01-01T00:00:00Z');
            DROP TRIGGER IF EXISTS allowance_void_local_no_issue_close;
            DROP TABLE allowance_void_local_attempts;
            DROP TABLE allowance_void_local_observations;
            DROP TABLE allowance_void_local_claims;
            CREATE TABLE allowance_void_local_claims (
                account_key TEXT NOT NULL, allowance_number TEXT NOT NULL,
                approval_id TEXT NOT NULL UNIQUE REFERENCES allowance_void_local_approvals(approval_id),
                issue_id INTEGER NOT NULL UNIQUE REFERENCES sync_issues(local_id), claimed_utc TEXT NOT NULL,
                PRIMARY KEY(account_key,allowance_number));
            CREATE TABLE allowance_void_local_attempts (
                approval_id TEXT NOT NULL, attempt INTEGER NOT NULL CHECK(attempt BETWEEN 1 AND 3),
                started_utc TEXT NOT NULL, response_kind TEXT NOT NULL DEFAULT 'unknown',
                provider_code INTEGER, PRIMARY KEY(approval_id,attempt));
            CREATE TABLE allowance_void_local_observations (
                audit_id INTEGER PRIMARY KEY AUTOINCREMENT, approval_id TEXT NOT NULL,
                kind TEXT NOT NULL CHECK(kind IN ('accepted_unconfirmed','rejected_unconfirmed',
                    'unknown_result','official_void_observed_unattributed','official_void_unconfirmed')),
                snapshot_hash TEXT NOT NULL, actor_employee_no TEXT NOT NULL, observed_utc TEXT NOT NULL);
            INSERT INTO allowance_void_local_approvals VALUES('a1',1,'acct','ALW-1',replace(hex(zeroblob(32)),'0','a'),
                replace(hex(zeroblob(32)),'0','b'),'2000','2026-01-01T00:00:00Z','2026-01-02T00:00:00Z');
            INSERT INTO allowance_void_local_attempts(approval_id,attempt,started_utc) VALUES('a1',1,'2026-01-01T00:00:00Z');
            INSERT INTO allowance_void_local_observations(approval_id,kind,snapshot_hash,actor_employee_no,observed_utc)
                VALUES('a1','unknown_result','','2000','2026-01-01T00:00:00Z');
            CREATE TRIGGER allowance_void_local_no_issue_close
            BEFORE UPDATE OF resolved_utc ON sync_issues
            WHEN NEW.resolved_utc<>OLD.resolved_utc AND EXISTS
                (SELECT 1 FROM allowance_void_local_claims WHERE issue_id=OLD.local_id)
            BEGIN SELECT RAISE(ABORT,'ALLOWANCE_VOID_SENT_READBACK_ONLY'); END;
            """;
        sql.ExecuteNonQuery();
    }
    for(var pass=0;pass<2;pass++) SqliteBootstrapper.EnsureMigrated(temporary.Path); // idempotent
    var ledger=new LocalAllowanceNumberStore(temporary.Path);
    var sending=ledger.FindLatest("S","test","w1")!;
    Equal("sending",sending.Status);Equal("confirmed",ledger.FindLatest("S","test","w2")!.Status);
    Equal(true,ledger.GetPostState("S","test",sending).UncertainPost);
    ledger.MarkReturned("S","test",sending,"光貿回覆 4040159",4040159);
    Equal("returned",ledger.FindLatest("S","test","w1")!.Status);
    using var check=new Microsoft.Data.Sqlite.SqliteConnection(new Microsoft.Data.Sqlite.SqliteConnectionStringBuilder{DataSource=path,Pooling=false}.ToString());
    check.Open();
    using var verify=check.CreateCommand();
    verify.CommandText="""
        INSERT INTO allowance_void_local_attempts(approval_id,attempt,started_utc) VALUES('a1',4,'2026-01-01T00:02:00Z');
        INSERT INTO allowance_void_local_observations(approval_id,kind,snapshot_hash,actor_employee_no,observed_utc)
            VALUES('a1','system_returned_closed','r','system','2026-01-01T00:03:00Z');
        """;
    verify.ExecuteNonQuery();
    verify.CommandText="SELECT (SELECT COUNT(*) FROM allowance_void_local_attempts)||','||(SELECT COUNT(*) FROM allowance_void_local_observations)||','||(SELECT instr(sql,'system_returned_closed')>0 FROM sqlite_master WHERE name='allowance_void_local_no_issue_close')||','||(SELECT instr(sql,'PRIMARY KEY(account_key')=0 FROM sqlite_master WHERE name='allowance_void_local_claims')";
    Equal("2,2,1,1",verify.ExecuteScalar() as string);
}

static Microsoft.Data.Sqlite.SqliteConnection OpenVoidDatabase(LocalRepository repository)
{
    var db=new Microsoft.Data.Sqlite.SqliteConnection(new Microsoft.Data.Sqlite.SqliteConnectionStringBuilder {
        DataSource=Path.Combine(repository.DataDirectory,SqliteBootstrapper.DatabaseFileName),Pooling=false }.ToString());
    db.Open(); return db;
}

static async Task TestLocalVoidAuditFailureAsync()
{
    using var temporary=new TemporaryDirectory("g0501-audit-failure");
    var (setup,issue,api)=await CreateApiVoidAsync(temporary.Path);
    await ApproveApiVoidAsync(setup,issue,api);
    using(var db=OpenVoidDatabase(setup.Repository))
    using(var command=db.CreateCommand())
    {
        command.CommandText="CREATE TRIGGER injected_void_audit_failure BEFORE INSERT ON allowance_void_local_observations BEGIN SELECT RAISE(ABORT,'synthetic disk failure'); END;";
        command.ExecuteNonQuery();
    }
    await ThrowsAsync<Microsoft.Data.Sqlite.SqliteException>(()=>setup.Workflow.ExecuteApprovedLocalVoidAsync(issue,api));
    await setup.Workflow.ExecuteApprovedLocalVoidAsync(issue, api);
    Equal(1,api.PostCalls); Equal(true,setup.Workflow.LocalApprovalFor(issue)!.Claimed);
}

static async Task TestLocalVoidScopeAsync()
{
    using var temporary=new TemporaryDirectory("g0501-scope");
    var (setup,issue,api)=await CreateApiVoidAsync(temporary.Path);
    await ApproveApiVoidAsync(setup,issue,api);
    using(var cancelled=new CancellationTokenSource())
    {
        cancelled.Cancel();
        await ThrowsAsync<OperationCanceledException>(()=>setup.Workflow.ExecuteApprovedLocalVoidAsync(issue,api,cancelled.Token));
    }
    Equal(false,setup.Workflow.LocalApprovalFor(issue)!.Claimed);
    await ThrowsAsync<InvalidOperationException>(()=>setup.Workflow.ExecuteApprovedLocalVoidAsync(issue with {AccountKey="production|OTHER"},api));
    Equal(0,api.PostCalls);
}

static async Task TestLocalVoidModeHandoffFenceAsync()
{
    using var temporary=new TemporaryDirectory("g0501-cloud-mode-handoff");
    var (setup,issue,api)=await CreateApiVoidAsync(temporary.Path);
    await ApproveApiVoidAsync(setup,issue,api);

    // Retained Cloud settings are history. The actual current owner and
    // original approval/claim determine authority; no global Local quarantine.
    var settings=setup.Repository.Settings.LoadOrCreate();
    settings.CloudMode=CloudModes.CloudPreferred;setup.Repository.Settings.Save(settings);
    settings=setup.Repository.Settings.LoadOrCreate();settings.CloudMode=CloudModes.LocalOnly;
    setup.Repository.Settings.Save(settings);
    var reopened=TestRepository.Open(temporary.Path,new TestProtector());
    var resumed=new EmployeeAllowanceVoidWorkflowService(reopened);
    await resumed.ExecuteApprovedLocalVoidAsync(issue,api);
    Equal(1,api.PostCalls);

}

static async Task TestLocalVoidCompetingIssueAsync()
{
    using var temporary=new TemporaryDirectory("g0501-competing-issue");
    var (setup,original,api)=await CreateApiVoidAsync(temporary.Path);
    await ApproveApiVoidAsync(setup,original,api);
    api.LoseReply=true;
    await setup.Workflow.ExecuteApprovedLocalVoidAsync(original,api);
    Equal(1,api.PostCalls);
    // Repeat submission must NOT report that a claimed transaction is merely
    // pending manager approval, even if the original application ID survives.
    await ThrowsAsync<InvalidOperationException>(()=>setup.Workflow.SubmitAsync(
        setup.Record,"ALW-001","3015","Employee1","合成作廢原因"));

    // Simulate a second local work item pointing at the exact same AMEGO
    // allowance after a mode/device transition. Its issue ID must not bypass
    // the original company's durable allowance-number send claim.
    var alternateOrder=original.OrderId+"-MODE-SWITCH";
    var alternateId=new InvoiceSyncIssueStore(setup.Repository.DataDirectory).Record(
        original.AccountKey,original.InvoiceNumber,alternateOrder,
        InvoiceAllowanceVoidIssueTypes.ManualReview,"合成跨模式競爭待辦",DateTimeOffset.UtcNow);
    if(alternateId==original.Id)throw new Exception("Expected a competing issue ID.");
    var competing=original with { Id=alternateId,OrderId=alternateOrder };
    var resumed=new EmployeeAllowanceVoidWorkflowService(setup.Repository);
    var beforeQueries=api.QueryCalls;
    await ThrowsAsync<InvalidOperationException>(()=>resumed.PreviewLocalVoidAsync(
        competing,"2000","AdminPass1",api));
    Equal(beforeQueries,api.QueryCalls);
    Throws<InvalidOperationException>(()=>resumed.CheckHistoricalAsync(
        competing,"2000","AdminPass1").GetAwaiter().GetResult());
    Throws<InvalidOperationException>(()=>resumed.CancelManualReview(
        competing,"2000","AdminPass1","合成退回原因"));
    Equal(true,new InvoiceSyncIssueStore(setup.Repository.DataDirectory)
        .Unresolved(original.AccountKey).Any(item=>item.Id==alternateId));
    Equal(1,api.PostCalls);
    Equal(true,resumed.LocalApprovalFor(original)!.Claimed);
    using var db=OpenVoidDatabase(setup.Repository);
    using var command=db.CreateCommand();
    command.CommandText="SELECT COUNT(*) FROM allowance_void_local_claims WHERE account_key=$account AND allowance_number=$number COLLATE NOCASE";
    command.Parameters.AddWithValue("$account",original.AccountKey);
    command.Parameters.AddWithValue("$number","alw-001");
    Equal(1L,Convert.ToInt64(command.ExecuteScalar()));
}

static async Task TestLocalVoidRetentionAsync()
{
    using var temporary=new TemporaryDirectory("g0501-retention");
    var (setup,issue,api)=await CreateApiVoidAsync(temporary.Path);
    await ApproveApiVoidAsync(setup,issue,api);
    await setup.Workflow.ExecuteApprovedLocalVoidAsync(issue,api);
    var unrelated=NewRecord("2026/09/01");
    unrelated.InvoiceNumber="BB87654321"; unrelated.OrderId="OTHER";
    unrelated.ApiOrderId="OTHER"; unrelated.OriginalOrderId="OTHER";
    setup.Repository.Invoices.Append(unrelated);
    var retention=new InvoiceRetentionService(setup.Repository);
    Equal(1,retention.Prune(new DateOnly(2026,10,21)).Deleted);
    Equal(1,setup.Repository.Invoices.LoadOrCreate().Count);
    Equal(true,setup.Workflow.LocalApprovalFor(issue)!.Claimed);
    using var cancelledTemporary=new TemporaryDirectory("g0501-retention-cancelled");
    var cancelled=await CreateApiVoidAsync(cancelledTemporary.Path);
    await ApproveApiVoidAsync(cancelled.Setup,cancelled.Issue,cancelled.Api);
    Throws<InvalidOperationException>(()=>cancelled.Setup.Workflow.CancelManualReview(cancelled.Issue,"2000","AdminPass1","合成退回原因"));
    Equal(0,new InvoiceRetentionService(cancelled.Setup.Repository).Prune(new DateOnly(2026,10,21)).Deleted);
    Equal(true,cancelled.Setup.Workflow.LocalApprovalFor(cancelled.Issue) is not null);
}

static async Task TestG0401SinglePostAsync()
{
    var handler = new RecordingHttpHandler((request, _, _) =>
        JsonResponse("{\"code\":15,\"msg\":\"time error\"}"));
    using var http = new HttpClient(handler);
    var gateway = new AmegoClient(AmegoDefaults.TestInvoice, AmegoDefaults.TestAppKey, http);
    var frozen = new AllowanceIssueRequest
    {
        AllowanceNumber = "A20261019001", AllowanceDate = "20261019",
        AllowanceType = 2, BuyerIdentifier = "12345678", BuyerName = "Synthetic",
        ProductItem = [new AllowanceProductItem
        {
            OriginalInvoiceNumber = "AA12345678", OriginalInvoiceDate = 20261018,
            OriginalDescription = "Synthetic item", Quantity = 1m, UnitPrice = 100m,
            Amount = 100m, Tax = 5m, TaxType = 1,
        }], TotalAmount = 100m, TaxAmount = 5m
    };
    await ThrowsAsync<AmegoApiException>(() => gateway.IssueAllowanceOnceAsync(frozen));
    Equal(1, handler.Requests.Count);
    Equal("/json/g0401", handler.Requests[0].Uri.AbsolutePath);
    var form = ParseForm(handler.Requests[0].Body);
    Equal(AmegoDefaults.TestInvoice, form["invoice"]);
    using var payload = JsonDocument.Parse(form["data"]);
    Equal(JsonValueKind.Array, payload.RootElement.ValueKind);
    Equal("A20261019001", payload.RootElement[0].GetProperty("AllowanceNumber").GetString());
    Equal(100m, payload.RootElement[0].GetProperty("TotalAmount").GetDecimal());
    var accepted = new RecordingHttpHandler((request, _, _) => request.RequestUri?.AbsolutePath switch
    {
        "/json/g0401" => JsonResponse("{\"code\":0,\"msg\":\"\"}"),
        "/json/allowance_query" => JsonResponse("{\"code\":0,\"msg\":\"\",\"data\":{\"allowance_number\":\"A20261019001\",\"invoice_type\":\"D0401\",\"invoice_status\":99,\"allowance_date\":\"20261019\",\"allowance_type\":2,\"buyer_identifier\":\"12345678\",\"tax_amount\":5,\"total_amount\":100,\"product_item\":[]}}"),
        _ => JsonResponse("{\"code\":71,\"msg\":\"not found\"}")
    });
    using var goodHttp = new HttpClient(accepted);
    var normal = new AmegoClient(AmegoDefaults.TestInvoice, AmegoDefaults.TestAppKey, goodHttp);
    var sent = await normal.IssueAllowanceOnceAsync(frozen);
    Equal(0, sent.Code);
    var query = await normal.QueryAllowanceAsync(frozen.AllowanceNumber);
    Equal("A20261019001", query.Data.AllowanceNumber);
    Equal("D0401", query.Data.InvoiceType);
    Equal(2, accepted.Requests.Count);
    Equal("/json/allowance_query", accepted.Requests[1].Uri.AbsolutePath);
}

static void TestOfficialRemainingGross()
{
    var record = new InvoiceRecord { Amount = 1000 };
    var active = new InvoiceAllowanceResult("D0401", UploadStatuses.Complete, 2,
        "A20261019001", "20261019", "10", "190");
    var voided = new InvoiceAllowanceResult("D0401", UploadStatuses.Complete, 2,
        "A20261019002", "20261019", "10", "190", CancelDate: 20261019);
    InvoiceAllowanceMetadata.ApplyQuery(record, [active, voided], summaryPresent: true);
    Equal("800", InvoiceAllowanceMetadata.RemainingGross(record).ToString());
    InvoiceAllowanceMetadata.ApplyQuery(record, [], summaryPresent: true);
    Equal("1000", InvoiceAllowanceMetadata.RemainingGross(record).ToString());
    InvoiceAllowanceMetadata.ApplyQuery(record, [active], summaryPresent: false);
    Equal(1, InvoiceAllowanceMetadata.ReadOfficial(record).Count);
    Throws<InvalidOperationException>(() => InvoiceAllowanceMetadata.RemainingGross(record));
    // No allowance[] is not an authoritative deletion; keep the last
    // observed entry for future reconciliation, but remain fail-closed.
    InvoiceAllowanceMetadata.ApplyQuery(record, [], summaryPresent: false);
    Equal(1, InvoiceAllowanceMetadata.ReadOfficial(record).Count);
    Throws<InvalidOperationException>(() => InvoiceAllowanceMetadata.RemainingGross(record));
    InvoiceAllowanceMetadata.ApplyQuery(record, [
        active with { InvoiceStatus = UploadStatuses.Processing }
    ], summaryPresent: true);
    Throws<InvalidOperationException>(() => InvoiceAllowanceMetadata.RemainingGross(record));
    InvoiceAllowanceMetadata.ApplyQuery(record, [active, active], summaryPresent: true);
    Throws<InvalidDataException>(() => InvoiceAllowanceMetadata.RemainingGross(record));
    InvoiceAllowanceMetadata.ApplyQuery(record, [
        active with { TaxAmount = "bad" }
    ], summaryPresent: true);
    Throws<InvalidDataException>(() => InvoiceAllowanceMetadata.RemainingGross(record));
}

static void TestDraftLineValidation()
{
    var lines = new[]
    {
        new AllowanceProductItem {
            OriginalInvoiceNumber = "AA12345678", OriginalInvoiceDate = 20261019,
            OriginalDescription = "原商品", Quantity = 2m, UnitPrice = 100.1234567m,
            Amount = 200m, Tax = 10m, TaxType = 1
        },
        new AllowanceProductItem {
            OriginalInvoiceNumber = "AA12345678", OriginalInvoiceDate = 20261019,
            OriginalDescription = "負數折扣", Quantity = 1m, UnitPrice = -10m,
            Amount = -10m, Tax = -1m, TaxType = 1
        }
    };
    AllowanceDraftValidator.Validate(lines, "AA12345678", "2026/10/19", 199);
    Throws<InvalidDataException>(() =>
        AllowanceDraftValidator.Validate(lines, "AA12345678", "2026/10/19", 200));
    Throws<InvalidDataException>(() =>
        AllowanceDraftValidator.Validate([
            lines[0] with { Tax = 0m }, lines[1]
        ], "AA12345678", "2026/10/19", 199));
    Throws<InvalidOperationException>(() =>
        AllowanceDraftValidator.Validate([
            lines[0] with { OriginalInvoiceNumber = "OTHER" }, lines[1]
        ], "AA12345678", "2026/10/19", 199));
    Throws<FormatException>(() =>
        AllowanceDraftValidator.Validate([
            lines[0] with { UnitPrice = 100.12345678m }, lines[1]
        ], "AA12345678", "2026/10/19", 199));
}

static void TestGrossPriceInput()
{
    var netPrice = FixedDecimal.MultiplyRatio(FixedDecimal.Parse("105"), 100, 105);
    Equal("100", netPrice.ToString());
    var grossLine = new AllowanceProductItem
    {
        OriginalInvoiceNumber = "AA12345678", OriginalInvoiceDate = 20261019,
        OriginalDescription = "含稅輸入商品", TaxType = 1, Quantity = 1m,
        GrossUnitPrice = 105m, UnitPrice = 100m, Amount = 100m, Tax = 5m,
    };
    AllowanceDraftValidator.Validate([grossLine], "AA12345678", "2026/10/19", 105);
    // Gross unit price from a real employee input must be preserved so
    // gross-line-first rounding is independently reproducible at the Core.
    var fractionalGross = new AllowanceProductItem
    {
        OriginalInvoiceNumber = "AA12345678", OriginalInvoiceDate = 20261019,
        OriginalDescription = "含稅七位小數", TaxType = 1, Quantity = 1m,
        GrossUnitPrice = 100.1234567m,
        UnitPrice = 95.3556730m, // seven-decimal rounded 100.1234567 / 1.05
        Amount = 95m, Tax = 5m,
    };
    AllowanceDraftValidator.Validate([fractionalGross], "AA12345678", "2026/10/19", 100);
    var grossDiscount = new AllowanceProductItem
    {
        OriginalInvoiceNumber = "AA12345678", OriginalInvoiceDate = 20261019,
        OriginalDescription = "含稅負折扣", TaxType = 1, Quantity = 1m,
        GrossUnitPrice = -10.5m, UnitPrice = -10m,
        Amount = -10m, Tax = -1m,
    };
    AllowanceDraftValidator.Validate([grossLine, grossDiscount],
        "AA12345678", "2026/10/19", 94);
    Throws<InvalidDataException>(() =>
        AllowanceDraftValidator.Validate([
            grossLine with { UnitPrice = 105m }
        ], "AA12345678", "2026/10/19", 105));
    Throws<InvalidDataException>(() =>
        AllowanceDraftValidator.Validate([
            grossLine with { Tax = 4m }
        ], "AA12345678", "2026/10/19", 105));
    Throws<FormatException>(() =>
        AllowanceDraftValidator.Validate([
            grossLine with { GrossUnitPrice = 105.12345678m }
        ], "AA12345678", "2026/10/19", 105));
    Throws<InvalidDataException>(() =>
        AllowanceDraftValidator.Validate([
            grossLine with { TaxType = 3 }
        ], "AA12345678", "2026/10/19", 105));
}

static void TestOfficialStyles()
{
    Equal(3, AllowancePdfStyles.Official.Count);
    Equal(0, AllowancePdfStyles.Official[0].Code);
    Equal(1, AllowancePdfStyles.Official[1].Code);
    Equal(3, AllowancePdfStyles.Official[2].Code);
    Throws<ArgumentOutOfRangeException>(() => AllowancePdfStyles.Require(2));
}

static async Task TestPdfCacheAndFingerprintAsync()
{
    using var temporary = new TemporaryDirectory("pdf-cache");
    var repository = CreatePdfRepository(temporary.Path, UploadStatuses.Complete);
    var handler = new RecordingHttpHandler((request, _, _) =>
    {
        if (request.Method == HttpMethod.Post) return JsonResponse(FileSuccess("https://invoice.amego.tw/allowance-a.pdf"));
        if (request.Method == HttpMethod.Get && request.RequestUri?.Host == "invoice.amego.tw") return PdfResponse("first-pdf");
        return new HttpResponseMessage(HttpStatusCode.NotFound);
    });
    using var client = new HttpClient(handler);
    var clock = new DateTimeOffset(2026, 9, 20, 12, 30, 0, TimeSpan.FromHours(8));
    var service = new AllowancePdfService(repository, client, () => clock);

    var first = await service.GetAsync("ALW-001", 0);
    var second = await service.GetAsync("ALW-001", 0);
    Equal(false, first.FromCache);
    Equal(true, second.FromCache);
    Equal(first.Path, second.Path);
    Equal(2, handler.Requests.Count);

    var post = handler.Requests[0];
    Equal(HttpMethod.Post, post.Method);
    Equal("/json/allowance_file", post.Uri.AbsolutePath);
    var form = ParseForm(post.Body);
    Equal(AmegoDefaults.TestInvoice, form["invoice"]);
    using (var data = JsonDocument.Parse(form["data"]))
    {
        Equal("ALW-001", data.RootElement.GetProperty("allowance_number").GetString());
        Equal(0, data.RootElement.GetProperty("download_style").GetInt32());
    }
#pragma warning disable CA5351 // Test verifies AMEGO's documented MD5 signing protocol.
    var expectedSign = Convert.ToHexString(MD5.HashData(Encoding.UTF8.GetBytes(
        form["data"] + form["time"] + AmegoDefaults.TestAppKey))).ToLowerInvariant();
#pragma warning restore CA5351
    Equal(expectedSign, form["sign"]);

    var stored = repository.Invoices.LoadOrCreate().Single();
    InvoiceAllowanceMetadata.ApplyQuery(stored, [Allowance(UploadStatuses.Processing)]);
    repository.Invoices.Save([stored]);

    var third = await service.GetAsync("ALW-001", 0);
    Equal(false, third.FromCache);
    NotEqual(first.Path, third.Path);
    Equal(4, handler.Requests.Count);
    Equal(false, File.Exists(first.Path));
}

static async Task TestPdfTimeSyncAsync()
{
    using var temporary = new TemporaryDirectory("pdf-time");
    var repository = CreatePdfRepository(temporary.Path, UploadStatuses.Complete);
    var postCount = 0;
    var handler = new RecordingHttpHandler((request, _, _) =>
    {
        if (request.Method == HttpMethod.Post)
        {
            postCount++;
            return postCount == 1
                ? JsonResponse("{\"code\":15,\"msg\":\"time\",\"data\":{}}")
                : JsonResponse(FileSuccess("https://invoice.amego.tw/allowance-time.pdf"));
        }
        if (request.RequestUri?.AbsolutePath == "/json/time")
            return JsonResponse("{\"timestamp\":1789878660}");
        if (request.RequestUri?.Host == "invoice.amego.tw") return PdfResponse("time-pdf");
        return new HttpResponseMessage(HttpStatusCode.NotFound);
    });
    using var client = new HttpClient(handler);
    var service = new AllowancePdfService(repository, client, () =>
        new DateTimeOffset(2026, 9, 20, 12, 30, 0, TimeSpan.FromHours(8)));

    var result = await service.GetAsync("ALW-001", 1);
    Equal(false, result.FromCache);
    Equal(2, postCount);
    Equal(4, handler.Requests.Count);
    Equal(1, handler.Requests.Count(item => item.Uri.AbsolutePath == "/json/time"));
}

static async Task TestPdfRejectsUntrustedUrlAsync()
{
    using var temporary = new TemporaryDirectory("pdf-url");
    var repository = CreatePdfRepository(temporary.Path, UploadStatuses.Complete);
    var handler = new RecordingHttpHandler((request, _, _) =>
        request.Method == HttpMethod.Post
            ? JsonResponse(FileSuccess("https://example.com/not-amego.pdf"))
            : new HttpResponseMessage(HttpStatusCode.NotFound));
    using var client = new HttpClient(handler);
    var service = new AllowancePdfService(repository, client);

    await ThrowsAsync<InvalidDataException>(() => service.GetAsync("ALW-001", 3));
    Equal(1, handler.Requests.Count);
}

static async Task TestPdfRejectsInvalidContentAsync()
{
    using var temporary = new TemporaryDirectory("pdf-invalid");
    var repository = CreatePdfRepository(temporary.Path, UploadStatuses.Complete);
    var handler = new RecordingHttpHandler((request, _, _) =>
    {
        if (request.Method == HttpMethod.Post) return JsonResponse(FileSuccess("https://invoice.amego.tw/not-pdf"));
        return new HttpResponseMessage(HttpStatusCode.OK) { Content = new ByteArrayContent("not a pdf"u8.ToArray()) };
    });
    using var client = new HttpClient(handler);
    var service = new AllowancePdfService(repository, client);

    await ThrowsAsync<InvalidDataException>(() => service.GetAsync("ALW-001", 0));
    Equal(2, handler.Requests.Count);
}

static async Task TestAllowanceVoidWrongCredentialsAsync()
{
    using var temporary = new TemporaryDirectory("void-wrong");
    var setup = CreateVoidSetup(temporary.Path, [Allowance(UploadStatuses.Complete)]);
    await ThrowsAsync<InvalidOperationException>(() => setup.Workflow.SubmitAsync(
        setup.Record, "ALW-001", "3015", "wrong", "退貨"));
    Equal(0, setup.Gateway.QueryCalls);
}

static async Task TestAllowanceVoidEligibilityAsync()
{
    using (var temporary = new TemporaryDirectory("void-pending"))
    {
        var setup = CreateVoidSetup(temporary.Path, [Allowance(UploadStatuses.Processing)]);
        await ThrowsAsync<InvalidOperationException>(() => setup.Workflow.SubmitAsync(
            setup.Record, "ALW-001", "3015", "Employee1", "退貨"));
        Equal(1, setup.Gateway.QueryCalls);
        Equal(0, UnresolvedAllowanceVoidIssues(setup.Repository).Count);
    }

    using (var temporary = new TemporaryDirectory("void-duplicate-official"))
    {
        var setup = CreateVoidSetup(temporary.Path, [Allowance(UploadStatuses.Complete), Allowance(UploadStatuses.Complete)]);
        await ThrowsAsync<InvalidOperationException>(() => setup.Workflow.SubmitAsync(
            setup.Record, "ALW-001", "3015", "Employee1", "退貨"));
        Equal(1, setup.Gateway.QueryCalls);
        Equal(0, UnresolvedAllowanceVoidIssues(setup.Repository).Count);
    }
}

static async Task TestAllowanceVoidDuplicateAsync()
{
    using var temporary = new TemporaryDirectory("void-idempotent");
    var setup = CreateVoidSetup(temporary.Path, [Allowance(UploadStatuses.Complete)]);
    var first = await setup.Workflow.SubmitAsync(setup.Record, "ALW-001", "3015", "Employee1", "退貨");
    var second = await setup.Workflow.SubmitAsync(setup.Record, "ALW-001", "3015", "Employee1", "退貨");

    Equal(false, first.AlreadyQueued);
    Equal(true, second.AlreadyQueued);
    Equal(2, setup.Gateway.QueryCalls);
    Equal(1, UnresolvedAllowanceVoidIssues(setup.Repository).Count);
}

static async Task TestAllowanceVoidEmployeeCannotCompleteAsync()
{
    using var temporary = new TemporaryDirectory("void-auth");
    var setup = CreateVoidSetup(temporary.Path, [Allowance(UploadStatuses.Complete)]);
    await setup.Workflow.SubmitAsync(setup.Record, "ALW-001", "3015", "Employee1", "退貨");
    var issue = UnresolvedAllowanceVoidIssues(setup.Repository).Single();
    var calls = setup.Gateway.QueryCalls;

    Throws<UnauthorizedAccessException>(() => setup.Workflow.CheckHistoricalAsync(issue, "3015", "Employee1").GetAwaiter().GetResult());
    Equal(calls, setup.Gateway.QueryCalls);
    Equal(0, setup.Gateway.OtherCalls);
    Equal(true, setup.Workflow.ManualReviewFor(setup.Repository.Invoices.LoadOrCreate().Single()) is not null);
}

static async Task TestAllowanceVoidManagerCompletesLocallyAsync()
{
    using var temporary = new TemporaryDirectory("void-complete");
    var (setup,issue,api)=await CreateApiVoidAsync(temporary.Path);
    var calls = setup.Gateway.QueryCalls;

    var waiting=await setup.Workflow.CheckHistoricalAsync(issue,"2000","AdminPass1",api);
    Equal(false,waiting.OfficialVoidObserved);
    Equal(1,UnresolvedAllowanceVoidIssues(setup.Repository).Count);
    Equal(0,api.PostCalls);
    api.Official=api.Official with {InvoiceType="D0501",CancelDate=20261026};
    api.Status=new("ALW-001","D0501",99);
    var checkedResult=await setup.Workflow.CheckHistoricalAsync(issue,"2000","AdminPass1",api);
    Equal(true,checkedResult.OfficialVoidObserved);
    Equal(0,api.PostCalls);

    Equal(calls, setup.Gateway.QueryCalls);
    Equal(0, setup.Gateway.OtherCalls);
    Equal(null, setup.Workflow.ManualReviewFor(setup.Repository.Invoices.LoadOrCreate().Single()));
    Equal(0, UnresolvedAllowanceVoidIssues(setup.Repository).Count);
}

static async Task TestAllowanceVoidManagerCancelsLocallyAsync()
{
    using var temporary = new TemporaryDirectory("void-cancel");
    var setup = CreateVoidSetup(temporary.Path, [Allowance(UploadStatuses.Complete)]);
    await setup.Workflow.SubmitAsync(setup.Record, "ALW-001", "3015", "Employee1", "退貨");
    var issue = UnresolvedAllowanceVoidIssues(setup.Repository).Single();
    var calls = setup.Gateway.QueryCalls;

    setup.Workflow.CancelManualReview(issue, "2000", "AdminPass1","合成退回原因");

    Equal(calls, setup.Gateway.QueryCalls);
    Equal(0, setup.Gateway.OtherCalls);
    Equal(null, setup.Workflow.ManualReviewFor(setup.Repository.Invoices.LoadOrCreate().Single()));
    Equal(0, UnresolvedAllowanceVoidIssues(setup.Repository).Count);
}

static async Task TestAllowanceVoidAdministrativeClosureAsync()
{
    using var temporary = new TemporaryDirectory("void-admin-close");
    var clock = new DateTimeOffset(2026, 9, 20, 12, 0, 0, TimeSpan.FromHours(8));
    var setup = CreateVoidSetup(
        temporary.Path,
        [Allowance(UploadStatuses.Complete, date: "20260630")],
        invoiceDate: "20260630",
        clock: clock);
    await setup.Workflow.SubmitAsync(setup.Record, "ALW-001", "3015", "Employee1", "退貨");
    var issue = UnresolvedAllowanceVoidIssues(setup.Repository).Single();
    var closure = new InvoiceAdministrativeClosureService(setup.Repository, () => clock);

    Equal(true, closure.CanClose(issue));
    closure.Close(issue, "2000", "AdminPass1");

    Equal(null, setup.Workflow.ManualReviewFor(setup.Repository.Invoices.LoadOrCreate().Single()));
    Equal(0, UnresolvedAllowanceVoidIssues(setup.Repository).Count);
    Equal(0, setup.Gateway.OtherCalls);
}

static LocalRepository CreatePdfRepository(string path, int allowanceStatus)
{
    var repository = TestRepository.Open(path, new TestProtector());
    var record = NewRecord("2026/09/20");
    InvoiceAllowanceMetadata.ApplyQuery(record, [Allowance(allowanceStatus)]);
    repository.Invoices.Append(record);
    return repository;
}

static VoidSetup CreateVoidSetup(
    string path,
    IReadOnlyList<InvoiceAllowanceResult> allowances,
    string invoiceDate = "20260920",
    DateTimeOffset? clock = null)
{
    var repository = TestRepository.Open(path, new TestProtector());
    repository.Employees.CreateFirstSuperAdmin("0001", "超管", "super@example.com", "SuperPass1");
    repository.Employees.CreateEmployee("0001", "3015", "員工", "employee@example.com", "Employee1");
    repository.Employees.CreateEmployee("0001", "2000", "管理員", "admin@example.com", "AdminPass1", EmployeeRoles.Admin);

    var displayDate = invoiceDate.Length == 8
        ? invoiceDate[..4] + "/" + invoiceDate[4..6] + "/" + invoiceDate[6..]
        : invoiceDate;
    var record = NewRecord(displayDate);
    repository.Invoices.Append(record);

    var gateway = new FakeGateway { QueryResponse = Query(allowances, invoiceDate) };
    var current = clock ?? new DateTimeOffset(2026, 9, 20, 12, 0, 0, TimeSpan.FromHours(8));
    var detail = new InvoiceDetailRefreshService(repository, (_, _) => gateway, () => current);
    var workflow = new EmployeeAllowanceVoidWorkflowService(repository, detail, () => current);
    return new VoidSetup(repository, gateway, workflow, record);
}

static InvoiceRecord NewRecord(string invoiceDate) => new()
{
    Id = Guid.NewGuid().ToString("N"),
    SellerInvoice = AmegoDefaults.TestInvoice,
    Environment = Environments.Test,
    Source = InvoiceSources.Manual,
    RecordOrigin = RecordOrigins.Local,
    OriginalOrderId = "M20260920001",
    OrderId = "M20260920001",
    ApiOrderId = "M20260920001",
    InvoiceNumber = "AA12345678",
    InvoiceState = InvoiceStates.Opened,
    Amount = 100,
    Delivery = InvoiceService.DeliveryPaper,
    UploadStatus = UploadStatuses.Complete,
    UploadStatusText = "完成",
    InvoiceDate = invoiceDate,
    InvoiceTime = "12:00:00",
    Items = [],
};

static InvoiceAllowanceResult Allowance(int status, string date = "20260920") =>
    new("D0401", status, 2, "ALW-001", date, "5", "95");

static QueryResponse Query(IReadOnlyList<InvoiceAllowanceResult> allowances, string invoiceDate)
{
    var data = new QueryResult(
        InvoiceNumber: "AA12345678",
        InvoiceType: "A0401",
        InvoiceStatus: UploadStatuses.Complete,
        InvoiceDate: invoiceDate,
        InvoiceTime: "120000",
        BuyerIdentifier: "",
        BuyerName: "消費者",
        SalesAmount: "95",
        TaxAmount: "5",
        TotalAmount: "100",
        CarrierType: "",
        CarrierId1: "",
        CarrierId2: "",
        NpoBan: "",
        CancelDate: 0,
        OrderId: "M20260920001",
        CreateDate: 1789876800,
        ProductItems: JsonSerializer.SerializeToElement(Array.Empty<object>()),
        DetailVat: 1,
        DetailVatPresent: true)
    {
        Allowances = allowances,
    };
    return new QueryResponse(0, "", data);
}

static IReadOnlyList<InvoiceSyncIssue> UnresolvedAllowanceVoidIssues(LocalRepository repository) =>
    new InvoiceSyncIssueStore(repository.DataDirectory)
        .Unresolved(Environments.Test + "|" + AmegoDefaults.TestInvoice)
        .Where(issue => issue.IssueType == InvoiceAllowanceVoidIssueTypes.ManualReview)
        .ToArray();

static string FileSuccess(string url) =>
    JsonSerializer.Serialize(new { code = 0, msg = "", data = new { file_url = url } });

static HttpResponseMessage JsonResponse(string json) => new(HttpStatusCode.OK)
{
    Content = new StringContent(json, Encoding.UTF8, "application/json"),
};

static HttpResponseMessage PdfResponse(string marker)
{
    var body = Encoding.UTF8.GetBytes("%PDF-1.4\n" + marker + "\n%%EOF");
    var response = new HttpResponseMessage(HttpStatusCode.OK) { Content = new ByteArrayContent(body) };
    response.Content.Headers.ContentType = new System.Net.Http.Headers.MediaTypeHeaderValue("application/pdf");
    return response;
}

static Dictionary<string, string> ParseForm(string body)
{
    return body.Split('&', StringSplitOptions.RemoveEmptyEntries)
        .Select(part => part.Split('=', 2))
        .ToDictionary(
            item => Uri.UnescapeDataString(item[0].Replace('+', ' ')),
            item => Uri.UnescapeDataString((item.Length > 1 ? item[1] : string.Empty).Replace('+', ' ')),
            StringComparer.Ordinal);
}

static void Equal<T>(T expected, T actual)
{
    if (!EqualityComparer<T>.Default.Equals(expected, actual))
        throw new InvalidOperationException($"expected {expected}, actual {actual}");
}

static void NotEqual<T>(T first, T second)
{
    if (EqualityComparer<T>.Default.Equals(first, second))
        throw new InvalidOperationException($"values should differ: {first}");
}

static void Throws<T>(Action action) where T : Exception
{
    try { action(); }
    catch (T) { return; }
    throw new InvalidOperationException($"expected {typeof(T).Name}");
}

static async Task ThrowsAsync<T>(Func<Task> action) where T : Exception
{
    try { await action(); }
    catch (T) { return; }
    throw new InvalidOperationException($"expected {typeof(T).Name}");
}

sealed record VoidSetup(
    LocalRepository Repository,
    FakeGateway Gateway,
    EmployeeAllowanceVoidWorkflowService Workflow,
    InvoiceRecord Record);

sealed record RequestSnapshot(HttpMethod Method, Uri Uri, string Body);

sealed class RecordingHttpHandler(
    Func<HttpRequestMessage, string, int, HttpResponseMessage> responder) : HttpMessageHandler
{
    public List<RequestSnapshot> Requests { get; } = [];

    protected override async Task<HttpResponseMessage> SendAsync(
        HttpRequestMessage request,
        CancellationToken cancellationToken)
    {
        var body = request.Content is null
            ? string.Empty
            : await request.Content.ReadAsStringAsync(cancellationToken);
        var uri = request.RequestUri ?? throw new InvalidOperationException("request URI missing");
        Requests.Add(new RequestSnapshot(request.Method, uri, body));
        return responder(request, body, Requests.Count);
    }
}

sealed class FakeGateway : IAmegoGateway
{
    public QueryResponse QueryResponse { get; set; } = null!;
    public int QueryCalls { get; private set; }
    public int OtherCalls { get; private set; }

    public Task<QueryResponse> QueryByInvoiceNumberAsync(string number, CancellationToken cancellationToken = default)
    {
        QueryCalls++;
        return Task.FromResult(QueryResponse);
    }

    public Task<QueryResponse> QueryByOrderIdAsync(string orderId, CancellationToken cancellationToken = default)
    {
        QueryCalls++;
        return Task.FromResult(QueryResponse);
    }

    public Task<IssueResponse> IssueAsync(IssueRequest request, CancellationToken cancellationToken = default)
    {
        OtherCalls++;
        throw new NotSupportedException();
    }

    public Task<StatusResponse> StatusAsync(IEnumerable<string> invoiceNumbers, CancellationToken cancellationToken = default)
    {
        OtherCalls++;
        throw new NotSupportedException();
    }

    public Task<BanResponse> QueryBanAsync(IEnumerable<string> bans, CancellationToken cancellationToken = default)
    {
        OtherCalls++;
        throw new NotSupportedException();
    }

    public Task<byte[]> DownloadInvoicePdfAsync(string invoiceNumber, int downloadStyle, CancellationToken cancellationToken = default)
    {
        OtherCalls++;
        throw new NotSupportedException();
    }
}

sealed class TestProtector : ISecretProtector
{
    private const string Prefix = "allowance-test:";
    public string Protect(ReadOnlySpan<byte> plaintext) => Prefix + Convert.ToBase64String(plaintext);
    public byte[] Unprotect(string ciphertext) => ciphertext.StartsWith(Prefix, StringComparison.Ordinal)
        ? Convert.FromBase64String(ciphertext[Prefix.Length..])
        : throw new InvalidDataException("invalid test secret");
}

sealed class TemporaryDirectory : IDisposable
{
    public TemporaryDirectory(string name)
    {
        Path = System.IO.Path.Combine(
            System.IO.Path.GetTempPath(),
            "CYInvoice-allowance-tests-" + name + "-" + Guid.NewGuid().ToString("N"));
        Directory.CreateDirectory(Path);
    }

    public string Path { get; }

    public void Dispose()
    {
        if (Directory.Exists(Path)) Directory.Delete(Path, recursive: true);
    }
}
