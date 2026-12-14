using Xunit;

namespace CYERPAutoInput.Tests;

public class BatchSummaryTests
{
    [Fact]
    public void Sections_become_rows_with_status_order_and_detail()
    {
        var rows = BatchSummary.Rows(
        [
            new("已完成 2 張：", ["90000000000001 → T01-20260101001，發票 AB12345678", "90000000000002 → T01-20260101002"]),
            new("需人工處理 1 張（未輸入 ERP）：", ["90000000000003：物流商「測試物流」沒有設定貨運別"]),
            new("需要人工處理 1 筆：", ["訂單 2601010ABCDEFG：庫存不足"]),
            new("其他事項：", ["配送方式「冷凍」有 1 筆，程式不處理，請人工出貨。"]),
            new("重複略過 0 張：", [])
        ]);
        Assert.Equal(5, rows.Count);
        Assert.Equal(new BatchSummaryRow("已完成", "90000000000001", "T01-20260101001，發票 AB12345678"), rows[0]);
        Assert.False(rows[0].NeedsPerson);
        Assert.Equal(new BatchSummaryRow("需人工處理", "90000000000003", "物流商「測試物流」沒有設定貨運別"), rows[2]);
        Assert.True(rows[2].NeedsPerson);
        Assert.Equal("2601010ABCDEFG", rows[3].OrderSn);
        Assert.Equal("需要人工處理", rows[3].Status);
        Assert.Equal(("其他事項", ""), (rows[4].Status, rows[4].OrderSn));
        Assert.StartsWith("配送方式", rows[4].Detail);
        var chat = Assert.Single(BatchSummary.Rows([new("已用聊聊通知買家 1 筆：", ["訂單 2601010ABCDEFG（發票）"])]));
        Assert.Equal(("2601010ABCDEFG", "（發票）"), (chat.OrderSn, chat.Detail));
    }

    [Fact]
    public void Copy_is_tab_separated_with_the_stop()
    {
        var text = BatchSummary.Tsv("已儲存 1 / 2 張。", [new BatchSummaryRow("已完成", "90000000000001", "T01-1")], "停止於：訂單 90000000000002");
        Assert.Contains("已完成\t90000000000001\tT01-1", text);
        Assert.EndsWith("停止於：訂單 90000000000002", text);
    }

    [Fact]
    public void FailureTextListsOnlyOrdersForAPerson()
    {
        var rows = BatchSummary.Rows([
            new BatchSummarySection("已完成 1 張：", ["X0000001 → T01-001"]),
            new BatchSummarySection("失敗 1 張（未儲存，已略過）：", ["X0000002：品號不存在（ERP 單據已放棄）"])
        ]);
        var text = BatchSummary.FailureText("MO店+批次", "已儲存 1 / 2 張。", rows, null, new DateTime(2026, 12, 7, 11, 5, 0));
        Assert.NotNull(text);
        Assert.Contains("X0000002", text);
        Assert.Contains("品號不存在", text);
        Assert.DoesNotContain("X0000001", text);
        Assert.Equal("需人工處理_MO店+批次_20261207-110500.txt", BatchSummary.FailureFileName("MO店+批次", new DateTime(2026, 12, 7, 11, 5, 0)));
    }

    [Fact]
    public void NothingForAPersonNoFile() =>
        Assert.Null(BatchSummary.FailureText("x", "ok", BatchSummary.Rows([new BatchSummarySection("已完成 1 張：", ["X0000001 → T01-001"])]), null, DateTime.Now));

    [Fact]
    public void CombinedRowsCarryTheirPlatform()
    {
        var rows = BatchSummary.Rows([new BatchSummarySection("失敗 1 張（未儲存，已略過）：", ["X0000002：品號不存在"]) { Source = "MO店+" }]);
        var row = Assert.Single(rows);
        Assert.Equal("MO店+｜失敗", row.Label);
        Assert.True(row.NeedsPerson);
        Assert.Contains("MO店+｜失敗", BatchSummary.FailureText("全自動印單", "x", rows, null, DateTime.Now));
    }

    [Fact]
    public void StockWarningsStayOffTheDesktopFile()
    {
        var rows = BatchSummary.Rows([
            new BatchSummarySection("需要人工處理 2 筆：", [
                "訂單 X0000001：已出貨，ERP 銷貨單 T01-001 已儲存，請確認：\n・ERP 顯示庫存量或批號量不足（已按確定繼續），需人工確認",
                "訂單 X0000002：已出貨，ERP 銷貨單 T01-002 已儲存，請確認：\n・ERP 顯示庫存量或批號量不足（已按確定繼續），需人工確認\n・ERP 列印：沒有印出"]),
            new BatchSummarySection("需人工確認：", ["X0000003（T01-003）第 1 列 A1：ERP 顯示庫存量或批號量不足（已按確定繼續），需人工確認"])
        ]);
        var text = BatchSummary.FailureText("x", "ok", rows, null, DateTime.Now);
        Assert.NotNull(text);
        Assert.DoesNotContain("X0000001", text);
        Assert.DoesNotContain("X0000003", text);
        Assert.Contains("X0000002", text);
        Assert.Contains("ERP 列印", text);
        Assert.DoesNotContain("庫存量", text);
        Assert.Null(BatchSummary.FailureText("x", "ok", rows.Where(r => r.OrderSn != "X0000002").ToList(), null, DateTime.Now));
    }

    [Fact]
    public void InformationNotesStayOffTheDesktopFile()
    {
        var rows = BatchSummary.Rows([
            new BatchSummarySection("已完成 1 張：", ["X0000001 → T01-001"]),
            new BatchSummarySection("其他事項：", ["CYInvoice（正式環境）：1／1 筆發票已帶入預覽。"])
        ]);
        Assert.Null(BatchSummary.FailureText("x", "ok", rows, null, DateTime.Now));
        var missing = BatchSummary.Rows([new BatchSummarySection("其他事項：", ["CYInvoice（正式環境）：1／2 筆發票已帶入預覽。"])]);
        Assert.NotNull(BatchSummary.FailureText("x", "ok", missing, null, DateTime.Now));
    }
}
