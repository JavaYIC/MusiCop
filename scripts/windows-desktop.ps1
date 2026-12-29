# Invoke from the existing build shell. Only the GUI helper crosses into
# Explorer's desktop session, so neither PowerShell nor a terminal is launched.
[CmdletBinding()]
param(
  [ValidateSet('Inspect', 'Backup', 'Verify', 'Complete', 'Start')]
  [string] $Action = 'Inspect',
  [ValidatePattern('^[a-zA-Z0-9][a-zA-Z0-9_-]{0,79}$')]
  [string] $BackupName
)

$ErrorActionPreference = 'Stop'
if ([Environment]::OSVersion.Platform -ne [PlatformID]::Win32NT) { throw 'Windows is required.' }
if (($Action -in 'Backup', 'Verify', 'Complete') -ne [bool]$BackupName) {
  throw 'Specify a local backup name only for Backup, Verify and Complete.'
}
$compiler = Join-Path $env:SystemRoot 'Microsoft.NET\Framework64\v4.0.30319\csc.exe'
$source = Join-Path $PSScriptRoot 'WindowsDesktop.cs'
$explorer = Join-Path $env:SystemRoot 'explorer.exe'
$scratch = Join-Path ([IO.Path]::GetTempPath()) ('musicop-desktop-' + [guid]::NewGuid().ToString('N'))
$null = New-Item -ItemType Directory -Path $scratch -ErrorAction Stop
$helper = Join-Path $scratch 'MusiCopDesktop.exe'
$link = Join-Path $scratch 'MusiCopDesktop.lnk'
$result = Join-Path $scratch 'result.txt'

try {
  $compilerInfo = New-Object Diagnostics.ProcessStartInfo
  $compilerInfo.FileName = $compiler
  $compilerInfo.Arguments = '/nologo /noconfig /target:winexe /reference:System.dll /reference:System.Core.dll /out:"' + $helper + '" "' + $source + '"'
  $compilerInfo.UseShellExecute = $false
  $compilerInfo.CreateNoWindow = $true
  $build = [Diagnostics.Process]::Start($compilerInfo)
  if (!$build.WaitForExit(30000) -or $build.ExitCode -ne 0) { throw 'Desktop helper compilation failed.' }
  # Verify IMAGE_SUBSYSTEM_WINDOWS_GUI in the PE optional header.
  $bytes = [IO.File]::ReadAllBytes($helper)
  $subsystem = [BitConverter]::ToUInt16($bytes, [BitConverter]::ToInt32($bytes, 60) + 24 + 68)
  if ($subsystem -ne 2) { throw 'Refusing a console executable.' }

  $shell = New-Object -ComObject WScript.Shell
  $shortcut = $shell.CreateShortcut($link)
  $shortcut.TargetPath = $helper
  $shortcut.Arguments = ($Action.ToLowerInvariant() + ' ' + $BackupName).Trim()
  $shortcut.WorkingDirectory = $scratch
  $shortcut.Save()
  $null = Start-Process -FilePath $explorer -ArgumentList ('"' + $link + '"') -WindowStyle Hidden -PassThru
  $timer = [Diagnostics.Stopwatch]::StartNew()
  while (!(Test-Path -LiteralPath $result -PathType Leaf)) {
    if ($timer.Elapsed.TotalSeconds -gt 60) { throw 'No result from the desktop helper.' }
    Start-Sleep -Milliseconds 100
  }
  $message = [IO.File]::ReadAllText($result)
  if (!$message.StartsWith('OK ')) { throw "Desktop action failed. $message" }
  $message
} finally {
  # The desktop process can still be releasing the executable after its reply.
  if ((Test-Path -LiteralPath $result) -and (Test-Path -LiteralPath $helper)) {
    Get-Process -Name MusiCopDesktop -ErrorAction SilentlyContinue |
      Where-Object { $_.Path -eq $helper } | ForEach-Object { $null = $_.WaitForExit(3000) }
  }
  foreach ($file in @($link, $result, $helper)) {
    if (Test-Path -LiteralPath $file -PathType Leaf) { Remove-Item -LiteralPath $file -ErrorAction SilentlyContinue }
  }
  if (![IO.Directory]::GetFileSystemEntries($scratch).Length) { [IO.Directory]::Delete($scratch, $false) }
}
