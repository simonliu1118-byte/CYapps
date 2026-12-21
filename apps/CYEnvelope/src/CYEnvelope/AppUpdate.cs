using System.Diagnostics;
using System.IO;
using System.IO.Compression;
using System.Net.Http;
using System.Net.Http.Headers;
using System.Security.Cryptography;
using System.Text;

namespace CYEnvelope;

/// <summary>
/// Downloads a newer Release, checks its SHA-256, unpacks it under Cache and replaces the program's
/// files once it exits (same behaviour as CYERPAutoInput／CYERPAutoQuery). The package is the whole
/// portable folder (CYEnvelope.exe, VERSION, BUILD, FONT_LICENSES.txt, Runtime); Data (customers,
/// settings, backups), Logs and Cache are not in it and stay as they are.
/// </summary>
public sealed class AppUpdater
{
    private static readonly HttpClient Http = CreateClient();
    private readonly string _root;
    private readonly Version _current;

    public AppUpdater(string appRoot, Version current)
    {
        _root = appRoot.TrimEnd(Path.DirectorySeparatorChar);
        _current = current;
    }

    private static HttpClient CreateClient()
    {
        var http = new HttpClient { Timeout = TimeSpan.FromMinutes(10) };
        http.DefaultRequestHeaders.UserAgent.Add(new ProductInfoHeaderValue("CYEnvelope", "1"));
        http.DefaultRequestHeaders.Accept.Add(new MediaTypeWithQualityHeaderValue("application/vnd.github+json"));
        return http;
    }

    private string Cache => Path.Combine(_root, "Cache");
    public string OutcomePath => Path.Combine(Cache, "update-result.txt");
    private string LogPath => Path.Combine(_root, "Logs", "update.log");

    public void Log(string text)
    {
        try
        {
            Directory.CreateDirectory(Path.GetDirectoryName(LogPath)!);
            File.AppendAllText(LogPath, $"{DateTime.Now:yyyy-MM-dd HH:mm:ss} {text}{Environment.NewLine}");
        }
        catch (IOException) { }
        catch (UnauthorizedAccessException) { }
    }

    /// <summary>The newer Release, if any (network; no download).</summary>
    public async Task<ReleaseOffer?> FindAsync(CancellationToken cancel)
    {
        var json = await Http.GetStringAsync(UpdateCheck.ReleasesUrl, cancel);
        var offer = UpdateCheck.Newest(json, _current);
        Log(offer is null ? $"no newer release than V{_current.ToString(3)}" : $"newer release V{offer.Version.ToString(3)} found");
        return offer;
    }

    /// <summary>Downloads and verifies <paramref name="offer"/>; returns the unpacked CYEnvelope folder.</summary>
    public async Task<string> PrepareAsync(ReleaseOffer offer, CancellationToken cancel)
    {
        var work = Path.Combine(Cache, $"update-V{offer.Version.ToString(3)}");
        if (Directory.Exists(work)) Directory.Delete(work, recursive: true);
        Directory.CreateDirectory(work);
        var zip = Path.Combine(work, offer.ZipName);
        var checksum = await Http.GetStringAsync(offer.ChecksumUrl, cancel);
        var expected = UpdateCheck.ExpectedSha256(checksum, offer.ZipName)
            ?? throw new InvalidDataException("Release 的 SHA-256 檔讀不到這個 zip 的雜湊");
        await using (var source = await Http.GetStreamAsync(offer.ZipUrl, cancel))
        await using (var target = File.Create(zip))
            await source.CopyToAsync(target, cancel);
        string actual;
        await using (var stream = File.OpenRead(zip))
            actual = Convert.ToHexString(await SHA256.HashDataAsync(stream, cancel)).ToLowerInvariant();
        if (actual != expected) throw new InvalidDataException($"下載的更新檔 SHA-256 不符（應為 {expected[..12]}…，實際 {actual[..12]}…）");

        var unpacked = Path.Combine(work, "unpacked");
        ZipFile.ExtractToDirectory(zip, unpacked);
        var folder = Path.Combine(unpacked, "CYEnvelope");
        if (!File.Exists(Path.Combine(folder, "CYEnvelope.exe")) || !File.Exists(Path.Combine(folder, "Runtime", "CYEnvelope.exe")))
            throw new InvalidDataException("更新檔裡沒有完整的 CYEnvelope 資料夾");
        if (Directory.Exists(Path.Combine(folder, "Data")))
            throw new InvalidDataException("更新檔裡不應含 Data 資料夾");
        Log($"release V{offer.Version.ToString(3)} downloaded and verified sha256={actual[..12]}");
        return folder;
    }

    /// <summary>The outcome of the last update, once: the file is removed when read.</summary>
    public UpdateOutcome? TakeOutcome()
    {
        try
        {
            if (!File.Exists(OutcomePath)) return null;
            var outcome = UpdateOutcome.Parse(File.ReadAllText(OutcomePath));
            File.Delete(OutcomePath);
            return outcome;
        }
        catch (Exception error) when (error is IOException or UnauthorizedAccessException)
        {
            Log($"update outcome unreadable: {error.Message}");
            return null;
        }
    }

    /// <summary>
    /// Starts a PowerShell that shows 「正在更新」, waits for this process (and the launcher) to end,
    /// backs up the files the package replaces, copies <paramref name="folder"/> over the program folder
    /// (retrying while files are locked) and leaves the outcome in <see cref="OutcomePath"/>. When a file
    /// cannot be copied the backup is put back, so the old version still runs. With
    /// <paramref name="restart"/> the program is started again either way. The caller then closes the program.
    /// </summary>
    public void ApplyAfterExit(string folder, Version version, bool restart)
    {
        var launcher = Path.Combine(_root, "CYEnvelope.exe");
        var work = Path.GetDirectoryName(Path.GetDirectoryName(folder)!)!;
        var script = Path.Combine(work, "apply-update.ps1");
        static string Quote(string s) => "'" + s.Replace("'", "''") + "'";
        File.WriteAllText(script, ApplyScript
            .Replace("@PID@", Environment.ProcessId.ToString(System.Globalization.CultureInfo.InvariantCulture))
            .Replace("@SOURCE@", Quote(folder))
            .Replace("@TARGET@", Quote(_root))
            .Replace("@EXE@", Quote(launcher))
            .Replace("@WORK@", Quote(work))
            .Replace("@OUTCOME@", Quote(OutcomePath))
            .Replace("@VERSION@", Quote(version.ToString(3)))
            .Replace("@RESTART@", restart ? "$true" : "$false")
            .Replace("\r\n", "\n").Replace("\n", "\r\n"), new UTF8Encoding(true));
        Process.Start(new ProcessStartInfo
        {
            FileName = "powershell.exe",
            Arguments = $"-NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File \"{script}\"",
            UseShellExecute = false,
            CreateNoWindow = true,
            WorkingDirectory = work
        });
        Log($"update V{version.ToString(3)} will be applied after exit restart={restart}");
    }

    /// <summary>The script <see cref="ApplyAfterExit"/> runs; @NAME@ are filled in, quoted.</summary>
    private const string ApplyScript = """
        $ErrorActionPreference = 'Stop'
        $pidToWait = @PID@
        $source = @SOURCE@
        $target = @TARGET@
        $exe = @EXE@
        $work = @WORK@
        $outcome = @OUTCOME@
        $version = @VERSION@
        $restart = @RESTART@
        $form = $null
        function Pump { if ($form) { [System.Windows.Forms.Application]::DoEvents() } }
        function Say([string]$text) { if ($form) { $label.Text = $text; Pump } }
        function WaitMs([int]$ms) { $until = (Get-Date).AddMilliseconds($ms); while ((Get-Date) -lt $until) { Pump; Start-Sleep -Milliseconds 40 } }
        function Retry([scriptblock]$action, [int]$times) {
          for ($i = 1; $i -le $times; $i++) { try { & $action; return } catch { if ($i -eq $times) { throw }; WaitMs 1000 } }
        }
        try {
          Add-Type -AssemblyName System.Windows.Forms, System.Drawing
          [System.Windows.Forms.Application]::EnableVisualStyles()
          $form = New-Object System.Windows.Forms.Form
          $form.Text = "CYEnvelope 更新"
          $form.FormBorderStyle = 'FixedDialog'; $form.ControlBox = $false; $form.TopMost = $true
          $form.StartPosition = 'CenterScreen'; $form.ShowInTaskbar = $true
          $form.ClientSize = New-Object System.Drawing.Size(440, 130)
          $form.Font = New-Object System.Drawing.Font('Microsoft JhengHei UI', 10)
          $form.BackColor = [System.Drawing.Color]::FromArgb(248, 250, 252)
          $label = New-Object System.Windows.Forms.Label
          $label.SetBounds(22, 18, 396, 50)
          $bar = New-Object System.Windows.Forms.ProgressBar
          $bar.SetBounds(22, 80, 396, 18); $bar.Style = 'Marquee'; $bar.MarqueeAnimationSpeed = 30
          $form.Controls.AddRange(@($label, $bar))
          $label.Text = "正在更新 CYEnvelope 到 V$version，請稍候…`n請不要關機或開啟本程式。"
          $form.Show(); $form.Activate(); Pump
        } catch { $form = $null }

        $ok = $false; $detail = ''
        try {
          $process = Get-Process -Id $pidToWait -ErrorAction SilentlyContinue
          $deadline = (Get-Date).AddSeconds(120)
          while ($process -and -not $process.HasExited -and (Get-Date) -lt $deadline) { Pump; Start-Sleep -Milliseconds 40 }
          $files = @(Get-ChildItem -LiteralPath $source -Recurse -File)
          $backup = Join-Path $work 'backup'
          $saved = New-Object System.Collections.Generic.List[string]
          foreach ($file in $files) {
            $relative = $file.FullName.Substring($source.Length).TrimStart([char]92)
            $current = Join-Path $target $relative
            if (Test-Path -LiteralPath $current -PathType Leaf) {
              $copy = Join-Path $backup $relative
              New-Item -ItemType Directory -Force -Path (Split-Path $copy) | Out-Null
              Retry { Copy-Item -LiteralPath $current -Destination $copy -Force } 10
              $saved.Add($relative)
            }
            Pump
          }
          if ($form) { $bar.Style = 'Continuous'; $bar.Maximum = [Math]::Max(1, $files.Count); $bar.Value = 0 }
          try {
            $n = 0
            foreach ($file in $files) {
              $relative = $file.FullName.Substring($source.Length).TrimStart([char]92)
              $destination = Join-Path $target $relative
              New-Item -ItemType Directory -Force -Path (Split-Path $destination) | Out-Null
              Retry { Copy-Item -LiteralPath $file.FullName -Destination $destination -Force } 30
              $n++; if ($form) { $bar.Value = $n }; Pump
            }
            $ok = $true
          } catch {
            $detail = "複製失敗：$($_.Exception.Message)"
            Say "更新失敗，正在還原原本的版本…"
            try {
              foreach ($relative in $saved) { Retry { Copy-Item -LiteralPath (Join-Path $backup $relative) -Destination (Join-Path $target $relative) -Force } 10 }
              $detail += "；已還原原本的版本"
            } catch { $detail += "；還原也失敗：$($_.Exception.Message)" }
          }
        } catch {
          if (-not $detail) { $detail = "更新前準備失敗：$($_.Exception.Message)" }
        }
        try {
          New-Item -ItemType Directory -Force -Path (Split-Path $outcome) | Out-Null
          Set-Content -LiteralPath $outcome -Value @($(if ($ok) { 'ok' } else { 'failed' }), $version, $detail) -Encoding UTF8
        } catch { }
        if ($ok) { Say "更新完成，正在開啟 CYEnvelope V$version…"; WaitMs 1200 }
        else { Say "更新失敗，正在開啟原本的版本…`n可能需要手動更新。"; WaitMs 3000 }
        if ($restart) { try { Start-Process -FilePath $exe -WorkingDirectory $target } catch { } }
        if ($form) { $form.Close() }
        Remove-Item -LiteralPath $work -Recurse -Force -ErrorAction SilentlyContinue
        """;
}
