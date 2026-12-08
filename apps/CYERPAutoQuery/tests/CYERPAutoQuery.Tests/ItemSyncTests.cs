using System.Text.Json.Nodes;
using Xunit;

namespace CYERPAutoQuery.Tests;

/// <summary>商品主檔同步 (ITEM_SYNC, user 2026-12-09), fake values only.</summary>
public class ItemSyncTests
{
    private static string Claim(string job) => $$"""{"ok":true,"data":{"job":{{job}}},"requestId":"r"}""";

    // The 資料瀏覽 export: title row as ERP writes it (「 會計」「 NTD」 with a leading space).
    private static List<(string Name, List<string[]> Rows)> Export(params string[] codes)
    {
        var titles = ItemFieldCatalog.Header.Select(f => f.Column is "會計" or "POS介面" or "商品" or "NTD" ? " " + f.Column : f.Column).Append("版次").ToArray();
        var rows = new List<string[]> { new[] { "品號盤點" }, new[] { "" }, titles };
        rows.AddRange(codes.Select(c => titles.Select(t => t.Trim() == "品號" ? c : t.Trim() == "NTD" ? "12.5" : "x").ToArray()));
        return [("單頭資料", rows)];
    }

    [Fact]
    public void ClaimTakesCodesOrARange()
    {
        var codes = ErpAgentProtocol.ParseClaim(Claim("""{"id":"j1","queryType":"ITEM_SYNC","codes":["A00002","A00001"],"includeCost":true}"""))!;
        Assert.Equal(["A00002", "A00001"], codes.Codes);
        Assert.True(codes.IncludeCost && codes.IsBusiness);
        var range = ErpAgentProtocol.ParseClaim(Claim("""{"id":"j2","queryType":"ITEM_SYNC","codeFrom":"A00001","codeTo":"A00500"}"""))!;
        Assert.Equal(("A00001", "A00500", false), (range.CodeFrom, range.CodeTo, range.IncludeCost));
        Assert.Throws<InvalidDataException>(() => ErpAgentProtocol.ParseClaim(Claim("""{"id":"j3","queryType":"ITEM_SYNC","codeFrom":"B","codeTo":"A"}""")));
        var tooMany = "[" + string.Join(",", Enumerable.Range(0, 101).Select(i => $"\"X{i:00000}\"")) + "]";
        Assert.Throws<InvalidDataException>(() => ErpAgentProtocol.ParseClaim(Claim($$"""{"id":"j4","queryType":"ITEM_SYNC","codes":{{tooMany}}}""")));
        Assert.Contains("ITEM_SYNC", ErpAgentJob.SupportedTypes);
    }

    [Fact]
    public void RangeExportIsCheckedSortedAndCostsOnlyWhenAllowed()
    {
        Assert.Equal("(INVMB.MB001 >= N'A00001' AND INVMB.MB001 <= N'A00500')", ItemCodeConditions.Range("A00001", "A00500"));
        var items = ItemCodeConditions.ParseRange(Export("A00002", "A00001"), "A00001", "A00500");
        Assert.Equal(["A00001", "A00002"], items.Select(i => ItemSearchResult.Value(i, "品號")));
        Assert.Equal("12.5", ItemSearchResult.Value(items[0], "最近進價本國幣"));
        Assert.Throws<InvalidDataException>(() => ItemCodeConditions.ParseRange(Export("B00001"), "A00001", "A00500"));

        var job = ErpAgentProtocol.ParseClaim(Claim("""{"id":"j2","queryType":"ITEM_SYNC","codeFrom":"A00001","codeTo":"A00500"}"""))!;
        var body = JsonNode.Parse(ErpAgentProtocol.ItemSyncBody(job, new ItemSearchResult("r", items, 2, TimeSpan.FromSeconds(9)), "V1.4.0"))!;
        Assert.Equal(("FOUND", 2, true), (body["outcome"]!.GetValue<string>(), body["total"]!.GetValue<int>(), body["truncated"]!.GetValue<bool>()));
        var names = body["items"]![0]!["fields"]!.AsArray().Select(f => f!["name"]!.GetValue<string>()).ToList();
        Assert.Contains("會計分類", names);
        Assert.DoesNotContain("標準進價", names);
        Assert.DoesNotContain("最近進價本國幣", names);
        Assert.Equal(ItemFieldCatalog.Header.Count(f => !f.Cost), names.Count);
    }
}
