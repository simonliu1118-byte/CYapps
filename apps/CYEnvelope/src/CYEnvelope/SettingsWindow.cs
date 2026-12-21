using System.Windows;
using System.Windows.Controls;

namespace CYEnvelope;

public sealed class SettingsWindow : Window
{
    public SettingsWindow(AppSettings settings)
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
        panel.Children.Add(DesktopUi.Heading("雲端帳號"));
        var cloud = new CheckBox { Content = "使用雲端帳號登入（CY ID）", IsChecked = settings.UseCloud };
        panel.Children.Add(cloud);
        panel.Children.Add(new TextBlock { Text = "雲端服務網址（https）", Margin = new Thickness(0, 10, 0, 5) });
        var cloudUrl = new TextBox { Text = settings.CloudUrl, IsEnabled = settings.UseCloud };
        System.Windows.Automation.AutomationProperties.SetName(cloudUrl, "雲端服務網址");
        panel.Children.Add(cloudUrl);
        cloud.Checked += (_, _) => cloudUrl.IsEnabled = true;
        cloud.Unchecked += (_, _) => cloudUrl.IsEnabled = false;
        var cloudError = new TextBlock { Foreground = new System.Windows.Media.SolidColorBrush(System.Windows.Media.Color.FromRgb(0xB4, 0x37, 0x37)),
            TextWrapping = TextWrapping.Wrap, Margin = new Thickness(0, 6, 0, 0) };
        panel.Children.Add(cloudError);
        panel.Children.Add(new TextBlock { Text = "雲端模式要先登入才能使用；離線或連不上雲端時會鎖定。更改在下次啟動程式時生效。目前登入只管能否使用，客戶資料尚未改放雲端。",
            TextWrapping = TextWrapping.Wrap, Foreground = DesktopUi.Muted, Margin = new Thickness(0, 6, 0, 20) });
        panel.Children.Add(new TextBlock { Text = "信封字體請在「格式設定」中隨版型選擇。", TextWrapping = TextWrapping.Wrap,
            Foreground = DesktopUi.Muted, Margin = new Thickness(0, 0, 0, 24) });
        var actions = new StackPanel { Orientation = Orientation.Horizontal, HorizontalAlignment = HorizontalAlignment.Right };
        var cancel = DesktopUi.Action("取消", (_, _) => Close()); cancel.IsCancel = true;
        actions.Children.Add(cancel);
        var save = DesktopUi.Action("儲存", (_, _) =>
        {
            if (cloud.IsChecked == true && !CloudUrl.TryNormalize(cloudUrl.Text, out _))
            {
                cloudError.Text = "請輸入有效的 https 網址（例如 https://…）。"; cloudUrl.Focus(); return;
            }
            settings.DirectEntry = direct.IsChecked == true;
            settings.UseCloud = cloud.IsChecked == true;
            settings.CloudUrl = CloudUrl.TryNormalize(cloudUrl.Text, out var normalized) ? normalized : cloudUrl.Text.Trim();
            DialogResult = true;
        }, true);
        save.IsDefault = true; save.Margin = new Thickness(0); actions.Children.Add(save);
        panel.Children.Add(actions);
    }
}
