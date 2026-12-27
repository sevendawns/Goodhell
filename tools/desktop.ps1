param([switch]$BuildOnly,[switch]$TestOnly)
$ErrorActionPreference = 'Stop'
$workRoot = [IO.Path]::GetFullPath((Join-Path $PSScriptRoot '..'))
$launcher = Join-Path $workRoot 'Goodhell.exe'
$legacy = Join-Path $PSScriptRoot 'launch.ps1'
$desktop = [Environment]::GetFolderPath('Desktop')
$shortcut = Join-Path $desktop 'Goodhell.lnk'
$icon = (Resolve-Path -LiteralPath (Join-Path $workRoot 'public\goodhell.ico')).Path
if (-not ($BuildOnly -or $TestOnly)) {
    $windowsShell = New-Object -ComObject WScript.Shell
    $link = $windowsShell.CreateShortcut($shortcut)
    if ((Test-Path -LiteralPath $shortcut) -and ($link.TargetPath -ne $launcher) -and ($link.Arguments -notlike ('*' + $legacy + '*'))) {
        throw 'There is already an unrelated Goodhell shortcut on the Desktop.'
    }
}
$compiler = Join-Path $env:SystemRoot 'Microsoft.NET\Framework64\v4.0.30319\csc.exe'
$source = Join-Path $PSScriptRoot 'Goodhell.cs'
$form = Join-Path $PSScriptRoot 'GoodhellWindow.cs'
$web = Join-Path $workRoot 'vendor\WebView2'
& (Join-Path $PSScriptRoot 'webview2.ps1')
$flags = @('/nologo','/platform:x64','/optimize+','/codepage:65001','/reference:System.Drawing.dll','/reference:System.Windows.Forms.dll',
    '/reference:System.Web.Extensions.dll',"/reference:$web\Microsoft.Web.WebView2.Core.dll","/reference:$web\Microsoft.Web.WebView2.WinForms.dll","/win32icon:$icon")
if ($TestOnly) {
    $tests = Join-Path $workRoot 'test-artifacts'
    [IO.Directory]::CreateDirectory($tests) | Out-Null
    foreach ($name in @('TaskbarChecks','DesktopChecks')) {
        & $compiler @flags /target:exe "/main:$name" "/out:$tests\$name.exe" $source $form (Join-Path $workRoot "tests\$name.cs")
        if ($LASTEXITCODE -ne 0) { throw "$name build failed" }
    }
    return
}
& $compiler @flags /target:winexe "/out:$launcher" $source $form
if ($LASTEXITCODE -ne 0) { throw 'Goodhell build failed' }
if ($BuildOnly) { return }
$cache = Join-Path $workRoot '.run'
[IO.Directory]::CreateDirectory($cache) | Out-Null
$nodePath = (Get-Command node.exe -ErrorAction Stop).Source
[IO.File]::WriteAllText((Join-Path $cache 'node-path.txt'), $nodePath, [Text.Encoding]::UTF8)
$link.TargetPath = $launcher
$link.Arguments = ''
$link.WorkingDirectory = $workRoot
$link.IconLocation = $launcher + ',0'
$link.Description = 'Goodhell'
$link.Save()
$verified = $windowsShell.CreateShortcut($shortcut)
if ($verified.TargetPath -ne $launcher -or $verified.WorkingDirectory -ne $workRoot -or $verified.Arguments -ne '' -or $verified.IconLocation -notlike ('*Goodhell.exe*')) {throw 'Could not verify the shortcut.'}
Write-Output $shortcut
