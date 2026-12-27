function Get-GoodhellHash {
    param([string]$File, [IO.Stream]$Stream)
    $sha = [Security.Cryptography.SHA256]::Create()
    try {
        if ($File) { $Stream = [IO.File]::OpenRead($File) }
        return [BitConverter]::ToString($sha.ComputeHash($Stream)).Replace('-', '')
    } finally {
        if ($File -and $Stream) { $Stream.Dispose() }
        $sha.Dispose()
    }
}

# Files are cached outside the release tree. Never unzip the entire archive.
function Expand-GoodhellDependency {
    param([string]$Uri, [string]$Sha256, [string]$Root, [hashtable]$Entries)
    $ErrorActionPreference = 'Stop'
    Add-Type -AssemblyName System.IO.Compression
    Add-Type -AssemblyName System.IO.Compression.FileSystem
    $cache = Join-Path $Root 'test-artifacts\downloads'
    [IO.Directory]::CreateDirectory($cache) | Out-Null
    $archive = Join-Path $cache ($Sha256 + '.zip')
    if (-not (Test-Path -LiteralPath $archive -PathType Leaf)) {
        $tmp = $archive + '.' + [Guid]::NewGuid().ToString('N') + '.part'
        Write-Host "Fetching $Uri"
        try {
            & curl.exe --fail --location --proto '=https' --retry 2 --max-time 360 --silent --show-error --output $tmp $Uri
            if ($LASTEXITCODE -ne 0 -or (Get-GoodhellHash -File $tmp) -ne $Sha256) { throw "Cannot verify $Uri" }
            [IO.File]::Move($tmp,$archive)
        } finally {
            if (Test-Path -LiteralPath $tmp -PathType Leaf) { Remove-Item -LiteralPath $tmp }
        }
    }
    if ((Get-GoodhellHash -File $archive) -ne $Sha256) { throw "Corrupt local package $archive" }
    $zip = [IO.Compression.ZipFile]::OpenRead($archive)
    try {
        foreach ($key in $Entries.Keys) {
            $entry = $zip.GetEntry($key)
            if ($null -eq $entry) { throw "Missing package file $key" }
            $file = [IO.Path]::GetFullPath((Join-Path $Root $Entries[$key]))
            if (-not $file.StartsWith(($Root + '\'),[StringComparison]::OrdinalIgnoreCase)) { throw 'Unexpected destination' }
            $stream = $entry.Open()
            try { $expected = (Get-GoodhellHash -Stream $stream) }
            finally { $stream.Dispose() }
            if (-not (Test-Path -LiteralPath $file)) {
                [IO.Directory]::CreateDirectory([IO.Path]::GetDirectoryName($file)) | Out-Null
                [IO.Compression.ZipFileExtensions]::ExtractToFile($entry,$file,$false)
            }
            if ((Get-GoodhellHash -File $file) -ne $expected) { throw "Unexpected contents at $file. Existing file preserved." }
        }
    } finally { $zip.Dispose() }
}
