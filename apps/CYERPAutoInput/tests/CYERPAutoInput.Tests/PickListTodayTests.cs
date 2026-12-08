using Xunit;

namespace CYERPAutoInput.Tests;

public class PickListTodayTests
{
    private static PickRecordLine L(string code, decimal q) => new(code, "品名" + code, q, "支");

    [Fact]
    public void ListsEachPlatformAndWhatErpDidNotTake()
    {
        var list = new PickList(["S100"]);
        list.Add([L("X00001", 2), L("S100", 1)], "蝦皮", true);
        list.Add([L("X00001", 1)], "MO店+", false);
        var item = Assert.Single(list.Items);
        Assert.Equal(3, item.Quantity);
        Assert.Equal(1, item.NotEntered);
        Assert.Equal("蝦皮 2、MO店+ 1（ERP 未輸入 1）", item.SourceText);
    }

    [Fact]
    public void TodayStartsEmptyEachDayAndFollowsTheSetting()
    {
        var path = Path.Combine(Path.GetTempPath(), "cy-pick-" + Guid.NewGuid().ToString("N") + ".json");
        try
        {
            var day = new DateTime(2026, 12, 8);
            var today = TodayPicks.Load(path, day);
            today.Record(new PickRecord("蝦皮", "A1", true, true, [L("X00001", 1)]));
            today.Record(new PickRecord("手動", "", false, true, [L("X00002", 5)]));
            today.Record(new PickRecord("蝦皮", "A1", true, true, [L("X00001", 2)])); // entered again: replaces
            today.Save(path);

            var again = TodayPicks.Load(path, day);
            Assert.Equal(2, again.Records.Count);
            Assert.Equal(2, again.ToPickList([], withManual: false).Items.Single().Quantity);
            Assert.Equal(2, again.ToPickList([], withManual: true).Items.Count);
            Assert.Empty(TodayPicks.Load(path, day.AddDays(1)).Records);
        }
        finally { File.Delete(path); }
    }
}
