param([switch]$NoWindow,[ValidatePattern('^[a-z0-9_-]{1,60}$')][string]$Room)
$ErrorActionPreference = 'Stop'
$root = [IO.Path]::GetFullPath((Join-Path $PSScriptRoot '..'))
$app = Join-Path $root 'Goodhell.exe'
if (-not (Test-Path -LiteralPath $app -PathType Leaf)) { throw 'Run tools/desktop.ps1 to build Goodhell.exe.' }
if ($NoWindow) {
    $check = Start-Process -FilePath $app -WorkingDirectory $root -WindowStyle Hidden -ArgumentList '--no-window' -PassThru
    $null = $check.Handle
    $check.WaitForExit()
    if ($check.ExitCode -ne 0) { throw 'Could not start the Goodhell tray app.' }
} elseif ($Room) {
    Start-Process -FilePath $app -WorkingDirectory $root -ArgumentList @('--room',$Room)
} else {
    Start-Process -FilePath $app -WorkingDirectory $root
}
