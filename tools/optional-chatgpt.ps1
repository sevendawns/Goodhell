param([switch]$AcceptNoncommercial)
$ErrorActionPreference = 'Stop'
if (-not $AcceptNoncommercial) {
    throw 'This separate OpenAI SDK is for noncommercial use. Review https://github.com/openai/sign-in-with-chatgpt-devkit/blob/0a36fefeb913055c8c7a1a29b63d82b96b2e841a/LICENSE first. Only if eligible, rerun npm run optional:chatgpt -- -AcceptNoncommercial.'
}
$root = [IO.Path]::GetFullPath((Join-Path $PSScriptRoot '..'))
. (Join-Path $PSScriptRoot 'pinned.ps1')
$commit = '0a36fefeb913055c8c7a1a29b63d82b96b2e841a'
$prefix = "sign-in-with-chatgpt-devkit-$commit/"
$files = @{}
foreach ($name in @('errors','index','models','oauth','responses','storage','types')) {
    $files[$prefix + "packages/local/src/$name.ts"] = "vendor/siwc/src/$name.ts"
}
foreach ($name in @('LICENSE','THIRD_PARTY_NOTICES.md')) { $files[$prefix + $name] = 'vendor/siwc/' + $name }
$esbuild = Join-Path $root 'node_modules\.bin\esbuild.cmd'
if (-not (Test-Path -LiteralPath $esbuild)) { throw 'Use a source checkout and run npm ci first.' }
Expand-GoodhellDependency -Root $root -Entries $files -Sha256 '3b97910855ba85d4214ac42a2e65bfe660ac3ff3475c81eb157ac27ee6f31c63' -Uri "https://codeload.github.com/openai/sign-in-with-chatgpt-devkit/zip/$commit"
Push-Location -LiteralPath $root
try {
    & $esbuild vendor/siwc/src/index.ts --bundle --platform=node --packages=external --format=esm --target=node24 --outfile=vendor/siwc/index.mjs
    if ($LASTEXITCODE -ne 0) { throw 'SDK build failed.' }
    Write-Host 'Optional SDK ready for noncommercial use. Restart Goodhell to enable it.'
} finally { Pop-Location }
