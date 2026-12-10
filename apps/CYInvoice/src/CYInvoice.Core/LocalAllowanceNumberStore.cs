using System.Globalization;
using System.Text.Json;
using CYInvoice.Core.Amego;
using CYInvoice.Core.Storage;
using Microsoft.Data.Sqlite;

namespace CYInvoice.Core.Invoicing;

// The Local-only counterpart of D1's future atomic allowance ledger.
// A reservation persists the COMPLETE numbered API payload before the first
// send. It is not itself permission to send: MarkSending must first succeed.
// A crash after MarkSending is uncertain, not an invitation to retry.
public sealed record LocalAllowanceReservation(
    string WorkItemId, string AllowanceNumber, string PayloadJson, string Status, int Sequence,
    string ApproverEmployeeNo, DateTimeOffset ApprovedAtUtc);

// Durable POST history of one numbered attempt (see LedgerCreateSql).
public sealed record LocalAllowancePostState(
    DateTimeOffset? LastPostUtc, int? LastResponseCode, bool PendingPost, bool UncertainPost,
    string ClosedReason = "");

public sealed class LocalAllowanceNumberStore
{
    private readonly string databasePath;

    public LocalAllowanceNumberStore(string dataDirectory)
    {
        ArgumentException.ThrowIfNullOrWhiteSpace(dataDirectory);
        databasePath = Path.Combine(dataDirectory, SqliteBootstrapper.DatabaseFileName);
        if (!File.Exists(databasePath))
            throw new FileNotFoundException("Initialize CYInvoice SQLite before allocating allowances", databasePath);
    }


    // V3.3 ledger shape. 'returned' = AMEGO definitively refused the approved
    // request (or the original invoice can no longer be allowed) and the Local
    // application was closed; the number is never reused. The post_* columns
    // persist what the one-shot owner needs after a restart: when the last POST
    // left, what AMEGO answered (NULL = no readable answer), whether a POST of
    // this number is still unanswered, and whether ANY POST of this number
    // ended without a definite "not created" answer (a later 4040161 may then
    // be our own allowance and must be read back).
    private static string LedgerCreateSql(string table, bool ifNotExists) => $"""
        CREATE TABLE {(ifNotExists ? "IF NOT EXISTS " : "")}{table} (
            seller_invoice TEXT NOT NULL,
            environment TEXT NOT NULL,
            allowance_date TEXT NOT NULL,
            sequence INTEGER NOT NULL,
            allowance_number TEXT NOT NULL,
            work_item_id TEXT NOT NULL,
            attempt INTEGER NOT NULL,
            template_json TEXT NOT NULL,
            payload_json TEXT NOT NULL,
            status TEXT NOT NULL CHECK(status IN
                ('reserved','sending','occupied_external','confirmed','returned')),
            created_utc TEXT NOT NULL,
            approver_employee_no TEXT NOT NULL,
            approved_at_utc TEXT NOT NULL,
            last_post_utc TEXT NOT NULL DEFAULT '',
            last_response_code INTEGER,
            pending_post INTEGER NOT NULL DEFAULT 0,
            uncertain_post INTEGER NOT NULL DEFAULT 0,
            closed_reason TEXT NOT NULL DEFAULT '',
            PRIMARY KEY (seller_invoice, environment, allowance_date, sequence),
            UNIQUE (seller_invoice, environment, work_item_id, attempt),
            UNIQUE (seller_invoice, environment, allowance_number)
        );
        """;

    // Idempotent forward migration of a pre-V3.3 ledger: the status CHECK cannot
    // be altered in place, so the table is rebuilt once (copy, drop, rename).
    // Old rows stay readable. A legacy sending/confirmed row never recorded its
    // POST outcome, so it is marked uncertain: a collision must be read back.
    private static void MigrateLedger(SqliteConnection connection, SqliteTransaction transaction)
    {
        using var inspect = connection.CreateCommand();
        inspect.Transaction = transaction;
        inspect.CommandText = "SELECT sql FROM sqlite_master WHERE type='table' AND name='allowance_number_ledger'";
        var definition = inspect.ExecuteScalar() as string ?? string.Empty;
        if (definition.Contains("closed_reason", StringComparison.Ordinal)) return;
        using var rebuild = connection.CreateCommand();
        rebuild.Transaction = transaction;
        rebuild.CommandText = LedgerCreateSql("allowance_number_ledger_v33", ifNotExists: false) + """
            INSERT INTO allowance_number_ledger_v33
                (seller_invoice,environment,allowance_date,sequence,allowance_number,work_item_id,
                 attempt,template_json,payload_json,status,created_utc,approver_employee_no,
                 approved_at_utc,uncertain_post)
            SELECT seller_invoice,environment,allowance_date,sequence,allowance_number,work_item_id,
                 attempt,template_json,payload_json,status,created_utc,approver_employee_no,
                 approved_at_utc,CASE WHEN status IN ('sending','confirmed') THEN 1 ELSE 0 END
            FROM allowance_number_ledger;
            DROP TABLE allowance_number_ledger;
            ALTER TABLE allowance_number_ledger_v33 RENAME TO allowance_number_ledger;
            """;
        rebuild.ExecuteNonQuery();
    }

    internal static void EnsureSchema(SqliteConnection connection, SqliteTransaction transaction)
    {
        using var command = connection.CreateCommand();
        command.Transaction = transaction;
        command.CommandText = LedgerCreateSql("allowance_number_ledger", ifNotExists: true);
        command.ExecuteNonQuery();
        MigrateLedger(connection, transaction);
        // This table records an exact official-number readback, NOT
        // proof that this application's HTTP POST created the allowance.
        // It is part of the existing Local SQLite database, not a second
        // Ledger or any new Cloudflare schema.
        command.CommandText = """
            CREATE TABLE IF NOT EXISTS allowance_local_readback_audit (
                audit_id INTEGER PRIMARY KEY AUTOINCREMENT,
                seller_invoice TEXT NOT NULL,
                environment TEXT NOT NULL,
                work_item_id TEXT NOT NULL,
                allowance_number TEXT NOT NULL,
                result_kind TEXT NOT NULL CHECK(result_kind='full_match_unattributed'),
                snapshot_sha256 TEXT NOT NULL CHECK(length(snapshot_sha256)=64),
                approver_employee_no TEXT NOT NULL,
                checked_at_utc TEXT NOT NULL
            );
            CREATE TRIGGER IF NOT EXISTS allowance_local_readback_no_update
            BEFORE UPDATE ON allowance_local_readback_audit
            BEGIN SELECT RAISE(ABORT,'ALLOWANCE_READBACK_AUDIT_APPEND_ONLY'); END;
            CREATE TRIGGER IF NOT EXISTS allowance_local_readback_no_delete
            BEFORE DELETE ON allowance_local_readback_audit
            BEGIN SELECT RAISE(ABORT,'ALLOWANCE_READBACK_AUDIT_APPEND_ONLY'); END;
            CREATE TABLE IF NOT EXISTS allowance_local_collision_reviews (
                review_id INTEGER PRIMARY KEY AUTOINCREMENT,
                seller_invoice TEXT NOT NULL,
                environment TEXT NOT NULL,
                work_item_id TEXT NOT NULL,
                previous_number TEXT NOT NULL,
                new_number TEXT NOT NULL,
                previous_attempt INTEGER NOT NULL CHECK(previous_attempt>0),
                official_snapshot_sha256 TEXT NOT NULL CHECK(
                    length(official_snapshot_sha256)=64 AND
                    official_snapshot_sha256 NOT GLOB '*[^0-9a-f]*'),
                manager_employee_no TEXT NOT NULL,
                reviewed_at_utc TEXT NOT NULL,
                UNIQUE(seller_invoice,environment,work_item_id,previous_attempt)
            );
            CREATE TRIGGER IF NOT EXISTS allowance_local_collision_review_no_update
            BEFORE UPDATE ON allowance_local_collision_reviews
            BEGIN SELECT RAISE(ABORT,'ALLOWANCE_COLLISION_REVIEW_APPEND_ONLY'); END;
            CREATE TRIGGER IF NOT EXISTS allowance_local_collision_review_no_delete
            BEFORE DELETE ON allowance_local_collision_reviews
            BEGIN SELECT RAISE(ABORT,'ALLOWANCE_COLLISION_REVIEW_APPEND_ONLY'); END;
            """;
        command.ExecuteNonQuery();
        // Local forward-only evidence. Unlike the legacy human-review table,
        // these rows prove an explicit provider number REJECTION, not an
        // official query snapshot. Old history and triggers are preserved.
        command.CommandText = """
            CREATE TABLE IF NOT EXISTS allowance_local_number_rejections (
                seller_invoice TEXT NOT NULL, environment TEXT NOT NULL,
                work_item_id TEXT NOT NULL, allowance_number TEXT NOT NULL,
                provider_code INTEGER NOT NULL CHECK(provider_code IN (4040161,4040162)),
                recorded_utc TEXT NOT NULL,
                PRIMARY KEY (seller_invoice, environment, allowance_number)
            );
            CREATE TRIGGER IF NOT EXISTS allowance_local_number_rejections_no_update
            BEFORE UPDATE ON allowance_local_number_rejections
            BEGIN SELECT RAISE(ABORT,'ALLOWANCE_NUMBER_REJECTION_APPEND_ONLY'); END;
            CREATE TRIGGER IF NOT EXISTS allowance_local_number_rejections_no_delete
            BEFORE DELETE ON allowance_local_number_rejections
            BEGIN SELECT RAISE(ABORT,'ALLOWANCE_NUMBER_REJECTION_APPEND_ONLY'); END;
            """;
        command.ExecuteNonQuery();
    }

    public LocalAllowanceReservation Reserve(
        string sellerInvoice, string environment, string workItemId,
        DateOnly date, AllowanceIssueRequest template,
        string approverEmployeeNo, DateTimeOffset approvedAtUtc) =>
        ReserveCore(sellerInvoice,environment,workItemId,date,template,
            approverEmployeeNo,approvedAtUtc,null);

    // The only number-advance path for a frozen original manager approval.
    // A durable provider code is required, not a fabricated query hash.
    internal LocalAllowanceReservation ReserveAfterDefinitiveRejection(
        string sellerInvoice, string environment, string workItemId,
        DateOnly date, AllowanceIssueRequest template,
        string approverEmployeeNo, DateTimeOffset approvedAtUtc,
        LocalAllowanceReservation previous) =>
        ReserveCore(sellerInvoice, environment, workItemId, date, template,
            approverEmployeeNo, approvedAtUtc, previous);

    private LocalAllowanceReservation ReserveCore(
        string sellerInvoice, string environment, string workItemId,
        DateOnly date, AllowanceIssueRequest template,
        string approverEmployeeNo, DateTimeOffset approvedAtUtc,
        LocalAllowanceReservation? reviewedCollision)
    {
        sellerInvoice = Require(sellerInvoice, nameof(sellerInvoice));
        environment = Require(environment, nameof(environment));
        workItemId = Require(workItemId, nameof(workItemId));
        approverEmployeeNo = Require(approverEmployeeNo, nameof(approverEmployeeNo));
        if (approvedAtUtc == default)
            throw new ArgumentException("A verified manager approval time is required", nameof(approvedAtUtc));
        approvedAtUtc = approvedAtUtc.ToUniversalTime();
        ArgumentNullException.ThrowIfNull(template);
        if (template.AllowanceType != 2 || template.ProductItem is null || template.ProductItem.Count == 0)
            throw new ArgumentException("Only nonempty seller allowances may be reserved", nameof(template));
        if (template.AllowanceNumber.Trim().Length != 0)
            throw new ArgumentException("Pass an unnumbered template; this store owns allocation", nameof(template));
        if (template.AllowanceDate != date.ToString("yyyyMMdd", CultureInfo.InvariantCulture))
            throw new ArgumentException("Template allowance date differs from allocation date", nameof(template));

        var templateJson = JsonSerializer.Serialize(template);
        var dateText = date.ToString("yyyyMMdd", CultureInfo.InvariantCulture);
        using var connection = Open();
        using var transaction = connection.BeginTransaction(deferred: false);
        RequireOpenWorkItem(connection, transaction, workItemId);
        LocalAllowanceReservation? latest = null;
        string? originalTemplate = null;
        var previousAttempt = 0;
        using (var lookup = connection.CreateCommand())
        {
            lookup.Transaction = transaction;
            lookup.CommandText = """
                SELECT allowance_number, payload_json, status, sequence, attempt, allowance_date, template_json,
                       approver_employee_no, approved_at_utc
                FROM allowance_number_ledger
                WHERE seller_invoice=$seller AND environment=$environment AND work_item_id=$work
                ORDER BY attempt DESC LIMIT 1;
                """;
            lookup.Parameters.AddWithValue("$seller", sellerInvoice);
            lookup.Parameters.AddWithValue("$environment", environment);
            lookup.Parameters.AddWithValue("$work", workItemId);
            using var reader = lookup.ExecuteReader();
            if (reader.Read())
            {
                if (!string.Equals(reader.GetString(5), dateText, StringComparison.Ordinal))
                    throw new InvalidOperationException("Existing Work Item allowance date cannot change");
                latest = new LocalAllowanceReservation(
                    workItemId, reader.GetString(0), reader.GetString(1), reader.GetString(2), reader.GetInt32(3),
                    reader.GetString(7), DateTimeOffset.Parse(reader.GetString(8), CultureInfo.InvariantCulture));
                previousAttempt = reader.GetInt32(4);
                originalTemplate = reader.GetString(6);
            }
        }
        if (latest is not null)
        {
            if (!string.Equals(originalTemplate, templateJson, StringComparison.Ordinal) ||
                !string.Equals(latest.ApproverEmployeeNo, approverEmployeeNo, StringComparison.Ordinal) ||
                latest.ApprovedAtUtc != approvedAtUtc)
                throw new InvalidOperationException("Approved Work Item payload and manager identity are immutable");
            if (latest.Status == "reserved" && reviewedCollision is null)
            {
                transaction.Commit();
                return latest; // same number and immutable payload; no allocation
            }
            // Only a distinct operation after a provider-confirmed collision.
            // Never reallocate a sending/confirmed/unknown original attempt.
            if (latest.Status!="occupied_external" ||
                reviewedCollision is null || latest != reviewedCollision)
                throw new InvalidOperationException(
                    "Only a freshly revalidated external collision supports a new reservation");
        }

        if (reviewedCollision is not null && latest is null)
            throw new InvalidOperationException("Missing original collision attempt");
        if (reviewedCollision is not null)
        {
            // The status alone is insufficient for a new automatic number.
            // It must have been atomically paired with an explicit AMEGO
            // number-rejection code by this Local ledger.
            using var evidence = connection.CreateCommand();
            evidence.Transaction = transaction;
            evidence.CommandText = """
                SELECT provider_code FROM allowance_local_number_rejections
                WHERE seller_invoice=$seller AND environment=$env
                  AND work_item_id=$work AND allowance_number=$previous
                """;
            evidence.Parameters.AddWithValue("$seller", sellerInvoice);
            evidence.Parameters.AddWithValue("$env", environment);
            evidence.Parameters.AddWithValue("$work", workItemId);
            evidence.Parameters.AddWithValue("$previous", reviewedCollision.AllowanceNumber);
            var code = evidence.ExecuteScalar();
            if (code is null || !AmegoAllowanceErrorCodes.IsAllowanceNumberOccupied(
                Convert.ToInt32(code, CultureInfo.InvariantCulture)))
                throw new InvalidOperationException(
                    "Original number has no durable provider rejection evidence; stop and inspect");
        }
        int next;
        using (var sequence = connection.CreateCommand())
        {
            sequence.Transaction = transaction;
            sequence.CommandText = """
                SELECT COALESCE(MAX(sequence), 0) + 1 FROM allowance_number_ledger
                WHERE seller_invoice=$seller AND environment=$environment AND allowance_date=$date;
                """;
            sequence.Parameters.AddWithValue("$seller", sellerInvoice);
            sequence.Parameters.AddWithValue("$environment", environment);
            sequence.Parameters.AddWithValue("$date", dateText);
            next = Convert.ToInt32(sequence.ExecuteScalar(), CultureInfo.InvariantCulture);
        }
        if (next > AllowanceNumberGenerator.DailyMaximum)
            throw new InvalidOperationException("Allowance daily numbering capacity exhausted");
        var number = AllowanceNumberGenerator.Format(date, next);
        // Keep a complete frozen payload together with the durable assignment.
        var payload = new AllowanceIssueRequest
        {
            AllowanceNumber = number,
            AllowanceDate = template.AllowanceDate,
            AllowanceType = template.AllowanceType,
            BuyerIdentifier = template.BuyerIdentifier,
            BuyerName = template.BuyerName,
            BuyerAddress = template.BuyerAddress,
            BuyerTelephoneNumber = template.BuyerTelephoneNumber,
            BuyerEmailAddress = template.BuyerEmailAddress,
            ProductItem = template.ProductItem,
            TaxAmount = template.TaxAmount,
            TotalAmount = template.TotalAmount,
        };
        var payloadJson = JsonSerializer.Serialize(payload);
        using (var insert = connection.CreateCommand())
        {
            insert.Transaction = transaction;
            insert.CommandText = """
                INSERT INTO allowance_number_ledger
                (seller_invoice,environment,allowance_date,sequence,allowance_number,work_item_id,
                 attempt,template_json,payload_json,status,created_utc,approver_employee_no,approved_at_utc)
                VALUES ($seller,$environment,$date,$sequence,$number,$work,
                        $attempt,$template,$payload,'reserved',$created,$approver,$approved);
                """;
            insert.Parameters.AddWithValue("$seller", sellerInvoice);
            insert.Parameters.AddWithValue("$environment", environment);
            insert.Parameters.AddWithValue("$date", dateText);
            insert.Parameters.AddWithValue("$sequence", next);
            insert.Parameters.AddWithValue("$number", number);
            insert.Parameters.AddWithValue("$work", workItemId);
            insert.Parameters.AddWithValue("$attempt", previousAttempt + 1);
            insert.Parameters.AddWithValue("$template", templateJson);
            insert.Parameters.AddWithValue("$payload", payloadJson);
            insert.Parameters.AddWithValue("$created", DateTimeOffset.UtcNow.ToString("O", CultureInfo.InvariantCulture));
            insert.Parameters.AddWithValue("$approver", approverEmployeeNo);
            insert.Parameters.AddWithValue("$approved", approvedAtUtc.ToString("O", CultureInfo.InvariantCulture));
            if (insert.ExecuteNonQuery() != 1)
                throw new InvalidDataException("Failed to reserve allowance number");
        }
        transaction.Commit();
        return new LocalAllowanceReservation(workItemId, number, payloadJson, "reserved", next,
            approverEmployeeNo, approvedAtUtc);
    }

    // Read-only recovery by the original local work item identity. A sending
    // reservation is NOT permission to send again; only official readback can
    // promote it to confirmed.
    public LocalAllowanceReservation? FindLatest(
        string sellerInvoice, string environment, string workItemId)
    {
        using var connection = Open();
        using var query = connection.CreateCommand();
        query.CommandText = """
            SELECT allowance_number, payload_json, status, sequence, approver_employee_no, approved_at_utc
            FROM allowance_number_ledger
            WHERE seller_invoice=$seller AND environment=$environment
              AND work_item_id=$work
            ORDER BY attempt DESC LIMIT 1;
            """;
        query.Parameters.AddWithValue("$seller", Require(sellerInvoice, nameof(sellerInvoice)));
        query.Parameters.AddWithValue("$environment", Require(environment, nameof(environment)));
        query.Parameters.AddWithValue("$work", Require(workItemId, nameof(workItemId)));
        using var reader = query.ExecuteReader();
        return reader.Read()
            ? new LocalAllowanceReservation(workItemId, reader.GetString(0),
                reader.GetString(1), reader.GetString(2), reader.GetInt32(3),
                reader.GetString(4), DateTimeOffset.Parse(reader.GetString(5), CultureInfo.InvariantCulture))
            : null;
    }

    // Must commit immediately BEFORE sending the frozen payload. Never mark
    // an already-sending operation as safe for retry after a crash or timeout.
    internal int AttemptNumber(string sellerInvoice, string environment, string workItemId)
    {
        using var db=Open();using var sql=db.CreateCommand();
        sql.CommandText="SELECT COALESCE(MAX(attempt),0) FROM allowance_number_ledger WHERE seller_invoice=$seller AND environment=$env AND work_item_id=$work";
        sql.Parameters.AddWithValue("$seller",sellerInvoice);sql.Parameters.AddWithValue("$env",environment);sql.Parameters.AddWithValue("$work",workItemId);
        return Convert.ToInt32(sql.ExecuteScalar());
    }

    // The first POST of this number is recorded together with the move, before
    // the HTTP call leaves.
    public void MarkSending(string sellerInvoice, string environment, LocalAllowanceReservation reservation,
        DateTimeOffset? at = null) =>
        Move(sellerInvoice, environment, reservation, "reserved", "sending", postAt: at ?? DateTimeOffset.UtcNow);

    public LocalAllowancePostState GetPostState(string sellerInvoice, string environment,
        LocalAllowanceReservation reservation)
    {
        ArgumentNullException.ThrowIfNull(reservation);
        using var connection = Open();
        using var query = connection.CreateCommand();
        query.CommandText = """
            SELECT last_post_utc, last_response_code, pending_post, uncertain_post, closed_reason
            FROM allowance_number_ledger
            WHERE seller_invoice=$seller AND environment=$env AND work_item_id=$work
              AND allowance_number=$number
            """;
        query.Parameters.AddWithValue("$seller", Require(sellerInvoice, nameof(sellerInvoice)));
        query.Parameters.AddWithValue("$env", Require(environment, nameof(environment)));
        query.Parameters.AddWithValue("$work", reservation.WorkItemId);
        query.Parameters.AddWithValue("$number", reservation.AllowanceNumber);
        using var reader = query.ExecuteReader();
        if (!reader.Read()) throw new InvalidOperationException("找不到本機原折讓配號紀錄");
        var posted = reader.GetString(0);
        return new LocalAllowancePostState(
            posted.Length == 0 ? null : DateTimeOffset.Parse(posted, CultureInfo.InvariantCulture),
            reader.IsDBNull(1) ? null : reader.GetInt32(1),
            reader.GetInt64(2) != 0, reader.GetInt64(3) != 0, reader.GetString(4));
    }

    // Same number, another POST. AMEGO refuses a duplicate number (4040161), so
    // this can never create a second allowance. Committed before the HTTP call;
    // an earlier POST that never got an answer is remembered as uncertain.
    internal void BeginRepost(string sellerInvoice, string environment,
        LocalAllowanceReservation reservation, DateTimeOffset at) =>
        UpdatePostState(sellerInvoice, environment, reservation, """
            uncertain_post=CASE WHEN pending_post=1 THEN 1 ELSE uncertain_post END,
            last_post_utc=$at, last_response_code=NULL, pending_post=1
            """, at, null);

    // code NULL = no readable answer. 0 = accepted but not yet proven; both stay
    // uncertain forever (a later collision must read the number back first).
    internal void RecordPostResponse(string sellerInvoice, string environment,
        LocalAllowanceReservation reservation, int? code) =>
        UpdatePostState(sellerInvoice, environment, reservation, """
            last_response_code=$code, pending_post=0,
            uncertain_post=CASE WHEN $code IS NULL OR $code=0 THEN 1 ELSE uncertain_post END
            """, null, code);

    private void UpdatePostState(string sellerInvoice, string environment,
        LocalAllowanceReservation reservation, string assignments, DateTimeOffset? at, int? code)
    {
        ArgumentNullException.ThrowIfNull(reservation);
        using var connection = Open();
        using var command = connection.CreateCommand();
        command.CommandText = $"""
            UPDATE allowance_number_ledger SET {assignments}
            WHERE seller_invoice=$seller AND environment=$env AND work_item_id=$work
              AND allowance_number=$number AND payload_json=$payload AND status='sending'
            """;
        command.Parameters.AddWithValue("$seller", Require(sellerInvoice, nameof(sellerInvoice)));
        command.Parameters.AddWithValue("$env", Require(environment, nameof(environment)));
        command.Parameters.AddWithValue("$work", reservation.WorkItemId);
        command.Parameters.AddWithValue("$number", reservation.AllowanceNumber);
        command.Parameters.AddWithValue("$payload", reservation.PayloadJson);
        if (at is not null)
            command.Parameters.AddWithValue("$at", at.Value.ToUniversalTime().ToString("O", CultureInfo.InvariantCulture));
        if (assignments.Contains("$code", StringComparison.Ordinal))
            command.Parameters.AddWithValue("$code", (object?)code ?? DBNull.Value);
        if (command.ExecuteNonQuery() != 1)
            throw new InvalidOperationException("折讓配號狀態已改變，不能保存送出紀錄");
    }

    // The approved request is closed: AMEGO refused it for good, or the original
    // invoice can no longer be allowed. The number stays used and is never reused.
    public void MarkReturned(string sellerInvoice, string environment,
        LocalAllowanceReservation reservation, string reason, int? code)
    {
        ArgumentNullException.ThrowIfNull(reservation);
        using var connection = Open();
        using var command = connection.CreateCommand();
        command.CommandText = """
            UPDATE allowance_number_ledger
            SET status='returned', closed_reason=$reason, pending_post=0,
                last_response_code=COALESCE($code,last_response_code)
            WHERE seller_invoice=$seller AND environment=$env AND work_item_id=$work
              AND allowance_number=$number AND payload_json=$payload
              AND status IN ('reserved','sending','occupied_external')
            """;
        command.Parameters.AddWithValue("$reason", reason ?? string.Empty);
        command.Parameters.AddWithValue("$code", (object?)code ?? DBNull.Value);
        command.Parameters.AddWithValue("$seller", Require(sellerInvoice, nameof(sellerInvoice)));
        command.Parameters.AddWithValue("$env", Require(environment, nameof(environment)));
        command.Parameters.AddWithValue("$work", reservation.WorkItemId);
        command.Parameters.AddWithValue("$number", reservation.AllowanceNumber);
        command.Parameters.AddWithValue("$payload", reservation.PayloadJson);
        if (command.ExecuteNonQuery() != 1)
            throw new InvalidOperationException("折讓配號狀態已改變，不能退回結案");
    }

    // Caller may invoke this only for the actual FIRST g0401 response explicitly
    // rejecting this number; any uncertain prior attempt must be reconciled.
    public void MarkExternalCollision(string sellerInvoice, string environment,
        LocalAllowanceReservation reservation, int confirmedAmegoCode)
    {
        if (!AmegoAllowanceErrorCodes.IsAllowanceNumberOccupied(confirmedAmegoCode))
            throw new ArgumentException("No confirmed AMEGO number collision", nameof(confirmedAmegoCode));
        Move(sellerInvoice, environment, reservation, "sending", "occupied_external",
            confirmedAmegoCode);
    }

    // Record official *content* proof separately from transaction-origin proof.
    // Even a complete match must remain 'sending' until an independently
    // attributable financial confirmation policy is approved. No PII is
    // written to the audit table, only a digest of the queried snapshot.
    internal void RecordUnattributedFullMatch(string sellerInvoice,string environment,
        LocalAllowanceReservation reservation,string snapshotSha256)
    {
        ArgumentNullException.ThrowIfNull(reservation);
        if (snapshotSha256 is null || snapshotSha256.Length != 64 ||
            snapshotSha256.Any(c => c is not (>= '0' and <= '9' or >= 'a' and <= 'f')))
            throw new ArgumentException("Exact readback SHA256 required",nameof(snapshotSha256));
        using var connection = Open();
        using var command = connection.CreateCommand();
        command.CommandText = """
            INSERT INTO allowance_local_readback_audit (
                seller_invoice,environment,work_item_id,allowance_number,
                result_kind,snapshot_sha256,approver_employee_no,checked_at_utc)
            SELECT seller_invoice,environment,work_item_id,allowance_number,
                'full_match_unattributed',$digest,approver_employee_no,$at
            FROM allowance_number_ledger
            WHERE seller_invoice=$seller AND environment=$env AND
                work_item_id=$work AND allowance_number=$number AND
                payload_json=$payload AND approver_employee_no=$approver AND
                approved_at_utc=$approved AND status='sending'
            ORDER BY attempt DESC LIMIT 1;
            """;
        command.Parameters.AddWithValue("$seller",Require(sellerInvoice,nameof(sellerInvoice)));
        command.Parameters.AddWithValue("$env",Require(environment,nameof(environment)));
        command.Parameters.AddWithValue("$work",reservation.WorkItemId);
        command.Parameters.AddWithValue("$number",reservation.AllowanceNumber);
        command.Parameters.AddWithValue("$payload",reservation.PayloadJson);
        command.Parameters.AddWithValue("$approver",reservation.ApproverEmployeeNo);
        command.Parameters.AddWithValue("$approved",reservation.ApprovedAtUtc.ToString("O",
            CultureInfo.InvariantCulture));
        command.Parameters.AddWithValue("$digest",snapshotSha256);
        command.Parameters.AddWithValue("$at",DateTimeOffset.UtcNow.ToString("O",
            CultureInfo.InvariantCulture));
        if (command.ExecuteNonQuery()!=1)
            throw new InvalidOperationException("Local allowance Ledger changed; no readback audit written");
    }

    // A full original-number/item/status match is durable content evidence.
    // It completes this approved operation without claiming who originated it.
    public void MarkOfficiallyConfirmed(string sellerInvoice, string environment,
        LocalAllowanceReservation reservation)
    {
        using var db = Open();
        using var sql = db.CreateCommand();
        sql.CommandText = "SELECT COUNT(*) FROM allowance_local_readback_audit WHERE seller_invoice=$seller AND environment=$env AND work_item_id=$work AND allowance_number=$number AND result_kind='full_match_unattributed'";
        sql.Parameters.AddWithValue("$seller", sellerInvoice);
        sql.Parameters.AddWithValue("$env", environment);
        sql.Parameters.AddWithValue("$work", reservation.WorkItemId);
        sql.Parameters.AddWithValue("$number", reservation.AllowanceNumber);
        if (Convert.ToInt64(sql.ExecuteScalar()) == 0)
            throw new InvalidOperationException("缺少完整官方比對證據，不能結案");
        Move(sellerInvoice, environment, reservation, "sending", "confirmed");
    }

    private void Move(string sellerInvoice, string environment,
        LocalAllowanceReservation reservation, string from, string to,
        int? confirmedRejectionCode = null, DateTimeOffset? postAt = null)
    {
        ArgumentNullException.ThrowIfNull(reservation);
        using var connection = Open();
        using var transaction = connection.BeginTransaction(deferred: false);
        using var command = connection.CreateCommand();
        command.Transaction = transaction;
        if (from == "reserved") RequireOpenWorkItem(connection, transaction, reservation.WorkItemId);
        command.CommandText = """
            UPDATE allowance_number_ledger SET status=$to,
                last_post_utc=CASE WHEN $post<>'' THEN $post ELSE last_post_utc END,
                last_response_code=CASE WHEN $post<>'' THEN NULL ELSE last_response_code END,
                pending_post=CASE WHEN $post<>'' THEN 1 ELSE pending_post END
            WHERE seller_invoice=$seller AND environment=$environment
              AND work_item_id=$work AND allowance_number=$number
              AND payload_json=$payload AND status=$from;
            """;
        command.Parameters.AddWithValue("$post", postAt is null ? "" :
            postAt.Value.ToUniversalTime().ToString("O", CultureInfo.InvariantCulture));
        command.Parameters.AddWithValue("$to", to);
        command.Parameters.AddWithValue("$from", from);
        command.Parameters.AddWithValue("$seller", Require(sellerInvoice, nameof(sellerInvoice)));
        command.Parameters.AddWithValue("$environment", Require(environment, nameof(environment)));
        command.Parameters.AddWithValue("$work", reservation.WorkItemId);
        command.Parameters.AddWithValue("$number", reservation.AllowanceNumber);
        command.Parameters.AddWithValue("$payload", reservation.PayloadJson);
        if (command.ExecuteNonQuery() != 1)
            throw new InvalidOperationException("Allowance operation state changed or was already sent; reconcile with AMEGO");
        if (confirmedRejectionCode is int code)
        {
            using var proof = connection.CreateCommand();
            proof.Transaction = transaction;
            proof.CommandText = """
                INSERT INTO allowance_local_number_rejections
                (seller_invoice,environment,work_item_id,allowance_number,
                 provider_code,recorded_utc)
                VALUES($seller,$environment,$work,$number,$code,$at)
                """;
            proof.Parameters.AddWithValue("$seller", Require(sellerInvoice, nameof(sellerInvoice)));
            proof.Parameters.AddWithValue("$environment", Require(environment, nameof(environment)));
            proof.Parameters.AddWithValue("$work", reservation.WorkItemId);
            proof.Parameters.AddWithValue("$number", reservation.AllowanceNumber);
            proof.Parameters.AddWithValue("$code", code);
            proof.Parameters.AddWithValue("$at", DateTimeOffset.UtcNow.ToString("O", CultureInfo.InvariantCulture));
            if (proof.ExecuteNonQuery() != 1)
                throw new InvalidOperationException("Provider rejection proof was not saved");
        }
        transaction.Commit();
    }

    private static void RequireOpenWorkItem(SqliteConnection connection, SqliteTransaction transaction, string workItemId)
    {
        using var guard = connection.CreateCommand();
        guard.Transaction = transaction;
        guard.CommandText = "SELECT COUNT(*) FROM sync_issues WHERE local_id=CAST($work AS INTEGER) AND CAST(local_id AS TEXT)=$work AND TRIM(resolved_utc)<>''";
        guard.Parameters.AddWithValue("$work", workItemId);
        if (Convert.ToInt64(guard.ExecuteScalar(), CultureInfo.InvariantCulture) != 0)
            throw new InvalidOperationException("原折讓申請已結束，不能配號或送出");
    }

    private SqliteConnection Open()
    {
        var connection = new SqliteConnection(new SqliteConnectionStringBuilder
        {
            DataSource = databasePath, Mode = SqliteOpenMode.ReadWrite,
            Cache = SqliteCacheMode.Private, Pooling = false,
        }.ToString());
        connection.Open();
        using var command = connection.CreateCommand();
        command.CommandText = "PRAGMA busy_timeout=5000; PRAGMA synchronous=FULL;";
        command.ExecuteNonQuery();
        return connection;
    }

    private static string Require(string value, string name) =>
        string.IsNullOrWhiteSpace(value) ? throw new ArgumentException("Value required", name) : value.Trim();
}
