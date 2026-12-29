using System.Text.Json.Nodes;
using Xunit;

namespace CYERPAutoQuery.Tests;

/// <summary>
/// ACPR12 未結案應付明細表 export with fake values, in the column order of the user's sample (2026-12-30):
/// one row per 憑證 repeating its 應付憑單, a row without 廠商代號 after each supplier and one for the whole report last.
/// </summary>
public class PayableQueryTests
{
    private static readonly string[] Titles =
    [
        "廠商代號", "廠商名稱", "日期", "應付憑單", "發票號碼", "幣別", "原幣應付帳款", "原幣應付稅額", "原幣未付帳款",
        "憑證號碼", "憑證日期", "原幣未稅金額", "原幣稅額", "本幣未稅金額", "本幣稅額",
    ];

    private static string[] Row(string supplier, string no, string unpaid, string voucher, string amount, string currency = "NTD") =>
        [supplier, "假廠商" + supplier, "2026/09/30", no, "", currency, unpaid, "5", unpaid, voucher, "2026/09/10", amount, "5", amount, "5"];

    private static string[] Sum(string unpaid, string count) =>
        ["", "", "", "", "NTD", "", unpaid, "0", unpaid, count, "", "0", "0", "0", "0"];

    private static IReadOnlyList<(string Name, List<string[]> Rows)> Export(params string[][] rows) => [("ACPR12", [Titles, .. rows])];

    private static IReadOnlyList<(string Name, List<string[]> Rows)> TwoSuppliers(string total = "1149.980469", string count = "3筆") => Export(
        Row("V0001", "904A-20260930001", "1000.480469", "905A-20260901001", "900"),
        Row("V0001", "904A-20260930001", "1000.480469", "905A-20260902001", "95.48"),
        Row("V0001", "904A-20260930002", "-50.5", "906A-20260910001", "-50.5"),
        Sum("949.980469", "2筆"),
        Row("V0002", "904A-20260930003", "200", "905A-20260905001", "195"),
        Sum("200", "1筆"),
        Sum(total, count));

    [Fact]
    public void GroupsVouchersAndSkipsTheSums()
    {
        var bills = PayableExport.Parse(TwoSuppliers());
        Assert.Equal(["904A-20260930001", "904A-20260930002", "904A-20260930003"], bills.Select(b => b.PayableNo));
        Assert.Equal([1000.48m, -50.5m, 200m], bills.Select(b => b.Unpaid));
        Assert.Equal(["905A-20260901001", "905A-20260902001"], bills[0].Vouchers.Select(v => v.VoucherNo));
        Assert.Equal(new DateOnly(2026, 9, 30), bills[0].Date);
        Assert.Equal("V0002", bills[2].SupplierCode);
    }

    [Fact]
    public void RefusesAnIncompleteReport()
    {
        Assert.Throws<InvalidDataException>(() => PayableExport.Parse(TwoSuppliers(total: "1200")));
        Assert.Throws<InvalidDataException>(() => PayableExport.Parse(TwoSuppliers(count: "4筆")));
        Assert.Throws<InvalidDataException>(() => PayableExport.Parse(Export(Row("V0001", "904A-20260930001", "10", "905A-20260901001", "10"))));
        Assert.Throws<InvalidDataException>(() => PayableExport.Parse(Export(Row("V0001", "904A-20260930001", "10", "905A-20260901001", "10", "USD"), Sum("10", "1筆"))));
        Assert.Empty(PayableExport.Parse(Export()));
    }

    [Fact]
    public void ClaimNeedsNoParametersAndTheBodyIsCompact()
    {
        var job = ErpAgentProtocol.ParseClaim("""{"ok":true,"data":{"job":{"id":"j1","queryType":"PAYABLE","expiresAt":"x"}}}""")!;
        Assert.Equal(("j1", "PAYABLE"), (job.Id, job.QueryType));
        Assert.True(job.IsBusiness);
        var body = JsonNode.Parse(ErpAgentProtocol.PayableBody(new PayableResult(PayableExport.Parse(TwoSuppliers()), TimeSpan.FromSeconds(2)), "V1.4.10"))!;
        Assert.Equal("FOUND", (string?)body["outcome"]);
        Assert.Equal(3, (int)body["total"]!);
        Assert.False((bool)body["truncated"]!);
        var first = body["payables"]![0]!;
        Assert.Equal(1000.48m, (decimal)first["unpaid"]!);
        Assert.Equal("""["905A-20260901001","2026-09-10",900,5]""", first["vouchers"]![0]!.ToJsonString());
        Assert.Equal("NOT_FOUND", (string?)JsonNode.Parse(ErpAgentProtocol.PayableBody(new PayableResult([], TimeSpan.Zero), "V1.4.10"))!["outcome"]);
    }
}
