using System.Globalization;
using System.Text.Json;
using CYInvoice.Core.Amego;
using CYInvoice.Core.Storage;

namespace CYInvoice.Core.Invoicing;

public sealed record InvoiceSyncResult(
    int RemoteCount,
    int Inserted,
    int Updated,
    int Unchanged,
    int Queried,
    IReadOnlyList<string> Problems);

internal sealed class AllowanceSyncLimitExceededException(string message) : IOException(message);

internal sealed record PendingIssue(IssueRequest Request, DateTimeOffset Sent, bool QueryOnly = false)
{
    internal const string Key = "pending_f0401";
}

public sealed class InvoiceSyncService
{
    private readonly LocalRepository repository;
    private readonly InvoiceSyncRepository syncRepository;
    private readonly InvoiceSyncIssueStore issueStore;
    private readonly Func<string, string, IAmegoGateway> gatewayFactory;
    private readonly Func<DateTimeOffset> now;

    public InvoiceSyncService(
        LocalRepository repository,
        Func<string, string, IAmegoGateway>? gatewayFactory = null,
        Func<DateTimeOffset>? now = null)
    {
        this.repository = repository ?? throw new ArgumentNullException(nameof(repository));
        syncRepository = new InvoiceSyncRepository(repository.DataDirectory);
        issueStore = new InvoiceSyncIssueStore(repository.DataDirectory);
        this.gatewayFactory = gatewayFactory ?? ((invoice, appKey) => new AmegoClient(invoice, appKey));
        this.now = now ?? (() => DateTimeOffset.Now);
    }

    internal static DateOnly RecentRangeStart(DateOnly today) => today.AddDays(-2);

    public async Task<InvoiceSyncResult> SyncRecentAsync(CancellationToken cancellationToken = default)
    {
        var today = DateOnly.FromDateTime(now().DateTime);
        return await SyncRangeAsync(RecentRangeStart(today), today, cancellationToken).ConfigureAwait(false);
    }

    internal async Task<InvoiceSyncResult> SyncRangeAsync(
        DateOnly startDate,
        DateOnly endDate,
        CancellationToken cancellationToken = default)
    {
        if (startDate > endDate) throw new ArgumentOutOfRangeException(nameof(startDate));
        await repository.Connections.RequireAmegoAsync(cancellationToken).ConfigureAwait(false);
        var account = CurrentAccount();
        var gateway = gatewayFactory(account.SellerInvoice, account.AppKey);
        if (account.Environment == Environments.Test)
        {
            var today = DateOnly.FromDateTime(now().DateTime);
            return await SyncListedAsync(gateway, account, RecentRangeStart(today), today, cancellationToken).ConfigureAwait(false);
        }
        return await SyncListedAsync(gateway, account, startDate, endDate, cancellationToken).ConfigureAwait(false);
    }

    // Once per day, discover newly created allowances from the official
    // creation-date list. A bounded invoice_query refresh also finds events
    // on retained invoices outside the recent invoice_list date window.
    // No financial mutation, inferred history, or bulk backfill.
    private sealed record AllowanceSyncCheckpoint(DateOnly Start, DateOnly End, int NextPage,
        bool Listed, List<string> Pending, DateOnly BudgetDay, int PagesUsed, int QueriesUsed);

    internal async Task<(int Queried, IReadOnlyList<string> Problems)> ReconcileRecentAllowanceEventsAsync(
        DateOnly today, CancellationToken cancellationToken = default)
    {
        const int pageLimit=3, pageSize=50, invoiceLimit=50;
        await repository.Connections.RequireAmegoAsync(cancellationToken).ConfigureAwait(false);
        var account=CurrentAccount(); var key=AccountKey(account);
        var state=new InvoiceSyncStateStore(repository.DataDirectory);
        const string scope="allowance-reconcile-checkpoint";
        var raw=state.Checkpoint(key,scope);
        var checkpoint=string.IsNullOrEmpty(raw)?null:JsonSerializer.Deserialize<AllowanceSyncCheckpoint>(raw);
        if(checkpoint is not null && (checkpoint.NextPage<1 || checkpoint.PagesUsed is <0 or >3 || checkpoint.QueriesUsed is <0 or >50 || checkpoint.Start>checkpoint.End || checkpoint.End>today))
            throw new InvalidDataException("折讓對帳游標不合法，已停止查詢，請保留診斷");
        if(checkpoint is null || checkpoint.Listed && checkpoint.Pending.Count==0 && checkpoint.BudgetDay!=today)
        {
            // Retain continuous creation-date coverage if a bounded backlog
            // takes more than three days. Never skip the intervening dates.
            var start=checkpoint is not null && checkpoint.End.AddDays(1)<today.AddDays(-2)?checkpoint.End.AddDays(1):today.AddDays(-2);
            checkpoint=new(start,start.AddDays(2)<today?start.AddDays(2):today,1,false,[],today,0,0);
        }
        if(checkpoint.BudgetDay!=today)checkpoint=checkpoint with{BudgetDay=today,PagesUsed=0,QueriesUsed=0};
        void Save()=>state.SaveCheckpoint(key,scope,JsonSerializer.Serialize(checkpoint));
        var owned = account.Environment == Environments.Test
            ? AccountRecords(account).Where(r => r.InvoiceState == InvoiceStates.Opened && IsInRange(r,RecentRangeStart(today),today) &&
                (r.RecordOrigin == RecordOrigins.Local || HasTestPrefixInRange(r.ApiOrderId,RecentRangeStart(today),today)))
                .Select(r => r.InvoiceNumber.Trim()).Where(n => n.Length != 0).ToHashSet(StringComparer.OrdinalIgnoreCase)
            : new HashSet<string>(StringComparer.OrdinalIgnoreCase);
        if (account.Environment == Environments.Test)
        {
            // Public allowance_list cannot establish ownership. Refresh only
            // retained operations, including discovery of their first allowance.
            checkpoint.Pending.RemoveAll(number => !owned.Contains(number));
            if (!checkpoint.Listed)
                foreach (var number in owned.Order(StringComparer.OrdinalIgnoreCase))
                    if (!checkpoint.Pending.Contains(number,StringComparer.OrdinalIgnoreCase)) checkpoint.Pending.Add(number);
            checkpoint=checkpoint with { Listed=true };
            Save();
        }
        var gateway=gatewayFactory(account.SellerInvoice,account.AppKey);
        var problems=new List<string>(); var queried=0;
        while(!checkpoint.Listed && checkpoint.PagesUsed<pageLimit)
        {
            cancellationToken.ThrowIfCancellationRequested();
            checkpoint=checkpoint with{PagesUsed=checkpoint.PagesUsed+1}; Save();
            var listed=await gateway.ListAllowancesAsync(checkpoint.Start,checkpoint.End,
                checkpoint.NextPage,pageSize,cancellationToken).ConfigureAwait(false);
            if(listed.Data.Count>pageSize)throw new InvalidDataException("官方折讓頁超過要求的50筆");
            foreach(var allowance in listed.Data)
            {
                if(allowance.OriginalInvoiceNumbers.Count==0)
                {
                    problems.Add(allowance.AllowanceNumber+": 官方折讓缺少原發票關聯");
                    continue;
                }
                foreach(var number in allowance.OriginalInvoiceNumbers)
                {
                    if(string.IsNullOrWhiteSpace(number))throw new InvalidDataException("官方折讓含空白原發票號碼");
                    if(!checkpoint.Pending.Contains(number.Trim(),StringComparer.OrdinalIgnoreCase))checkpoint.Pending.Add(number.Trim());
                }
            }
            checkpoint=checkpoint with {Listed=listed.PageTotal>0?checkpoint.NextPage>=listed.PageTotal:listed.Data.Count<pageSize,
                NextPage=checkpoint.NextPage+1}; Save();
        }
        var current=AccountRecords(account).Where(r=>r.InvoiceState!=InvoiceStates.Failed &&
            (account.Environment != Environments.Test || owned.Contains(r.InvoiceNumber.Trim())))
            .GroupBy(r=>r.InvoiceNumber.Trim(),StringComparer.OrdinalIgnoreCase)
            .ToDictionary(g=>g.Key,g=>g.ToArray(),StringComparer.OrdinalIgnoreCase);
        var refresh=new InvoiceDetailRefreshService(repository,(_,_)=>gateway,now);
        var visited=new HashSet<string>(StringComparer.OrdinalIgnoreCase);
        async Task QueryOriginal(string number,bool pending)
        {
            cancellationToken.ThrowIfCancellationRequested();
            checkpoint=checkpoint with{QueriesUsed=checkpoint.QueriesUsed+1}; Save();
            visited.Add(number); var success=false;
            try
            {
                InvoiceRecord record;
                if(!current.TryGetValue(number,out var matches))
                {
                    record=await RecoverMissingAllowanceOriginalAsync(gateway,account,number,cancellationToken).ConfigureAwait(false);
                    current[number]=[record];
                }
                else
                {
                    if(matches.Length!=1)throw new InvalidDataException("本機原發票有多筆相符紀錄");
                    record=await refresh.RefreshAsync(matches[0],cancellationToken).ConfigureAwait(false);
                }
                queried++; success=true;
                ResolveIssues(problems,key,new IssueIdentity(number,record.ApiOrderId),
                    InvoiceSyncIssueTypes.QueryFailed,InvoiceSyncIssueTypes.RemoteNotFound);
            }
            catch (OperationCanceledException diagnosticError1)when(cancellationToken.IsCancellationRequested)
        {
            CYInvoice.Core.Storage.IssueDiagnosticLog.RecordProblem(diagnosticError1,"InvoiceSyncService");throw;}
            catch (Exception error)
        {
            CYInvoice.Core.Storage.IssueDiagnosticLog.RecordProblem(error,"InvoiceSyncService");
                var absent=error is AmegoApiException{Code:71};
                if (absent && account.Environment == Environments.Test) return;
                var message=absent?"查無原發票（未建立本機紀錄）":"折讓原發票查回失敗："+error.Message;
                AddIssueProblem(problems,key,number,string.Empty,absent?InvoiceSyncIssueTypes.RemoteNotFound:InvoiceSyncIssueTypes.QueryFailed,message,error);
                problems.Add(number+": "+message);
            }
            finally
            {
                if(pending){checkpoint.Pending.RemoveAll(n=>string.Equals(n,number,StringComparison.OrdinalIgnoreCase));if(!success)checkpoint.Pending.Add(number);}
                Save();
            }
        }
        foreach(var number in checkpoint.Pending.ToArray())
        {
            if(checkpoint.QueriesUsed>=invoiceLimit)break;
            await QueryOriginal(number,true).ConfigureAwait(false);
        }
        // Old known allowances rotate using the unchanged LastChecked owner.
        foreach(var entry in current.Values.Where(g=>g.Length==1).Select(g=>g[0])
            .OrderBy(r=>r.LastChecked,StringComparer.Ordinal).ThenBy(r=>r.InvoiceNumber,StringComparer.OrdinalIgnoreCase))
        {
            if(checkpoint.QueriesUsed>=invoiceLimit)break;
            if(visited.Contains(entry.InvoiceNumber)||checkpoint.Pending.Contains(entry.InvoiceNumber))continue;
            if(InvoiceAllowanceMetadata.ReadOfficial(entry).Count==0)continue;
            await QueryOriginal(entry.InvoiceNumber,false).ConfigureAwait(false);
        }
        if(!checkpoint.Listed || checkpoint.Pending.Count>0)
            throw new AllowanceSyncLimitExceededException($"折讓對帳已保存進度：{checkpoint.Start:yyyy-MM-dd}～{checkpoint.End:yyyy-MM-dd}，下頁 {checkpoint.NextPage}，待查 {checkpoint.Pending.Count} 張；本日已用 {checkpoint.PagesUsed*50}/150 筆折讓頁容量、{checkpoint.QueriesUsed}/50 張原發票。今日停止，次日自動從原進度接續。" + (problems.Count==0?"":"；"+string.Join("；",problems)));
        return(queried,problems);
    }

    private async Task<InvoiceRecord> RecoverMissingAllowanceOriginalAsync(
        IAmegoGateway gateway, Account account, string invoiceNumber,
        CancellationToken cancellationToken)
    {
        if (account.Environment == Environments.Test)
            throw new InvalidOperationException("測試環境只查回既有開票作業，不由共用折讓清單補回未知發票。");
        var response = await gateway.QueryByInvoiceNumberAsync(invoiceNumber, cancellationToken)
            .ConfigureAwait(false);
        if (response.Code != 0 || response.Data is null)
            throw new InvalidDataException("invoice_query 未提供可驗證的正式發票資料");
        var query = response.Data;
        if (!string.Equals(query.InvoiceNumber.Trim(), invoiceNumber, StringComparison.OrdinalIgnoreCase))
            throw new InvalidDataException("官方查回的原發票號碼與折讓關聯號碼不同");
        if (query.InvoiceStatus != UploadStatuses.Complete ||
            query.OrderId.Trim().Length == 0 || query.TotalAmount.Trim().Length == 0 ||
            query.InvoiceDate.Trim().Length == 0 || query.InvoiceTime.Trim().Length == 0 ||
            query.ProductItems.ValueKind != JsonValueKind.Array)
            throw new InvalidDataException("官方原發票必要欄位不完整，未建立本機紀錄");

        var existing = AccountRecords(account).Where(record =>
            record.InvoiceState != InvoiceStates.Failed &&
            (string.Equals(record.InvoiceNumber.Trim(), invoiceNumber, StringComparison.OrdinalIgnoreCase) ||
             (query.OrderId.Trim().Length != 0 &&
              string.Equals(EffectiveOrderId(record), query.OrderId.Trim(), StringComparison.Ordinal))))
            .ToArray();
        if (existing.Length != 0)
            throw new InvalidDataException("原發票號碼或 OrderID 已有本機紀錄，停止自動補回避免重複");

        var restored = new InvoiceRecord
        {
            Id = "sync-" + Guid.NewGuid().ToString("N"),
            RecordOrigin = RecordOrigins.Sync,
            SellerInvoice = account.SellerInvoice,
            Environment = account.Environment,
            InvoiceNumber = invoiceNumber,
            Items = [],
        };
        ApplyQuery(restored, query, account);
        if (restored.Items.Count == 0 || restored.Amount <= 0)
            throw new InvalidDataException("官方原發票商品或金額不完整，未建立本機紀錄");
        cancellationToken.ThrowIfCancellationRequested();
        syncRepository.UpsertMany([restored], cancellationToken: cancellationToken);
        return restored;
    }

    private static bool HasTestPrefixInRange(string orderId, DateOnly start, DateOnly end)
    {
        for (var day = start; day <= end; day = day.AddDays(1))
            if (TestOrderIdPrefix.TryStripForDate(orderId, day, out _)) return true;
        return false;
    }

    private async Task<InvoiceSyncResult> SyncListedAsync(
        IAmegoGateway gateway,
        Account account,
        DateOnly startDate,
        DateOnly endDate,
        CancellationToken cancellationToken)
    {
        var accountKey = AccountKey(account);
        IReadOnlyList<InvoiceListItem> remote;
        try
        {
            var listed = await LoadAllPagesAsync(gateway, startDate, endDate, cancellationToken).ConfigureAwait(false);
            var known = account.Environment == Environments.Test
                ? AccountRecords(account).Where(r => r.RecordOrigin == RecordOrigins.Local && r.InvoiceState != InvoiceStates.Failed).ToArray()
                : [];
            // The existing daily CYInvoice namespace is the test-pool discovery
            // rule. Local evidence also preserves our legacy unprefixed operations.
            remote = account.Environment != Environments.Test ? listed : listed.Where(item =>
                HasTestPrefixInRange(item.OrderId, startDate, endDate) || known.Any(r =>
                (r.InvoiceNumber.Trim().Length != 0 && string.Equals(r.InvoiceNumber.Trim(), item.InvoiceNumber.Trim(), StringComparison.OrdinalIgnoreCase)) ||
                (r.ApiOrderId.Trim().Length != 0 && string.Equals(r.ApiOrderId.Trim(), item.OrderId.Trim(), StringComparison.Ordinal)))).ToArray();
        }
        catch (Exception error)
        {
            CYInvoice.Core.Storage.IssueDiagnosticLog.RecordProblem(error,"InvoiceSyncService");
            TryRecordIssue(accountKey, string.Empty, string.Empty, InvoiceSyncIssueTypes.InvoiceListFailed, error.Message);
            throw;
        }
        TryResolveAccountIssue(accountKey, InvoiceSyncIssueTypes.InvoiceListFailed);

        if (account.Environment == Environments.Test)
            TryResolveAccountIssue(accountKey, InvoiceSyncIssueTypes.RemoteNotFound);
        TryResolveAccountIssue(accountKey, InvoiceSyncIssueTypes.UnknownRemoteNotFound);
        var allLocal = repository.Invoices.LoadOrCreate();
        var initialSnapshot = InvoiceSyncRepository.Snapshot(allLocal);
        var local = allLocal.Where(record => BelongsToAccount(record, account)).ToList();
        var hasDuplicateRepair = false;
        var changes = new List<InvoiceRecord>();
        var invalidations = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
        var problems = new List<string>();
        var successfulQueries = new List<IssueIdentity>();
        var successfulReconciliations = new List<IssueIdentity>();
        var processedLocalIds = new HashSet<string>(StringComparer.Ordinal);
        var inserted = 0;
        var updated = 0;
        var unchanged = 0;
        var queried = 0;

        foreach (var item in remote)
        {
            cancellationToken.ThrowIfCancellationRequested();
            var invoiceNumber = item.InvoiceNumber.Trim();
            var apiOrderId = item.OrderId.Trim();
            if (invoiceNumber.Length == 0) continue;
            try
            {
                var duplicates = local.Where(record => record.InvoiceState != InvoiceStates.Failed &&
                    string.Equals(record.InvoiceNumber.Trim(), invoiceNumber, StringComparison.OrdinalIgnoreCase)).ToArray();
                QueryResult? repairQuery = null;
                if (duplicates.Length > 1)
                {
                    var failed = await ConfirmDuplicateAsync(gateway, local, duplicates, item, account, cancellationToken).ConfigureAwait(false);
                    repairQuery = failed.Query;
                    changes.Add(failed.Record);
                    processedLocalIds.Add(failed.Record.Id);
                    updated++;
                    hasDuplicateRepair = true;
                }
                var record = Match(local, item, account);
                // An order match in invoice_list is not proof of the original issue.
                // Let the order query below verify the original payload before changing it.
                if (record?.InvoiceState == InvoiceStates.Unknown) continue;
                var isNew = record is null;
                record ??= NewSyncedRecord(account, item);
                processedLocalIds.Add(record.Id);
                var before = Fingerprint(record);
                var summaryChanged = isNew || SummaryDiffers(record, item, account);
                ApplyList(record, item, account);
                var identity = Identity(record, item);
                successfulReconciliations.Add(identity);

                var pendingQueryIssue = issueStore.HasUnresolved(
                    accountKey,
                    identity.InvoiceNumber,
                    identity.OrderId,
                    InvoiceSyncIssueTypes.QueryFailed,
                    InvoiceSyncIssueTypes.RemoteNotFound,
                    InvoiceSyncIssueTypes.UnknownRemoteNotFound);
                if (repairQuery is not null || isNew || summaryChanged || record.Items.Count == 0 || pendingQueryIssue)
                {
                    try
                    {
                        var query = repairQuery ?? (await gateway.QueryByInvoiceNumberAsync(item.InvoiceNumber, cancellationToken).ConfigureAwait(false)).Data;
                        queried++;
                        ApplyQuery(record, query, account);
                        successfulQueries.Add(Identity(record, item));
                    }
                    catch (OperationCanceledException diagnosticError2) when (cancellationToken.IsCancellationRequested)
        {
            CYInvoice.Core.Storage.IssueDiagnosticLog.RecordProblem(diagnosticError2,"InvoiceSyncService"); throw; }
                    catch (AmegoApiException error) when (account.Environment == Environments.Test && error.Code == 71)
                    {
                        successfulQueries.Add(identity);
                    }
                    catch (Exception error)
                    {
                        IssueDiagnosticLog.RecordProblem(error, "InvoiceSyncService");
                        var issueType = error is AmegoApiException { Code: 71 }
                            ? InvoiceSyncIssueTypes.RemoteNotFound
                            : InvoiceSyncIssueTypes.QueryFailed;
                        AddIssueProblem(
                            problems,
                            accountKey,
                            identity.InvoiceNumber,
                            identity.OrderId,
                            issueType,
                            $"完整資料回查失敗：{error.Message}");
                        problems.Add($"{item.InvoiceNumber}: 完整資料回查失敗，已先保存清單資料：{error.Message}");
                    }
                }

                var after = Fingerprint(record);
                if (isNew)
                {
                    inserted++;
                    changes.Add(record);
                    local.Add(record);
                }
                else if (!string.Equals(before, after, StringComparison.Ordinal))
                {
                    updated++;
                    changes.Add(record);
                    invalidations.Add(record.InvoiceNumber);
                }
                else
                {
                    unchanged++;
                }
            }
            catch (OperationCanceledException diagnosticError3) when (cancellationToken.IsCancellationRequested)
        {
            CYInvoice.Core.Storage.IssueDiagnosticLog.RecordProblem(diagnosticError3,"InvoiceSyncService"); throw; }
            catch (AmbiguousInvoiceMatchException error)
        {
            CYInvoice.Core.Storage.IssueDiagnosticLog.RecordProblem(error,"InvoiceSyncService");
                AddIssueProblem(
                    problems,
                    accountKey,
                    invoiceNumber,
                    apiOrderId,
                    InvoiceSyncIssueTypes.AmbiguousMatch,
                    error.Message);
                problems.Add($"{invoiceNumber}: {error.Message}");
            }
            catch (Exception error)
        {
            CYInvoice.Core.Storage.IssueDiagnosticLog.RecordProblem(error,"InvoiceSyncService");
                AddIssueProblem(
                    problems,
                    accountKey,
                    invoiceNumber,
                    apiOrderId,
                    InvoiceSyncIssueTypes.ReconciliationFailed,
                    error.Message);
                problems.Add($"{item.InvoiceNumber}: 同步失敗：{error.Message}");
            }
        }

        var localOnly = repository.Settings.LoadOrCreate().CloudMode == CloudModes.LocalOnly;
        foreach (var record in local.Where(r => !processedLocalIds.Contains(r.Id) &&
                     (r.InvoiceState == InvoiceStates.Unknown ||
                      account.Environment == Environments.Test && r.InvoiceState == InvoiceStates.Changing && IsInRange(r, startDate, endDate))))
        {
            cancellationToken.ThrowIfCancellationRequested();
            if (record.ExtensionData?.ContainsKey("invoice_query_expired") == true) continue;
            // Cloud owns the attempt through completion. Once opened, the normal verified
            // order query below fills in the local invoice without issuing another f0401.
            if (!localOnly && record.ExtensionData?.TryGetValue(PendingIssue.Key, out var pending) == true &&
                (!pending.TryGetProperty("CloudState", out var state) || state.GetString() != "opened")) continue;
            var order = EffectiveOrderId(record);
            var identity = new IssueIdentity(record.InvoiceNumber.Trim(), order);
            try
            {
                queried++;
                var query = record.InvoiceState == InvoiceStates.Unknown || identity.InvoiceNumber.Length == 0
                    ? await gateway.QueryByOrderIdAsync(order, cancellationToken).ConfigureAwait(false)
                    : await gateway.QueryByInvoiceNumberAsync(identity.InvoiceNumber, cancellationToken).ConfigureAwait(false);
                if (record.ExtensionData?.ContainsKey(PendingIssue.Key) == true)
                    InvoiceService.VerifyStoredQueryResult(record, query.Data);
                ApplyQuery(record, query.Data, account);
                identity = new IssueIdentity(record.InvoiceNumber, order);
                successfulQueries.Add(identity);
                successfulReconciliations.Add(identity);
                updated++;
                changes.Add(record);
                invalidations.Add(record.InvoiceNumber);
            }
            catch (AmegoApiException error) when (record.InvoiceState == InvoiceStates.Unknown && error.Code == 51)
            {
                (record.ExtensionData ??= new())["invoice_query_expired"] = JsonSerializer.SerializeToElement(true);
                changes.Add(record);
                updated++;
                ResolveIssues(problems, accountKey, identity, InvoiceSyncIssueTypes.QueryFailed);
                AddIssueProblem(problems, accountKey, identity.InvoiceNumber, order,
                    InvoiceSyncIssueTypes.ReconciliationFailed, error.Message);
                problems.Add($"{order}: 請回報程式維修，{error.Message}");
            }
            catch (AmegoApiException error) when (error.Code == 71)
            {
                if (record.InvoiceState == InvoiceStates.Unknown)
                {
                    ResolveIssues(problems, accountKey, identity, InvoiceSyncIssueTypes.QueryFailed);
                    // Never reconstruct an old request from display fields. A listed invoice
                    // with a conflicting query is also not a safe candidate for a resend.
                    if (!localOnly || remote.Any(item => item.OrderId.Trim() == order)) continue;
                    var outcome = await RetryMissingAsync(gateway, record, order, cancellationToken).ConfigureAwait(false);
                    if (outcome == RetryOutcome.AccountError)
                        AddIssueProblem(problems, accountKey, "", order, InvoiceSyncIssueTypes.AccountError, record.ErrorMessage);
                    else if (outcome == RetryOutcome.Saved)
                    {
                        updated++;
                        successfulQueries.Add(identity);
                        if (record.InvoiceState == InvoiceStates.Failed)
                            problems.Add($"{order}：{record.ErrorMessage}");
                    }
                }
                else if (account.Environment == Environments.Production)
                    AddIssueProblem(problems, accountKey, identity.InvoiceNumber, order,
                        InvoiceSyncIssueTypes.RemoteNotFound, error.Message);
            }
            catch (OperationCanceledException) when (cancellationToken.IsCancellationRequested) { throw; }
            catch (Exception error)
            {
                var type = error is InvalidDataException ? InvoiceSyncIssueTypes.ReconciliationFailed : InvoiceSyncIssueTypes.QueryFailed;
                AddIssueProblem(problems, accountKey, identity.InvoiceNumber, order, type, error.Message);
                problems.Add($"{order}: 回查失敗：{error.Message}");
            }
        }

        try
        {
            syncRepository.UpsertMany(changes, hasDuplicateRepair ? initialSnapshot : null, cancellationToken);
        }
        catch (Exception error)
        {
            CYInvoice.Core.Storage.IssueDiagnosticLog.RecordProblem(error,"InvoiceSyncService");
            TryRecordIssue(accountKey, string.Empty, string.Empty, InvoiceSyncIssueTypes.LocalWriteFailed, error.Message);
            throw;
        }
        ResolveAccountIssue(problems, accountKey, InvoiceSyncIssueTypes.LocalWriteFailed);
        foreach (var identity in successfulReconciliations.Distinct())
        {
            ResolveIssues(
                problems,
                accountKey,
                identity,
                InvoiceSyncIssueTypes.AmbiguousMatch,
                InvoiceSyncIssueTypes.ReconciliationFailed);
        }
        foreach (var identity in successfulQueries.Distinct())
        {
            ResolveIssues(
                problems,
                accountKey,
                identity,
                InvoiceSyncIssueTypes.QueryFailed,
                InvoiceSyncIssueTypes.RemoteNotFound,
                InvoiceSyncIssueTypes.UnknownRemoteNotFound,
                InvoiceSyncIssueTypes.AccountError);
        }

        foreach (var number in invalidations)
            problems.AddRange(InvoiceCacheInvalidator.Invalidate(repository, account.Environment, number));
        return new InvoiceSyncResult(remote.Count, inserted, updated, unchanged, queried, problems);
    }

    private enum RetryOutcome { Pending, Saved, AccountError }

    private async Task<RetryOutcome> RetryMissingAsync(IAmegoGateway gateway, InvoiceRecord record,
        string order, CancellationToken cancellationToken)
    {
        var sent = now();
        if (record.ExtensionData?.TryGetValue(PendingIssue.Key, out var saved) != true ||
            saved.Deserialize<PendingIssue>() is not { QueryOnly: false } pending || pending.Request.OrderId != order ||
            sent - pending.Sent < TimeSpan.FromSeconds(120) ||
            !repository.Invoices.ReserveIssueRetry(record.Id, pending.Sent, sent))
            return RetryOutcome.Pending;

        IssueResponse response;
        try
        {
            response = await gateway.IssueAsync(pending.Request, cancellationToken).ConfigureAwait(false);
        }
        catch (AmegoApiException error)
        {
            response = new(error.Code, error.ApiMessage, "", 0, "");
        }
        catch (OperationCanceledException) when (cancellationToken.IsCancellationRequested) { throw; }
        catch (Exception error)
        {
            IssueDiagnosticLog.RecordProblem(error, "InvoiceSyncService");
            return RetryOutcome.Pending;
        }

        switch (response.Code)
        {
            case 0 when string.IsNullOrWhiteSpace(response.InvoiceNumber):
            case 10 or 18 or 21:
                return RetryOutcome.Pending;
            case 0:
                record.InvoiceNumber = response.InvoiceNumber.Trim();
                record.InvoiceState = InvoiceStates.Opened;
                record.ErrorMessage = "";
                if (response.InvoiceTime > 0)
                {
                    var issued = DateTimeOffset.FromUnixTimeSeconds(response.InvoiceTime).ToLocalTime();
                    record.InvoiceDate = issued.ToString("yyyy/MM/dd", CultureInfo.InvariantCulture);
                    record.InvoiceTime = issued.ToString("HH:mm:ss", CultureInfo.InvariantCulture);
                }
                break;
            case 3040171:
                // Keep the original evidence for a verified readback, never send this order again.
                record.ExtensionData[PendingIssue.Key] = JsonSerializer.SerializeToElement(
                    pending with { Sent = sent, QueryOnly = true });
                record.ErrorMessage = "光貿已有原訂單編號，等待回查";
                break;
            case >= 11 and <= 16 or 19 or 22:
                record.ErrorMessage = $"光貿帳號設定錯誤：{response.Code} {response.Message}";
                return RetryOutcome.AccountError;
            default:
                record.InvoiceState = InvoiceStates.Failed;
                record.ErrorMessage = $"光貿回覆 {response.Code}：{response.Message}";
                break;
        }
        if (record.InvoiceState != InvoiceStates.Unknown) record.ExtensionData.Remove(PendingIssue.Key);
        record.LastChecked = sent.ToString("yyyy/MM/dd HH:mm:ss", CultureInfo.InvariantCulture);
        // Save each definitive reply before proceeding to another order.
        syncRepository.UpsertMany([record]);
        return RetryOutcome.Saved;
    }

    private async Task<IReadOnlyList<InvoiceListItem>> LoadAllPagesAsync(
        IAmegoGateway gateway,
        DateOnly startDate,
        DateOnly endDate,
        CancellationToken cancellationToken)
    {
        const int limit = 500;
        const int maximumPages = 1000;
        var byInvoice = new Dictionary<string, InvoiceListItem>(StringComparer.OrdinalIgnoreCase);
        for (var page = 1; page <= maximumPages; page++)
        {
            var response = await gateway.ListInvoicesAsync(startDate, endDate, page, limit, cancellationToken).ConfigureAwait(false);
            foreach (var item in response.Data)
            {
                var number = item.InvoiceNumber.Trim();
                if (number.Length == 0) throw new InvalidDataException("invoice_list returned an empty invoice number");
                byInvoice[number] = item;
            }

            if (response.PageTotal > 0)
            {
                if (page >= response.PageTotal) break;
            }
            else if (response.Data.Count < limit)
            {
                break;
            }

            if (page == maximumPages) throw new InvalidDataException("invoice_list pagination exceeded safety limit");
        }
        return byInvoice.Values.ToArray();
    }

    private IEnumerable<InvoiceRecord> AccountRecords(Account account) =>
        repository.Invoices.LoadOrCreate().Where(record => BelongsToAccount(record, account));

    private static bool BelongsToAccount(InvoiceRecord record, Account account) =>
            string.Equals(record.Environment, account.Environment, StringComparison.Ordinal) &&
            (record.SellerInvoice.Trim().Length == 0 ||
             string.Equals(record.SellerInvoice.Trim(), account.SellerInvoice, StringComparison.Ordinal));

    private async Task<(InvoiceRecord Record, QueryResult Query)> ConfirmDuplicateAsync(
        IAmegoGateway gateway, IReadOnlyList<InvoiceRecord> local, InvoiceRecord[] duplicates,
        InvoiceListItem item, Account account, CancellationToken cancellationToken)
    {
        const string unsafeMessage = "重複成功的本機紀錄缺少一致的官方內容或送出先後證據，已保留原資料";
        if (duplicates.Length != 2 || item.OrderId.Trim().Length == 0 || item.CancelDate != 0 ||
            duplicates.Any(record => record.InvoiceState != InvoiceStates.Opened || record.RecordOrigin != RecordOrigins.Local ||
                record.SellerInvoice != account.SellerInvoice || record.Environment != account.Environment ||
                record.ExtensionData is { Count: > 0 } || record.ErrorMessage.Length != 0 ||
                record.ApiOrderId != item.OrderId.Trim() || record.OrderId != CanonicalOrderId(account, item.OrderId.Trim()) ||
                record.OriginalOrderId != record.OrderId || record.Items.Count == 0) ||
            local.Count(record => record.InvoiceState != InvoiceStates.Failed && EffectiveOrderId(record) == item.OrderId.Trim()) != 2)
            throw new AmbiguousInvoiceMatchException(unsafeMessage);

        // Persisted issue IDs carry UTC nanoseconds; SentAt corroborates chronology. UI/list order is irrelevant.
        var attempts = duplicates.Select(record => (Record: record, Stamp: IssueStamp(record.Id), Sent: IssueSentAt(record.SentAt)))
            .OrderBy(attempt => attempt.Stamp).ToArray();
        if (attempts.Any(attempt => attempt.Stamp is null || attempt.Sent is null) ||
            attempts[0].Stamp == attempts[1].Stamp || attempts[0].Sent > attempts[1].Sent ||
            Math.Abs((attempts[1].Stamp!.Value - attempts[0].Stamp!.Value) / 100 -
                (attempts[1].Sent!.Value - attempts[0].Sent!.Value).Ticks) >= TimeSpan.TicksPerSecond)
            throw new AmbiguousInvoiceMatchException(unsafeMessage);

        var response = await gateway.QueryByInvoiceNumberAsync(item.InvoiceNumber, cancellationToken).ConfigureAwait(false);
        var query = response.Data;
        if (response.Code != 0 || query is null ||
            !string.Equals(query.InvoiceNumber.Trim(), item.InvoiceNumber.Trim(), StringComparison.OrdinalIgnoreCase) ||
            query.OrderId.Trim() != item.OrderId.Trim() || query.CancelDate != 0 || query.VoidPending || query.Allowances.Count != 0 ||
            !query.DetailVatPresent || query.InvoiceDate.Trim().Length == 0 || query.InvoiceTime.Trim().Length == 0 ||
            query.TotalAmount.Trim().Length == 0 || query.BuyerIdentifier.Trim().Length == 0 || query.BuyerName.Trim().Length == 0 ||
            ParseItems(query.ProductItems) is not { Count: > 0 })
            throw new AmbiguousInvoiceMatchException(unsafeMessage);

        var original = attempts[0].Record;
        var extra = attempts[1].Record;
        var issued = IssueSentAt(JoinDateTime(NormalizeDate(query.InvoiceDate), NormalizeTime(query.InvoiceTime)));
        if (issued is null || issued < attempts[0].Sent || issued > attempts[1].Sent)
            throw new AmbiguousInvoiceMatchException(unsafeMessage);
        var official = JsonSerializer.Deserialize<InvoiceRecord>(JsonSerializer.Serialize(original))!;
        ApplyList(official, item, account);
        var listContent = DuplicateContent(official);
        ApplyQuery(official, query, account);
        if (DuplicateContent(original) != listContent || DuplicateContent(extra) != listContent ||
            DuplicateContent(official) != listContent || original.Source != extra.Source || original.Delivery != extra.Delivery)
            throw new AmbiguousInvoiceMatchException(unsafeMessage);

        cancellationToken.ThrowIfCancellationRequested();
        extra.InvoiceState = InvoiceStates.Failed;
        extra.InvoiceNumber = string.Empty;
        extra.UploadStatus = 0;
        extra.UploadStatusText = string.Empty;
        extra.ErrorMessage = "重複訂單開立失敗：光貿回查確認此發票屬於較早的送出紀錄；本次未另開發票。原資料已備份於 Data/RepairBackups。";
        extra.LastChecked = FormatDateTime(now());
        return (extra, query);
    }

    private static long? IssueStamp(string id)
    {
        var parts = id.Split('-');
        return parts.Length == 2 && parts[0].Length == 19 && parts[1].Length == 12 && parts[1].All(char.IsAsciiHexDigit) &&
            long.TryParse(parts[0], NumberStyles.None, CultureInfo.InvariantCulture, out var stamp) && stamp > 0
            ? stamp : null;
    }

    private static DateTime? IssueSentAt(string value) =>
        DateTime.TryParseExact(value, "yyyy/MM/dd HH:mm:ss", CultureInfo.InvariantCulture, DateTimeStyles.None, out var sent)
            ? sent : null;

    private static string DuplicateContent(InvoiceRecord record) => JsonSerializer.Serialize(new
    {
        Number = record.InvoiceNumber.Trim().ToUpperInvariant(), record.OrderId, record.ApiOrderId,
        Date = NormalizeDate(record.InvoiceDate), Time = NormalizeTime(record.InvoiceTime),
        record.BuyerIdentifier, record.BuyerName, record.Amount, record.MainRemark, record.DetailVat,
        record.CarrierType, record.CarrierId1, record.CarrierId2, record.NpoBan,
        Items = record.Items.Select(item => new
        {
            item.Description, Quantity = InvoiceCalculator.ItemDecimals(item).Quantity.ToString(), item.Unit,
            Price = InvoiceCalculator.ItemDecimals(item).UnitPrice.ToString(), item.TaxType,
            Amount = InvoiceCalculator.ItemDecimals(item).Amount.ToString(), item.Remark,
        }),
    });

    private static InvoiceRecord? Match(IReadOnlyList<InvoiceRecord> local, InvoiceListItem remote, Account account)
    {
        // A rejected issue attempt is not the official invoice, even when its OrderID matches.
        var candidates = local.Where(record => record.InvoiceState != InvoiceStates.Failed).ToArray();
        var number = remote.InvoiceNumber.Trim();
        var byNumber = candidates.Where(record =>
            string.Equals(record.InvoiceNumber.Trim(), number, StringComparison.OrdinalIgnoreCase)).ToArray();
        if (byNumber.Length > 1)
            throw new AmbiguousInvoiceMatchException($"同一發票號碼對到 {byNumber.Length} 筆本機紀錄，已停止自動更新");
        if (byNumber.Length == 1) return byNumber[0];

        var apiOrderId = remote.OrderId.Trim();
        if (apiOrderId.Length == 0) return null;
        var orderId = CanonicalOrderId(account, apiOrderId);
        var byOrder = candidates.Where(record =>
            string.Equals(record.ApiOrderId.Trim(), apiOrderId, StringComparison.Ordinal) ||
            string.Equals(record.OrderId.Trim(), orderId, StringComparison.Ordinal) ||
            string.Equals(record.OriginalOrderId.Trim(), orderId, StringComparison.Ordinal)).ToArray();
        if (byOrder.Length > 1)
            throw new AmbiguousInvoiceMatchException($"同一 OrderID 對到 {byOrder.Length} 筆本機紀錄，已停止自動更新");
        return byOrder.Length == 0 ? null : byOrder[0];
    }

    private InvoiceRecord NewSyncedRecord(Account account, InvoiceListItem item)
    {
        var apiOrderId = item.OrderId.Trim();
        if (apiOrderId.Length == 0) throw new InvalidDataException("光貿清單缺少 OrderID");
        var orderId = CanonicalOrderId(account, apiOrderId);
        var issuedAt = JoinDateTime(NormalizeDate(item.InvoiceDate), NormalizeTime(item.InvoiceTime));
        return new InvoiceRecord
        {
            Id = "sync-" + Guid.NewGuid().ToString("N"),
            SellerInvoice = account.SellerInvoice,
            Environment = account.Environment,
            RecordOrigin = RecordOrigins.Sync,
            OriginalOrderId = orderId,
            OrderId = orderId,
            ApiOrderId = apiOrderId,
            InvoiceNumber = item.InvoiceNumber.Trim(),
            InvoiceState = item.CancelDate == 0 ? InvoiceStates.Opened : InvoiceStates.Voided,
            SentAt = issuedAt,
            Items = [],
        };
    }

    private void ApplyList(InvoiceRecord record, InvoiceListItem item, Account account)
    {
        var apiOrderId = item.OrderId.Trim();
        if (apiOrderId.Length == 0) throw new InvalidDataException("光貿清單缺少 OrderID");
        var orderId = CanonicalOrderId(account, apiOrderId);
        record.SellerInvoice = account.SellerInvoice;
        record.Environment = account.Environment;
        if (record.RecordOrigin.Trim().Length == 0) record.RecordOrigin = RecordOrigins.Local;
        record.InvoiceNumber = item.InvoiceNumber.Trim();
        record.OrderId = orderId;
        record.ApiOrderId = apiOrderId;
        if (record.RecordOrigin == RecordOrigins.Sync || record.OriginalOrderId.Trim().Length == 0)
            record.OriginalOrderId = orderId;
        record.Source = InvoiceSourceInference.FromOrderId(orderId);
        InvoiceOfficialState.ApplyList(record, item.CancelDate);
        record.UploadStatus = item.InvoiceStatus;
        record.UploadStatusText = UploadStatusText(item.InvoiceStatus);
        record.ErrorMessage = string.Empty;
        record.InvoiceDate = NormalizeDate(item.InvoiceDate);
        record.InvoiceTime = NormalizeTime(item.InvoiceTime);
        if (record.SentAt.Trim().Length == 0) record.SentAt = JoinDateTime(record.InvoiceDate, record.InvoiceTime);
        record.LastChecked = FormatDateTime(now());
        record.BuyerIdentifier = item.BuyerIdentifier.Trim();
        record.BuyerName = item.BuyerName.Trim();
        record.Amount = Money(item.TotalAmount, "發票總額");
        record.CarrierType = item.CarrierType.Trim();
        record.CarrierId1 = item.CarrierId1.Trim();
        record.CarrierId2 = item.CarrierId2.Trim();
        record.NpoBan = item.NpoBan.Trim();
        record.MainRemark = item.MainRemark.Trim();
        record.Delivery = Delivery(record.CarrierType, record.NpoBan);
    }

    private void ApplyQuery(InvoiceRecord record, QueryResult query, Account account)
    {
        var number = query.InvoiceNumber.Trim();
        if (number.Length == 0) throw new InvalidDataException("invoice_query 缺少發票號碼");
        if (record.InvoiceNumber.Trim().Length != 0 &&
            !string.Equals(record.InvoiceNumber.Trim(), number, StringComparison.OrdinalIgnoreCase))
            throw new InvalidDataException("invoice_query 發票號碼與同步目標不符");

        record.SellerInvoice = account.SellerInvoice;
        record.Environment = account.Environment;
        record.InvoiceNumber = number;
        var apiOrderId = query.OrderId.Trim();
        if (apiOrderId.Length != 0)
        {
            var orderId = CanonicalOrderId(account, apiOrderId);
            record.OrderId = orderId;
            record.ApiOrderId = apiOrderId;
            if (record.RecordOrigin == RecordOrigins.Sync || record.OriginalOrderId.Trim().Length == 0)
                record.OriginalOrderId = orderId;
            record.Source = InvoiceSourceInference.FromOrderId(orderId);
        }
        InvoiceOfficialState.ApplyQuery(record, query);
        if (query.InvoiceStatus != 0)
        {
            record.UploadStatus = query.InvoiceStatus;
            record.UploadStatusText = UploadStatusText(query.InvoiceStatus);
        }
        if (query.InvoiceDate.Trim().Length != 0) record.InvoiceDate = NormalizeDate(query.InvoiceDate);
        if (query.InvoiceTime.Trim().Length != 0) record.InvoiceTime = NormalizeTime(query.InvoiceTime);
        if (record.SentAt.Trim().Length == 0) record.SentAt = JoinDateTime(record.InvoiceDate, record.InvoiceTime);
        if (query.BuyerIdentifier.Trim().Length != 0) record.BuyerIdentifier = query.BuyerIdentifier.Trim();
        if (query.BuyerName.Trim().Length != 0) record.BuyerName = query.BuyerName.Trim();
        if (query.TotalAmount.Trim().Length != 0) record.Amount = Money(query.TotalAmount, "invoice_query 發票總額");
        if (query.CarrierType.Trim().Length != 0 || record.CarrierType.Length == 0) record.CarrierType = query.CarrierType.Trim();
        if (query.CarrierId1.Trim().Length != 0 || record.CarrierId1.Length == 0) record.CarrierId1 = query.CarrierId1.Trim();
        if (query.CarrierId2.Trim().Length != 0 || record.CarrierId2.Length == 0) record.CarrierId2 = query.CarrierId2.Trim();
        if (query.NpoBan.Trim().Length != 0 || record.NpoBan.Length == 0) record.NpoBan = query.NpoBan.Trim();
        if (query.DetailVatPresent) record.DetailVat = query.DetailVat;
        var items = ParseItems(query.ProductItems);
        if (items is not null) record.Items = items;
        record.Delivery = Delivery(record.CarrierType, record.NpoBan);
        record.ErrorMessage = string.Empty;
        record.LastChecked = FormatDateTime(now());
    }

    private static List<InvoiceItem>? ParseItems(JsonElement value)
    {
        if (value.ValueKind is JsonValueKind.Undefined or JsonValueKind.Null) return null;
        if (value.ValueKind != JsonValueKind.Array) throw new InvalidDataException("invoice_query ProductItem 不是陣列");
        var items = new List<InvoiceItem>();
        foreach (var element in value.EnumerateArray())
        {
            if (element.ValueKind != JsonValueKind.Object) throw new InvalidDataException("invoice_query ProductItem 含非物件資料");
            var description = FirstText(element, "description", "Description");
            var quantityText = FirstScalar(element, "quantity", "Quantity");
            var unitPriceText = FirstScalar(element, "unit_price", "UnitPrice");
            var amountText = FirstScalar(element, "amount", "Amount");
            if (description.Length == 0 || quantityText.Length == 0 || unitPriceText.Length == 0 || amountText.Length == 0)
                throw new InvalidDataException("invoice_query ProductItem 缺少必要欄位");
            var quantity = FixedDecimal.Parse(quantityText);
            var unitPrice = FixedDecimal.Parse(unitPriceText);
            var amount = FixedDecimal.Parse(amountText);
            items.Add(new InvoiceItem
            {
                Description = description,
                Quantity = double.Parse(quantityText, NumberStyles.Float, CultureInfo.InvariantCulture),
                QuantityDecimal = quantity.ToString(),
                Unit = FirstText(element, "unit", "Unit"),
                UnitPrice = unitPrice.RoundInt64(),
                UnitPriceDecimal = unitPrice.ToString(),
                TaxType = FirstScalar(element, "tax_type", "TaxType") is { Length: > 0 } tax ? tax : "1",
                Amount = amount.RoundInt64(),
                AmountDecimal = amount.ToString(),
                Remark = FirstText(element, "remark", "Remark"),
                AllowSubtotalRounding = FixedDecimal.Multiply(quantity, unitPrice) != amount &&
                    FixedDecimal.Multiply(quantity, unitPrice).RoundInt64() == amount.RoundInt64(),
            });
        }
        return items;
    }

    private static bool SummaryDiffers(InvoiceRecord record, InvoiceListItem item, Account account)
    {
        var state = InvoiceOfficialState.ResolveList(record, item.CancelDate);
        var apiOrderId = item.OrderId.Trim();
        var orderId = CanonicalOrderId(account, apiOrderId);
        return !string.Equals(record.InvoiceNumber.Trim(), item.InvoiceNumber.Trim(), StringComparison.OrdinalIgnoreCase) ||
               !string.Equals(record.OrderId.Trim(), orderId, StringComparison.Ordinal) ||
               !string.Equals(record.ApiOrderId.Trim(), apiOrderId, StringComparison.Ordinal) ||
               !string.Equals(record.Source.Trim(), InvoiceSourceInference.FromOrderId(orderId), StringComparison.Ordinal) ||
               !string.Equals(record.InvoiceState, state, StringComparison.Ordinal) ||
               InvoiceOfficialMetadata.CancelDate(record) != item.CancelDate ||
               record.UploadStatus != item.InvoiceStatus ||
               !string.Equals(record.InvoiceDate, NormalizeDate(item.InvoiceDate), StringComparison.Ordinal) ||
               !string.Equals(record.InvoiceTime, NormalizeTime(item.InvoiceTime), StringComparison.Ordinal) ||
               !string.Equals(record.BuyerIdentifier.Trim(), item.BuyerIdentifier.Trim(), StringComparison.Ordinal) ||
               !string.Equals(record.BuyerName.Trim(), item.BuyerName.Trim(), StringComparison.Ordinal) ||
               record.Amount != Money(item.TotalAmount, "發票總額") ||
               !string.Equals(record.CarrierType.Trim(), item.CarrierType.Trim(), StringComparison.Ordinal) ||
               !string.Equals(record.CarrierId1.Trim(), item.CarrierId1.Trim(), StringComparison.Ordinal) ||
               !string.Equals(record.CarrierId2.Trim(), item.CarrierId2.Trim(), StringComparison.Ordinal) ||
               !string.Equals(record.NpoBan.Trim(), item.NpoBan.Trim(), StringComparison.Ordinal) ||
               !string.Equals(record.MainRemark.Trim(), item.MainRemark.Trim(), StringComparison.Ordinal);
    }

    private static string CanonicalOrderId(Account account, string apiOrderId) =>
        account.Environment == Environments.Test
            ? TestOrderIdPrefix.StripIfPresent(apiOrderId)
            : apiOrderId.Trim();

    private static string Fingerprint(InvoiceRecord record) => JsonSerializer.Serialize(new
    {
        record.SellerInvoice,
        record.Environment,
        record.Source,
        record.RecordOrigin,
        record.OriginalOrderId,
        record.OrderId,
        record.ApiOrderId,
        record.InvoiceNumber,
        record.InvoiceState,
        VoidPending = InvoiceVoidService.HasPendingMarker(record),
        CancelDate = InvoiceOfficialMetadata.CancelDate(record),
        record.CarrierType,
        record.CarrierId1,
        record.CarrierId2,
        record.NpoBan,
        record.Amount,
        record.Delivery,
        record.UploadStatus,
        record.UploadStatusText,
        record.InvoiceDate,
        record.InvoiceTime,
        record.BuyerIdentifier,
        record.BuyerName,
        record.MainRemark,
        record.DetailVat,
        record.Items,
        OfficialAllowanceSummaryPresent = InvoiceAllowanceMetadata.HasCompleteSummary(record),
        OfficialAllowances = InvoiceAllowanceMetadata.ReadOfficial(record),
    });

    private static bool IsInRange(InvoiceRecord record, DateOnly startDate, DateOnly endDate)
    {
        var text = record.InvoiceDate.Trim();
        if (text.Length == 0 && record.SentAt.Length >= 10) text = record.SentAt[..10];
        text = text.Replace("/", string.Empty, StringComparison.Ordinal).Replace("-", string.Empty, StringComparison.Ordinal);
        return DateOnly.TryParseExact(text, "yyyyMMdd", CultureInfo.InvariantCulture, DateTimeStyles.None, out var date) &&
               date >= startDate && date <= endDate;
    }

    private Account CurrentAccount()
    {
        var settings = repository.Settings.LoadOrCreate();
        if (settings.Environment == Environments.Test)
            return new Account(Environments.Test, AmegoDefaults.TestInvoice, AmegoDefaults.TestAppKey);
        var sellerInvoice = settings.ProductionInvoice.Trim();
        var appKey = repository.Settings.ProductionAppKey(settings).Trim();
        if (sellerInvoice.Length == 0 || appKey.Length == 0)
            throw new InvalidOperationException("正式環境尚未設定公司統編與 App Key");
        return new Account(Environments.Production, sellerInvoice, appKey);
    }

    private static string AccountKey(Account account) => account.Environment + "|" + account.SellerInvoice;

    private static IssueIdentity Identity(InvoiceRecord record, InvoiceListItem item) => new(
        record.InvoiceNumber.Trim().Length == 0 ? item.InvoiceNumber.Trim() : record.InvoiceNumber.Trim(),
        EffectiveOrderId(record).Length == 0 ? item.OrderId.Trim() : EffectiveOrderId(record));

    private void AddIssueProblem(
        List<string> problems,
        string accountKey,
        string invoiceNumber,
        string orderId,
        string issueType,
        string message, Exception? failure = null)
    {
        try
        {
            issueStore.Record(accountKey, invoiceNumber, orderId, issueType, message, now(), failure);
        }
        catch (Exception error)
        {
            CYInvoice.Core.Storage.IssueDiagnosticLog.RecordProblem(error,"InvoiceSyncService");
            problems.Add($"同步異常記錄保存失敗：{error.Message}");
        }
    }

    private void TryRecordIssue(
        string accountKey,
        string invoiceNumber,
        string orderId,
        string issueType,
        string message)
    {
        try { issueStore.Record(accountKey, invoiceNumber, orderId, issueType, message, now()); }
        catch (Exception diagnosticError4)
        {
            CYInvoice.Core.Storage.IssueDiagnosticLog.RecordProblem(diagnosticError4,"InvoiceSyncService"); }
    }

    private void ResolveIssues(
        List<string> problems,
        string accountKey,
        IssueIdentity identity,
        params string[] issueTypes)
    {
        try
        {
            issueStore.ResolveMatching(accountKey, identity.InvoiceNumber, identity.OrderId, now(), issueTypes);
        }
        catch (Exception error)
        {
            CYInvoice.Core.Storage.IssueDiagnosticLog.RecordProblem(error,"InvoiceSyncService");
            problems.Add($"同步異常解決狀態保存失敗：{error.Message}");
        }
    }

    private void ResolveAccountIssue(List<string> problems, string accountKey, string issueType)
    {
        try { issueStore.ResolveAccountType(accountKey, issueType, now()); }
        catch (Exception error)
        {
            CYInvoice.Core.Storage.IssueDiagnosticLog.RecordProblem(error,"InvoiceSyncService"); problems.Add($"同步異常解決狀態保存失敗：{error.Message}"); }
    }

    private void TryResolveAccountIssue(string accountKey, string issueType)
    {
        try { issueStore.ResolveAccountType(accountKey, issueType, now()); }
        catch (Exception diagnosticError5)
        {
            CYInvoice.Core.Storage.IssueDiagnosticLog.RecordProblem(diagnosticError5,"InvoiceSyncService"); }
    }

    private static string Delivery(string carrierType, string npoBan)
    {
        if (npoBan.Trim().Length != 0) return "捐贈";
        return carrierType.Trim() switch
        {
            "" => InvoiceService.DeliveryPaper,
            "amego" => "會員載具",
            "3J0002" => "手機條碼",
            "CQ0001" => "自然人憑證",
            var other => other,
        };
    }

    private static long Money(string text, string field)
    {
        try { return FixedDecimal.Parse(text).RoundInt64(); }
        catch (Exception error) when (error is FormatException or OverflowException)
        {
            CYInvoice.Core.Storage.IssueDiagnosticLog.RecordProblem(error,"InvoiceSyncService");
            throw new InvalidDataException($"{field}格式錯誤：{text}", error);
        }
    }

    private static string UploadStatusText(int status) => status switch
    {
        UploadStatuses.Pending => "待處理",
        UploadStatuses.Uploading => "上傳中",
        UploadStatuses.Uploaded => "已上傳",
        UploadStatuses.Processing => "處理中",
        UploadStatuses.Confirming => "待確認",
        UploadStatuses.Error => "錯誤",
        UploadStatuses.Complete => "完成",
        0 => string.Empty,
        _ => $"狀態 {status}",
    };

    private static string NormalizeDate(string value)
    {
        value = value.Trim().Replace("-", string.Empty, StringComparison.Ordinal).Replace("/", string.Empty, StringComparison.Ordinal);
        return value.Length == 8 && value.All(char.IsAsciiDigit)
            ? value[..4] + "/" + value[4..6] + "/" + value[6..]
            : value;
    }

    private static string NormalizeTime(string value)
    {
        value = value.Trim();
        if (value.Length == 6 && value.All(char.IsAsciiDigit)) return value[..2] + ":" + value[2..4] + ":" + value[4..];
        if (long.TryParse(value, NumberStyles.None, CultureInfo.InvariantCulture, out var unix) && unix >= 1_000_000_000)
            return DateTimeOffset.FromUnixTimeSeconds(unix).ToLocalTime().ToString("HH:mm:ss", CultureInfo.InvariantCulture);
        return value;
    }

    private static string JoinDateTime(string date, string time) =>
        date.Length == 0 ? string.Empty : time.Length == 0 ? date : date + " " + time;

    private static string FormatDateTime(DateTimeOffset value) =>
        value.ToString("yyyy/MM/dd HH:mm:ss", CultureInfo.InvariantCulture);

    private static string EffectiveOrderId(InvoiceRecord record) =>
        record.ApiOrderId.Trim().Length != 0 ? record.ApiOrderId.Trim() :
        record.OrderId.Trim().Length != 0 ? record.OrderId.Trim() : record.OriginalOrderId.Trim();

    private static string FirstText(JsonElement element, string first, string second) =>
        Text(element, first) is { Length: > 0 } value ? value : Text(element, second);

    private static string FirstScalar(JsonElement element, string first, string second) =>
        Scalar(element, first) is { Length: > 0 } value ? value : Scalar(element, second);

    private static string Text(JsonElement element, string name) =>
        element.TryGetProperty(name, out var property) && property.ValueKind == JsonValueKind.String
            ? property.GetString()?.Trim() ?? string.Empty
            : string.Empty;

    private static string Scalar(JsonElement element, string name)
    {
        if (!element.TryGetProperty(name, out var property)) return string.Empty;
        return property.ValueKind switch
        {
            JsonValueKind.String => property.GetString()?.Trim() ?? string.Empty,
            JsonValueKind.Number => property.GetRawText().Trim(),
            JsonValueKind.Null or JsonValueKind.Undefined => string.Empty,
            _ => throw new InvalidDataException($"ProductItem.{name} 必須為文字或數值"),
        };
    }

    private sealed record Account(string Environment, string SellerInvoice, string AppKey);
    private sealed record IssueIdentity(string InvoiceNumber, string OrderId);

    private sealed class AmbiguousInvoiceMatchException : Exception
    {
        public AmbiguousInvoiceMatchException(string message) : base(message)
        {
        }
    }
}
