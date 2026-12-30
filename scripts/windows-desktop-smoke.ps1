# Validate the same Explorer handoff against a disposable player and profile.
# Do not use the installed executable or the real Roaming directory.
$ErrorActionPreference = 'Stop'
$sandbox = Join-Path ([IO.Path]::GetTempPath()) ('musicop-desktop-test-' + [guid]::NewGuid().ToString('N'))
$player = Join-Path $sandbox 'Programs\musicop'
$profile = Join-Path $sandbox 'MusiCop'
$backupRoot = Join-Path $sandbox 'MusiCop-Backups'
$history = Join-Path $backupRoot 'History'
$asar = Join-Path $player 'resources\app.asar'

$source = [IO.File]::ReadAllText("$PSScriptRoot\WindowsDesktop.cs")
foreach ($folder in 'LocalApplicationData', 'ApplicationData') {
  $needle = "Environment.GetFolderPath(Environment.SpecialFolder.$folder)"
  if (!$source.Contains($needle)) { throw 'Fixture no longer matches desktop paths.' }
  $source = $source.Replace($needle, ('@"' + $sandbox + '"'))
}
if ($source.Contains('Environment.GetFolderPath')) { throw 'Unmapped desktop path.' }
$needle = 'static readonly string BackupRoot = @"D:\MusiCop-Backups";'
if (!$source.Contains($needle)) { throw 'Fixture no longer matches the backup root.' }
$source = $source.Replace($needle, ('static readonly string BackupRoot = @"' + $backupRoot + '";'))
if ($source -match [regex]::Escape('D:\MusiCop-Backups')) { throw 'Unmapped backup path.' }

# Let Backup create its own private hierarchy, just as on a first install.
$null = New-Item -ItemType Directory -Path $sandbox
$null = New-Item -ItemType Directory -Path "$player\resources", "$profile\plugins"
[IO.File]::WriteAllText($asar, 'build-1')
[IO.File]::WriteAllText("$profile\ui-state.json", '{}')
[IO.File]::WriteAllText("$profile\cover-wallpaper.json", '{"enabled":false}')
[IO.File]::WriteAllText("$profile\cover-wallpaper-restore.json", '{}')
[IO.File]::WriteAllText("$profile\cover-wallpaper-cache.json", '{}')
[IO.File]::WriteAllText("$profile\podcast-downloads.json", '{"version":1,"jobs":[]}')
[IO.File]::WriteAllText("$profile\plugins\catalog-test.json", '{}')
[IO.File]::WriteAllText("$profile\excluded.bin", 'test')
[IO.File]::WriteAllText("$sandbox\WindowsDesktop.cs", $source, [Text.Encoding]::UTF8)
Copy-Item -LiteralPath "$PSScriptRoot\windows-desktop.ps1" -Destination $sandbox

# A zero-area test window lets the launcher check responsiveness without
# taking focus, writing audio or attaching to the build shell.
$fixture = @'
using System;
using System.IO;
using System.Runtime.InteropServices;
using System.Threading;
public static class Player {
    [DllImport("kernel32.dll")] static extern IntPtr GetConsoleWindow();
    [DllImport("user32.dll", CharSet=CharSet.Unicode)]
    static extern IntPtr CreateWindowEx(int style, string cls, string title, uint flags, int x, int y, int w, int h,
        IntPtr parent, IntPtr menu, IntPtr instance, IntPtr param);
    public static void Main() {
        var status = GetConsoleWindow() == IntPtr.Zero ? "detached" : "attached";
        File.WriteAllText(Path.Combine(AppDomain.CurrentDomain.BaseDirectory, "status.txt"), status);
        var window = CreateWindowEx(0x08000080, "STATIC", "MusiCop desktop check", 0x90000000, 0, 0, 0, 0,
            IntPtr.Zero, IntPtr.Zero, IntPtr.Zero, IntPtr.Zero);
        if (window != IntPtr.Zero) Thread.Sleep(2500);
    }
}
'@
[IO.File]::WriteAllText("$sandbox\Player.cs", $fixture)
$compiler = Join-Path $env:SystemRoot 'Microsoft.NET\Framework64\v4.0.30319\csc.exe'
& $compiler /nologo /target:winexe "/out:$player\MusiCop.exe" "$sandbox\Player.cs"
if ($LASTEXITCODE) { throw 'Failed to build the test player.' }
$run = Join-Path $sandbox 'windows-desktop.ps1'
$before = Get-Date
function Assert-DesktopResult([string] $result, [string] $expected) {
  if (!$result.StartsWith("OK console=False $expected")) { throw "Unexpected result $result" }
}
function Assert-DesktopRejection([string] $action, [string] $name, [string] $reason) {
  try { & $run -Action $action -BackupName $name | Out-Null }
  catch {
    if ($_.Exception.Message.Contains($reason)) { return }
    throw
  }
  throw "Expected $action to stop."
}
Assert-DesktopResult (& $run -Action Inspect) 'running=False files=5'
$exeHash = (Get-FileHash -LiteralPath "$player\MusiCop.exe").Hash
# The last update starts from the same binaries as round 3. Its new
# snapshot should replace that pair without displacing round 2.
foreach ($round in 1..5) {
  $name = "test-$round"
  $revision = if ($round -eq 5) { 3 } else { $round }
  if ($round -eq 5) { [IO.File]::WriteAllText($asar, "build-$revision") }
  $backup = Join-Path $history $name
  $state = '{"revision":' + $round + '}'
  [IO.File]::WriteAllText("$profile\ui-state.json", $state)
  Assert-DesktopResult (& $run -Action Backup -BackupName $name) 'matched=5'
  if (Test-Path -LiteralPath "$backup\profile\cover-wallpaper-cache.json") { throw 'Rebuildable index copied.' }
  if (Test-Path -LiteralPath "$backup\profile\excluded.bin") { throw 'Unexpected backup entry.' }
  if (!(Get-Acl -LiteralPath $backup).AreAccessRulesProtected) { throw 'Backup inherited its ACL.' }
  if ((Get-FileHash -LiteralPath "$backup\original-MusiCop.exe").Hash -ne $exeHash -or
      [IO.File]::ReadAllText("$backup\original-app.asar") -ne "build-$revision") {
    throw 'Wrong original program pair.'
  }
  if ($round -eq 1) { Assert-DesktopRejection 'Complete' $name 'No program update' }
  [IO.File]::WriteAllText($asar, ('build-' + ($round + 1)))
  if ($round -eq 4) {
    Assert-DesktopRejection 'Backup' $name 'overwrite'
    [IO.File]::WriteAllText("$profile\ui-state.json", '{"changed":true}')
    Assert-DesktopRejection 'Verify' $name 'data changed'
    Assert-DesktopRejection 'Complete' $name 'data changed'
    [IO.File]::WriteAllText("$profile\ui-state.json", $state)
    $previous = Join-Path $history 'test-2\original-app.asar'
    [IO.File]::WriteAllText($previous, 'tampered')
    Assert-DesktopRejection 'Complete' $name 'integrity check failed'
    [IO.File]::WriteAllText($previous, 'build-2')
    if (!(Test-Path -LiteralPath "$history\test-1\original-MusiCop.exe") -or
        !(Test-Path -LiteralPath "$history\test-1\original-app.asar")) {
      throw 'Retired an original program before the new installation was confirmed.'
    }
  }
  Assert-DesktopResult (& $run -Action Verify -BackupName $name) 'matched=5'
  Assert-DesktopResult (& $run -Action Complete -BackupName $name) ('retained=' + [Math]::Min(3, $round))
}
foreach ($round in 1..5) {
  $backup = Join-Path $history "test-$round"
  $revision = if ($round -eq 5) { 3 } else { $round }
  if (!(Test-Path -LiteralPath "$backup\rollback-v1.txt" -PathType Leaf) -or
      [IO.File]::ReadAllText("$backup\profile\ui-state.json") -ne ('{"revision":' + $round + '}') -or
      [IO.File]::ReadAllText("$backup\profile\cover-wallpaper.json") -ne '{"enabled":false}' -or
      [IO.File]::ReadAllText("$backup\profile\cover-wallpaper-restore.json") -ne '{}' -or
      [IO.File]::ReadAllText("$backup\profile\podcast-downloads.json") -ne '{"version":1,"jobs":[]}' -or
      [IO.File]::ReadAllText("$backup\profile\plugins\catalog-test.json") -ne '{}') {
    throw "Missing manifest or changed profile in test-$round."
  }
  if ($round -in 1, 3) {
    if ((Test-Path -LiteralPath "$backup\original-MusiCop.exe") -or
        (Test-Path -LiteralPath "$backup\original-app.asar")) {
      throw 'An expired or duplicate program pair was not retired.'
    }
  } elseif ((Get-FileHash -LiteralPath "$backup\original-MusiCop.exe").Hash -ne $exeHash -or
            [IO.File]::ReadAllText("$backup\original-app.asar") -ne "build-$revision") {
    throw "Retained program pair changed in test-$round."
  }
}
Assert-DesktopResult (& $run -Action Start) 'pid='
if ([IO.File]::ReadAllText("$player\status.txt") -ne 'detached') { throw 'Player inherited a console.' }
Get-Process -Name MusiCop -ErrorAction SilentlyContinue |
  Where-Object { $_.Path -eq "$player\MusiCop.exe" } |
  ForEach-Object { if (!$_.WaitForExit(5000)) { throw 'Fixture did not finish.' } }
if (Get-Process -Name WindowsTerminal -ErrorAction SilentlyContinue | Where-Object { $_.StartTime -gt $before }) {
  throw 'Another terminal appeared during the check.'
}
# Only discard this test's generated files, leaving a failed fixture for inspection.
if ((Resolve-Path -LiteralPath $sandbox).ProviderPath -ne $sandbox -or
    (Get-Item -LiteralPath $sandbox).LinkType -or
    (Get-ChildItem -LiteralPath $sandbox -Recurse -Force -Attributes ReparsePoint)) {
  throw 'Unexpected test directory redirection.'
}
foreach ($file in @(
    "$sandbox\Player.cs", "$sandbox\WindowsDesktop.cs", "$sandbox\windows-desktop.ps1",
    "$player\MusiCop.exe", "$player\status.txt", $asar, "$profile\excluded.bin",
    "$profile\cover-wallpaper.json", "$profile\cover-wallpaper-restore.json", "$profile\cover-wallpaper-cache.json",
    "$profile\ui-state.json", "$profile\podcast-downloads.json", "$profile\plugins\catalog-test.json")) {
  Remove-Item -LiteralPath $file
}
foreach ($round in 1..5) {
  $backup = Join-Path $history "test-$round"
  Remove-Item -LiteralPath "$backup\rollback-v1.txt", "$backup\profile\ui-state.json", "$backup\profile\plugins\catalog-test.json"
  Remove-Item -LiteralPath "$backup\profile\cover-wallpaper.json", "$backup\profile\cover-wallpaper-restore.json"
  Remove-Item -LiteralPath "$backup\profile\podcast-downloads.json"
  if ($round -notin 1, 3) {
    Remove-Item -LiteralPath "$backup\original-MusiCop.exe", "$backup\original-app.asar"
  }
  foreach ($folder in @("$backup\profile\plugins", "$backup\profile", $backup)) {
    [IO.Directory]::Delete($folder, $false)
  }
}
foreach ($folder in @($history, $backupRoot, "$profile\plugins", $profile,
    "$player\resources", $player, "$sandbox\Programs", $sandbox)) {
  [IO.Directory]::Delete($folder, $false)
}
Write-Output 'Desktop inspection, five profiles, three distinct rollback pairs, verification, overwrite protection and console-free start passed.'
