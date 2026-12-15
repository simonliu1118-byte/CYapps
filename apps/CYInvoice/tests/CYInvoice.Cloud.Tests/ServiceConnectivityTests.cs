using System.Net;
using System.Net.Http.Json;
using System.Text.Json;
using CYInvoice.Core;
using CYInvoice.Core.Amego;
using CYInvoice.Core.Cloud;
using CYInvoice.Core.Invoicing;
using CYInvoice.Core.Storage;

internal static class ServiceConnectivityTests
{
    public static async Task RunAsync()
    {
        await AggregateSyncAsync();
        await ApprovedUnclosedAndPermissionRoundAsync();
        await InvoiceVoidRoundAsync();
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
            settings.CloudBaseUrl,settings.CloudWorkspaceId,settings.CloudDeviceId,"identity_services","CYINVOICE","1.0.3",
            CyIdGateway.TokenDigest(repository.Settings.CloudDeviceToken(settings))));
        repository.Settings.MarkCloudEmployeeAuthorityReady(settings);
        repository.Settings.Save(settings);
        var settingsBefore = File.ReadAllText(Path.Combine(repository.DataDirectory, "settings.json"));
        foreach (var ame in new[] { true, false })
        foreach (var cloud in new[] { true, false })
        {
            services.Amego = ame;
            services.Cloud = cloud;
            var state = await repository.Connections.CheckAsync();
            Check(state.AmegoAvailable == ame && state.CloudAvailable == cloud && state.CloudRequired
                && state.BlockAll == (!ame && !cloud) && state.UsesExistingFallback == (ame && !cloud),
                "four independent service states");
        }
        Check(File.ReadAllText(Path.Combine(repository.DataDirectory, "settings.json")) == settingsBefore,
            "availability checks never change Workspace, Device, Token or mode");

        services.Amego = true;
        services.Cloud = false;
        var cache = repository.CloudEmployees;
        services.Amego = false;
        var record = new InvoiceRecord { Id = "retained", Source = "手動", OrderId = "M20261010001",
            Environment = Environments.Test, InvoiceNumber = "AA12345678", InvoiceState = InvoiceStates.Opened,
            Delivery = InvoiceService.DeliveryPaper, Amount = 100 };
        repository.Invoices.Append(record);
        repository.BuyerNames.RememberAfterSuccessfulInvoice("12345675", true, "", "Synthetic Buyer", true);
        var before = JsonSerializer.Serialize(repository.Invoices.LoadOrCreate());
        var gateway = new Gateway();
        var invoices = new InvoiceService(repository, (_, _) => gateway);
        var draft = new InvoiceDraft { OrderId = "M20261010002", TotalAmount = 100,
            Items = { new InvoiceItem { Description = "商品", Quantity = 1, UnitPrice = 100, Amount = 100 } } };
        await ThrowsAsync<ServiceConnectionException>(() => invoices.IssueManualWithLookupAsync(draft, new()));
        await ThrowsAsync<ServiceConnectionException>(() => invoices.LookupBuyerNameAsync("12345675"));
        await ThrowsAsync<ServiceConnectionException>(() => invoices.RefreshAllAsync());
        await ThrowsAsync<ServiceConnectionException>(() => invoices.GetInvoicePdfAsync(record, 1));
        await ThrowsAsync<ServiceConnectionException>(() => new InvoiceDetailRefreshService(repository, (_, _) => gateway).RefreshAsync(record));
        await ThrowsAsync<ServiceConnectionException>(() => new InvoiceSyncService(repository, (_, _) => gateway).SyncRecentAsync());
        await ThrowsAsync<ServiceConnectionException>(() => new InvoiceVoidService(repository, (_, _) => gateway).VoidAsync(record, "退貨"));
        Check(gateway.Calls == 0 && JsonSerializer.Serialize(repository.Invoices.LoadOrCreate()) == before,
            "AMEGO outage makes zero business calls and preserves existing records without creating uncertain issuance");

        services.Cloud = true;
        Check(!(await repository.Connections.CheckAsync()).BlockAll, "Cloud-only recovery unlocks Cloud features");
        await ThrowsAsync<ServiceConnectionException>(() => invoices.IssueManualWithLookupAsync(draft, new()));
        services.Cloud = false;
        services.Amego = true;
        Check((await repository.Connections.CheckAsync()).UsesExistingFallback, "AMEGO-only recovery restores the original fallback state");
        await invoices.LookupBuyerNameFromApiAsync("12345675");
        Check(gateway.Calls == 1, "read-only user retry resumes; recovery never sends an invoice automatically");
        services.Cloud = true;
        services.Revoked = true;
        var denied = await repository.Connections.CheckAsync();
        Check(denied.CloudRejected && denied.BlockAll && !denied.UsesExistingFallback
            && cache.LoadState() is null, "known revoked Device blocks and clears subordinate authority cache");
        services.Cloud = false;
        Check((await repository.Connections.CheckAsync()).CloudRejected,
            "a subsequent 503 cannot turn a known Device denial into fallback");
        await ThrowsAsync<ServiceConnectionException>(() => invoices.LookupBuyerNameFromApiAsync("12345675"));
        services.Cloud = true;
        services.Revoked = false;
        Check(!(await repository.Connections.CheckAsync()).CloudRejected,
            "successful verification of the same Device clears the blocker without changing binding");
        Check(File.ReadAllText(Path.Combine(repository.DataDirectory, "settings.json")) == settingsBefore,
            "denial and recovery preserve Workspace, Device, Token and input settings");

        settings.CloudMode = CloudModes.LocalOnly;
        repository.Settings.Save(settings);
        services.CloudCalls = 0;
        foreach (var ame in new[] { false, true })
        {
            services.Amego = ame;
            var state = await repository.Connections.CheckAsync();
            Check(!state.CloudRequired && state.BlockAll == !ame, "pure Local blocks only until AMEGO recovers");
        }
        Check(services.CloudCalls == 0, "Local never probes nonexistent Cloud authority");
        using var cancelled = new CancellationTokenSource();
        cancelled.Cancel();
        await ThrowsAsync<OperationCanceledException>(() => repository.Connections.CheckAsync(cancelled.Token));
    }

    private static async Task InvoiceIssueRoundAsync(LocalRepository repository, ServiceConnectivity connection, Services services)
    {
        const string order = "SYNTHETIC-ORDER";
        var original = new IssueRequest { OrderId = order, TotalAmount = 105 };
        repository.Invoices.Append(new InvoiceRecord
        {
            Id = "local-issue", Environment = Environments.Test, SellerInvoice = AmegoDefaults.TestInvoice,
            OrderId = order, ApiOrderId = order, InvoiceState = InvoiceStates.Unknown,
            ExtensionData = new() { ["pending_f0401"] = JsonSerializer.SerializeToElement(
                new { Request = original, Sent = DateTimeOffset.UtcNow.AddMinutes(-3), QueryOnly = false }) },
        });
        var store = new InvoiceSyncIssueStore(repository.DataDirectory);
        store.Record("test|12345678", "", "OTHER", InvoiceSyncIssueTypes.AmbiguousMatch, "PRIVATE_TEXT", DateTimeOffset.UtcNow);
        object Result(string status, object[] rows) => new
        {
            ok=true, device=new {workspaceId="ws_services",deviceId="dev_services",status="active",workspaceStatus="active"},
            binding=new {provider="CYID",workspaceId="ws_services",identityWorkspaceId="identity_services",applicationId="CYINVOICE",consumerVersion="1.0.3"},
            permissions=new {ok=true,invalidated=Array.Empty<string>()},
            invoiceIssues=new {rows,outcomes=new[]{new {id="local-issue",orderId=order,state=status,code=3040101,reason="fixture"}}}
        };
        services.Reply = Result("processing", [new { kind="unknown_issue",orderId=order,invoiceNumber="",computer="PC-A",
            state="processing",created=DateTimeOffset.UtcNow.ToUnixTimeMilliseconds() }]);
        var gateway = new Gateway();
        await new InvoiceSyncService(repository, (_, _) => gateway).SyncRecentAsync();
        Check(gateway.Calls == 0, "cloud mode leaves unresolved orders to the worker");
        Check((await connection.CheckAsync()).CloudAvailable,"report accepted");
        var report = services.Report;
        Check(report.GetProperty("attempts")[0].GetProperty("data").GetString()==JsonSerializer.Serialize(original),
            "original f0401 sent verbatim");
        Check(report.GetProperty("repairs").GetArrayLength()==1 && !report.GetRawText().Contains("PRIVATE_TEXT"),
            "maintenance report omits local error");
        Check(new InvoiceWorkQueue(repository).Load().UploadIssues.Any(i=>i.SourceComputer=="PC-A" && i.Message=="雲端查明中"),
            "active cloud issue is visible");
        services.Reply = Result("failed", []);
        Check((await connection.CheckAsync()).CloudAvailable,"failure sync");
        Check(!services.Report.TryGetProperty("repairs",out _) &&
            !services.Report.GetProperty("attempts")[0].TryGetProperty("data",out _),"acknowledged data is not resent");
        var record = repository.Invoices.LoadOrCreate().Single(i=>i.Id=="local-issue");
        Check(record.InvoiceState==InvoiceStates.Failed && record.ErrorMessage=="光貿回覆 3040101：fixture" &&
            record.ExtensionData?.ContainsKey("pending_f0401")!=true,"definitive failure retires original");
        store.ResolveMatching("test|12345678","","OTHER",DateTimeOffset.UtcNow,InvoiceSyncIssueTypes.AmbiguousMatch);
        Check((await connection.CheckAsync()).CloudAvailable && services.Report.GetProperty("repairs").GetArrayLength()==0,
            "clear repaired list");
        Check(!new InvoiceWorkQueue(repository).Load().UploadIssues.Any(i=>i.SourceComputer!=null),"closed rows disappear");
    }

    private static async Task AggregateSyncAsync()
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
            settings.CloudBaseUrl,settings.CloudWorkspaceId,settings.CloudDeviceId,"identity_services","CYINVOICE","1.0.3",
            CyIdGateway.TokenDigest(repository.Settings.CloudDeviceToken(settings))));
        repository.Settings.MarkCloudEmployeeAuthorityReady(settings);
        repository.Settings.Save(settings);
        var connection = new ServiceConnectivity(repository.Settings, http, repository.CloudEmployees.Clear,
            builtInCache: repository.CloudEmployees, baseDirectory: temporary.Path);
        settings.ProductionInvoice="12345675";
        repository.Settings.Save(settings);
        await InvoiceIssueRoundAsync(repository, connection, services);
        var issueStore=new InvoiceSyncIssueStore(repository.DataDirectory);
        issueStore.ApplyCloudAllowance("test|12345678","application_production","issue","processing","open","");
        issueStore.ApplyCloudAllowance("test|12345678","different_application","issue","processing","open","");
        services.Reply=new {
            ok=true, device=new {workspaceId="ws_services",deviceId="dev_services",status="active",workspaceStatus="active"},
            binding=new {provider="CYID",workspaceId="ws_services",identityWorkspaceId="identity_services",applicationId="CYINVOICE",consumerVersion="1.0.3"},
            permissions=new {ok=true,invalidated=Array.Empty<string>()},
            allowances=new[] {
                new {application_id="application_production",operation="issue",environment="production",execution_state="processing",status="open",last_error=""},
                new {application_id="application_test",operation="issue",environment="test",execution_state="processing",status="open",last_error=""}
            }
        };
        Check((await connection.CheckAsync()).CloudAvailable,"mixed environments synchronize on one Device");
        Check(issueStore.Unresolved("prod|12345675").Single().OrderId=="application_production",
            "production projection uses production account despite selected test environment");
        var testIds=issueStore.Unresolved("test|12345678").Select(i=>i.OrderId).ToHashSet();
        Check(testIds.SetEquals(new[]{"application_test","different_application"}),
            "repair only exact misclassified application and preserve unrelated operations");
        services.Reply = new {
            ok=true,
            device=new {workspaceId="ws_services",deviceId="dev_services",status="active",workspaceStatus="active"},
            binding=new {provider="CYID",workspaceId="ws_services",identityWorkspaceId="identity_services",applicationId="CYINVOICE",consumerVersion="1.0.3"},
            permissions=new {ok=true,invalidated=Array.Empty<string>()},
            allowances=new[] {
                new {application_id="application_test",operation="issue",environment="test",execution_state="completed",status="withdrawn",last_error=""}
            },
            unclosedAllowances=Enumerable.Range(0,31).SelectMany(i => new[] {
                new {application_id=$"application_new_{i}",operation="issue",environment="test",execution_state="processing",status="open",last_error=""},
                new {application_id=$"application_void_{i}",operation="void",environment="test",execution_state="processing",status="open",last_error=""}
            }).Cast<object>().Append(new {application_id="application_problem_new",operation="issue",environment="test",
                execution_state="problem",status="open",last_error="SIMULATED_APPROVAL_FAILURE",
                approvalProblem=new {label="核准未完成",step="向光貿查詢原發票",reason="請先確認光貿連線。",next="由任一主管重新核准。"}})
        };
        services.CloudCalls=0;
        services.CloudRelease = new(TaskCreationOptions.RunContinuationsAsynchronously);
        var periodic = connection.CheckAsync();
        var opened = connection.CheckAsync();
        var refreshed = connection.CheckAsync();
        Check(services.CloudCalls == 1 && services.SelectedEnvironment == "test",
            "the window and manual refresh join the same in-flight runtime round");
        services.CloudRelease.SetResult();
        services.CloudRelease=null;
        var shared = await Task.WhenAll(periodic, opened, refreshed);
        Check(shared.All(result => ReferenceEquals(result,shared[0])) && shared[0].CloudAvailable,
            "overlapping checks receive one successful result");
        var projected = new InvoiceWorkQueue(repository).Load();
        Check(projected.ProcessingIssues.Count == 63 && projected.ProcessingIssues.All(issue=>issue.OrderId!="application_test"),
            "one round imports all 62 open applications and resolves only the returned ID");
        var problem = projected.UploadIssues.Single(issue=>issue.OrderId=="application_problem_new");
        Check(problem.Message.Contains("向光貿查詢原發票") && !problem.Message.Contains("待查證"),
            "unseen preapproval problems appear in Upload Issues with a friendly step");
        // System returns await an administrator: listed apart from open work, they stay in Upload Issues
        // until a later round carries no flag (acknowledged on any machine).
        services.Reply = new {
            ok=true,
            device=new {workspaceId="ws_services",deviceId="dev_services",status="active",workspaceStatus="active"},
            binding=new {provider="CYID",workspaceId="ws_services",identityWorkspaceId="identity_services",applicationId="CYINVOICE",consumerVersion="1.0.3"},
            permissions=new {ok=true,invalidated=Array.Empty<string>()},
            allowances=Array.Empty<object>(),
            unclosedAllowances=Array.Empty<object>(),
            pendingReturnAcknowledgements=new[] {
                new {application_id="application_system_return",operation="issue",environment="test",execution_state="completed",status="withdrawn",
                    last_error="AMEGO_4040171",originalInvoiceNumber="AA00000009",progress="光貿拒絕，系統已退回結案：光貿回覆 4040171",returnAcknowledgementRequired=true}
            }
        };
        await connection.CheckAsync();
        var awaiting = new InvoiceWorkQueue(repository).Load().UploadIssues.Single(issue=>issue.OrderId=="application_system_return");
        Check(awaiting.ResolvedUtc is null && awaiting.Message.Contains("光貿拒絕"),
            "an unacknowledged system return stays in Upload Issues with its reason");
        services.Reply = new {
            ok=true,
            device=new {workspaceId="ws_services",deviceId="dev_services",status="active",workspaceStatus="active"},
            binding=new {provider="CYID",workspaceId="ws_services",identityWorkspaceId="identity_services",applicationId="CYINVOICE",consumerVersion="1.0.3"},
            permissions=new {ok=true,invalidated=Array.Empty<string>()},
            allowances=new[] {
                new {application_id="application_system_return",operation="issue",environment="test",execution_state="completed",status="withdrawn",last_error="AMEGO_4040171"}
            },
            unclosedAllowances=Array.Empty<object>(),
            pendingReturnAcknowledgements=Array.Empty<object>()
        };
        await connection.CheckAsync();
        Check(new InvoiceWorkQueue(repository).Load().UploadIssues.All(issue=>issue.OrderId!="application_system_return"||issue.ResolvedUtc is not null),
            "an acknowledgement made elsewhere clears the problem on the next round");
        services.Reply=null;services.CloudCalls=0;services.Synchronizations.Clear();

        await connection.CheckAsync();
        Check(services.CloudCalls == 1 && services.Synchronizations.SequenceEqual(new[] { true }),
            "one startup request refreshes Device and CYID invalidation");
        await connection.CheckAsync();
        Check(services.Synchronizations.SequenceEqual(new[] { true, true }), "explicit checks include immediate permission confirmation without a second cooldown");
        await connection.CheckAsync();
        Check(services.Synchronizations.Last(), "60-second permission refresh uses the same aggregate route");
        services.Cloud = false;
        await connection.CheckAsync();
        services.Cloud = true;
        await connection.CheckAsync();
        Check(services.Synchronizations.Last(), "reconnect immediately refreshes authority without waiting another minute");
        services.HttpFailure = HttpStatusCode.NotFound;
        var unsupported = await connection.CheckAsync();
        Check(unsupported.UsesExistingFallback && unsupported.CloudProblem.Contains("雲端版本")
            && !LocalResetCoordinator.HasPendingReset(temporary.Path), "old Worker needs an additive upgrade and never resets the original installation");
        services.HttpFailure = HttpStatusCode.Unauthorized;
        Check((await connection.CheckAsync()).CloudRejected && !LocalResetCoordinator.HasPendingReset(temporary.Path),
            "unknown token is denial without authenticated revoke evidence");
        services.HttpFailure = null;
        Check(!(await connection.CheckAsync()).CloudRejected, "original Device recovers after successful current verification");
        services.Reply = new { ok = true };
        Check((await connection.CheckAsync()).CloudRejected && !LocalResetCoordinator.HasPendingReset(temporary.Path),
            "missing successful-response fields fail closed without authorizing wipe");
        services.Reply = new { ok = true, device = new { workspaceId = "ws_services", deviceId = "dev_other",
            status = "revoked", workspaceStatus = "active", revokedAt = "2026-10-10T00:00:00Z" } };
        Check((await connection.CheckAsync()).CloudRejected && !LocalResetCoordinator.HasPendingReset(temporary.Path),
            "revocation of a different Device cannot wipe this installation");
        services.Reply = new { ok = true, device = new { workspaceId = "ws_services", deviceId = "dev_services",
            status = "active", workspaceStatus = "disabled" } };
        Check((await connection.CheckAsync()).CloudRejected && !LocalResetCoordinator.HasPendingReset(temporary.Path),
            "Workspace disable blocks but does not authorize automatic wipe");
        services.Reply = new { ok = true, device = new { workspaceId = "ws_services", deviceId = "dev_services",
            status = "revoked", workspaceStatus = "active" } };
        Check((await connection.CheckAsync()).CloudRejected && !LocalResetCoordinator.HasPendingReset(temporary.Path),
            "incomplete revocation evidence never authorizes wipe");
        Directory.CreateDirectory(Path.Combine(temporary.Path, "Logs"));
        File.WriteAllText(Path.Combine(temporary.Path, "Logs", "test.log"), "synthetic log");
        services.Reply = new { ok = true, device = new { workspaceId = "ws_services", deviceId = "dev_services",
            status = "revoked", workspaceStatus = "active", revokedAt = "2026-10-10T00:00:00Z" } };
        Check((await connection.CheckAsync()).CloudRejected && LocalResetCoordinator.IsRevokedDeviceResetPending(temporary.Path)
            && File.Exists(Path.Combine(temporary.Path, "Logs", "test.log")), "explicit same-Device revoke persists recovery before shutdown or deletion");
    }

    private static object Round(object[] allowances, object[] unclosed, string[]? invalidated = null) => new {
        ok=true,
        device=new {workspaceId="ws_services",deviceId="dev_services",status="active",workspaceStatus="active"},
        binding=new {provider="CYID",workspaceId="ws_services",identityWorkspaceId="identity_services",applicationId="CYINVOICE",consumerVersion="1.0.3"},
        permissions=new {ok=true,invalidated=invalidated ?? Array.Empty<string>()},
        allowances,
        unclosedAllowances=unclosed
    };

    private static async Task ApprovedUnclosedAndPermissionRoundAsync()
    {
        using var temporary = new AuthorityTemporaryDirectory();
        var services = new Services();
        using var http = new HttpClient(services);
        var protector = new TestProtector();
        var repository = LocalRepository.Open(temporary.Path, protector, http);
        var settings = repository.Settings.LoadOrCreate();
        settings.CloudBaseUrl = "https://cloud.example.test/";
        settings.CloudWorkspaceId = "ws_services";
        settings.CloudDeviceId = "dev_services";
        repository.Settings.SetCloudDeviceToken(settings, "cydev_" + new string('a', 64));
        var binding = new CyIdBinding(settings.CloudBaseUrl,settings.CloudWorkspaceId,settings.CloudDeviceId,"identity_services","CYINVOICE","1.0.3",
            CyIdGateway.TokenDigest(repository.Settings.CloudDeviceToken(settings)));
        repository.Settings.ConfirmCyIdConfiguration(settings, binding);
        repository.Settings.MarkCloudEmployeeAuthorityReady(settings);
        repository.Settings.Save(settings);
        var connection = repository.Connections;
        // Same encrypted file the repository's connection reads for its authority round.
        var offline = new CyIdOfflineCache(repository.DataDirectory, protector);
        var staff = new AppPrincipal("emp_revoked","0007","Synthetic Staff","synthetic@example.invalid",AppRole.User,true,IdentityProviderKind.CyId,1)
            { WorkspaceId = "identity_services" };
        offline.Remember(binding, staff, "SyntheticPass1");
        var credentials = new IdentityAuthenticationRequest("0007", "SyntheticPass1");
        Check(offline.Authenticate(binding, credentials) is not null, "precondition: the offline proof exists");

        object Row(string id, string operation, string status, string state, string error = "") => new {
            application_id=id,operation,environment="test",status,execution_state=state,last_error=error};
        var processingIssue = Row("application_approved_proc","issue","approved","processing");
        var problemVoid = Row("void_approved_problem","void","approved","problem","AMEGO_UPLOAD_FAILED");

        // One synchronize call carries both permission invalidation and allowance projections.
        services.Reply = Round([], [processingIssue, problemVoid], ["emp_revoked"]);
        services.Synchronizations.Clear();
        Check((await connection.CheckAsync()).CloudAvailable, "round with approved unclosed rows succeeds");
        Check(services.Synchronizations.SequenceEqual(new[] { true }), "the round is a single synchronize call");
        Check(offline.Authenticate(binding, credentials) is null && offline.AuthorityChecks(binding).Length == 0,
            "the same round applied the permission invalidation to the offline proof");
        var queue = new InvoiceWorkQueue(repository).Load();
        Check(queue.ProcessingIssues.Any(i => i.OrderId == "application_approved_proc" && i.ResolvedUtc is null),
            "an approved processing row creates a processing issue on a machine that never saw it");
        Check(queue.UploadIssues.Any(i => i.OrderId == "void_approved_problem" && i.ResolvedUtc is null),
            "an approved problem row creates a problem issue on a machine that never saw it");

        // A completed projection resolves the processing issue; the unclosed list no longer holds it.
        services.Reply = Round([Row("application_approved_proc","issue","approved","completed"),
            Row("void_approved_problem","void","approved","completed")], []);
        await connection.CheckAsync();
        queue = new InvoiceWorkQueue(repository).Load();
        Check(queue.ProcessingIssues.All(i => i.OrderId != "application_approved_proc"), "a completed projection resolves the processing issue");
        Check(queue.UploadIssues.All(i => i.OrderId != "void_approved_problem" || i.ResolvedUtc is not null),
            "a completed projection resolves the problem issue");

        // A stale unclosed row (read just before completion) must not reopen finished work, with or
        // without a completed historical projection in the same response.
        services.Reply = Round([], [processingIssue, problemVoid]);
        await connection.CheckAsync();
        services.Reply = Round([Row("application_approved_proc","issue","approved","completed")], [processingIssue]);
        await connection.CheckAsync();
        queue = new InvoiceWorkQueue(repository).Load();
        Check(queue.ProcessingIssues.All(i => i.OrderId != "application_approved_proc"),
            "an approved unclosed row arriving after a completed projection does not reopen it");
        Check(queue.UploadIssues.All(i => i.OrderId != "void_approved_problem" || i.ResolvedUtc is not null),
            "a stale approved problem row does not reopen a completed void");

        // Returned (withdrawn) work is final too.
        services.Reply = Round([Row("application_approved_returned","issue","withdrawn","completed")], []);
        await connection.CheckAsync();
        services.Reply = Round([], [Row("application_approved_returned","issue","approved","processing")]);
        await connection.CheckAsync();
        Check(new InvoiceWorkQueue(repository).Load().ProcessingIssues.All(i => i.OrderId != "application_approved_returned"),
            "an approved unclosed row does not reopen a returned application");

        // Approved rows must be unfinished: a completed approved row in the unclosed list is invalid.
        services.Reply = Round([], [Row("application_bad_unclosed","issue","approved","completed")]);
        Check(!(await connection.CheckAsync()).CloudAvailable, "an approved completed row in the unclosed list is rejected");
    }

    private static object VoidRow(string id, string status, string state, string number, string error = "", string progress = "", bool acknowledge = false) => new {
        application_id = id, operation = "invoice_void", environment = "test", status, execution_state = state, last_error = error,
        originalInvoiceNumber = number, progress, returnAcknowledgementRequired = acknowledge };

    private static object VoidRound(object[] allowances, object[] unclosed, object[]? pendingReturns = null) => new {
        ok = true,
        device = new { workspaceId = "ws_services", deviceId = "dev_services", status = "active", workspaceStatus = "active" },
        binding = new { provider = "CYID", workspaceId = "ws_services", identityWorkspaceId = "identity_services", applicationId = "CYINVOICE", consumerVersion = "1.0.3" },
        permissions = new { ok = true, invalidated = Array.Empty<string>() },
        allowances, unclosedAllowances = unclosed, pendingReturnAcknowledgements = pendingReturns ?? [],
        allowanceCursors = new { issue = "", @void = "", invoiceVoid = "" }
    };

    private static async Task InvoiceVoidRoundAsync()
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
        repository.Settings.ConfirmCyIdConfiguration(settings, new CyIdBinding(settings.CloudBaseUrl, settings.CloudWorkspaceId, settings.CloudDeviceId,
            "identity_services", "CYINVOICE", "1.0.3", CyIdGateway.TokenDigest(repository.Settings.CloudDeviceToken(settings))));
        repository.Settings.MarkCloudEmployeeAuthorityReady(settings);
        repository.Settings.Save(settings);
        var connection = repository.Connections;
        var store = new InvoiceSyncIssueStore(repository.DataDirectory);
        const string account = "test|12345678";

        // A computer that never saw the request imports it from the shared Cloud state.
        services.Reply = VoidRound([], [VoidRow("invoicevoid_remote_open", "open", "processing", "AA00000001", progress: "待主管核准")]);
        Check((await connection.CheckAsync()).CloudAvailable, "round with an invoice void succeeds");
        var queue = new InvoiceWorkQueue(repository).Load();
        var open = queue.ProcessingIssues.Single(i => i.OrderId == "invoicevoid_remote_open");
        Check(open.IssueType == "cloud_invoice_void_processing" && open.Message == "待主管核准", "an open request made elsewhere appears as a processing issue");
        var voidNumber = new InvoiceRecord { Id = "gate_a", InvoiceNumber = "AA00000001", Environment = Environments.Test, SellerInvoice = AmegoDefaults.TestInvoice };
        Check(InvoiceActionGate.For(voidNumber, store, account) is { VoidBlocked: true, AllowanceBlocked: true, VoidButtonText: "作廢處理中" },
            "the synced request disables 作廢 and 折讓 for that invoice only");
        Check(!InvoiceActionGate.For(new InvoiceRecord { Id = "gate_b", InvoiceNumber = "AA00000009" }, store, account).VoidBlocked, "other invoices stay available");

        services.Reply = VoidRound([], [VoidRow("invoicevoid_remote_open", "approved", "processing", "AA00000001", progress: "已核准，正在向光貿作廢")]);
        await connection.CheckAsync();
        Check(new InvoiceWorkQueue(repository).Load().ProcessingIssues.Single(i => i.OrderId == "invoicevoid_remote_open").Message == "已核准，正在向光貿作廢", "approved processing progress");

        services.Reply = VoidRound([], [VoidRow("invoicevoid_remote_open", "approved", "problem", "AA00000001", "AMEGO_UPLOAD_FAILED", "上傳財政部失敗")]);
        await connection.CheckAsync();
        queue = new InvoiceWorkQueue(repository).Load();
        Check(queue.UploadIssues.Any(i => i.OrderId == "invoicevoid_remote_open" && i.IssueType == "cloud_invoice_void_problem" && i.ResolvedUtc is null) &&
            queue.ProcessingIssues.All(i => i.OrderId != "invoicevoid_remote_open"), "91 / upload failure is an upload problem");

        // Completion resolves the issue; this machine re-reads AMEGO and only then clears its marker.
        var marked = new InvoiceRecord { Id = "marked_invoice", InvoiceNumber = "AA00000002", Environment = Environments.Test, SellerInvoice = AmegoDefaults.TestInvoice,
            InvoiceState = InvoiceStates.Opened, UploadStatus = UploadStatuses.Complete, OrderId = "SYNTHETIC_ORDER", ApiOrderId = "SYNTHETIC_ORDER", InvoiceDate = "2026/12/10",
            InvoiceTime = "14:00:00", Amount = 100, Items = [], ExtensionData = new Dictionary<string, JsonElement>() };
        marked.ExtensionData[CloudInvoiceVoidPending.Key] = JsonSerializer.SerializeToElement(new {
            ApplicationId = "invoicevoid_mine_done", WorkspaceId = "ws_services", DeviceId = "dev_services", Environment = "test",
            InvoiceNumber = "AA00000002", CreatedAtUtc = DateTimeOffset.UtcNow });
        repository.Invoices.Append(marked);
        Check(CloudInvoiceVoidPending.Has(repository.Invoices.LoadOrCreate().Single()), "precondition: marker persisted");
        repository.Connections.AfterInvoiceVoidSync = token => new CloudInvoiceVoidCompletion(repository,
            new InvoiceDetailRefreshService(repository, (_, _) => new VoidedGateway())).RefreshCompletedAsync(token);
        services.Reply = VoidRound([VoidRow("invoicevoid_remote_open", "approved", "completed", "AA00000001"),
            VoidRow("invoicevoid_mine_done", "approved", "completed", "AA00000002")], []);
        await connection.CheckAsync();
        Check(store.Unresolved(account).All(i => i.OrderId is not ("invoicevoid_remote_open" or "invoicevoid_mine_done")), "completion resolves both issues");
        var refreshed = repository.Invoices.LoadOrCreate().Single(r => r.Id == "marked_invoice");
        Check(refreshed.InvoiceState == InvoiceStates.Voided && !CloudInvoiceVoidPending.Has(refreshed), "local state came from AMEGO and the marker is cleared");
        Check(!InvoiceActionGate.For(voidNumber, store, account).VoidBlocked, "completed requests no longer block");

        // A stale unclosed row must not reopen a completed request.
        services.Reply = VoidRound([], [VoidRow("invoicevoid_remote_open", "approved", "processing", "AA00000001")]);
        await connection.CheckAsync();
        Check(store.Unresolved(account).All(i => i.OrderId != "invoicevoid_remote_open"), "completed stays completed");

        // A system return waits for an administrator, then clears on every machine.
        services.Reply = VoidRound([], [], [VoidRow("invoicevoid_returned", "withdrawn", "completed", "AA00000003",
            "AMEGO_3050141", "光貿拒絕，系統已退回結案：此發票已有折讓，須先作廢折讓", acknowledge: true)]);
        await connection.CheckAsync();
        var returned = new InvoiceWorkQueue(repository).Load().UploadIssues.Single(i => i.OrderId == "invoicevoid_returned");
        Check(returned.ResolvedUtc is null && returned.Message.Contains("此發票已有折讓，須先作廢折讓") && returned.IssueType == "cloud_invoice_void_problem",
            "a system return stays in upload problems with its reason");
        Check(!InvoiceActionGate.For(new InvoiceRecord { Id = "gate_c", InvoiceNumber = "AA00000003" }, store, account).VoidBlocked,
            "a returned request releases the invoice at once");
        services.Reply = VoidRound([VoidRow("invoicevoid_returned", "withdrawn", "completed", "AA00000003")], []);
        await connection.CheckAsync();
        Check(store.Unresolved(account).All(i => i.OrderId != "invoicevoid_returned"), "acknowledged elsewhere clears it here");

        // Withdrawn by a manager on another machine resolves a pending request.
        services.Reply = VoidRound([], [VoidRow("invoicevoid_withdrawn", "open", "processing", "AA00000004")]);
        await connection.CheckAsync();
        services.Reply = VoidRound([VoidRow("invoicevoid_withdrawn", "withdrawn", "completed", "AA00000004")], []);
        await connection.CheckAsync();
        Check(store.Unresolved(account).All(i => i.OrderId != "invoicevoid_withdrawn"), "withdrawn resolves the request");
    }

    private sealed class VoidedGateway : IAmegoGateway
    {
        public Task<QueryResponse> QueryByInvoiceNumberAsync(string id, CancellationToken token = default)
        {
            using var products = JsonDocument.Parse("[]");
            return Task.FromResult(new QueryResponse(0, "", new QueryResult(id, "A0401", UploadStatuses.Complete, "20261210", "140000", "", "消費者",
                "95", "5", "100", "", "", "", "", 1789790000, "SYNTHETIC_ORDER", 1789790000, products.RootElement.Clone(), 1, true) { AllowanceSummaryPresent = true }));
        }
        private static Task<T> Unexpected<T>() => throw new InvalidOperationException("Unexpected business call");
        public Task<IssueResponse> IssueAsync(IssueRequest request, CancellationToken token = default) => Unexpected<IssueResponse>();
        public Task<VoidResponse> VoidAsync(VoidRequest request, CancellationToken token = default) => Unexpected<VoidResponse>();
        public Task<QueryResponse> QueryByOrderIdAsync(string id, CancellationToken token = default) => Unexpected<QueryResponse>();
        public Task<StatusResponse> StatusAsync(IEnumerable<string> ids, CancellationToken token = default) => Unexpected<StatusResponse>();
        public Task<byte[]> DownloadInvoicePdfAsync(string id, int style, CancellationToken token = default) => Unexpected<byte[]>();
        public Task<BanResponse> QueryBanAsync(IEnumerable<string> bans, CancellationToken token = default) => Unexpected<BanResponse>();
    }

    private static void Check(bool value, string message) { if (!value) throw new InvalidOperationException(message); }
    private static async Task ThrowsAsync<T>(Func<Task> work) where T : Exception
    {
        try { await work(); } catch (T) { return; }
        throw new InvalidOperationException($"Expected {typeof(T).Name}");
    }

    private sealed class Services : HttpMessageHandler
    {
        public bool Amego { get; set; } = true;
        public bool Cloud { get; set; } = true;
        public bool Revoked { get; set; }
        public int CloudCalls { get; set; }
        public object? Reply { get; set; }
        public HttpStatusCode? HttpFailure { get; set; }
        public List<bool> Synchronizations { get; } = [];
        public JsonElement Report { get; private set; }
        public string? SelectedEnvironment { get; private set; }
        public TaskCompletionSource? CloudRelease { get; set; }
        protected override Task<HttpResponseMessage> SendAsync(HttpRequestMessage request, CancellationToken cancellationToken)
        {
            cancellationToken.ThrowIfCancellationRequested();
            if (request.RequestUri!.AbsolutePath == "/json/time")
                return Task.FromResult(new HttpResponseMessage(Amego ? HttpStatusCode.OK : HttpStatusCode.ServiceUnavailable)
                    { Content = JsonContent.Create(new { timestamp = 1791626400 }) });
            Check(request.Method == HttpMethod.Post && request.RequestUri.AbsolutePath == "/v1/runtime/sync", "only the aggregate route is used");
            using var body = JsonDocument.Parse(request.Content!.ReadAsStringAsync(cancellationToken).GetAwaiter().GetResult());
            if (body.RootElement.TryGetProperty("invoiceIssues",out var report)) Report=report.Clone();
            Synchronizations.Add(body.RootElement.GetProperty("synchronize").GetBoolean());
            if (body.RootElement.TryGetProperty("allowanceEnvironment", out var selected))
                SelectedEnvironment = selected.GetString();
            CloudCalls++;
            if (HttpFailure is { } failure) return Task.FromResult(new HttpResponseMessage(failure)
                { Content = JsonContent.Create(new { ok = false }) });
            if (Reply is { } reply) return RespondAsync(reply, CloudRelease?.Task, cancellationToken);
            if (!Cloud) return Task.FromResult(new HttpResponseMessage(HttpStatusCode.ServiceUnavailable)
                { Content = JsonContent.Create(new { ok = false, error = new { code = "STORAGE_UNAVAILABLE" } }) });
            if (Revoked) return Task.FromResult(new HttpResponseMessage(HttpStatusCode.Forbidden)
                { Content = JsonContent.Create(new { ok = false, error = new { code = "DEVICE_REVOKED" } }) });
            return Task.FromResult(new HttpResponseMessage(HttpStatusCode.OK) { Content = JsonContent.Create(new {
                ok = true, device = new { workspaceId = "ws_services", deviceId = "dev_services", status = "active", workspaceStatus = "active" },
                binding = new { provider = "CYID", workspaceId = "ws_services", identityWorkspaceId="identity_services", applicationId="CYINVOICE", consumerVersion="1.0.3" }, permissions = new { ok = true, invalidated=Array.Empty<string>() } }) });
        }

        private static async Task<HttpResponseMessage> RespondAsync(object reply, Task? release, CancellationToken cancellationToken)
        {
            if (release is not null) await release.WaitAsync(cancellationToken);
            return new HttpResponseMessage(HttpStatusCode.OK) { Content = JsonContent.Create(reply) };
        }
    }

    private sealed class Gateway : IAmegoGateway
    {
        public Task<InvoiceListResponse> ListInvoicesAsync(DateOnly startDate, DateOnly endDate, int page = 1,
            int limit = 500, CancellationToken cancellationToken = default) =>
            Task.FromResult(new InvoiceListResponse(0, "", 1, 1, 0, []));
        public int Calls { get; private set; }
        private Task<T> Unexpected<T>() { Calls++; throw new InvalidOperationException("Unexpected business call"); }
        public Task<IssueResponse> IssueAsync(IssueRequest request, CancellationToken token = default) => Unexpected<IssueResponse>();
        public Task<QueryResponse> QueryByOrderIdAsync(string id, CancellationToken token = default) => Unexpected<QueryResponse>();
        public Task<QueryResponse> QueryByInvoiceNumberAsync(string id, CancellationToken token = default) => Unexpected<QueryResponse>();
        public Task<StatusResponse> StatusAsync(IEnumerable<string> ids, CancellationToken token = default) => Unexpected<StatusResponse>();
        public Task<byte[]> DownloadInvoicePdfAsync(string id, int style, CancellationToken token = default) => Unexpected<byte[]>();
        public Task<BanResponse> QueryBanAsync(IEnumerable<string> bans, CancellationToken token = default)
        { Calls++; return Task.FromResult(new BanResponse(0, "", [new BanResult("12345675", "Synthetic Buyer")])); }
    }
}
