using System.Net;
using System.Net.Http.Json;
using System.Text.Json;
using CYInvoice.Core.Cloud;
using CYInvoice.Core.Storage;

internal static class AllowanceDiagnosticsTests
{
    public static async Task RunAsync()
    {
        VerifyTerminalProjection();
        VerifySystemReturnStaysUntilAcknowledged();
        using var temp=new AuthorityTemporaryDirectory();
        var data=Path.Combine(temp.Path,"Data");Directory.CreateDirectory(data);SqliteBootstrapper.EnsureMigrated(data);
        File.WriteAllText(Path.Combine(temp.Path,"VERSION"),"3.1.44");File.WriteAllText(Path.Combine(temp.Path,"BUILD"),"1");
        var log=IssueDiagnosticLog.LogDirectory(data);
        Check(log==Path.Combine(temp.Path,"log"),"log must be beside Data/EXE");
        using var handler=new Handler();using var http=new HttpClient(handler);
        var api=new CloudAllowanceClient(http,new Uri("https://example.invalid/"),"cydev_"+new string('a',64),data);
        Check((await api.ListAsync("1234","SYNTHETIC_PASSWORD",limit:1)).Count==1,"real nonempty seven-field contract");
        handler.Mode="error";
        try {await api.ApproveOperationAsync(new("application_synthetic_log","issue","open",1,[],"",""),"1234","SYNTHETIC_PASSWORD");throw new Exception("Expected error");}
        catch(CloudApiException error) {
            Check(error.Code=="ALLOWANCE_APPROVAL_READBACK_REQUIRED"&&error.Data["CloudStage"]?.ToString()=="approval_save_started","preserve safe error/stage");
        }
        handler.Mode="timeout";
        try {await api.ApproveOperationAsync(new("application_synthetic_log","issue","open",1,[],"",""),"1234","SYNTHETIC_PASSWORD");throw new Exception("Expected timeout");}
        catch(TaskCanceledException) { }
        Check(handler.Approvals==2,"each explicit approval exactly once; no retry");
        handler.Mode="detail-error";
        try { await api.OpenOperationAsync("application_synthetic_log",false,"1234","SYNTHETIC_PASSWORD");throw new Exception("Expected detail failure"); }
        catch(CloudApiException error) {
            Check(error.Data["CloudStage"]?.ToString()=="detail_official_invoice_query","detail phase survives transport");
            Check(error.Data["OfficialQuery"] is CloudOfficialQueryDiagnostic {
                Endpoint:"invoice_query",Phase:"request",FailureKind:"tls",ErrorName:"TypeError",
                TransportCode:null,ElapsedMs:1090,ResponseReceived:false,HttpStatus:null,ProviderCode:null},
                "only allowlisted provider diagnostic fields survive");
            IssueDiagnosticLog.Record(data,999,"manager_detail_failed","cloud_allowance_issue_processing",error:error);
        }
        var detailLog=File.ReadAllText(Path.Combine(log,"issue-999.jsonl"));
        Check(detailLog.Contains("detail_official_invoice_query")&&detailLog.Contains("OfficialQuery")&&
            detailLog.Contains("1090")&&!detailLog.Contains("SYNTHETIC_BUYER_SECRET"),"single-issue export retains safe detail diagnostics");
        handler.Mode="detail-invalid-diagnostic";
        try { await api.OpenOperationAsync("application_synthetic_log",false,"1234","SYNTHETIC_PASSWORD");throw new Exception("Expected detail failure"); }
        catch(CloudApiException error) { Check(error.Data["OfficialQuery"] is null,"reject an unrecognized diagnostic endpoint"); }
        Check(handler.Approvals==2,"reading details never approves");
        handler.Mode="diagnostics";
        await api.ReadOperationDiagnosticsToLogAsync("application_synthetic_log",false,"1234","SYNTHETIC_PASSWORD",maxPages:1);
        Check(handler.Diagnostics==1,"automatic failure diagnostics are a single bounded page");
        var text=string.Join("\n",Directory.EnumerateFiles(log,"cloud-*.jsonl").Select(File.ReadAllText));
        foreach(var line in text.Split('\n',StringSplitOptions.RemoveEmptyEntries)) {
            using var doc=JsonDocument.Parse(line);Check(doc.RootElement.GetProperty("requestId").GetString()!.Length>0,"request correlation");
        }
        Check(text.Contains("approval_save_started")&&text.Contains("ALLOWANCE_APPROVAL_READBACK_REQUIRED")&&
            text.Contains("ALLOWANCE_APPROVAL_SOURCE_INVALID")&&text.Contains("elapsedMs")&&text.Contains("TaskCanceledException")&&text.Contains("server_event")&&text.Contains("\"build\":1"),"stages, errors and timing survive");
        Check(text.Contains("detail_official_invoice_query")&&text.Contains("\"FailureKind\":\"tls\""),"daily log carries the official-query evidence");
        Check(!text.Contains("SYNTHETIC_PASSWORD")&&!text.Contains("SYNTHETIC_BUYER_SECRET")&&!text.Contains("cydev_"),"never record credentials or raw response");
        var store=new InvoiceSyncIssueStore(data);
        store.ApplyCloudAllowance("test|12345678","application_synthetic_log","issue","processing","open","",originalInvoiceNumber:"AA00000001",originalOrderId:"SYNTHETIC_ORDER");
        var issue=store.Unresolved("test|12345678").Single();store.UpdateMessage(issue.Id,"presentation changed");
        Check(store.CloudProjection(issue.AccountKey,issue.OrderId)?.Status=="open","status is independent of presentation");
        store.ApplyCloudAllowance(issue.AccountKey,issue.OrderId,"issue","problem","open","SYNTHETIC_ERROR");
        Check(store.Unresolved(issue.AccountKey).Single().IssueType=="cloud_allowance_issue_problem"&&
            store.CloudProjection(issue.AccountKey,issue.OrderId)?.OriginalInvoiceNumber=="AA00000001","failure classification retains identity");
        // Old issue files remain exportable, without moving or rewriting them.
        var legacy=Path.Combine(data,"Logs","IssueDiagnostics");Directory.CreateDirectory(legacy);
        File.WriteAllText(Path.Combine(legacy,issue.Id+".jsonl"),"{\"AtUtc\":\"2026-10-28T00:00:00Z\",\"Stage\":\"old_evidence\",\"IssueType\":\"sync_issue\",\"Code\":\"0\"}");
        Check(IssueDiagnosticLog.Export(data,issue).Contains("old_evidence"),"legacy evidence remains read-only accessible");
        using var blocked=new AuthorityTemporaryDirectory();var blockedData=Path.Combine(blocked.Path,"Data");Directory.CreateDirectory(blockedData);
        File.WriteAllText(Path.Combine(blocked.Path,"log"),"blocked");
        handler.Mode="ok";var blockedApi=new CloudAllowanceClient(http,new Uri("https://example.invalid/"),"cydev_"+new string('a',64),blockedData);
        Check((await blockedApi.ListAsync("1234","SYNTHETIC_PASSWORD",limit:1)).Count==1&&blockedApi.DiagnosticWriteProblem.Length>0,
            "log failure is visible without changing confirmed business response");
        // Rotation is local-only, bounded; issue evidence is never removed by daily HTTP cleanup.
        var day=DateTime.UtcNow.ToString("yyyyMMdd");var current=Path.Combine(log,"cloud-"+day+".jsonl");
        using(var stream=new FileStream(current,FileMode.Open,FileAccess.Write)){stream.SetLength(4*1024*1024);}
        Check(IssueDiagnosticLog.RecordCloud(data,"status","rotation","synthetic_request"),"rotation succeeds");
        Check(File.Exists(Path.Combine(log,"cloud-"+day+"-previous.jsonl")),"bounded previous segment retained");
    }
    private static void VerifyTerminalProjection()
    {
        using var temp=new AuthorityTemporaryDirectory();
        var data=Path.Combine(temp.Path,"Data");Directory.CreateDirectory(data);
        const string pendingKey="cyinvoice_pending_v32_cloud_allowance";
        var id="application_marker_test";
        CYInvoice.Core.InvoiceRecord Record(string recordId,string seller)=>new() {
            Id=recordId,OrderId=recordId,InvoiceState=CYInvoice.Core.InvoiceStates.Opened,
            Environment=CYInvoice.Core.Environments.Test,SellerInvoice=seller,InvoiceNumber="AA00000001",Amount=1050,
            ExtensionData=new() {
                [pendingKey]=JsonSerializer.SerializeToElement(new{ApplicationId=id,TemplateSha256=new string('a',64)}),
                ["unrelated"]=JsonSerializer.SerializeToElement("preserve"),
            },
        };
        var invoice=Record("marker-one","12345678");
        var other=Record("marker-other","87654321");
        var invoices=new InvoiceStore(data);invoices.Save([invoice,other]);
        var store=new InvoiceSyncIssueStore(data);
        var account=invoice.Environment+"|"+invoice.SellerInvoice;
        store.ApplyCloudAllowance(account,id,"issue","problem","unknown","timeout",originalInvoiceNumber:invoice.InvoiceNumber);
        invoices.RefreshExtensionData(invoice);
        Check(CloudAllowanceSubmissionService.HasPending(invoice),"Unknown withdrawal never unlocks an invoice");
        store.ApplyCloudAllowance(account,id,"void","completed","withdrawn","");
        invoices.RefreshExtensionData(invoice);
        Check(CloudAllowanceSubmissionService.HasPending(invoice),"Void terminal state cannot unlock an issue application");
        store.ApplyCloudAllowance(account,id,"issue","completed","withdrawn","");
        invoices.RefreshExtensionData(invoice);invoices.RefreshExtensionData(other);
        Check(!CloudAllowanceSubmissionService.HasPending(invoice)&&CloudAllowanceSubmissionService.HasPending(other),"Confirmed return immediately clears only exact account/application");
        Check(invoice.Amount==1050&&invoice.ExtensionData!["unrelated"].GetString()=="preserve","Projection preserves all financial and unrelated metadata");
        invoice.ExtensionData![pendingKey]=JsonSerializer.SerializeToElement(new{ApplicationId="application_newer",TemplateSha256=new string('b',64)});
        invoices.Save([invoice,other]);
        store.ApplyCloudAllowance(account,id,"issue","completed","withdrawn","");
        invoices.RefreshExtensionData(invoice);
        Check(CloudAllowanceSubmissionService.PendingApplicationId(invoice)=="application_newer","Old terminal response cannot clear a newer application");
    }
    // A system return-and-close keeps its invoice unlocked but stays an open problem until acknowledged.
    private static void VerifySystemReturnStaysUntilAcknowledged()
    {
        using var temp=new AuthorityTemporaryDirectory();
        var data=Path.Combine(temp.Path,"Data");Directory.CreateDirectory(data);
        const string pendingKey="cyinvoice_pending_v32_cloud_allowance";
        const string id="application_system_return";
        var invoice=new CYInvoice.Core.InvoiceRecord {
            Id="marker-system",OrderId="marker-system",InvoiceState=CYInvoice.Core.InvoiceStates.Opened,
            Environment=CYInvoice.Core.Environments.Test,SellerInvoice="12345678",InvoiceNumber="AA00000001",Amount=1050,
            ExtensionData=new() {[pendingKey]=JsonSerializer.SerializeToElement(new{ApplicationId=id,TemplateSha256=new string('a',64)})},
        };
        var invoices=new InvoiceStore(data);invoices.Save([invoice]);
        var store=new InvoiceSyncIssueStore(data);
        var account="test|12345678";
        const string progress="光貿拒絕，系統已退回結案：光貿回覆 4040171：折讓金額已大於原發票開立金額";
        store.ApplyCloudAllowance(account,id,"issue","completed","withdrawn","AMEGO_4040171",originalInvoiceNumber:invoice.InvoiceNumber,
            progress:progress,returnAcknowledgementRequired:true);
        invoices.RefreshExtensionData(invoice);
        Check(!CloudAllowanceSubmissionService.HasPending(invoice),"System return releases the invoice lock immediately");
        var open=store.Unresolved(account).Single();
        Check(open.OrderId==id&&open.IssueType=="cloud_allowance_issue_problem"&&open.Message==progress,"System return stays as a problem with the reason");
        Check(store.CloudProjection(account,id)!.ReturnAcknowledgementRequired,"Projection remembers the acknowledgement is pending");
        store.ApplyCloudAllowance(account,id,"issue","completed","withdrawn","AMEGO_4040171",progress:progress,returnAcknowledgementRequired:true);
        Check(store.Unresolved(account).Count==1,"Repeated sync does not duplicate the problem");
        // Acknowledged on any machine: the plain withdrawn projection resolves it.
        store.ApplyCloudAllowance(account,id,"issue","completed","withdrawn","AMEGO_4040171");
        Check(store.Unresolved(account).Count==0&&!store.CloudProjection(account,id)!.ReturnAcknowledgementRequired,"Acknowledged return resolves");
        // A manual return (no flag) disappears at once, as before.
        store.ApplyCloudAllowance(account,"application_manual_return","issue","completed","withdrawn","");
        Check(store.Unresolved(account).Count==0,"Manual return never stays");
        // A stale flagged reply after the acknowledgement does not leave a permanent problem.
        store.ApplyCloudAllowance(account,id,"issue","completed","withdrawn","AMEGO_4040171",progress:progress,returnAcknowledgementRequired:true);
        store.ApplyCloudAllowance(account,id,"issue","completed","withdrawn","AMEGO_4040171");
        Check(store.Unresolved(account).Count==0,"Next sync resolves a reopened return");
        // Void operations behave the same way.
        store.ApplyCloudAllowance(account,"void_system_return","void","completed","withdrawn","AMEGO_4050135",progress:progress,returnAcknowledgementRequired:true);
        Check(store.Unresolved(account).Single().IssueType=="cloud_allowance_void_problem","System void return stays as a void problem");
        store.ApplyCloudAllowance(account,"void_system_return","void","completed","withdrawn","AMEGO_4050135");
        Check(store.Unresolved(account).Count==0,"Acknowledged void return resolves");
    }
    private static void Check(bool value,string message){if(!value)throw new InvalidOperationException(message);}
    private sealed class Handler:HttpMessageHandler
    {
        public string Mode="ok";public int Approvals;public int Diagnostics;
        protected override Task<HttpResponseMessage> SendAsync(HttpRequestMessage request,CancellationToken token)
        {
            if(request.RequestUri!.AbsolutePath.EndsWith("/approve"))Approvals++;
            if(Mode=="timeout")return Task.FromException<HttpResponseMessage>(new TaskCanceledException("SYNTHETIC_PASSWORD must never be logged"));
            if(Mode.StartsWith("detail-",StringComparison.Ordinal))
                return Task.FromResult(new HttpResponseMessage(HttpStatusCode.Conflict){Content=JsonContent.Create(new {
                    ok=false,error=new {code="OFFICIAL_QUERY_UNAVAILABLE",stage="detail_official_invoice_query",officialQuery=new {
                        endpoint=Mode=="detail-error"?"invoice_query":"SYNTHETIC_BUYER_SECRET",phase="request",failureKind="tls",errorName="TypeError",
                        transportCode="SYNTHETIC_BUYER_SECRET",elapsedMs=1090,responseReceived=false,httpStatus=(int?)null,providerCode=(int?)null,
                        message="SYNTHETIC_PASSWORD",stack="SYNTHETIC_BUYER_SECRET"
                    }}
                })});
            if(Mode=="diagnostics") {
                Diagnostics++;
                return Task.FromResult(new HttpResponseMessage(HttpStatusCode.OK){Content=JsonContent.Create(new {
                    ok=true,applicationId="application_synthetic_log",hasMore=true,nextEventId=1,
                    events=new[]{new {stage="approval_save_started",request_id="synthetic_server",error_code="ALLOWANCE_APPROVAL_READBACK_REQUIRED",
                        http_status=409,response_received=1,attempt=1,provider_code=0,recorded_at="2026-10-28T00:00:00Z",privatePayload="SYNTHETIC_BUYER_SECRET"}}
                })});
            }
            object body=Mode=="error"?new {ok=false,error=new {code="ALLOWANCE_APPROVAL_READBACK_REQUIRED",stage="approval_save_started",causeCode="ALLOWANCE_APPROVAL_SOURCE_INVALID",diagnosticSaved=false},privatePayload="SYNTHETIC_BUYER_SECRET"}:
                new {ok=true,items=new[]{new {applicationId="application_synthetic_log",status="open",revision=1,requestedGross="105",environment="test",updatedAt="2026-10-28T00:00:00Z",executionState="processing"}}};
            return Task.FromResult(new HttpResponseMessage(Mode=="error"?HttpStatusCode.Conflict:HttpStatusCode.OK){Content=JsonContent.Create(body)});
        }
    }
}
