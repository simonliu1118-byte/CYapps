using System.IO;
using System.Reflection;
using System.Runtime.InteropServices;
using System.Windows;
using System.Windows.Controls;
using System.Windows.Input;
using System.Windows.Interop;
using System.Windows.Media;
using System.Windows.Media.Imaging;
using System.Windows.Threading;
using CYEnvelope;

internal static class Program
{
    private static string Output = "";
    private static readonly List<string> Results = [];
    [STAThread]
    private static int Main(string[] args)
    {
        Output = Path.GetFullPath(args[0]); Directory.CreateDirectory(Output);
        var app = new Application();
        app.Resources.MergedDictionaries.Add(new ResourceDictionary
            { Source = new Uri("pack://application:,,,/CYEnvelope;component/Theme.xaml") });
        app.ShutdownMode = ShutdownMode.OnExplicitShutdown;
        try
        {
            var repository = new Repository(Path.Combine(AppContext.BaseDirectory, "Data", "CYEnvelope.db"));
            var contact = new Contact { Name = "範例收件人" };
            contact.Addresses.Add(new() { Label = "公司", Value = "高雄市新興區範例路一號", PostalCode = "800" });
            contact.Phones.Add(new() { Number = "0912-345-678", Note = "範例資料" });
            contact.LastDeliveryIds.Add("delivery-1"); repository.SaveContact(contact);
            // CY ID is required: a fake cloud stands in for the Worker, and nothing reaches GitHub.
            MainWindow.AutoUpdateEnabled = false;
            var opened = new List<string>();
            MainWindow.OpenBrowser = url => opened.Add(url);
            var fake = new FakeCloud();
            MainWindow.CloudClientFactory = _ => fake;
            var staff = new CloudPrincipal("0007", "王小明", "USER", false, false);
            CloudSession SessionFor(CloudPrincipal p, char mark = 'b') => new(p, "token-" + new string(mark, 32), DateTimeOffset.UtcNow.AddHours(8));
            fake.LoginResult = CloudResult<CloudSession>.Ok(SessionFor(staff));
            fake.Resolved = CloudResult<CloudPrincipal>.Ok(staff);
            var main = new MainWindow(); main.Show(); Flush();
            var bindPanel = (FrameworkElement)main.FindName("BindPanel"); var loginPanel = (FrameworkElement)main.FindName("LoginPanel");
            var bindUrl = (TextBox)main.FindName("BindUrl"); var bindError = (TextBlock)main.FindName("BindError");
            Assert(main.IsLocked && ((FrameworkElement)main.FindName("SignInPage")).Visibility == Visibility.Visible && bindPanel.Visibility == Visibility.Visible,
                "First start: the computer must be bound to the cloud before anything is shown (no local mode)");
            Capture(main, "00-bind");
            bindUrl.Text = "http://plain.example.com";
            Assert(!main.BindAsync().GetAwaiter().GetResult() && bindError.Text.Contains("https") && fake.HealthCalls == 0, "Binding refuses a non-https address on the spot");
            bindUrl.Text = "https://other.example.com"; fake.Health = CloudResult<CloudHealth>.Ok(new(false, false, null));
            Assert(!main.BindAsync().GetAwaiter().GetResult() && bindError.Text.Contains("不是 CYEnvelope"), "Binding refuses an address that is not a CYEnvelope cloud");
            fake.Health = CloudResult<CloudHealth>.Ok(new(true, false, null));
            Assert(!main.BindAsync().GetAwaiter().GetResult() && bindError.Text.Contains("CY ID"), "Binding refuses a cloud without CY ID set up");
            fake.Health = CloudResult<CloudHealth>.Fail(CloudFailure.Unavailable);
            Assert(!main.BindAsync().GetAwaiter().GetResult() && bindError.Text.Contains("連不到"), "Binding reports an unreachable address");
            Capture(main, "00a-bind-error");
            fake.Health = CloudResult<CloudHealth>.Ok(new(true, true, "https://admin.example.com/"));
            bindUrl.Text = " https://env.example.com/ ";
            Assert(main.BindAsync().GetAwaiter().GetResult() && loginPanel.Visibility == Visibility.Visible && repository.Settings().CloudUrl == "https://env.example.com",
                "A CYEnvelope cloud with CY ID binds the computer and shows the sign-in card");
            Flush(); Capture(main, "00b-sign-in");
            void SignIn(MainWindow window, string employeeNo = "0007", string password = "password1")
            {
                ((TextBox)window.FindName("LoginEmployee")).Text = employeeNo;
                ((PasswordBox)window.FindName("LoginPassword")).Password = password;
                window.SignInAsync().GetAwaiter().GetResult(); Flush();
            }
            SignIn(main);
            Assert(!main.IsLocked && fake.LastPassword == "password1", "Signing in unlocks the main window");
            Capture(main, "01-main-empty");
            var previewLayer = (Canvas)main.FindName("DirectLayer");
            var rows = previewLayer.Children.OfType<Button>().Where(b => b.Tag is string id && id.StartsWith("delivery-")).ToList();
            Assert(rows.Count == 7 && previewLayer.Visibility == Visibility.Visible, "Mail types are clickable on the envelope preview");
            var chosen = (HashSet<string>)Field(main, "_delivery");
            rows[2].RaiseEvent(new RoutedEventArgs(Button.ClickEvent)); Flush();
            Assert(chosen.SetEquals(["delivery-3"]), "Clicking a preview row ticks that mail type");
            var boxes = ((Panel)main.FindName("DeliveryPanel")).Children.OfType<CheckBox>().ToList();
            Assert(boxes.Count == 7 && boxes[2].IsChecked == true, "The left-hand checkbox follows a click on the envelope table");
            Capture(main, "01b-main-ticked");
            boxes[4].IsChecked = true; Flush();
            Assert(chosen.SetEquals(["delivery-3", "delivery-5"]), "Ticking the left-hand checkbox marks the envelope too");
            boxes[4].IsChecked = false; Flush();
            rows[2].RaiseEvent(new RoutedEventArgs(Button.ClickEvent)); Flush();
            Assert(chosen.Count == 0, "Clicking the row again clears it");
            var addressBox = (TextBox)main.FindName("AddressBox"); var postalBox = (TextBox)main.FindName("PostalBox");
            addressBox.Text = "彰化縣員林市中山路"; Flush();
            Assert(postalBox.Text == "510", "Pasting an address without a postal code fills it at once");
            postalBox.Text = "511"; addressBox.Text = "彰化縣員林市中山路一段3號"; Flush();
            Assert(postalBox.Text == "511", "A hand-corrected code survives edits inside the same area");
            addressBox.Text = "臺北市大安區忠孝東路"; Flush();
            Assert(postalBox.Text == "106", "A different area replaces the code");
            addressBox.Clear(); postalBox.Clear(); Flush();
            // Unresolved address: red frame and a short text in the label, nothing blocks printing.
            addressBox.Text = "某某路一號"; postalBox.Clear(); Invoke(main, "UpdatePostalFromAddress"); Flush();
            Assert(postalBox.BorderBrush is SolidColorBrush { Color: { R: 0xB4, G: 0x37, B: 0x37 } },
                "An address that cannot be resolved marks the postal box red");
            // No postal code: printing is refused with a notice (the notifier is replaced so nothing can block CI).
            var notices = new List<string>();
            MainWindow.Notifier = (_, title, message) => notices.Add(title + ": " + message);
            ((TextBox)main.FindName("RecipientBox")).Text = "測試客戶"; Flush();
            Invoke(main, "PrintClick", null!, null!); Flush();
            Assert(notices.Any(n => n.Contains("請先填入郵遞區號") && n.Contains("無法列印")),
                "Printing without a postal code is refused with a notice");
            postalBox.Text = "12"; Invoke(main, "PrintClick", null!, null!); Flush();
            Assert(notices.Any(n => n.Contains("三碼數字")), "A postal code that is not three digits is refused too");
            ((TextBox)main.FindName("RecipientBox")).Clear(); Flush();
            Capture(main, "13-postal-needed");
            postalBox.Text = "123"; Flush();
            Assert(postalBox.BorderBrush is not SolidColorBrush { Color: { R: 0xB4 } }, "Typing a code clears the red frame");
            addressBox.Clear(); postalBox.Clear(); Flush();
            // Bundled fonts: present in the package, real family, cover the envelope text; picture of each.
            var sampleData = new PrintData { Recipient = "王小明", Address = "高雄市新興區範例路一號臺北市彰化縣員林", Phone = "0912-345-678",
                PostalCode = "800", DeliveryIds = ["delivery-3"], FrameText = "內附對帳單" };
            foreach (var choice in FontCatalog.Choices.Where(c => c.ResourceFile is not null))
            {
                Assert(FontCatalog.IsAvailable(choice), $"{choice.Family} is bundled in the package");
                var typeface = FontCatalog.Typeface(choice.Family, useSelected: false);
                Assert(typeface.TryGetGlyphTypeface(out var glyphs) && glyphs.FamilyNames.Values.Contains(choice.Family) &&
                       sampleData.Recipient.Concat(sampleData.Address).Concat("內附對帳單").All(ch => glyphs.CharacterToGlyphMap.ContainsKey(ch)),
                    $"{choice.Family} loads from the package and covers the envelope text");
                var envelopeFormat = repository.Formats()[0];
                envelopeFormat.FontFamily = choice.Family; // the format carries its font; Draw applies it
                var page = new RenderTargetBitmap((int)(envelopeFormat.WidthMm * EnvelopeRenderer.DipPerMm), (int)(envelopeFormat.HeightMm * EnvelopeRenderer.DipPerMm), 96, 96, PixelFormats.Pbgra32);
                var back = new DrawingVisual();
                using (var dc = back.RenderOpen()) dc.DrawRectangle(Brushes.White, null, new System.Windows.Rect(0, 0, page.Width, page.Height));
                page.Render(back); page.Render(EnvelopeRenderer.Draw(envelopeFormat, sampleData, true));
                Save(page, "14-font-" + choice.Family.Replace(' ', '-') + ".png");
            }
            FontCatalog.Selected = null;
            // Reprint last: brings the printed data back without printing; auto-clear empties the entry.
            var last = new PrintData { Recipient = "範例收件人", Address = "高雄市新興區範例路一號", PostalCode = "800",
                Phone = "0912-345-678", DeliveryIds = ["delivery-2"], ShowFrame = true, FrameText = "內附對帳單" };
            ((AppSettings)Field(main, "_settings")).LastPrint = last;
            Invoke(main, "ReprintLast"); Flush();
            var recipientBox = (TextBox)main.FindName("RecipientBox");
            Assert(recipientBox.Text == "範例收件人" && addressBox.Text == last.Address && postalBox.Text == "800" &&
                   chosen.SetEquals(["delivery-2"]), "Reprint last brings the printed envelope back");
            Invoke(main, "ResetEntry", false); Flush();
            Assert(recipientBox.Text.Length == 0 && addressBox.Text.Length == 0 && postalBox.Text.Length == 0 && chosen.Count == 0 &&
                   ((CheckBox)main.FindName("ShowFrameBox")).IsChecked == true, "After printing the entry is emptied for the next customer");
            // Flat drop-down: capture it opened (the popup is its own window, so render its content).
            var frameChoice = (ComboBox)main.FindName("FrameChoice");
            frameChoice.IsDropDownOpen = true; Flush();
            var popup = (System.Windows.Controls.Primitives.Popup)frameChoice.Template.FindName("PART_Popup", frameChoice);
            Assert(popup.IsOpen && popup.Child is FrameworkElement { ActualWidth: > 0 }, "Drop-down opens with the flat template");
            if (popup.Child is FrameworkElement dropdown && dropdown.ActualWidth > 0)
            {
                var dropdownBitmap = new RenderTargetBitmap((int)Math.Ceiling(dropdown.ActualWidth), (int)Math.Ceiling(dropdown.ActualHeight), 96, 96, PixelFormats.Pbgra32);
                dropdownBitmap.Render(dropdown); Save(dropdownBitmap, "11-dropdown-open.png");
            }
            Capture(main, "12-main-dropdown-closed-focus");
            frameChoice.IsDropDownOpen = false; Flush();
            Assert(((ScrollViewer)main.FindName("EntryScroll")).ScrollableHeight < 1, "Default main: all entry fields fit");
            var print = (Button)main.FindName("PrintButton");
            var size = print.RenderSize; print.Focus(); Flush();
            Assert(size == print.RenderSize, "Primary focus preserves geometry");
            Invoke(main, "ChooseContact", contact); Flush(); Capture(main, "02-main-filled");
            foreach (var (boxName, expected) in new[] { ("AddressChoice", "公司"), ("PhoneChoice", "0912-345-678") })
            {
                var combo = (ComboBox)main.FindName(boxName);
                Assert(FirstText(combo.Template.FindName("Content", combo) as DependencyObject) == expected,
                    $"{boxName} shows its display text ({expected}), not the object type");
            }
            // Keyboard flow: a saved customer jumps to the print button; a new one goes to the address.
            var recipientField = (TextBox)main.FindName("RecipientBox");
            Invoke(main, "PickContact", contact); Flush();
            Assert(print.IsKeyboardFocused, "Picking a saved customer moves focus to the print button");
            Invoke(main, "ResetEntry", false); Flush();
            Assert(recipientField.IsKeyboardFocused, "After clearing, focus returns to the recipient");
            addressBox.Text = "臺北市大安區忠孝東路"; Flush();
            Invoke(main, "FocusAfterAddress"); Flush();
            Assert(((UIElement)main.FindName("PhoneBox")).IsKeyboardFocused, "A resolved postal code lets Enter skip to the phone");
            addressBox.Text = "某某路一號"; postalBox.Clear(); Flush();
            Invoke(main, "FocusAfterAddress"); Flush();
            Assert(postalBox.IsKeyboardFocused, "An unresolved postal code stops at the postal box");
            addressBox.Clear(); postalBox.Clear(); Flush();
            var tabOrder = new List<string>();
            recipientField.Focus(); Flush();
            for (var i = 0; i < 40; i++)
            {
                tabOrder.Add((Keyboard.FocusedElement as FrameworkElement)?.Name ?? "");
                ((UIElement)Keyboard.FocusedElement).MoveFocus(new TraversalRequest(FocusNavigationDirection.Next)); Flush();
                if (Keyboard.FocusedElement is FrameworkElement { Name: "RecipientBox" }) break;
            }
            var wanted = new[] { "RecipientBox", "PostalBox", "AddressBox", "PhoneBox" };
            var indexes = wanted.Select(name => tabOrder.IndexOf(name)).ToArray();
            Assert(indexes.All(x => x >= 0) && indexes.SequenceEqual(indexes.OrderBy(x => x)),
                "Tab follows the screen: recipient, postal code, address, phone: " + string.Join(" > ", tabOrder));
            // Add/overwrite dialogs and focus states, photographed because native dialogs cannot be.
            foreach (var isAddress in new[] { true, false })
            {
                var choiceDialog = ChoiceDialog.Create(main, new SaveRequest(isAddress,
                    isAddress ? "高雄市苓雅區範例路二號" : "07-1234567", isAddress ? "公司：高雄市新興區範例路一號" : "0912-345-678", 1));
                choiceDialog.Show(); Flush(); Capture(choiceDialog, isAddress ? "15-choice-address" : "15b-choice-phone");
                choiceDialog.Close();
            }
            foreach (var (name, control) in new (string, Control)[]
            {
                ("recipient", recipientField), ("address", addressBox), ("postal", postalBox),
                ("phone", (Control)main.FindName("PhoneBox")), ("checkbox", boxes[0]),
                ("combo", (Control)main.FindName("FrameChoice")), ("print", print),
                ("reprint", (Control)main.FindName("ReprintButton")), ("clear", (Control)main.FindName("ClearButton"))
            })
            {
                control.Focus(); Flush(); Capture(main, "16-focus-" + name);
            }
            main.Width = main.MinWidth; main.Height = main.MinHeight; Flush(); Capture(main, "03-main-minimum");
            Assert(((ScrollViewer)main.FindName("EntryScroll")).ScrollableHeight < 1, "Minimum main: all entry fields fit");
            var icon = main.Icon as BitmapFrame;
            Assert(icon?.Decoder?.Frames.Count == 7, "Window Icon retains all seven ICO frames");
            SaveWindowIcons(main, "main");
            main.Width = 1120; main.Height = 800;
            var contacts = new ContactWindow(repository) { Owner = main }; contacts.Show(); Flush();
            ((ListBox)Field(contacts, "_contacts")).SelectedIndex = 0; Flush(); Capture(contacts, "04-contacts");
            AssertNoDialogIcon(contacts); contacts.Close();
            var emptyContacts = new ContactWindow(new Repository(Path.Combine(AppContext.BaseDirectory, "EmptyData", "CYEnvelope.db"))) { Owner = main };
            emptyContacts.Show(); Flush();
            Assert(((DataGrid)Field(emptyContacts, "_addresses")).ItemsSource is not null, "Empty contacts: address editor initialized");
            Capture(emptyContacts, "10-contacts-empty"); emptyContacts.Close();
            var format = new FormatWindow(repository, repository.Formats()[0]) { Owner = main };
            format.Show(); Flush(); Capture(format, "05-format"); AssertNoDialogIcon(format); format.Close();
            var settings = repository.Settings();
            var frame = new FrameWindow(settings) { Owner = main }; frame.Show(); Flush(); Capture(frame, "06-frame"); AssertNoDialogIcon(frame); frame.Close();
            var options = new SettingsWindow(settings) { Owner = main }; options.Show(); Flush(); Capture(options, "07-settings"); AssertNoDialogIcon(options); options.Close();
            ((AppSettings)Field(main, "_settings")).DirectEntry = true; Invoke(main, "ApplyEntryMode"); Flush(); Capture(main, "08-direct");
            var layer = (Canvas)main.FindName("DirectLayer");
            var target = layer.Children.OfType<Button>().First(b => (string)b.Tag == "收件人");
            Assert(target.Focusable, "Direct entry fields support keyboard focus");
            target.RaiseEvent(new RoutedEventArgs(Button.ClickEvent)); Flush();
            Assert(layer.Children.OfType<TextBox>().Any(), "Direct entry activation creates editor");
            var editor = layer.Children.OfType<TextBox>().Single();
            var scale = editor.TransformToAncestor(main).TransformBounds(new System.Windows.Rect(0, 0, 1, 1)).Width;
            Assert(editor.FontSize * scale >= 13.9 && editor.ActualHeight * scale >= 33.9, "Direct editor remains readable at fitted preview scale");
            Capture(main, "09-direct-edit");
            main.Close();
            // Sign-in page, offline lock and sign-out on a fresh start of the bound computer.
            {
                var cloudMain = new MainWindow(); cloudMain.Show(); Flush();
                var employee = (TextBox)cloudMain.FindName("LoginEmployee"); var password = (PasswordBox)cloudMain.FindName("LoginPassword");
                var error = (TextBlock)cloudMain.FindName("LoginError"); var notice = (TextBlock)cloudMain.FindName("SignInNotice");
                Assert(cloudMain.IsLocked && ((FrameworkElement)cloudMain.FindName("LoginPanel")).Visibility == Visibility.Visible && employee.Text == "0007",
                    "A bound computer starts at the sign-in page with the remembered employee number");
                Assert(((TextBlock)cloudMain.FindName("LoginEndpoint")).Text == "雲端：env.example.com", "The sign-in card shows which cloud it uses");
                var loginCalls = fake.LoginCalls;
                password.Password = "1234";
                Assert(!cloudMain.SignInAsync().GetAwaiter().GetResult() && error.Text.Contains("8–16") && fake.LoginCalls == loginCalls,
                    "A password outside 8-16 characters is refused on the spot");
                employee.Text = "12"; password.Password = "password1";
                Assert(!cloudMain.SignInAsync().GetAwaiter().GetResult() && error.Text.Contains("4 碼"), "A malformed employee number is refused on the spot");
                employee.Text = "0007"; password.Password = "wrongpass1"; fake.LoginResult = CloudResult<CloudSession>.Fail(CloudFailure.LoginFailed);
                Assert(!cloudMain.SignInAsync().GetAwaiter().GetResult() && error.Text.Contains("不正確") && password.Password.Length == 0,
                    "A wrong password shows the message and clears the field");
                Capture(cloudMain, "17a-sign-in-error");
                fake.LoginResult = CloudResult<CloudSession>.Fail(CloudFailure.RateLimited, 30); password.Password = "wrongpass1";
                Assert(!cloudMain.SignInAsync().GetAwaiter().GetResult() && error.Text.Contains("30"), "A rate limit says how long to wait");
                fake.LoginResult = CloudResult<CloudSession>.Fail(CloudFailure.FirstLoginRequired); password.Password = "temporary";
                Assert(!cloudMain.SignInAsync().GetAwaiter().GetResult() && error.Text.Contains("CY Web") && cloudMain.IsLocked,
                    "A first-login password never signs in and points to CY Web");
                Invoke(cloudMain, "ForgotPasswordClick", null!, null!); Flush();
                Assert(opened.LastOrDefault() == "https://admin.example.com/" && error.Text.Contains("CY Web"), "Forgot password opens CY Web");
                fake.LoginResult = CloudResult<CloudSession>.Ok(SessionFor(staff));
                SignIn(cloudMain);
                var accountText = (TextBlock)cloudMain.FindName("AccountText");
                Assert(!cloudMain.IsLocked && accountText.Text == "王小明（使用者）" && ((UIElement)cloudMain.FindName("AccountPanel")).Visibility == Visibility.Visible,
                    "Signing in shows who is signed in");
                Capture(cloudMain, "17b-signed-in");
                // Printing asks CY ID again; a role change shows up.
                var resolveCalls = fake.ResolveCalls;
                fake.Resolved = CloudResult<CloudPrincipal>.Ok(staff with { WorkspaceRole = "ADMIN", CanAdminister = true });
                Invoke(cloudMain, "PrintClick", null!, null!); Flush();
                Assert(fake.ResolveCalls == resolveCalls + 1 && !cloudMain.IsLocked && accountText.Text == "王小明（管理員）", "Printing re-checks the session and picks up a role change");
                // Offline: locked, printing refused without asking again; the abandoned session is revoked after the next sign-in.
                var offlineToken = cloudMain.CurrentSession!.Token;
                fake.Resolved = CloudResult<CloudPrincipal>.Fail(CloudFailure.Unavailable);
                Invoke(cloudMain, "PrintClick", null!, null!); Flush();
                Assert(cloudMain.IsLocked && notice.Text.Contains("無法連線") && notice.Visibility == Visibility.Visible, "A lost connection locks the window (offline lock)");
                Capture(cloudMain, "17c-offline-locked");
                resolveCalls = fake.ResolveCalls;
                Invoke(cloudMain, "PrintClick", null!, null!); Flush();
                Assert(fake.ResolveCalls == resolveCalls, "A locked window does not print or ask CY ID");
                fake.Resolved = CloudResult<CloudPrincipal>.Ok(staff);
                fake.LoginResult = CloudResult<CloudSession>.Ok(SessionFor(staff, 'c'));
                SignIn(cloudMain);
                Flush(); System.Threading.Thread.Sleep(300);
                bool revoked; lock (fake.LoggedOut) revoked = fake.LoggedOut.Contains(offlineToken);
                Assert(revoked, "The session given up while offline is revoked after signing in again");
                // Revoked session, removed permission, periodic check.
                fake.Resolved = CloudResult<CloudPrincipal>.Fail(CloudFailure.SessionInvalid);
                Invoke(cloudMain, "PrintClick", null!, null!); Flush();
                Assert(cloudMain.IsLocked && notice.Text.Contains("失效"), "A revoked session locks with its own message");
                fake.LoginResult = CloudResult<CloudSession>.Ok(SessionFor(staff, 'd')); SignIn(cloudMain);
                fake.Resolved = CloudResult<CloudPrincipal>.Fail(CloudFailure.AccessDenied);
                Invoke(cloudMain, "RecheckTick", null!, EventArgs.Empty); Flush();
                Assert(cloudMain.IsLocked && notice.Text.Contains("權限"), "The periodic check locks when the permission is removed");
                // Sign out tells CY ID and locks; not remembering clears the employee number.
                fake.Resolved = CloudResult<CloudPrincipal>.Ok(staff);
                ((CheckBox)cloudMain.FindName("RememberEmployee")).IsChecked = false;
                fake.LoginResult = CloudResult<CloudSession>.Ok(SessionFor(staff, 'e')); SignIn(cloudMain);
                Assert(repository.Settings().LastEmployeeNo == "", "Without 記住員工編號 the employee number is not kept");
                var outCount = fake.LoggedOut.Count;
                Invoke(cloudMain, "LogoutClick", null!, null!); Flush();
                Assert(cloudMain.IsLocked && fake.LoggedOut.Count == outCount + 1 && notice.Text.Contains("已登出") && employee.Text.Length == 0,
                    "Signing out revokes the session and locks");
                // An administrator may bind the computer to another address (signs out first); cancelling keeps the old one.
                ((CheckBox)cloudMain.FindName("RememberEmployee")).IsChecked = true;
                fake.LoginResult = CloudResult<CloudSession>.Ok(SessionFor(staff with { WorkspaceRole = "ADMIN", CanAdminister = true }, 'f')); SignIn(cloudMain);
                Invoke(cloudMain, "RequestRebind"); Flush();
                Assert(cloudMain.IsLocked && ((FrameworkElement)cloudMain.FindName("BindPanel")).Visibility == Visibility.Visible &&
                       ((TextBox)cloudMain.FindName("BindUrl")).Text == "https://env.example.com" && ((UIElement)cloudMain.FindName("BindCancel")).Visibility == Visibility.Visible,
                    "Changing the cloud address signs out and shows the address page");
                Invoke(cloudMain, "BindCancelClick", null!, null!); Flush();
                Assert(((FrameworkElement)cloudMain.FindName("LoginPanel")).Visibility == Visibility.Visible && repository.Settings().CloudUrl == "https://env.example.com",
                    "Cancelling keeps the bound address");
                var userSettings = new SettingsWindow(repository.Settings(), canRebind: false) { Owner = cloudMain }; userSettings.Show(); Flush();
                Capture(userSettings, "07b-settings-user"); userSettings.Close();
                // Automatic update visuals (no network in CI).
                SignIn(cloudMain);
                Assert(!((System.Windows.Documents.Hyperlink)cloudMain.FindName("CheckUpdateLink")).IsEnabled, "Update checks are off in CI");
                cloudMain.ShowUpdateBanner(MainWindow.BannerKind.Progress, "發現新版 V0.4.0，下載中…"); Flush();
                Capture(cloudMain, "19-update-banner");
                cloudMain.ShowUpdateBanner(MainWindow.BannerKind.Failure, "更新到 V0.4.0 失敗，目前仍是 V0.3.1；8 小時後會再試。"); Flush();
                Capture(cloudMain, "19a-update-failed");
                var countdown = new UpdateCountdownWindow("0.4.0", 10, () => false) { Owner = cloudMain }; countdown.Show(); Flush();
                Capture(countdown, "19b-update-countdown"); AssertNoDialogIcon(countdown);
                Invoke(countdown, "Finish", UpdateAnswer.Later); Flush();
                Assert(countdown.Answer == UpdateAnswer.Later && !countdown.IsVisible, "「稍後再更新」 closes the countdown");
                cloudMain.Close();
            }
            // Actual final published EXEs: validate native RT_GROUP_ICON and payload against canonical ICO.
            if (args.Length > 1)
            {
                ValidateIconResources(Path.Combine(args[1], "CYEnvelope.exe"), args[2], "launcher");
                ValidateIconResources(Path.Combine(args[1], "Runtime", "CYEnvelope.exe"), args[2], "runtime");
            }
            File.WriteAllLines(Path.Combine(Output, "checks.txt"), Results);
            app.Shutdown(); return Results.Any(r => r.StartsWith("FAIL ", StringComparison.Ordinal)) ? 1 : 0;
        }
        catch (Exception ex) { Console.Error.WriteLine(ex); File.WriteAllText(Path.Combine(Output, "failure.txt"), ex.ToString()); app.Shutdown(); return 1; }
    }
    private sealed class FakeCloud : ICloudClient
    {
        public CloudResult<CloudPrincipal> Resolved { get; set; } = CloudResult<CloudPrincipal>.Fail(CloudFailure.Unavailable);
        public CloudResult<CloudSession> LoginResult { get; set; } = CloudResult<CloudSession>.Fail(CloudFailure.LoginFailed);
        public CloudResult<CloudHealth> Health { get; set; } = CloudResult<CloudHealth>.Fail(CloudFailure.Unavailable);
        public int ResolveCalls { get; private set; }
        public int LoginCalls { get; private set; }
        public int HealthCalls { get; private set; }
        public string? LastPassword { get; private set; }
        public List<string> LoggedOut { get; } = [];
        public Task<CloudResult<CloudSession>> LoginAsync(string employeeNo, string password, CancellationToken cancel = default)
        { LoginCalls++; LastPassword = password; return Task.FromResult(LoginResult); }
        public Task<CloudResult<CloudPrincipal>> ResolveAsync(string token, CancellationToken cancel = default)
        { ResolveCalls++; return Task.FromResult(Resolved); }
        public Task<bool> LogoutAsync(string token, CancellationToken cancel = default) { lock (LoggedOut) LoggedOut.Add(token); return Task.FromResult(true); }
        public Task<CloudResult<CloudHealth>> HealthAsync(CancellationToken cancel = default) { HealthCalls++; return Task.FromResult(Health); }
    }
    private static string? FirstText(DependencyObject? root)
    {
        if (root is null) return null;
        if (root is TextBlock text) return text.Text;
        for (var i = 0; i < VisualTreeHelper.GetChildrenCount(root); i++)
            if (FirstText(VisualTreeHelper.GetChild(root, i)) is { } found) return found;
        return null;
    }
    private static object Field(object target, string name) => target.GetType().GetField(name, BindingFlags.NonPublic | BindingFlags.Instance)!.GetValue(target)!;
    private static void Invoke(object target, string name, params object[] args) => target.GetType().GetMethod(name, BindingFlags.NonPublic | BindingFlags.Instance)!.Invoke(target, args);
    private static void Flush() => Application.Current.Dispatcher.Invoke(() => { }, DispatcherPriority.ApplicationIdle);
    private static void Assert(bool condition, string text) { var result = (condition ? "PASS " : "FAIL ") + text; Results.Add(result); Console.WriteLine(result); }
    private static void Capture(Window window, string name)
    {
        window.UpdateLayout(); Flush();
        var content = (FrameworkElement)window.Content;
        var bitmap = new RenderTargetBitmap((int)Math.Ceiling(content.ActualWidth), (int)Math.Ceiling(content.ActualHeight), 96, 96, PixelFormats.Pbgra32);
        bitmap.Render(content); Save(bitmap, name + ".png");
        // Also preserve native non-client chrome from the shown Windows window.
        var hwnd = new WindowInteropHelper(window).Handle;
        GetWindowRect(hwnd, out var r); var dc = GetDC(hwnd); var memory = CreateCompatibleDC(dc);
        var image = CreateCompatibleBitmap(dc, r.Right - r.Left, r.Bottom - r.Top); var old = SelectObject(memory, image);
        try
        {
            if (PrintWindow(hwnd, memory, 2)) Save(Imaging.CreateBitmapSourceFromHBitmap(image, 0, Int32Rect.Empty, BitmapSizeOptions.FromEmptyOptions()), name + "-window.png");
        }
        finally { SelectObject(memory, old); DeleteObject(image); DeleteDC(memory); ReleaseDC(hwnd, dc); }
    }
    private static void Save(BitmapSource bitmap, string name)
    {
        var encoder = new PngBitmapEncoder(); encoder.Frames.Add(BitmapFrame.Create(bitmap));
        using var stream = File.Create(Path.Combine(Output, name)); encoder.Save(stream);
    }
    private static void SaveWindowIcons(Window window, string name)
    {
        var hwnd = new WindowInteropHelper(window).Handle;
        foreach (var (kind, size) in new[] { (0, 16), (1, 32) })
        {
            var handle = SendMessage(hwnd, 0x007F, kind, 0);
            Assert(handle != 0, $"{name}: native icon {size} exists");
            if (handle == 0) continue;
            var bitmap = Imaging.CreateBitmapSourceFromHIcon(handle, Int32Rect.Empty, BitmapSizeOptions.FromEmptyOptions());
            Assert(bitmap.PixelWidth >= size, $"{name}: native icon >= {size}px"); Save(bitmap, $"{name}-icon-{size}.png");
        }
    }
    private static void AssertNoDialogIcon(Window window)
    {
        var hwnd = new WindowInteropHelper(window).Handle;
        Assert(SendMessage(hwnd, 0x007F, 0, 0) == 0 && SendMessage(hwnd, 0x007F, 1, 0) == 0, window.Title + ": no application title icon");
    }
    private static void ValidateIconResources(string exe, string source, string label)
    {
        var ico = File.ReadAllBytes(source); var module = LoadLibraryEx(exe, 0, 2 | 0x20);
        Assert(module != 0, label + ": load final PE resource image");
        if (module == 0) return;
        try
        {
            byte[]? group = null;
            EnumResourceNames(module, (nint)14, (m, t, n, _) => { group = Resource(m, t, n); return false; }, 0);
            Assert(group is not null, label + ": RT_GROUP_ICON present");
            if (group is null) return;
            var count = BitConverter.ToUInt16(group!, 4); Assert(count == 7, label + ": seven icon sizes");
            for (var i = 0; i < count; i++)
            {
                var offset = 6 + i * 14; var width = group![offset] == 0 ? 256 : group[offset];
                var entry = Enumerable.Range(0, 7).Select(j => 6 + j * 16).Single(j => (ico[j] == 0 ? 256 : ico[j]) == width);
                var expected = ico.AsSpan((int)BitConverter.ToUInt32(ico, entry + 12), (int)BitConverter.ToUInt32(ico, entry + 8));
                var payload = Resource(module, (nint)3, (nint)BitConverter.ToUInt16(group, offset + 12));
                Assert(expected.SequenceEqual(payload), $"{label}: {width}px payload matches canonical ICO");
            }
        }
        finally { FreeLibrary(module); }
    }
    private static byte[] Resource(nint module, nint type, nint name)
    {
        var info = FindResource(module, name, type); var size = SizeofResource(module, info);
        var data = new byte[size]; Marshal.Copy(LockResource(LoadResource(module, info)), data, 0, data.Length); return data;
    }
    [StructLayout(LayoutKind.Sequential)] private struct Rect { public int Left, Top, Right, Bottom; }
    private delegate bool EnumName(nint module, nint type, nint name, nint param);
    [DllImport("kernel32.dll", CharSet = CharSet.Unicode)] private static extern nint LoadLibraryEx(string file, nint reserved, uint flags);
    [DllImport("kernel32.dll")] private static extern bool FreeLibrary(nint module);
    [DllImport("kernel32.dll", CharSet = CharSet.Unicode)] private static extern bool EnumResourceNames(nint module, nint type, EnumName callback, nint param);
    [DllImport("kernel32.dll", CharSet = CharSet.Unicode)] private static extern nint FindResource(nint module, nint name, nint type);
    [DllImport("kernel32.dll")] private static extern uint SizeofResource(nint module, nint resource);
    [DllImport("kernel32.dll")] private static extern nint LoadResource(nint module, nint resource);
    [DllImport("kernel32.dll")] private static extern nint LockResource(nint resource);
    [DllImport("user32.dll")] private static extern nint SendMessage(nint hwnd, uint message, nint wParam, nint lParam);
    [DllImport("user32.dll")] private static extern bool GetWindowRect(nint hwnd, out Rect rect);
    [DllImport("user32.dll")] private static extern nint GetDC(nint hwnd);
    [DllImport("user32.dll")] private static extern int ReleaseDC(nint hwnd, nint dc);
    [DllImport("user32.dll")] private static extern bool PrintWindow(nint hwnd, nint dc, uint flags);
    [DllImport("gdi32.dll")] private static extern nint CreateCompatibleDC(nint dc);
    [DllImport("gdi32.dll")] private static extern nint CreateCompatibleBitmap(nint dc, int width, int height);
    [DllImport("gdi32.dll")] private static extern nint SelectObject(nint dc, nint obj);
    [DllImport("gdi32.dll")] private static extern bool DeleteObject(nint obj);
    [DllImport("gdi32.dll")] private static extern bool DeleteDC(nint dc);
}
