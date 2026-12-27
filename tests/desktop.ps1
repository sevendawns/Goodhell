$ErrorActionPreference = 'Stop'
$root = [IO.Path]::GetFullPath((Join-Path $PSScriptRoot '..'))
& (Join-Path $root 'tools\desktop.ps1') -TestOnly
foreach ($test in @('TaskbarChecks','DesktopChecks')) {
    $path = Join-Path $root "test-artifacts\$test.exe"
    $out = Join-Path $root "test-artifacts\$test.out"
    $err = Join-Path $root "test-artifacts\$test.err"
    $proc = Start-Process -WindowStyle Hidden -PassThru -FilePath $path -WorkingDirectory $root -RedirectStandardOutput $out -RedirectStandardError $err
    $null = $proc.Handle
    if (-not $proc.WaitForExit(90000)) {
        if (-not $proc.HasExited -and $proc.MainModule.FileName -eq $path) { $proc.Kill() }
        throw "$test did not finish"
    }
    Get-Content -LiteralPath $out -Encoding UTF8
    if ($proc.ExitCode -ne 0) {
        Get-Content -LiteralPath $err -Encoding UTF8
        throw "$test failed with code $($proc.ExitCode)"
    }
}
