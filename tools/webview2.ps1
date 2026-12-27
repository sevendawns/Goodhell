param([switch]$VerifyOnly)
$ErrorActionPreference = 'Stop'
$root = [IO.Path]::GetFullPath((Join-Path $PSScriptRoot '..'))
. (Join-Path $PSScriptRoot 'pinned.ps1')
$folder = 'vendor/WebView2/'
$digests = @{
 'Microsoft.Web.WebView2.Core.dll'='2b999d1775004e98b32f281f4518f3952df650970748527ef5b54fa9979d6c9c'
 'Microsoft.Web.WebView2.WinForms.dll'='bbc50575b6a191fd433df854227921937f256e91a81b47c697d95ea8ed027ff6'
 'WebView2Loader.dll'='8427b1fc58ec707813e5c0a51eb5d69397bb333250a7b891be4d3b123f1e0f1c'
 'NOTICE.txt'='106423785c5b7eba0a8e61d1837f2132e9c828e20ad530f565d981c1df60dd90'
 'LICENSE.txt'='0af8f1b807512aae39c2ac1aa4d0cae65cabecb6fd554b8439a5162a0d6eca55'
}
$missing = @($digests.Keys | Where-Object { -not (Test-Path -LiteralPath (Join-Path $root ($folder + $_))) })
if ($missing.Count -gt 0 -and -not $VerifyOnly) {
    $files = @{}
    foreach ($name in $digests.Keys) {
        $path = $name
        if ($name -like 'Microsoft*.dll') { $path = 'lib/net462/' + $name }
        if ($name -eq 'WebView2Loader.dll') { $path = 'runtimes/win-x64/native/' + $name }
        $files[$path] = $folder + $name
    }
    Expand-GoodhellDependency -Root $root -Entries $files -Sha256 '911a472128c82ac8baa0c486c23342cc9dd6e7dc50d754e676726642ca065c60' -Uri 'https://api.nuget.org/v3-flatcontainer/microsoft.web.webview2/1.0.3650.58/microsoft.web.webview2.1.0.3650.58.nupkg'
}
foreach ($name in $digests.Keys) {
    if ((Get-GoodhellHash -File (Join-Path $root ($folder+$name))) -ne $digests[$name]) { throw "Check WebView2 SDK file $name" }
}
