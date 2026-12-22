using System.Windows;
using System.Windows.Controls;
using System.Windows.Threading;

namespace CYEnvelope;

public enum UpdateAnswer { Now, Later, Interrupted }

// A short countdown before the program closes itself to update (same as the other CY desktop programs):
// 「立即更新」, 「稍後再更新」 (30 minutes), or it stops by itself when someone starts typing.
public sealed class UpdateCountdownWindow : Window
{
    private readonly DispatcherTimer _tick = new() { Interval = TimeSpan.FromSeconds(1) };
    private readonly TextBlock _text = new() { TextWrapping = TextWrapping.Wrap, Margin = new Thickness(0, 0, 0, 20) };
    private int _left;

    public UpdateAnswer Answer { get; private set; } = UpdateAnswer.Later;

    public UpdateCountdownWindow(string version, int seconds, Func<bool> busy)
    {
        _left = seconds;
        Title = "CYEnvelope 更新";
        Width = 440; SizeToContent = SizeToContent.Height; ResizeMode = ResizeMode.NoResize; Topmost = true;
        DesktopUi.Dialog(this);
        WindowStartupLocation = WindowStartupLocation.CenterScreen;
        var panel = new StackPanel { Margin = new Thickness(22, 20, 22, 18) };
        Content = panel;
        panel.Children.Add(DesktopUi.Heading($"有新版 V{version}"));
        panel.Children.Add(new ProgressBar { IsIndeterminate = true, Height = 4, Margin = new Thickness(0, 0, 0, 14) });
        panel.Children.Add(_text);
        var actions = new StackPanel { Orientation = Orientation.Horizontal, HorizontalAlignment = HorizontalAlignment.Right };
        var later = DesktopUi.Action("稍後再更新", (_, _) => Finish(UpdateAnswer.Later));
        var now = DesktopUi.Action("立即更新", (_, _) => Finish(UpdateAnswer.Now), true);
        now.IsDefault = true; now.Margin = new Thickness(0);
        actions.Children.Add(later); actions.Children.Add(now);
        panel.Children.Add(actions);
        void Render() => _text.Text = $"{_left} 秒後自動更新並重新開啟程式。\n客戶資料與設定不受影響。";
        Render();
        _tick.Tick += (_, _) =>
        {
            if (busy()) { Finish(UpdateAnswer.Interrupted); return; }
            if (--_left <= 0) { Finish(UpdateAnswer.Now); return; }
            Render();
        };
        Loaded += (_, _) => { Activate(); _tick.Start(); };
        Closed += (_, _) => _tick.Stop();
    }

    private void Finish(UpdateAnswer answer)
    {
        Answer = answer;
        _tick.Stop();
        Close();
    }
}
