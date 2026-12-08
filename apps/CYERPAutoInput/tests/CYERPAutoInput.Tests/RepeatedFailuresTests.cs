using Xunit;

namespace CYERPAutoInput.Tests;

public class RepeatedFailuresTests
{
    [Fact]
    public void ThreeInARowForOneReasonStops()
    {
        var failures = new RepeatedFailures(3);
        Assert.False(failures.Add("A"));
        Assert.False(failures.Add("A"));
        Assert.True(failures.Add("A"));
    }

    [Fact]
    public void AnotherReasonOrASuccessStartsOver()
    {
        var failures = new RepeatedFailures(3);
        failures.Add("A");
        failures.Add("A");
        Assert.False(failures.Add("B"));
        failures.Add("B");
        failures.Reset();
        Assert.False(failures.Add("B"));
        Assert.False(failures.Add("B"));
    }
}
