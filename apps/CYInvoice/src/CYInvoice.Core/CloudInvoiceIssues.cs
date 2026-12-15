using System.Text.Json;
using System.Text.Json.Nodes;
using CYInvoice.Core.Invoicing;

namespace CYInvoice.Core.Storage;

// The existing runtime sync owns transport. The checkpoint holds only the acknowledged
// maintenance snapshot and the read-only rows to display, never a second f0401 copy.
internal sealed class CloudInvoiceIssues
{
    private readonly string account;
    private readonly string scope;
    private readonly string seller;
    private readonly Settings settings;
    private readonly InvoiceSyncStateStore state;
    private readonly InvoiceStore invoices;
    private readonly string repairs;
    public JsonObject Report { get; } = new();

    private static string Scope(Settings settings) =>
        $"invoice-issues:{settings.CloudWorkspaceId}:{settings.CloudDeviceId}";

    public CloudInvoiceIssues(InvoiceSyncStateStore state, InvoiceStore invoices,
        IReadOnlyList<InvoiceSyncIssue> unresolved, Settings settings, string seller)
    {
        this.settings = settings;
        this.seller = seller;
        account = settings.Environment + "|" + seller;
        scope = Scope(settings);
        this.state = state;
        this.invoices = invoices;
        var local = unresolved
            .Where(i => InvoiceSyncIssueTypes.RequiresRepair(i.IssueType) &&
                (settings.Environment != Environments.Test || i.IssueType != InvoiceSyncIssueTypes.RemoteNotFound))
            .Select(i => new { kind = i.IssueType, invoiceNumber = i.InvoiceNumber,
                orderId = i.OrderId, createdUtc = i.CreatedUtc.UtcDateTime });
        repairs = JsonSerializer.Serialize(local);
        if (repairs != state.Checkpoint(account, scope + ":reported"))
            Report["repairs"] = JsonNode.Parse(repairs);
        Report["attempts"] = invoices.UnknownReports(settings.Environment, seller);
    }

    public void Accept(JsonElement result)
    {
        foreach (var item in result.GetProperty("outcomes").EnumerateArray())
            invoices.ApplyUnknownOutcome(settings.Environment, seller, item);
        state.SaveCheckpoint(account, scope, result.GetProperty("rows").GetRawText());
        if (Report.ContainsKey("repairs"))
            state.SaveCheckpoint(account, scope + ":reported", repairs);
    }

    public static IEnumerable<InvoiceSyncIssue> Read(string directory, Settings settings, string account)
    {
        if (settings.CloudMode != CloudModes.CloudPreferred) yield break;
        var saved = new InvoiceSyncStateStore(directory).Checkpoint(account, Scope(settings));
        if (string.IsNullOrEmpty(saved)) yield break;
        using var json = JsonDocument.Parse(saved);
        long id = 0;
        foreach (var row in json.RootElement.EnumerateArray())
        {
            var kind = row.GetProperty("kind").GetString()!;
            var computer = row.GetProperty("computer").GetString()!;
            var created = row.GetProperty("created");
            var time = created.ValueKind == JsonValueKind.Number
                ? DateTimeOffset.FromUnixTimeMilliseconds(created.GetInt64()) : created.GetDateTimeOffset();
            var label = kind != "unknown_issue" ? "請回報程式維修" :
                row.GetProperty("state").GetString() == "problem" ? "光貿帳號設定錯誤" : "雲端查明中";
            yield return new InvoiceSyncIssue(--id, account, row.GetProperty("invoiceNumber").GetString()!,
                row.GetProperty("orderId").GetString()!, kind, label, time, null) { SourceComputer = computer };
        }
    }
}
