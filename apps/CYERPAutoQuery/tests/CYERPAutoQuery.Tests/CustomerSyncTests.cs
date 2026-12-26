using System.Text.Json.Nodes;
using Xunit;

namespace CYERPAutoQuery.Tests;

/// <summary>客戶主檔同步 (CUSTOMER_SYNC, user 2026-12-27), fake values only.</summary>
public class CustomerSyncTests
{
    private static string Claim(string job) => $$"""{"ok":true,"data":{"job":{{job}}},"requestId":"r"}""";

    /// <summary>The export titles as ERP writes them: 郵遞區號 four times, 版次 after the names, line breaks inside two titles.</summary>
    private static string[] Titles(params string[] leaveOut)
    {
        var titles = new List<string>();
        foreach (var f in CustomerSyncFieldCatalog.Fields)
        {
            if (leaveOut.Contains(f)) continue;
            titles.Add(f switch
            {
                _ when CustomerSyncFieldCatalog.ZipNames.Contains(f) => "郵遞區號",
                "結帳日期 每月" => "結帳日期\n每月",
                "預計收款日 結帳後" => " 預計收款日  結帳後 ",
                _ => f
            });
            if (f == "客戶全名") titles.Add("版次");
        }
        titles.Add("不認得的欄位");
        return titles.ToArray();
    }

    private static List<(string Name, List<string[]> Rows)> Export(string[] titles, params string[] codes)
    {
        var rows = new List<string[]> { new[] { "客戶資料建立作業" }, new[] { "" }, titles };
        rows.AddRange(codes.Select(code =>
        {
            var zip = 0;
            return titles.Select(t => t switch
            {
                "客戶代號" => code,
                "客戶全名" => " 測試客戶甲 ",
                "郵遞區號" => $"Z{++zip}",
                "客戶描述" => "第一行\r\n第二行",
                "版次" => "9",
                "備註" => "",
                _ => "v"
            }).ToArray();
        }));
        return [("單頭資料", rows)];
    }

    [Fact]
    public void CatalogHasEveryCyWebField()
    {
        Assert.Equal(103, CustomerSyncFieldCatalog.Fields.Count);
        Assert.Equal(103, CustomerSyncFieldCatalog.Fields.Distinct().Count());
        Assert.DoesNotContain("版次", CustomerSyncFieldCatalog.Fields);
        Assert.Equal("客戶代號", CustomerSyncFieldCatalog.Fields[0]);
    }

    [Fact]
    public void ClaimTakesCodesOrARange()
    {
        var codes = ErpAgentProtocol.ParseClaim(Claim("""{"id":"c1","queryType":"CUSTOMER_SYNC","codes":["T00002","T00001"]}"""))!;
        Assert.Equal(ErpAgentJob.CustomerSyncType, codes.QueryType);
        Assert.Equal(["T00002", "T00001"], codes.Codes);
        Assert.True(codes.IsBusiness);
        Assert.False(codes.IncludeCost);
        Assert.Equal("客戶同步 2 個客戶代號", codes.Display);
        var range = ErpAgentProtocol.ParseClaim(Claim("""{"id":"c2","queryType":"CUSTOMER_SYNC","codeFrom":"0","codeTo":"zzzz"}"""))!;
        Assert.Equal(("0", "zzzz"), (range.CodeFrom, range.CodeTo));
        Assert.Equal("客戶同步 0～zzzz", range.Display);
        // codeFrom ≦ codeTo compared the way CY Web does (case-insensitively).
        Assert.NotNull(ErpAgentProtocol.ParseClaim(Claim("""{"id":"c3","queryType":"CUSTOMER_SYNC","codeFrom":"t00001","codeTo":"T00009"}""")));
        Assert.Throws<InvalidDataException>(() => ErpAgentProtocol.ParseClaim(Claim("""{"id":"c4","queryType":"CUSTOMER_SYNC","codeFrom":"T9","codeTo":"T1"}""")));
        Assert.Throws<InvalidDataException>(() => ErpAgentProtocol.ParseClaim(Claim("""{"id":"c5","queryType":"CUSTOMER_SYNC","codeFrom":"T'1","codeTo":"T9"}""")));
        Assert.Throws<InvalidDataException>(() => ErpAgentProtocol.ParseClaim(Claim("""{"id":"c6","queryType":"CUSTOMER_SYNC","codes":[]}""")));
        var tooMany = "[" + string.Join(",", Enumerable.Range(0, 101).Select(i => $"\"T{i:00000}\"")) + "]";
        Assert.Throws<InvalidDataException>(() => ErpAgentProtocol.ParseClaim(Claim($$"""{"id":"c7","queryType":"CUSTOMER_SYNC","codes":{{tooMany}}}""")));
        Assert.Contains("CUSTOMER_SYNC", ErpAgentJob.SupportedTypes);
    }

    [Fact]
    public void ConditionsNameCustomerCodeOnly()
    {
        Assert.Equal("(COPMA.MA001 <= N'zzz')", CustomerSync.UpTo("zzz"));
        Assert.Equal("(COPMA.MA001 >= N'T00001' AND COPMA.MA001 <= N'T00500')", CustomerSync.Range("T00001", "T00500"));
        Assert.Equal("(COPMA.MA001 = N'T00001')\r\n  OR (COPMA.MA001 = N'T00002')", CustomerSync.Condition(["T00001", "T00002"]));
        Assert.Throws<ArgumentException>(() => CustomerSync.Range("T'", "T9"));
        // ITEM_SYNC's conditions are unchanged.
        Assert.Equal("(INVMB.MB001 <= N'zzz')", ItemCodeConditions.UpTo("zzz"));
    }

    [Fact]
    public void ExportIsMappedByTitleWithFourZipCodes()
    {
        var rows = CustomerSyncExport.Parse(Export(Titles(), "T00002", "T00001"));
        Assert.Equal(["T00002", "T00001"], rows.Select(r => ItemSearchResult.Value(r, "客戶代號")));   // ERP's order kept
        var row = rows[0];
        Assert.Equal(CustomerSyncFieldCatalog.Fields, row.Select(f => f.Name));
        Assert.Equal(("Z1", "Z2", "Z3", "Z4"), (ItemSearchResult.Value(row, "登記郵遞區號"), ItemSearchResult.Value(row, "發票郵遞區號"),
            ItemSearchResult.Value(row, "送貨郵遞區號"), ItemSearchResult.Value(row, "文件郵遞區號")));
        Assert.Equal("測試客戶甲", ItemSearchResult.Value(row, "客戶全名"));
        Assert.Equal("第一行\n第二行", ItemSearchResult.Value(row, "客戶描述"));
        Assert.Equal("", ItemSearchResult.Value(row, "備註"));
        Assert.Equal("v", ItemSearchResult.Value(row, "結帳日期 每月"));
        Assert.Equal("v", ItemSearchResult.Value(row, "預計收款日 結帳後"));
        Assert.DoesNotContain(row, f => f.Name is "版次" or "不認得的欄位" or "郵遞區號");
    }

    [Fact]
    public void AMissingColumnFailsTheWholeExport()
    {
        var ex = Assert.Throws<InvalidDataException>(() => CustomerSyncExport.Parse(Export(Titles("客戶描述"), "T00001")));
        Assert.Contains("客戶描述", ex.Message);
        Assert.Equal(ErpAgentErrorCode.EXPORT_FAILED, ErpAgentProtocol.Classify(ex));
        // Three 郵遞區號 leave 文件郵遞區號 missing.
        Assert.Throws<InvalidDataException>(() => CustomerSyncExport.Parse(Export(Titles("文件郵遞區號"), "T00001")));
    }

    [Fact]
    public void PagesFollowCyWebOrderAndRefuseDuplicates()
    {
        var rows = CustomerSyncExport.Parse(Export(Titles(), "T00003", "T00001", "-X01", "T00002"));
        var page = CustomerSync.Page(rows, "0", new string('z', 40));
        Assert.Equal(["T00001", "T00002", "T00003"], page.Select(r => ItemSearchResult.Value(r, "客戶代號")));
        var twice = CustomerSyncExport.Parse(Export(Titles(), "T00001", "t00001"));
        Assert.Throws<InvalidDataException>(() => CustomerSync.Page(twice, "0", "zzz"));
        Assert.Throws<InvalidDataException>(() => CustomerSync.ForCodes(rows, ["T00001"]));   // only T00001 was asked for
        Assert.Equal(2, CustomerSync.ForCodes(CustomerSyncExport.Parse(Export(Titles(), "T00002", "T00001")), ["T00001", "T00002"]).Count);
    }

    [Fact]
    public void BodyHasEveryFieldAndEchoesTheRequest()
    {
        var job = ErpAgentProtocol.ParseClaim(Claim("""{"id":"c2","queryType":"CUSTOMER_SYNC","codeFrom":"T00001","codeTo":"T00500"}"""))!;
        var items = CustomerSync.Page(CustomerSyncExport.Parse(Export(Titles(), "T00002", "T00001")), "T00001", "T00500");
        var body = JsonNode.Parse(ErpAgentProtocol.CustomerSyncBody(job, new ItemSearchResult("r", items, null, TimeSpan.FromSeconds(3)), true, "V1.4.8"))!;
        Assert.Equal(("FOUND", 2, true), (body["outcome"]!.GetValue<string>(), body["total"]!.GetValue<int>(), body["truncated"]!.GetValue<bool>()));
        Assert.Equal(("T00001", "T00500"), (body["codeFrom"]!.GetValue<string>(), body["codeTo"]!.GetValue<string>()));
        Assert.Null(body["codes"]);
        Assert.Empty(body["fields"]!.AsArray());
        Assert.Empty(body["warehouses"]!.AsArray());
        Assert.Equal("V1.4.8", body["agentVersion"]!.GetValue<string>());
        Assert.Equal(3000, body["elapsedMs"]!.GetValue<long>());
        var fields = body["items"]![0]!["fields"]!.AsArray();
        Assert.Equal(CustomerSyncFieldCatalog.Fields, fields.Select(f => f!["name"]!.GetValue<string>()));
        Assert.Equal("T00001", fields[0]!["value"]!.GetValue<string>());

        var codesJob = ErpAgentProtocol.ParseClaim(Claim("""{"id":"c1","queryType":"CUSTOMER_SYNC","codes":["T00009"]}"""))!;
        var empty = JsonNode.Parse(ErpAgentProtocol.CustomerSyncBody(codesJob, new ItemSearchResult("r", [], null, TimeSpan.Zero), true, "V1.4.8"))!;
        Assert.Equal(("NOT_FOUND", 0, false), (empty["outcome"]!.GetValue<string>(), empty["total"]!.GetValue<int>(), empty["truncated"]!.GetValue<bool>()));
        Assert.Equal(["T00009"], empty["codes"]!.AsArray().Select(c => c!.GetValue<string>()));
        Assert.Null(empty["codeFrom"]);
    }
}
