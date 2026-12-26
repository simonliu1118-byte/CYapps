using System.Text.Json.Nodes;
using Xunit;

namespace CYERPAutoQuery.Tests;

/// <summary>供應廠商主檔同步 (SUPPLIER_SYNC, user 2026-12-27), fake values only.</summary>
public class SupplierSyncTests
{
    private static string Claim(string job) => $$"""{"ok":true,"data":{"job":{{job}}},"requestId":"r"}""";

    /// <summary>The export titles as ERP writes them: 個月逢 three times, 版次 after 公司全名, a title broken across lines.</summary>
    private static string[] Titles(params string[] leaveOut)
    {
        var titles = new List<string>();
        foreach (var f in SupplierSyncFieldCatalog.Fields)
        {
            if (leaveOut.Contains(f)) continue;
            titles.Add(f switch
            {
                _ when SupplierSyncFieldCatalog.DayNames.Contains(f) => "個月逢",
                "結帳日期:驗收後" => "結帳日期：\n驗收後",
                "付款日期:結帳後" => " 付款日期: 結帳後 ",
                _ => f
            });
            if (f == "公司全名") titles.Add("版次");
        }
        titles.Add("不認得的欄位");
        return titles.ToArray();
    }

    private static List<(string Name, List<string[]> Rows)> Export(string[] titles, params string[] codes)
    {
        var rows = new List<string[]> { new[] { "", "", "", "", "供應廠商資料建立作業" }, new[] { "" }, titles };
        rows.AddRange(codes.Select(code =>
        {
            var day = 0;
            return titles.Select(t => t switch
            {
                "廠商代號" => code,
                "公司全名" => " 測試廠商甲 ",
                "個月逢" => $"D{++day}",
                "廠商描述" => "第一行\r\n第二行",
                "版次" => "0000",
                "備註" => "",
                _ => "v"
            }).ToArray();
        }));
        return [("單頭資料", rows)];
    }

    [Fact]
    public void CatalogHasEveryCyWebField()
    {
        Assert.Equal(57, SupplierSyncFieldCatalog.Fields.Count);
        Assert.Equal(57, SupplierSyncFieldCatalog.Fields.Distinct().Count());
        Assert.DoesNotContain("版次", SupplierSyncFieldCatalog.Fields);
        Assert.Equal("廠商代號", SupplierSyncFieldCatalog.Fields[0]);
    }

    [Fact]
    public void ClaimTakesCodesOrARange()
    {
        var codes = ErpAgentProtocol.ParseClaim(Claim("""{"id":"s1","queryType":"SUPPLIER_SYNC","codes":["X0002","X0001"]}"""))!;
        Assert.Equal(ErpAgentJob.SupplierSyncType, codes.QueryType);
        Assert.Equal(["X0002", "X0001"], codes.Codes);
        Assert.True(codes.IsBusiness);
        Assert.False(codes.IncludeCost);
        Assert.Equal("廠商同步 2 個廠商代號", codes.Display);
        var range = ErpAgentProtocol.ParseClaim(Claim("""{"id":"s2","queryType":"SUPPLIER_SYNC","codeFrom":"0","codeTo":"zzzz"}"""))!;
        Assert.Equal(("0", "zzzz"), (range.CodeFrom, range.CodeTo));
        Assert.Equal("廠商同步 0～zzzz", range.Display);
        Assert.Throws<InvalidDataException>(() => ErpAgentProtocol.ParseClaim(Claim("""{"id":"s3","queryType":"SUPPLIER_SYNC","codeFrom":"X9","codeTo":"X1"}""")));
        Assert.Throws<InvalidDataException>(() => ErpAgentProtocol.ParseClaim(Claim("""{"id":"s4","queryType":"SUPPLIER_SYNC","codeFrom":"X'1","codeTo":"X9"}""")));
        Assert.Throws<InvalidDataException>(() => ErpAgentProtocol.ParseClaim(Claim("""{"id":"s5","queryType":"SUPPLIER_SYNC","codes":[]}""")));
        Assert.Contains("SUPPLIER_SYNC", ErpAgentJob.SupportedTypes);
    }

    [Fact]
    public void ConditionsNameSupplierCodeOnly()
    {
        Assert.Equal("(PURMA.MA001 <= N'zzz')", SupplierSync.UpTo("zzz"));
        Assert.Equal("(PURMA.MA001 >= N'X0001' AND PURMA.MA001 <= N'X0500')", SupplierSync.Range("X0001", "X0500"));
        Assert.Equal("(PURMA.MA001 = N'X0001')\r\n  OR (PURMA.MA001 = N'X0002')", SupplierSync.Condition(["X0001", "X0002"]));
        Assert.Throws<ArgumentException>(() => SupplierSync.Range("X'", "X9"));
        Assert.Equal("(COPMA.MA001 <= N'zzz')", CustomerSync.UpTo("zzz"));
    }

    [Fact]
    public void ExportIsMappedByTitleWithThreeDayColumns()
    {
        var rows = SupplierSyncExport.Parse(Export(Titles(), "X0002", "X0001"));
        Assert.Equal(["X0002", "X0001"], rows.Select(r => ItemSearchResult.Value(r, "廠商代號")));
        var row = rows[0];
        Assert.Equal(SupplierSyncFieldCatalog.Fields, row.Select(f => f.Name));
        Assert.Equal(("D1", "D2", "D3"), (ItemSearchResult.Value(row, "結帳日期 個月逢"), ItemSearchResult.Value(row, "付款日期 個月逢"),
            ItemSearchResult.Value(row, "票期 個月逢")));
        Assert.Equal("測試廠商甲", ItemSearchResult.Value(row, "公司全名"));
        Assert.Equal("第一行\n第二行", ItemSearchResult.Value(row, "廠商描述"));
        Assert.Equal("", ItemSearchResult.Value(row, "備註"));
        Assert.Equal("v", ItemSearchResult.Value(row, "結帳日期:驗收後"));
        Assert.Equal("v", ItemSearchResult.Value(row, "付款日期:結帳後"));
        Assert.DoesNotContain(row, f => f.Name is "版次" or "不認得的欄位" or "個月逢");
    }

    [Fact]
    public void AMissingColumnFailsTheWholeExport()
    {
        var ex = Assert.Throws<InvalidDataException>(() => SupplierSyncExport.Parse(Export(Titles("廠商描述"), "X0001")));
        Assert.Contains("廠商描述", ex.Message);
        Assert.Equal(ErpAgentErrorCode.EXPORT_FAILED, ErpAgentProtocol.Classify(ex));
        Assert.Throws<InvalidDataException>(() => SupplierSyncExport.Parse(Export(Titles("票期 個月逢"), "X0001")));
    }

    [Fact]
    public void PagesFollowCyWebOrderAndRefuseDuplicates()
    {
        var rows = SupplierSyncExport.Parse(Export(Titles(), "X0003", "X0001", "-Y01", "X0002"));
        var page = SupplierSync.Page(rows, "0", new string('z', 40));
        Assert.Equal(["X0001", "X0002", "X0003"], page.Select(r => ItemSearchResult.Value(r, "廠商代號")));
        var twice = SupplierSyncExport.Parse(Export(Titles(), "X0001", "x0001"));
        Assert.Throws<InvalidDataException>(() => SupplierSync.Page(twice, "0", "zzz"));
        Assert.Throws<InvalidDataException>(() => SupplierSync.ForCodes(rows, ["X0001"]));
    }

    [Fact]
    public void BodyHasEveryFieldAndEchoesTheRequest()
    {
        var job = ErpAgentProtocol.ParseClaim(Claim("""{"id":"s2","queryType":"SUPPLIER_SYNC","codeFrom":"X0001","codeTo":"X0500"}"""))!;
        var items = SupplierSync.Page(SupplierSyncExport.Parse(Export(Titles(), "X0002", "X0001")), "X0001", "X0500");
        var body = JsonNode.Parse(ErpAgentProtocol.SupplierSyncBody(job, new ItemSearchResult("r", items, null, TimeSpan.FromSeconds(3)), true, "V1.4.9"))!;
        Assert.Equal(("FOUND", 2, true), (body["outcome"]!.GetValue<string>(), body["total"]!.GetValue<int>(), body["truncated"]!.GetValue<bool>()));
        Assert.Equal(("X0001", "X0500"), (body["codeFrom"]!.GetValue<string>(), body["codeTo"]!.GetValue<string>()));
        var fields = body["items"]![0]!["fields"]!.AsArray();
        Assert.Equal(SupplierSyncFieldCatalog.Fields, fields.Select(f => f!["name"]!.GetValue<string>()));
        Assert.Equal("X0001", fields[0]!["value"]!.GetValue<string>());
        var codesJob = ErpAgentProtocol.ParseClaim(Claim("""{"id":"s1","queryType":"SUPPLIER_SYNC","codes":["X0009"]}"""))!;
        var empty = JsonNode.Parse(ErpAgentProtocol.SupplierSyncBody(codesJob, new ItemSearchResult("r", [], null, TimeSpan.Zero), true, "V1.4.9"))!;
        Assert.Equal(("NOT_FOUND", 0, false), (empty["outcome"]!.GetValue<string>(), empty["total"]!.GetValue<int>(), empty["truncated"]!.GetValue<bool>()));
        Assert.Equal(["X0009"], empty["codes"]!.AsArray().Select(c => c!.GetValue<string>()));
    }
}
