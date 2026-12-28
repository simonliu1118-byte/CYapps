using Xunit;

namespace CYERPAutoInput.Tests;

/// <summary>All data here is fictitious; real 酷澎 exports must never be committed.</summary>
public class CoupangOrderImportTests
{
    private static readonly string[] Header =
    [
        "編號", "捆綁配送編號", "訂單編號", "配送渠道", "快遞公司", "寄件單號", "公司商品代碼", "顯示產品名稱",
        "應開立予買家之發票金額", "應開立予酷澎之發票金額", "銷售價格", "運費類型", "運費", "數量", "選項價格", "配送訊息", "統一編號"
    ];

    private static readonly CoupangMapping Mapping = new("T01", "C0001", "酷澎訂單", "D901", "S100",
        new Dictionary<string, string> { ["新竹"] = "F3", ["黑貓"] = "F4" });

    private static string[] Row(string orderSn, string code, string invoice, string price, string shipping, string qty = "1",
        string carrier = "新竹物流", string taxId = "") =>
        ["1", "B1", orderSn, "CH", carrier, "T100", code, "測試商品", invoice, "0.0", Subtotal(price, qty), "已付費", shipping, qty, price, "按電鈴", taxId];

    // 銷售價格 is the row's subtotal: 選項價格 × 數量 (user's export 2026-12-28).
    private static string Subtotal(string price, string qty) =>
        decimal.TryParse(price, out var p) && decimal.TryParse(qty, out var q) ? (p * q).ToString(System.Globalization.CultureInfo.InvariantCulture) : price;

    [Fact]
    public void Maps_a_single_item_order_with_shipping()
    {
        var result = CoupangOrderImport.Parse([Header, Row("90000000000001", "X00001", "187", "120", "67")]);
        Assert.Empty(result.Errors);
        var order = CoupangOrderImport.ToImported(Assert.Single(result.Orders), Mapping);
        Assert.Equal([new ImportedItem("X00001", "1", "120"), new ImportedItem("S100", "1", "67")], order.Items);
        var header = order.HeaderValues();
        Assert.Equal("酷澎訂單90000000000001", header["trade_note"]);
        Assert.Equal("F3", header["freight_type"]);
        Assert.Equal("187", header["cod"]);
        Assert.Equal("67", header["freight_fee"]);
        Assert.Equal("T100", header["ship_addr1"]);
        Assert.False(header.ContainsKey("tax_id"));
        Assert.Empty(order.HandoffReason);
        Assert.True(order.InvoiceEditable);
    }

    [Fact]
    public void Several_products_with_the_whole_amount_on_every_row_count_it_once()
    {
        // User's export 2026-11-09 (numbers made up): two products at 120, 240 on both rows.
        var result = CoupangOrderImport.Parse(
        [
            Header,
            Row("90000000000009", "X00010", "240", "120", "0"),
            Row("90000000000009", "X00011", "240", "120", "0")
        ]);
        Assert.Empty(result.Errors);
        var parsed = Assert.Single(result.Orders);
        Assert.True(parsed.RepeatedTotal);
        Assert.Equal(240m, parsed.InvoiceTotal);
        Assert.Equal(0m, parsed.Discount);
        var order = CoupangOrderImport.ToImported(parsed, Mapping);
        Assert.Equal([new ImportedItem("X00010", "1", "120"), new ImportedItem("X00011", "1", "120")], order.Items);
        Assert.Equal("240", order.HeaderValues()["cod"]);
        // A CYInvoice before V3.1.48 adds the rows up: such an order is held from it.
        Assert.NotEmpty(InvoiceExpectation.Of(parsed).Hold);
        Assert.False(CyInvoiceLink.TakesCoupangTotalOnce("2.6.21+0"));
        Assert.True(CyInvoiceLink.TakesCoupangTotalOnce("3.1.48+0"));
        Assert.True(CyInvoiceLink.TakesCoupangTotalOnce("3.2.0"));
        Assert.False(CyInvoiceLink.TakesCoupangTotalOnce(""));

        // Rows with amounts of their own are added up as before, and not held.
        var own = Assert.Single(CoupangOrderImport.Parse(
        [
            Header,
            Row("90000000000010", "X00010", "100", "120", "0"),
            Row("90000000000010", "X00011", "120", "120", "0")
        ]).Orders);
        Assert.False(own.RepeatedTotal);
        Assert.Equal(220m, own.InvoiceTotal);
        Assert.Empty(InvoiceExpectation.Of(own).Hold);
    }

    [Fact]
    public void Free_shipping_and_a_discount_give_only_the_discount_item()
    {
        var result = CoupangOrderImport.Parse([Header, Row("90000000000002", "X00002", "180", "100", "0", qty: "2")]);
        var order = CoupangOrderImport.ToImported(Assert.Single(result.Orders), Mapping);
        Assert.Equal([new ImportedItem("X00002", "2", "100"), new ImportedItem("D901", "1", "-20")], order.Items);
        Assert.False(order.HeaderValues().ContainsKey("freight_fee"));
    }

    [Fact]
    public void A_tax_id_without_invoice_name_is_flagged_but_allowed()
    {
        var result = CoupangOrderImport.Parse([Header, Row("90000000000003", "X00003", "100", "100", "0", taxId: "12345678")]);
        var order = CoupangOrderImport.ToImported(Assert.Single(result.Orders), Mapping);
        Assert.Equal("12345678", order.HeaderValues()["tax_id"]);
        Assert.True(order.MissingInvoiceName);
        Assert.Empty(order.ValidationError());
    }

    [Fact]
    public void Hands_off_missing_codes_and_unknown_carriers()
    {
        var result = CoupangOrderImport.Parse(
        [
            Header,
            Row("90000000000004", "", "100", "100", "0"),
            Row("90000000000005", "X00005", "100", "100", "0", carrier: "某某物流")
        ]);
        Assert.Contains("沒有公司商品代碼", CoupangOrderImport.ToImported(result.Orders[0], Mapping).HandoffReason);
        Assert.Contains("沒有設定貨運別", CoupangOrderImport.ToImported(result.Orders[1], Mapping).HandoffReason);
    }

    [Fact]
    public void Leaves_out_an_order_whose_invoice_exceeds_price_plus_shipping()
    {
        var result = CoupangOrderImport.Parse([Header, Row("90000000000006", "X00006", "200", "100", "67")]);
        Assert.Empty(result.Orders);
        Assert.Contains("金額對不上", Assert.Single(result.Errors));
    }

    [Fact]
    public void Reports_a_file_without_the_coupang_header()
    {
        var result = CoupangOrderImport.Parse([["order_sn", "product_info"]]);
        Assert.Empty(result.Orders);
        Assert.Contains("酷澎", Assert.Single(result.Errors));
    }

    [Fact]
    public void Quantity_two_takes_the_option_price_as_unit_price()
    {
        // The user's samples 2026-12-28 (amounts only): 數量 2, 選項價格 80, 銷售價格 160, 發票 160;
        // 數量 2, 選項價格 330, 銷售價格 660, 發票 610 (酷澎 bore 50).
        var result = CoupangOrderImport.Parse([Header,
            ["1", "B1", "90000000000101", "CH", "新竹物流", "T101", "X00001", "測試商品", "160", "0", "160", "免運", "0", "2", "80", "", ""],
            ["1", "B2", "90000000000102", "CH", "新竹物流", "T102", "X00002", "測試商品", "610", "50", "660", "免運", "0", "2", "330", "", ""]]);
        Assert.Empty(result.Errors);
        var first = CoupangOrderImport.ToImported(result.Orders[0], Mapping);
        Assert.Equal([new ImportedItem("X00001", "2", "80")], first.Items);
        var second = CoupangOrderImport.ToImported(result.Orders[1], Mapping);
        Assert.Equal([new ImportedItem("X00002", "2", "330"), new ImportedItem("D901", "1", "-50")], second.Items);
    }

    [Fact]
    public void Option_price_that_does_not_fit_the_subtotal_is_reported()
    {
        var result = CoupangOrderImport.Parse([Header,
            ["1", "B1", "90000000000103", "CH", "新竹物流", "T103", "X00001", "測試商品", "150", "0", "150", "免運", "0", "2", "80", "", ""]]);
        Assert.Empty(result.Orders);
        Assert.Contains(result.Errors, e => e.Contains("選項價格", StringComparison.Ordinal));
    }
}
