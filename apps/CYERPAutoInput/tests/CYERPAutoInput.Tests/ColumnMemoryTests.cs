using Xunit;

namespace CYERPAutoInput.Tests;

public class ColumnMemoryTests
{
    private static Dictionary<int, int> Whole() => new() { [0] = 93, [1] = 596, [3] = 744, [4] = 803, [5] = 1031, [6] = 863, [7] = 1121 };

    private static Dictionary<int, int> WithoutBatch(int shift = 0) =>
        Whole().Where(c => c.Key != 5).ToDictionary(c => c.Key, c => c.Value + shift);

    [Fact]
    public void A_missed_column_is_where_it_was()
    {
        var memory = new ColumnMemory();
        Assert.Null(memory.Find(WithoutBatch(), 5));
        memory.Remember(Whole());
        memory.Remember(WithoutBatch());
        Assert.Equal(1031, memory.Find(WithoutBatch(1), 5));
    }

    [Fact]
    public void Moved_columns_are_not_trusted()
    {
        var memory = new ColumnMemory();
        memory.Remember(Whole());
        Assert.Null(memory.Find(WithoutBatch(60), 5));
        memory.Remember(WithoutBatch(60));
        Assert.Null(memory.Find(WithoutBatch(60), 5));
    }
}
