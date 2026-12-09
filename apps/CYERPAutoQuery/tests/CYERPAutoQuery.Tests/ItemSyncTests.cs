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
        Assert.Equal("(INVMB.MB001 <= N'zzz')", ItemCodeConditions.UpTo("zzz"));
        var exported = ItemCodeConditions.ParseRange(Export("A00002", "A00001"));
        Assert.Equal(["A00002", "A00001"], exported.Select(i => ItemSearchResult.Value(i, "品號")));   // ERP's order kept
        Assert.Equal("(INVMB.MB001 >= N'A00494' AND INVMB.MB001 <= N'zzz')", ItemCodeConditions.Range("A00494", "zzz"));
        var items = ItemCodeConditions.Page(exported, "0", "zzz").Items;
        Assert.Equal(["A00001", "A00002"], items.Select(i => ItemSearchResult.Value(i, "品號")));
        Assert.Equal("12.5", ItemSearchResult.Value(items[0], "最近進價本國幣"));
        Assert.Single(ItemCodeConditions.ParseRange(Export("-B00001")));  // ERP's own order decides the range

        var job = ErpAgentProtocol.ParseClaim(Claim("""{"id":"j2","queryType":"ITEM_SYNC","codeFrom":"A00001","codeTo":"A00500"}"""))!;
        var body = JsonNode.Parse(ErpAgentProtocol.ItemSyncBody(job, new ItemSearchResult("r", items, null, TimeSpan.FromSeconds(9)), true, "V1.4.2"))!;
        Assert.Equal(("FOUND", 2, true), (body["outcome"]!.GetValue<string>(), body["total"]!.GetValue<int>(), body["truncated"]!.GetValue<bool>()));
        var names = body["items"]![0]!["fields"]!.AsArray().Select(f => f!["name"]!.GetValue<string>()).ToList();
        Assert.Contains("會計分類", names);
        Assert.DoesNotContain("標準進價", names);
        Assert.DoesNotContain("最近進價本國幣", names);
        Assert.Equal(ItemFieldCatalog.Header.Count(f => !f.Cost), names.Count);
    }

    [Fact]
    public void RangePagesFollowCyWebOrderFiveHundredAtATime()
    {
        var codes = Enumerable.Range(1, 1200).Select(i => $"A{i:00000}").Append("a00003").Append("-X01").Reverse().ToArray();
        var rows = ItemCodeConditions.ParseRange(Export(codes));
        var (first, more) = ItemCodeConditions.Page(rows, "0", new string('z', 40));
        Assert.True(more);
        Assert.Equal(500, first.Count);
        Assert.Equal("A00001", ItemSearchResult.Value(first[0], "品號"));   // 「-X01」 is before 「0」; 「a00003」 is a duplicate of A00003
        var last = ItemSearchResult.Value(first[^1], "品號");
        Assert.Equal("A00500", last);
        var (second, _) = ItemCodeConditions.Page(rows, last, new string('z', 40));
        Assert.Equal(last, ItemSearchResult.Value(second[0], "品號"));      // the seam row again; CY Web drops it
        var (third, end) = ItemCodeConditions.Page(rows, "A01000", new string('z', 40));
        Assert.False(end);
        Assert.Equal(201, third.Count);
    }
}
