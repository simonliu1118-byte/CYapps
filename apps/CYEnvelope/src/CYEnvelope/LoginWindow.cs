using System.Text.RegularExpressions;
using System.Windows;
using System.Windows.Controls;
using System.Windows.Media;

namespace CYEnvelope;

// Cloud mode sign-in. The employee number is remembered for convenience; the password and the
// session token are only kept in memory and are never written to disk.
public sealed class LoginWindow : Window
{
    private static readonly Brush Danger = new SolidColorBrush(Color.FromRgb(0xB4, 0x37, 0x37));
    private readonly ICloudClient _client;
    private readonly TextBox _employee = new() { MaxLength = 4, Margin = new Thickness(0, 0, 0, 12), ToolTip = "4 碼員工編號" };
    private readonly PasswordBox _password = new() { Margin = new Thickness(0, 0, 0, 8) };
    private readonly TextBlock _error = new() { Foreground = Danger, TextWrapping = TextWrapping.Wrap, MinHeight = 38, Margin = new Thickness(0, 0, 0, 8) };
    private readonly Button _signIn;
    private readonly Button _cancel;
    private bool _modal, _busy;

    public CloudSession? Session { get; private set; }

    public LoginWindow(ICloudClient client, string employeeNo = "", string? notice = null)
    {
        _client = client;
        Title = "登入 CYEnvelope";
        Width = 420; SizeToContent = SizeToContent.Height; ResizeMode = ResizeMode.NoResize;
        DesktopUi.Dialog(this);
        var panel = new StackPanel { Margin = new Thickness(24) };
        Content = panel;
        panel.Children.Add(DesktopUi.Heading("登入"));
        panel.Children.Add(new TextBlock
        {
            Text = notice ?? "請使用 CY ID 員工帳號登入。登入後才能使用客戶資料與列印。",
            TextWrapping = TextWrapping.Wrap, Foreground = DesktopUi.Muted, Margin = new Thickness(0, 0, 0, 16)
        });
        panel.Children.Add(new TextBlock { Text = "員工編號", Margin = new Thickness(0, 0, 0, 5) });
        _employee.Text = employeeNo;
        System.Windows.Automation.AutomationProperties.SetName(_employee, "員工編號");
        panel.Children.Add(_employee);
        panel.Children.Add(new TextBlock { Text = "密碼", Margin = new Thickness(0, 0, 0, 5) });
        System.Windows.Automation.AutomationProperties.SetName(_password, "密碼");
        panel.Children.Add(_password);
        panel.Children.Add(_error);
        var actions = new StackPanel { Orientation = Orientation.Horizontal, HorizontalAlignment = HorizontalAlignment.Right };
        _cancel = DesktopUi.Action("取消", (_, _) => Close(), false, cancel: true);
        _signIn = DesktopUi.Action("登入", async (_, _) => await SubmitAsync(), true);
        _signIn.IsDefault = true; _signIn.Margin = new Thickness(0);
        actions.Children.Add(_cancel); actions.Children.Add(_signIn);
        panel.Children.Add(actions);
        // Employee number first; when it is remembered the password is what the person types next.
        Loaded += (_, _) => (_employee.Text.Length == 4 ? (Control)_password : _employee).Focus();
        Closing += (_, e) => { if (_busy) e.Cancel = true; };
    }

    // Used by the sign-in button and by checks; returns whether the person is now signed in.
    public async Task<bool> SubmitAsync()
    {
        if (_busy) return false;
        var employeeNo = _employee.Text.Trim();
        if (!Regex.IsMatch(employeeNo, @"^\d{4}$"))
        {
            Show(CloudMessages.For(CloudFailure.InvalidInput)); _employee.Focus(); return false;
        }
        if (_password.Password.Length == 0)
        {
            Show("請輸入密碼。"); _password.Focus(); return false;
        }
        SetBusy(true);
        CloudResult<CloudSession> result;
        try { result = await _client.LoginAsync(employeeNo, _password.Password); }
        finally { SetBusy(false); }
        _password.Clear();
        if (!result.Succeeded || result.Value is null)
        {
            Show(CloudMessages.For(result.Failure, result.RetryAfterSeconds));
            _password.Focus();
            return false;
        }
        Session = result.Value;
        if (_modal) DialogResult = true; else Close();
        return true;
    }

    private void Show(string message) => _error.Text = message;

    private void SetBusy(bool busy)
    {
        _busy = busy;
        _employee.IsEnabled = _password.IsEnabled = _cancel.IsEnabled = !busy;
        _signIn.IsEnabled = !busy;
        _signIn.Content = busy ? "登入中…" : "登入";
        if (busy) _error.Text = "";
    }

    // Modal sign-in; null when the person cancels.
    public static CloudSession? Prompt(Window owner, ICloudClient client, string employeeNo, string? notice = null)
    {
        var dialog = new LoginWindow(client, employeeNo, notice) { Owner = owner, _modal = true };
        return dialog.ShowDialog() == true ? dialog.Session : null;
    }
}
