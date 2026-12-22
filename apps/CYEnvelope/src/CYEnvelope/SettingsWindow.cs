using System.Windows;
using System.Windows.Controls;

namespace CYEnvelope;

public sealed class SettingsWindow : Window
{
    public bool RebindRequested { get; private set; }

    public SettingsWindow(AppSettings settings, bool canRebind = false)
    {
        Title = "設定"; Width = 420; SizeToContent = SizeToContent.Height; ResizeMode = ResizeMode.NoResize;
        DesktopUi.Dialog(this);
        var panel = new StackPanel { Margin = new Thickness(20) };
        Content = panel;
        panel.Children.Add(DesktopUi.Heading("輸入方式"));
        var direct = new CheckBox { Content = "直接點選信封欄位輸入", IsChecked = settings.DirectEntry };
        panel.Children.Add(direct);
        panel.Children.Add(new TextBlock { Text = "關閉後，使用主畫面左側的收件資料欄。", TextWrapping = TextWrapping.Wrap,
            Foreground = DesktopUi.Muted, Margin = new Thickness(0, 8, 0, 12) });
        panel.Children.Add(DesktopUi.Heading("雲端連線"));
        panel.Children.Add(new TextBlock { Text = string.IsNullOrEmpty(settings.CloudUrl) ? "（尚未連線）" : settings.CloudUrl,
            TextWrapping = TextWrapping.Wrap, Margin = new Thickness(0, 0, 0, 8) });
        var rebind = DesktopUi.Action("變更雲端網址…", (_, _) => { RebindRequested = true; DialogResult = true; });
        rebind.HorizontalAlignment = HorizontalAlignment.Left; rebind.IsEnabled = canRebind;
        panel.Children.Add(rebind);
        panel.Children.Add(new TextBlock { Text = canRebind ? "變更後需重新登入。" : "只有管理員可以變更雲端網址。",
            TextWrapping = TextWrapping.Wrap, Foreground = DesktopUi.Muted, Margin = new Thickness(0, 6, 0, 20) });
        panel.Children.Add(new TextBlock { Text = "信封字體請在「格式設定」中隨版型選擇。", TextWrapping = TextWrapping.Wrap,
            Foreground = DesktopUi.Muted, Margin = new Thickness(0, 0, 0, 24) });
        var actions = new StackPanel { Orientation = Orientation.Horizontal, HorizontalAlignment = HorizontalAlignment.Right };
        var cancel = DesktopUi.Action("取消", (_, _) => Close()); cancel.IsCancel = true;
        actions.Children.Add(cancel);
        var save = DesktopUi.Action("儲存", (_, _) =>
        {
            settings.DirectEntry = direct.IsChecked == true;
            DialogResult = true;
        }, true);
        save.IsDefault = true; save.Margin = new Thickness(0); actions.Children.Add(save);
        panel.Children.Add(actions);
    }
}
