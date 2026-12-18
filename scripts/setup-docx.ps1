param()
$ErrorActionPreference = 'Stop'
$repo = Split-Path $PSScriptRoot -Parent
$vendor = Join-Path $repo 'electron\vendor\pandoc'
$templateDir = Join-Path $repo 'electron\templates'
$binary = Join-Path $vendor 'pandoc.exe'
$version = '3.15'
$expected = 'e2a4ef90759932b574f4e4afcf624b7f8b9b14cbba8744e86266a9096d351247'
if (-not (Test-Path -LiteralPath $binary)) {
    $scratch = Join-Path ([IO.Path]::GetTempPath()) ('obsidian-pandoc-' + [guid]::NewGuid())
    New-Item -ItemType Directory -Path $scratch | Out-Null
    try {
        $archive = Join-Path $scratch 'pandoc.zip'
        Invoke-WebRequest "https://github.com/jgm/pandoc/releases/download/$version/pandoc-$version-windows-x86_64.zip" -OutFile $archive
        if ((Get-FileHash -LiteralPath $archive -Algorithm SHA256).Hash.ToLowerInvariant() -ne $expected) { throw 'Pandoc checksum mismatch' }
        Expand-Archive -LiteralPath $archive -DestinationPath $scratch
        New-Item -ItemType Directory -Force -Path $vendor | Out-Null
        Copy-Item -LiteralPath (Join-Path $scratch "pandoc-$version\pandoc.exe") -Destination $binary
        Get-ChildItem -LiteralPath (Join-Path $scratch "pandoc-$version") -File | Where-Object Name -Match 'COPY|LICENSE|COPYRIGHT' | Copy-Item -Destination $vendor
    } finally {
        $resolved = [IO.Path]::GetFullPath($scratch)
        if ($resolved.StartsWith([IO.Path]::GetFullPath([IO.Path]::GetTempPath())) -and (Split-Path $resolved -Leaf).StartsWith('obsidian-pandoc-')) {
            Remove-Item -LiteralPath $resolved -Recurse -Force
        }
    }
}
New-Item -ItemType Directory -Force -Path $templateDir | Out-Null
$reference = Join-Path $templateDir 'reference.docx'
if (-not (Test-Path -LiteralPath $reference)) {
    # Binary stdout must not pass through PowerShell text redirection.
    & node -e "const fs=require('fs');const cp=require('child_process');fs.writeFileSync(process.argv[2],cp.execFileSync(process.argv[1],['--print-default-data-file=reference.docx']));" $binary $reference
    if ($LASTEXITCODE -ne 0) { throw 'Cannot create reference.docx' }
    Add-Type -AssemblyName System.IO.Compression.FileSystem
    $zip = [IO.Compression.ZipFile]::Open($reference, 'Update')
    try {
        $entry = $zip.GetEntry('word/styles.xml')
        $reader = [IO.StreamReader]::new($entry.Open())
        [xml]$xml = $reader.ReadToEnd()
        $reader.Dispose()
        $ns = [Xml.XmlNamespaceManager]::new($xml.NameTable)
        $ns.AddNamespace('w', 'http://schemas.openxmlformats.org/wordprocessingml/2006/main')
        $uri = $ns.LookupNamespace('w')
        foreach ($fonts in $xml.SelectNodes('//w:rFonts', $ns)) {
            foreach ($attr in @('asciiTheme','hAnsiTheme','eastAsiaTheme','cstheme','csTheme')) { $fonts.RemoveAttribute($attr, $uri) }
            foreach ($attr in @('ascii','hAnsi','eastAsia','cs')) { [void]$fonts.SetAttribute($attr, $uri, 'Times New Roman') }
        }
        $entry.Delete()
        $writer = [IO.StreamWriter]::new($zip.CreateEntry('word/styles.xml').Open())
        $writer.Write($xml.OuterXml)
        $writer.Dispose()
    } finally { $zip.Dispose() }
}
Write-Host "DOCX converter and reference ready: $reference"
