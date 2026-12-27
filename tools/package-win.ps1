# Rebuild the client. Stage a fresh, production-only dependency tree.
# No file is read from the operator's data, runtime, .run or user profile.
$ErrorActionPreference = 'Stop'
$root = [IO.Path]::GetFullPath((Join-Path $PSScriptRoot '..'))
. (Join-Path $PSScriptRoot 'pinned.ps1')
Push-Location -LiteralPath $root
try {
    $version = (Get-Content -Raw -Encoding UTF8 -LiteralPath 'package.json' | ConvertFrom-Json).version
    if ($version -notmatch '^\d+\.\d+\.\d+$') { throw 'Expected semantic version.' }
    $title = "Goodhell-$version-windows-x64"
    $work = Join-Path $root ('test-artifacts\package-' + [Guid]::NewGuid().ToString('N'))
    $deps = Join-Path $work 'install'
    $app = Join-Path $work 'Goodhell'
    $out = Join-Path $root 'releases'
    [IO.Directory]::CreateDirectory($deps) | Out-Null
    [IO.Directory]::CreateDirectory($app) | Out-Null
    [IO.Directory]::CreateDirectory($out) | Out-Null
    & node.exe tools/check-release.mjs
    if ($LASTEXITCODE -ne 0) { throw 'Check the publishable source tree.' }
    & npm.cmd run build
    if ($LASTEXITCODE -ne 0) { throw 'UI build failed' }
    & (Join-Path $root 'tools\desktop.ps1') -BuildOnly
    if ((Get-Item -LiteralPath 'Goodhell.exe').VersionInfo.FileVersion -ne "$version.0") { throw 'Wrong desktop version' }

    Copy-Item -LiteralPath 'package.json','package-lock.json' -Destination $deps
    & npm.cmd ci --prefix $deps --omit=dev --no-audit --ignore-scripts --no-fund --prefer-offline
    if ($LASTEXITCODE -ne 0) { throw 'Dependency installation failed' }

    $package = 'node-v24.24.0-win-x64'
    $files = @{}
    foreach ($name in @('node.exe','LICENSE')) { $files["$package/$name"] = "test-artifacts/portable-node/24.24.0/$name" }
    Expand-GoodhellDependency -Root $root -Entries $files -Uri "https://nodejs.org/dist/v24.24.0/$package.zip" -Sha256 '97cde0e6f2bfc44422cdb37ea507ca06f257b8bd70852ee532d44684e46561fc'
    $node = Join-Path $root 'test-artifacts\portable-node\24.24.0\node.exe'
    if ((Get-GoodhellHash -File $node) -ne '48d1892809ac34d21aed7b21b3fbf6d6a4273b34a6637215e02f2d8fcefcb38e') { throw 'Unexpected runtime' }
    & $node tools/package-tree.mjs $work
    if ($LASTEXITCODE -ne 0) { throw 'Package staging failed' }

    $archive = Join-Path $work "$title.zip"
    $zip = [IO.Compression.ZipFile]::Open($archive, [IO.Compression.ZipArchiveMode]::Create)
    try {
        foreach ($file in (Get-ChildItem -LiteralPath $app -Recurse -File -Force | Sort-Object FullName)) {
            $relative = $file.FullName.Substring($work.Length + 1).Replace('\','/')
            [IO.Compression.ZipFileExtensions]::CreateEntryFromFile($zip,$file.FullName,$relative,[IO.Compression.CompressionLevel]::Optimal) | Out-Null
        }
    } finally { $zip.Dispose() }
    $hash = (Get-GoodhellHash -File $archive).ToLowerInvariant()
    $asset = Join-Path $out "$title.zip"
    [IO.File]::Copy($archive,$asset,$true)
    [IO.File]::WriteAllText($asset + '.sha256', "$hash  $title.zip" + [Environment]::NewLine,[Text.Encoding]::ASCII)
    Write-Host "Package $asset"
    Write-Host "SHA256  $hash"
    Write-Host "Staging $work"
} finally { Pop-Location }
