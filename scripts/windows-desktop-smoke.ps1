# Validate the same Explorer handoff against a disposable player and profile.
# Do not use the installed executable or the real Roaming directory.
$ErrorActionPreference = 'Stop'
$sandbox = Join-Path ([IO.Path]::GetTempPath()) ('musicop-desktop-test-' + [guid]::NewGuid().ToString('N'))
$null = New-Item -ItemType Directory -Path $sandbox
$player = Join-Path $sandbox 'Programs\musicop'
$profile = Join-Path $sandbox 'MusiCop'
$backup = Join-Path $sandbox 'MusiCop-LocalBackups\test'
$null = New-Item -ItemType Directory -Path $player, "$profile\plugins", $backup
$acl = Get-Acl -LiteralPath $backup
$acl.SetAccessRuleProtection($true, $false)
$user = [Security.Principal.WindowsIdentity]::GetCurrent().User
$acl.AddAccessRule([Security.AccessControl.FileSystemAccessRule]::new(
  $user, 'FullControl', 'ContainerInherit,ObjectInherit', 'None', 'Allow'))
Set-Acl -LiteralPath $backup -AclObject $acl
Set-Content -LiteralPath "$profile\ui-state.json" -Value '{}'
Set-Content -LiteralPath "$profile\plugins\catalog-test.json" -Value '{}'
Set-Content -LiteralPath "$profile\excluded.bin" -Value 'test'

$source = [IO.File]::ReadAllText("$PSScriptRoot\WindowsDesktop.cs")
foreach ($folder in 'LocalApplicationData', 'ApplicationData') {
  $needle = "Environment.GetFolderPath(Environment.SpecialFolder.$folder)"
  if (!$source.Contains($needle)) { throw 'Fixture no longer matches desktop paths.' }
  $source = $source.Replace($needle, ('@"' + $sandbox + '"'))
}
if ($source.Contains('Environment.GetFolderPath')) { throw 'Unmapped desktop path.' }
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
function Assert-DesktopRejection([string] $action, [string] $reason) {
  try { & $run -Action $action -BackupName test | Out-Null }
  catch {
    if ($_.Exception.Message.Contains($reason)) { return }
    throw
  }
  throw "Expected $action to stop."
}
Assert-DesktopResult (& $run -Action Inspect) 'running=False files=2'
Assert-DesktopResult (& $run -Action Backup -BackupName test) 'matched=2'
if (Test-Path -LiteralPath "$backup\profile\excluded.bin") { throw 'Unexpected backup entry.' }
Assert-DesktopRejection 'Backup' 'overwrite'
Assert-DesktopResult (& $run -Action Verify -BackupName test) 'matched=2'
Set-Content -LiteralPath "$profile\ui-state.json" -Value '{"changed":true}'
Assert-DesktopRejection 'Verify' 'data changed'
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
    "$player\MusiCop.exe", "$player\status.txt", "$profile\excluded.bin",
    "$profile\ui-state.json", "$profile\plugins\catalog-test.json",
    "$backup\profile\ui-state.json", "$backup\profile\plugins\catalog-test.json")) {
  Remove-Item -LiteralPath $file
}
foreach ($folder in @("$backup\profile\plugins", "$backup\profile", $backup,
    "$sandbox\MusiCop-LocalBackups", "$profile\plugins", $profile, $player, "$sandbox\Programs", $sandbox)) {
  [IO.Directory]::Delete($folder, $false)
}
Write-Output 'Desktop inspection, scoped backup, verification, overwrite protection and console-free start passed.'
