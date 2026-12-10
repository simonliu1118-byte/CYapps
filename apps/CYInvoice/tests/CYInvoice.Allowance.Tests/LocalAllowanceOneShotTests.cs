using System.Net.Http;
using System.Text.Json;
using CYInvoice.Core.Amego;
using CYInvoice.Core.Invoicing;
using CYInvoice.Core.Storage;
using Microsoft.Data.Sqlite;

internal static class LocalAllowanceOneShotTests
{
    public static async Task RunAsync()
    {
        await AcceptedNeedsExactOfficialReadbackAsync();
        await TimeoutFollowsSameNumberAndNeverAdvancesAsync();
        await CollisionOnlyRecordsOriginalNumberAsync();
        await DefinitiveRejectionAdvancesWithoutManualReviewAsync();
        await FactsFailurePropagatesWithoutSendingAsync();
        await AutoAdvanceOnlyOnExplicitRejectionAsync();
        await RetryAndConfigurationRepostSameNumberAsync();
        await ReturnedCodeClosesLedgerAsync();
        await BusinessFactsReturnAndWaitAsync();
        await UploadFailureIsProblemThenClearedAsync();
        await NotFoundRepostTimingAsync();
        await CollisionAfterUncertainPostReadsBackFirstAsync();
        await VoidedAndMismatchAndTransportAsync();
    }

    private static async Task AcceptedNeedsExactOfficialReadbackAsync()
    {
        using var temp = new TemporaryDirectory("b2c-good");
        SqliteBootstrapper.EnsureMigrated(temp.Path);
        var ledger = new LocalAllowanceNumberStore(temp.Path);
        var saved = Reserve(ledger);
        var official = ValidOfficial(saved);
        var fake = new StubAllowanceGateway { Official = official };
        var checkedCount = 0;
        var service = new LocalAllowanceOneShotService(ledger, fake, (_, _) =>
        {
            checkedCount++;
            return Task.CompletedTask;
        });
        var first = await service.SendFirstAsync(Seller, Environment, saved);
        Check(first.Outcome == LocalAllowanceSendOutcome.OfficiallyConfirmed,
            "even complete readback is not proof that this POST created the allowance");
        Check(ledger.FindLatest(Seller, Environment, Work)!.Status == "confirmed",
            "full original-number content proof completes the operation");
        Check(ReadbackAuditCount(temp.Path)==1,
            "one immutable exact-readback evidence entry must be persisted");
        Check(AuditHashLength(temp.Path)==64,"snapshot hash, not raw buyer, is recorded");
        AssertReadbackAuditImmutable(temp.Path);

        Check(fake.SendCount == 1 && fake.QueryCount == 1 && checkedCount == 1,
            "one preflight, one g0401, one official query");
        await ExpectAsync<InvalidOperationException>(() =>
            service.SendFirstAsync(Seller, Environment, saved));
        Check(fake.SendCount == 1, "a confirmed send must not be repeated");
    }

    private static async Task TimeoutFollowsSameNumberAndNeverAdvancesAsync()
    {
        using var temp = new TemporaryDirectory("b2c-timeout");
        SqliteBootstrapper.EnsureMigrated(temp.Path);
        var ledger = new LocalAllowanceNumberStore(temp.Path);
        var saved = Reserve(ledger);
        var fake = new StubAllowanceGateway { SendException = new TaskCanceledException("SECRET_PAYLOAD_DO_NOT_EXPORT") };
        var events = new List<(string Stage, Exception? Error)>();
        var service = new LocalAllowanceOneShotService(ledger, fake, (_, _) => Task.CompletedTask,
            (stage, code, error) => {
                events.Add((stage, error));
                IssueDiagnosticLog.Record(temp.Path, 999, stage, "allowance_manual_review", code, error);
            });
        var first = await service.SendFirstAsync(Seller, Environment, saved);
        Check(first.Outcome == LocalAllowanceSendOutcome.PendingOfficialReadback,
            "timeout is unknown: AMEGO's status of the same number decides");
        Check(events.Any(e => e.Stage == "response_unknown" && e.Error is TaskCanceledException),
            "the original exception reaches the existing diagnostic owner");
        var log = File.ReadAllText(Path.Combine(IssueDiagnosticLog.LogDirectory(temp.Path), "issue-999.jsonl"));
        Check(log.Contains("TaskCanceledException") && log.Contains("PostAndSettleAsync"), "exception type and stack are persisted");
        Check(!log.Contains("SECRET_PAYLOAD_DO_NOT_EXPORT"), "raw exception payload is not exported");
        Check(new LocalAllowanceNumberStore(temp.Path).FindLatest(Seller, Environment, Work)!.Status == "sending",
            "sending must survive restart");
        await ExpectAsync<InvalidOperationException>(() =>
            service.SendFirstAsync(Seller, Environment, saved));
        Check(fake.SendCount == 1, "SendFirstAsync never posts a non-reserved number");
        fake.SendException = null;
        fake.Official = ValidOfficial(saved) with { BuyerIdentifier = "OTHER" };
        var mismatch = await service.ReconcileAsync(Seller, Environment, saved);
        Check(mismatch.Outcome == LocalAllowanceSendOutcome.Problem,
            "another buyer's allowance cannot confirm our frozen request");
        Check(events.Any(e => e.Stage == "readback_buyer_mismatch"), "safe mismatch category survives without buyer values");
        Check(ledger.FindLatest(Seller, Environment, Work)!.Status == "sending",
            "mismatch never clears sending");
        fake.Official = ValidOfficial(saved);
        var verified = await service.ReconcileAsync(Seller, Environment, saved);
        Check(verified.Outcome == LocalAllowanceSendOutcome.OfficiallyConfirmed,
            "exact readback of the same number confirms");
        Check(ledger.FindLatest(Seller,Environment,Work)!.Status=="confirmed",
            "full official evidence confirms without another POST");
        Check(ReadbackAuditCount(temp.Path)==1,
            "only the full exact match can append a readback audit");
        Check(fake.SendCount == 1 && fake.QueryCount == 2 && fake.StatusCalls == 3,
            "readback only, no second write");
    }

    private static async Task CollisionOnlyRecordsOriginalNumberAsync()
    {
        using var temp = new TemporaryDirectory("b2c-collision");
        SqliteBootstrapper.EnsureMigrated(temp.Path);
        var ledger = new LocalAllowanceNumberStore(temp.Path);
        var saved = Reserve(ledger);
        var fake = new StubAllowanceGateway
        {
            SendException = new AmegoApiException(
                AmegoAllowanceErrorCodes.ExistingIssuedAllowanceNumber, "occupied")
        };
        var service = new LocalAllowanceOneShotService(ledger, fake, (_, _) => Task.CompletedTask);
        var result = await service.SendFirstAsync(Seller, Environment, saved);
        Check(result.Outcome == LocalAllowanceSendOutcome.ConfirmedNumberCollision,
            "only explicit official rejection records collision");
        Check(ledger.FindLatest(Seller, Environment, Work)!.Status == "occupied_external",
            "the rejected number cannot be recycled");
        await ExpectAsync<InvalidOperationException>(() =>
            service.SendFirstAsync(Seller, Environment, saved));
        Check(fake.SendCount == 1, "no automatic increment or second POST");
    }

    private static async Task DefinitiveRejectionAdvancesWithoutManualReviewAsync()
    {
        using var temp = new TemporaryDirectory("rejection-evidence");
        SqliteBootstrapper.EnsureMigrated(temp.Path);
        var ledger = new LocalAllowanceNumberStore(temp.Path);
        var saved = Reserve(ledger);
        var fake = new StubAllowanceGateway {
            SendException = new AmegoApiException(4040161, "definite occupied")
        };
        var authValid = true;
        var service = new LocalAllowanceOneShotService(ledger, fake, (_,_) => {
            if (!authValid) throw new UnauthorizedAccessException("revoked");
            return Task.CompletedTask;
        });
        var first = await service.SendFirstAsync(Seller, Environment, saved);
        Check(first.Outcome == LocalAllowanceSendOutcome.ConfirmedNumberCollision,
            "Only explicit provider rejection can advance the number");
        Check(RejectionEvidenceCount(temp.Path) == 1,
            "provider code persisted atomically with occupied status");
        authValid = false;
        await ExpectAsync<UnauthorizedAccessException>(() =>
            service.ReserveAfterConfirmedRejectionAsync(Seller, Environment, saved));
        Check(ledger.FindLatest(Seller, Environment, Work) == saved with { Status = "occupied_external" },
            "revocation prevents further reservation");
        authValid = true;
        var next = await service.ReserveAfterConfirmedRejectionAsync(
            Seller, Environment, saved);
        Check(next.AllowanceNumber == "A20261019002" && next.Status == "reserved",
            "same approved request automatically allocates the next number");
        Check(fake.SendCount == 1,
            "reallocation never calls g0401 until the next safe send");
        await ExpectAsync<InvalidDataException>(() =>
            service.ReserveAfterConfirmedRejectionAsync(Seller, Environment, saved));
        using (var db = OpenAudit(temp.Path))
        {
            using var query = db.CreateCommand();
            query.CommandText = "SELECT allowance_number,provider_code FROM allowance_local_number_rejections";
            using var reader = query.ExecuteReader();
            Check(reader.Read() && reader.GetString(0) == saved.AllowanceNumber &&
                reader.GetInt32(1) == 4040161,
                "evidence contains the actual AMEGO rejection code, not an invented official hash");
            reader.Close();
            using var update = db.CreateCommand();
            update.CommandText = "UPDATE allowance_local_number_rejections SET provider_code=4040162";
            Expect<SqliteException>(() => update.ExecuteNonQuery());
            using var delete = db.CreateCommand();
            delete.CommandText = "DELETE FROM allowance_local_number_rejections";
            Expect<SqliteException>(() => delete.ExecuteNonQuery());
        }
        var reopened = new LocalAllowanceNumberStore(temp.Path);
        Check(reopened.FindLatest(Seller, Environment, Work) == next,
            "new reserved number and original provider evidence survive restart");
    }

    private static int RejectionEvidenceCount(string directory)
    {
        using var db = OpenAudit(directory);
        using var cmd = db.CreateCommand();
        cmd.CommandText = "SELECT COUNT(*) FROM allowance_local_number_rejections";
        return Convert.ToInt32(cmd.ExecuteScalar());
    }

    private static async Task AutoAdvanceOnlyOnExplicitRejectionAsync()
    {
        using var temp = new TemporaryDirectory("local-auto-number");
        SqliteBootstrapper.EnsureMigrated(temp.Path);
        var ledger = new LocalAllowanceNumberStore(temp.Path);
        var saved = Reserve(ledger);
        // More collisions than a conventional 3-retry cap: there is no
        // retry-count limit for definitive provider number rejections.
        var fake = new StubAllowanceGateway { RejectionsRemaining = 6 };
        var seen = new List<string>();
        var service = new LocalAllowanceOneShotService(ledger, fake,
            (_, _) => Task.CompletedTask);
        var result = await service.SendWithAutomaticNumberAdvanceAsync(
            Seller, Environment, saved, seen.Add);
        Check(fake.SendCount == 7 && fake.StatusCalls == 1,
            "six explicit occupied replies advance without manual approval");
        Check(result.Outcome == LocalAllowanceSendOutcome.PendingOfficialReadback,
            "an accepted POST that AMEGO does not list yet stays pending");
        Check(ledger.FindLatest(Seller, Environment, Work)!.Status == "sending",
            "last attempt is waiting for readback");
        Check(RejectionEvidenceCount(temp.Path) == 6 &&
              seen.Any(x => x.Contains("A20261019007", StringComparison.Ordinal)),
            "all six old and new numbers are retained with safe progress");
        await ExpectAsync<InvalidOperationException>(() =>
            service.SendFirstAsync(Seller, Environment,
                ledger.FindLatest(Seller, Environment, Work)!));
        Check(fake.SendCount == 7, "SendFirstAsync never posts a number that was already sent");

        using var other = new TemporaryDirectory("local-auto-timeout");
        SqliteBootstrapper.EnsureMigrated(other.Path);
        var secondLedger = new LocalAllowanceNumberStore(other.Path);
        var second = Reserve(secondLedger);
        var uncertain = new StubAllowanceGateway {
            SendException = new TaskCanceledException("unconfirmed POST")
        };
        var safe = new LocalAllowanceOneShotService(secondLedger, uncertain,
            (_, _) => Task.CompletedTask);
        var stop = await safe.SendWithAutomaticNumberAdvanceAsync(Seller,
            Environment, second);
        Check(stop.Outcome == LocalAllowanceSendOutcome.PendingOfficialReadback &&
            uncertain.SendCount == 1 &&
            secondLedger.FindLatest(Seller, Environment, Work)!.Status == "sending",
            "timeout never triggers a new number or an immediate retry");
    }

    private static async Task FactsFailurePropagatesWithoutSendingAsync()
    {
        using var temp = new TemporaryDirectory("b2c-facts-failure");
        SqliteBootstrapper.EnsureMigrated(temp.Path);
        var ledger = new LocalAllowanceNumberStore(temp.Path);
        var saved = Reserve(ledger);
        var fake = new StubAllowanceGateway();
        var service = new LocalAllowanceOneShotService(ledger, fake, (_, _) =>
            Task.FromException(new InvalidOperationException("facts could not be read")));
        await ExpectAsync<InvalidOperationException>(() =>
            service.SendFirstAsync(Seller, Environment, saved));
        Check(fake.SendCount == 0 && ledger.FindLatest(Seller, Environment, Work)!.Status == "reserved",
            "an unreadable business-facts check must not touch official g0401");
    }

    private static (LocalAllowanceNumberStore Ledger, LocalAllowanceReservation Saved, StubAllowanceGateway Fake,
        LocalAllowanceOneShotService Service, Clock Clock) Fresh(string name, Func<LocalAllowanceReservation, CancellationToken, Task>? facts = null)
    {
        var temp = new TemporaryDirectory(name);
        Keep.Add(temp);
        SqliteBootstrapper.EnsureMigrated(temp.Path);
        var ledger = new LocalAllowanceNumberStore(temp.Path);
        var saved = Reserve(ledger);
        var fake = new StubAllowanceGateway();
        var clock = new Clock();
        var service = new LocalAllowanceOneShotService(ledger, fake,
            facts ?? ((_, _) => Task.CompletedTask), null, () => clock.Now);
        return (ledger, saved, fake, service, clock);
    }
    private static readonly List<TemporaryDirectory> Keep = [];
    private sealed class Clock { public DateTimeOffset Now = new(2026, 10, 19, 15, 0, 0, TimeSpan.FromHours(8)); }

    private static async Task RetryAndConfigurationRepostSameNumberAsync()
    {
        foreach (var code in new[] { 10, 18, 21, 4040152, 4040158, 11, 14, 22 })
        {
            var (ledger, saved, fake, service, clock) = Fresh("disp-" + code);
            fake.IssueCodes.Enqueue(code);
            var first = await service.SendFirstAsync(Seller, Environment, saved);
            var isConfig = AmegoAllowanceCodes.G0401(code) == AmegoG0401Disposition.Configuration;
            Check(first.Outcome == (isConfig ? LocalAllowanceSendOutcome.Problem
                    : LocalAllowanceSendOutcome.PendingOfficialReadback) &&
                  first.Message.Contains("光貿回覆 " + code, StringComparison.Ordinal),
                "code " + code + " must show the AMEGO reply text");
            Check(ledger.FindLatest(Seller, Environment, Work)!.Status == "sending" &&
                  ledger.GetPostState(Seller, Environment, saved).LastResponseCode == code,
                "same number stays reserved to us");
            // Immediately next run, no waiting: AMEGO answered "not created", so re-POST the SAME number.
            var again = await service.SendWithAutomaticNumberAdvanceAsync(Seller, Environment, saved);
            Check(fake.SendCount == 2 && fake.LastNumber == saved.AllowanceNumber &&
                  again.Outcome == LocalAllowanceSendOutcome.PendingOfficialReadback,
                "code " + code + " must re-POST the same number on the next run");
            Check(ledger.FindLatest(Seller, Environment, Work)!.AllowanceNumber == saved.AllowanceNumber,
                "the number never changes after a retry/configuration reply");
        }
    }

    private static async Task ReturnedCodeClosesLedgerAsync()
    {
        var (ledger, saved, fake, service, _) = Fresh("returned");
        fake.IssueCodes.Enqueue(4040159);
        var result = await service.SendFirstAsync(Seller, Environment, saved);
        Check(result.Outcome == LocalAllowanceSendOutcome.ReturnedAndClosed && result.ProviderCode == 4040159 &&
              result.Message.Contains("光貿回覆 4040159", StringComparison.Ordinal),
            "any other non-zero code is a definite return-and-close");
        Check(ledger.FindLatest(Seller, Environment, Work)!.Status == "returned" &&
              ledger.GetPostState(Seller, Environment, saved).ClosedReason.Contains("4040159"),
            "the ledger row is closed with the AMEGO reason");
        var later = await service.SendWithAutomaticNumberAdvanceAsync(Seller, Environment, saved);
        Check(later.Outcome == LocalAllowanceSendOutcome.ReturnedAndClosed && fake.SendCount == 1,
            "a returned request is never posted again");
        // Unknown future codes are also definite.
        var other = Fresh("returned-unknown");
        other.Fake.IssueCodes.Enqueue(9999999);
        var unknown = await other.Service.SendFirstAsync(Seller, Environment, other.Saved);
        Check(unknown.Outcome == LocalAllowanceSendOutcome.ReturnedAndClosed, "unlisted non-zero code returns");
    }

    private static async Task BusinessFactsReturnAndWaitAsync()
    {
        Exception? toThrow = new LocalAllowanceReturnedException("原發票已作廢");
        var (ledger, saved, fake, service, _) = Fresh("facts-returned", (_, _) => throw toThrow!);
        var returned = await service.SendFirstAsync(Seller, Environment, saved);
        Check(returned.Outcome == LocalAllowanceSendOutcome.ReturnedAndClosed && fake.SendCount == 0 &&
              ledger.FindLatest(Seller, Environment, Work)!.Status == "returned",
            "cancelled original invoice returns and closes without any POST");

        toThrow = new LocalAllowanceWaitException("原發票尚未上傳完成");
        var waiting = Fresh("facts-wait", (_, _) => throw toThrow!);
        var wait = await waiting.Service.SendFirstAsync(Seller, Environment, waiting.Saved);
        Check(wait.Outcome == LocalAllowanceSendOutcome.PendingOfficialReadback && waiting.Fake.SendCount == 0 &&
              waiting.Ledger.FindLatest(Seller, Environment, Work)!.Status == "reserved",
            "a wait keeps the reservation and sends nothing yet");
    }

    private static async Task UploadFailureIsProblemThenClearedAsync()
    {
        var (ledger, saved, fake, service, _) = Fresh("status91");
        fake.IssueCodes.Enqueue(0);
        fake.Status = new(saved.AllowanceNumber, "D0401", 91);
        var first = await service.SendFirstAsync(Seller, Environment, saved);
        Check(first.Outcome == LocalAllowanceSendOutcome.Problem &&
              first.Message.Contains("上傳財政部失敗", StringComparison.Ordinal),
            "status 91 is shown as a problem");
        var still = await service.SendWithAutomaticNumberAdvanceAsync(Seller, Environment, saved);
        Check(still.Outcome == LocalAllowanceSendOutcome.Problem && fake.SendCount == 1,
            "status 91 neither re-sends nor advances");
        fake.Status = new(saved.AllowanceNumber, "D0401", 99);
        fake.Official = ValidOfficial(saved);
        var cleared = await service.SendWithAutomaticNumberAdvanceAsync(Seller, Environment, saved);
        Check(cleared.Outcome == LocalAllowanceSendOutcome.OfficiallyConfirmed &&
              ledger.FindLatest(Seller, Environment, Work)!.Status == "confirmed",
            "a later 99 clears the problem and confirms");
        foreach (var pending in new[] { 1, 2, 3, 31, 32 })
        {
            var p = Fresh("status" + pending);
            p.Fake.IssueCodes.Enqueue(0);
            p.Fake.Status = new(p.Saved.AllowanceNumber, "D0401", pending);
            var r = await p.Service.SendFirstAsync(Seller, Environment, p.Saved);
            Check(r.Outcome == LocalAllowanceSendOutcome.PendingOfficialReadback, "status " + pending + " is processing");
        }
    }

    private static async Task NotFoundRepostTimingAsync()
    {
        var (ledger, saved, fake, service, clock) = Fresh("notfound");
        fake.IssueCodes.Enqueue(0);
        var first = await service.SendFirstAsync(Seller, Environment, saved);
        Check(first.Outcome == LocalAllowanceSendOutcome.PendingOfficialReadback && fake.SendCount == 1,
            "accepted but not yet listed is pending");
        clock.Now = clock.Now.AddSeconds(119);
        await service.SendWithAutomaticNumberAdvanceAsync(Seller, Environment, saved);
        Check(fake.SendCount == 1, "119 s after the POST there is no re-POST");
        // ReconcileAsync (display/readback only) never POSTs, even when quiet.
        clock.Now = clock.Now.AddSeconds(60);
        await service.ReconcileAsync(Seller, Environment, saved);
        Check(fake.SendCount == 1, "ReconcileAsync only reads back");
        await service.SendWithAutomaticNumberAdvanceAsync(Seller, Environment, saved);
        Check(fake.SendCount == 2 && fake.LastNumber == saved.AllowanceNumber,
            "at 120 s or more the SAME number is POSTed again");
        await service.SendWithAutomaticNumberAdvanceAsync(Seller, Environment, saved);
        Check(fake.SendCount == 2, "the re-POST restarts the 120 s quiet period");
        clock.Now = clock.Now.AddSeconds(121);
        await service.SendWithAutomaticNumberAdvanceAsync(Seller, Environment, saved);
        Check(fake.SendCount == 3, "there is no cap on the number of re-POSTs");
        Check(ledger.FindLatest(Seller, Environment, Work)!.AllowanceNumber == saved.AllowanceNumber,
            "number never advances while AMEGO says not found");
    }

    private static async Task CollisionAfterUncertainPostReadsBackFirstAsync()
    {
        // The first POST timed out, so it may have created the number.
        var (ledger, saved, fake, service, clock) = Fresh("collision-uncertain");
        fake.SendException = new TaskCanceledException("lost reply");
        await service.SendFirstAsync(Seller, Environment, saved);
        fake.SendException = null;
        fake.IssueCodes.Enqueue(4040161);
        fake.OnIssue = _ => fake.Official = ValidOfficial(saved);
        clock.Now = clock.Now.AddSeconds(121);
        var result = await service.SendWithAutomaticNumberAdvanceAsync(Seller, Environment, saved);
        Check(result.Outcome == LocalAllowanceSendOutcome.OfficiallyConfirmed && fake.SendCount == 2 &&
              ledger.FindLatest(Seller, Environment, Work)!.Status == "confirmed",
            "a collision after an uncertain POST reads the number back instead of advancing");

        // Same collision with nothing readable: stay on the number, never advance.
        var stuck = Fresh("collision-uncertain-missing");
        stuck.Fake.SendException = new TaskCanceledException("lost reply");
        await stuck.Service.SendFirstAsync(Seller, Environment, stuck.Saved);
        stuck.Fake.SendException = null;
        stuck.Fake.IssueCodes.Enqueue(4040161);
        stuck.Clock.Now = stuck.Clock.Now.AddSeconds(121);
        var pending = await stuck.Service.SendWithAutomaticNumberAdvanceAsync(Seller, Environment, stuck.Saved);
        Check(pending.Outcome != LocalAllowanceSendOutcome.ConfirmedNumberCollision &&
              stuck.Ledger.FindLatest(Seller, Environment, Work)!.Status == "sending",
            "an uncertain earlier POST never lets a collision advance the number");

        // A collision on a clean first POST is a definite external occupation.
        var clean = Fresh("collision-clean");
        clean.Fake.IssueCodes.Enqueue(4040162);
        var advanced = await clean.Service.SendWithAutomaticNumberAdvanceAsync(Seller, Environment, clean.Saved);
        Check(clean.Ledger.FindLatest(Seller, Environment, Work)!.AllowanceNumber != clean.Saved.AllowanceNumber &&
              advanced.Outcome == LocalAllowanceSendOutcome.PendingOfficialReadback,
            "a first-POST collision marks occupied_external and advances automatically");
    }

    private static async Task VoidedAndMismatchAndTransportAsync()
    {
        var voided = Fresh("voided");
        voided.Fake.IssueCodes.Enqueue(0);
        voided.Fake.Status = new(voided.Saved.AllowanceNumber, "D0501", 99);
        var v = await voided.Service.SendFirstAsync(Seller, Environment, voided.Saved);
        Check(v.Outcome == LocalAllowanceSendOutcome.ReturnedAndClosed &&
              voided.Ledger.FindLatest(Seller, Environment, Work)!.Status == "returned",
            "a number AMEGO shows as voided is returned and closed");

        var mismatch = Fresh("mismatch");
        mismatch.Fake.IssueCodes.Enqueue(0);
        mismatch.Fake.Status = new(mismatch.Saved.AllowanceNumber, "D0401", 99);
        mismatch.Fake.Official = ValidOfficial(mismatch.Saved) with { TotalAmount = "999" };
        var m = await mismatch.Service.SendFirstAsync(Seller, Environment, mismatch.Saved);
        Check(m.Outcome == LocalAllowanceSendOutcome.Problem &&
              m.Message.Contains("折讓單號內容與核准內容不符", StringComparison.Ordinal),
            "99 with different content is a problem");
        await mismatch.Service.SendWithAutomaticNumberAdvanceAsync(Seller, Environment, mismatch.Saved);
        Check(mismatch.Fake.SendCount == 1 &&
              mismatch.Ledger.FindLatest(Seller, Environment, Work)!.AllowanceNumber == mismatch.Saved.AllowanceNumber,
            "a mismatch never re-sends and never advances");

        var transport = Fresh("transport");
        transport.Fake.IssueCodes.Enqueue(0);
        transport.Fake.StatusException = new HttpRequestException("offline");
        var t = await transport.Service.SendFirstAsync(Seller, Environment, transport.Saved);
        Check(t.Outcome == LocalAllowanceSendOutcome.Problem, "readback transport failure is a problem");
        transport.Clock.Now = transport.Clock.Now.AddHours(1);
        await transport.Service.SendWithAutomaticNumberAdvanceAsync(Seller, Environment, transport.Saved);
        Check(transport.Fake.SendCount == 1, "an unreadable status never lets us re-POST");
        transport.Fake.StatusException = null;
        transport.Fake.Official = ValidOfficial(transport.Saved);
        var back = await transport.Service.SendWithAutomaticNumberAdvanceAsync(Seller, Environment, transport.Saved);
        Check(back.Outcome == LocalAllowanceSendOutcome.OfficiallyConfirmed, "the next run reads back and confirms");
    }

    private static SqliteConnection OpenAudit(string directory)
    {
        var connection=new SqliteConnection(new SqliteConnectionStringBuilder{
            DataSource=Path.Combine(directory,SqliteBootstrapper.DatabaseFileName),
            Pooling=false,Cache=SqliteCacheMode.Private}.ToString());
        connection.Open();
        return connection;
    }
    private static int ReadbackAuditCount(string directory)
    {
        using var db=OpenAudit(directory);
        using var cmd=db.CreateCommand();
        cmd.CommandText="SELECT COUNT(*) FROM allowance_local_readback_audit";
        return Convert.ToInt32(cmd.ExecuteScalar());
    }
    private static int AuditHashLength(string directory)
    {
        using var db=OpenAudit(directory);
        using var cmd=db.CreateCommand();
        cmd.CommandText="SELECT length(snapshot_sha256) FROM allowance_local_readback_audit LIMIT 1";
        return Convert.ToInt32(cmd.ExecuteScalar());
    }
    private static void AssertReadbackAuditImmutable(string directory)
    {
        using var db=OpenAudit(directory);
        using var update=db.CreateCommand();
        update.CommandText="UPDATE allowance_local_readback_audit SET result_kind='full_match_unattributed'";
        Expect<SqliteException>(()=>update.ExecuteNonQuery());
        using var delete=db.CreateCommand();
        delete.CommandText="DELETE FROM allowance_local_readback_audit";
        Expect<SqliteException>(()=>delete.ExecuteNonQuery());
    }
    private static void Expect<T>(Action action) where T:Exception
    {
        try{action();}catch(T){return;}
        throw new InvalidOperationException("Expected "+typeof(T).Name);
    }

    private static LocalAllowanceReservation Reserve(LocalAllowanceNumberStore ledger) =>
        ledger.Reserve(Seller, Environment, Work, new DateOnly(2026, 10, 19),
            new AllowanceIssueRequest
            {
                AllowanceDate = "20261019",
                AllowanceType = 2,
                BuyerIdentifier = "12345678",
                BuyerName = "Synthetic",
                ProductItem = [new AllowanceProductItem
                {
                    OriginalInvoiceNumber = "AA12345678",
                    OriginalInvoiceDate = 20261018,
                    OriginalDescription = "Synthetic item",
                    Quantity = 1m, UnitPrice = 100m, Amount = 100m, Tax = 5m, TaxType = 1,
                }],
                TotalAmount = 100m,
                TaxAmount = 5m,
            }, "2000", new DateTimeOffset(2026, 10, 19, 15, 0, 0, TimeSpan.FromHours(8)));

    private static AllowanceQueryItem ValidOfficial(LocalAllowanceReservation saved)
    {
        using var json = JsonDocument.Parse("""
            [{"original_invoice_number":"AA12345678","original_invoice_date":20261018,
              "original_description":"Synthetic item","quantity":"1","unit_price":"100",
              "amount":"100","tax":"5","tax_type":1}]
            """);
        return new AllowanceQueryItem(saved.AllowanceNumber, "D0401",
            UploadStatuses.Complete, "20261019", 2, "12345678", "Synthetic",
            "5", "100", 0, json.RootElement.Clone());
    }

    private const string Seller = "SYNTHETIC-SELLER";
    private const string Environment = "test";
    private const string Work = "synthetic-work-001";

    private static void Check(bool ok, string message)
    {
        if (!ok) throw new InvalidOperationException(message);
    }
    private static async Task ExpectAsync<T>(Func<Task> action) where T : Exception
    {
        try { await action(); }
        catch (T) { return; }
        throw new InvalidOperationException("Expected " + typeof(T).Name);
    }
    private sealed class StubAllowanceGateway : IAmegoAllowanceGateway
    {
        public int SendCount { get; private set; }
        public int QueryCount { get; private set; }
        public int StatusCalls { get; private set; }
        public string LastNumber { get; private set; } = "";
        public Exception? SendException { get; set; }
        public Exception? StatusException { get; set; }
        public int RejectionsRemaining { get; set; }
        public Queue<int> IssueCodes { get; } = new();
        public Action<int>? OnIssue { get; set; }
        public AllowanceVoidStatus? Status { get; set; }
        public AllowanceQueryItem? Official { get; set; }
        public Task<AllowanceIssueResponse> IssueAllowanceOnceAsync(
            AllowanceIssueRequest request, CancellationToken ct = default)
        {
            SendCount++;
            LastNumber = request.AllowanceNumber;
            OnIssue?.Invoke(SendCount);
            if (RejectionsRemaining > 0)
            {
                RejectionsRemaining--;
                return Task.FromException<AllowanceIssueResponse>(
                    new AmegoApiException(4040161, "definite occupied number"));
            }
            if (IssueCodes.Count > 0 && IssueCodes.Dequeue() is var code && code != 0)
                return Task.FromException<AllowanceIssueResponse>(new AmegoApiException(code, "refused"));
            if (SendException is not null)
                return Task.FromException<AllowanceIssueResponse>(SendException);
            return Task.FromResult(new AllowanceIssueResponse(0, ""));
        }
        public Task<AllowanceVoidStatus> ReadAllowanceVoidStatusAsync(
            string number, CancellationToken ct = default)
        {
            StatusCalls++;
            if (StatusException is not null) return Task.FromException<AllowanceVoidStatus>(StatusException);
            if (Status is not null) return Task.FromResult(Status);
            return Task.FromResult(Official is null
                ? new AllowanceVoidStatus(number, "NOT_FOUND", -1)
                : new AllowanceVoidStatus(number, "D0401", 99));
        }
        public Task<AllowanceQueryResponse> QueryAllowanceAsync(
            string number, CancellationToken ct = default)
        {
            QueryCount++;
            return Official is null
                ? Task.FromException<AllowanceQueryResponse>(new AmegoApiException(71, "not found"))
                : Task.FromResult(new AllowanceQueryResponse(0, "", Official));
        }
    }
}
