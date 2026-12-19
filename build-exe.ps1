# ============================================================
# Build the Obsidian Notes Windows desktop app (.exe) - MANUAL
#
# This bypasses electron-builder (which fails on winCodeSign
# symlink extraction without admin rights). Instead, it builds
# a portable Electron app by hand:
#   1. Rebuild Vue bundle into a CLEAN temp dir (avoids phantom files)
#   2. Copy Electron runtime (electron.exe) + our code
#   3. Rename to "Obsidian Notes.exe"
#   4. Zip as portable distribution
#
# Usage:
#   powershell -ExecutionPolicy Bypass -File build-exe.ps1
#   powershell -ExecutionPolicy Bypass -File build-exe.ps1 -SkipWebBuild
# ============================================================

param(
    [switch]$SkipWebBuild,
    [string]$OutputName = "dist_windows"
)

$ErrorActionPreference = "Stop"

# Run npm.cmd (batch wrapper) so npm's stderr noise doesn't raise under
# ErrorActionPreference=Stop. Returns the npm exit code.
function Invoke-Npm {
    param([string]$WorkDir, [Parameter(Mandatory)][string[]]$NpmArgs)
    $prev = $ErrorActionPreference
    $ErrorActionPreference = 'Continue'
    Push-Location $WorkDir
    try {
        # Use npm.cmd (batch) - the PowerShell wrapper (npm.ps1) raises on stderr.
        & npm.cmd @NpmArgs 2>&1 | Out-Host
        return [int]$LASTEXITCODE
    } finally {
        Pop-Location
        $ErrorActionPreference = $prev
    }
}

$ROOT       = $PSScriptRoot
$WEB_DIR    = Join-Path $ROOT 'web'
$ELECTRON   = Join-Path $ROOT 'electron'
$OUT_DIR    = Join-Path $ROOT $OutputName
$ZIP_OUT    = Join-Path $ROOT $(if ($OutputName -eq 'dist_windows') { 'ObsidianNotes-Windows.zip' } else { "ObsidianNotes-$OutputName.zip" })
$TMP_DIST   = Join-Path $env:TEMP "obsidian_notes_dist_$(Get-Random)"

# Verify all recursive cleanup destinations before invoking build cleanup.
if ($OutputName -notmatch '^dist_windows(?:_[A-Za-z0-9_-]+)?$' -or [IO.Path]::GetFullPath($OUT_DIR) -ne [IO.Path]::GetFullPath((Join-Path $ROOT $OutputName))) { throw 'Unexpected output directory' }
if (-not [IO.Path]::GetFullPath($TMP_DIST).StartsWith([IO.Path]::GetFullPath($env:TEMP)) -or -not (Split-Path $TMP_DIST -Leaf).StartsWith('obsidian_notes_dist_')) { throw 'Unexpected temporary directory' }

function Check-Step($name, $exitCode) {
    if ([int]$exitCode -ne 0) {
        Write-Host "$name FAILED (exit $exitCode)" -ForegroundColor Red
        exit 1
    }
    Write-Host "  $name OK" -ForegroundColor Green
}

# Robust copy that skips phantom files (files listed but not actually present)
function Copy-RealFiles($src, $dst) {
    Get-ChildItem -Path $src -Recurse -File -ErrorAction SilentlyContinue | ForEach-Object {
        # Verify the file actually exists before copying
        if ([System.IO.File]::Exists($_.FullName)) {
            $rel = $_.FullName.Substring($src.Length).TrimStart('\','/')
            $target = Join-Path $dst $rel
            $targetDir = Split-Path $target -Parent
            if (-not (Test-Path $targetDir)) { New-Item -ItemType Directory -Force -Path $targetDir | Out-Null }
            [System.IO.File]::Copy($_.FullName, $target, $true)
        }
    }
}

# Robust ZIP using .NET (Compress-Archive fails when files are briefly held by AV scanners)
function Make-Zip($srcDir, $zipPath) {
    Add-Type -AssemblyName System.IO.Compression.FileSystem
    $tries = 0
    while ($tries -lt 5) {
        $tries++
        try {
            Write-Host "  ZIP attempt $tries..."
            if (Test-Path $zipPath) { Remove-Item -Force $zipPath }
            [System.IO.Compression.ZipFile]::CreateFromDirectory($srcDir, $zipPath, [System.IO.Compression.CompressionLevel]::Optimal, $false)
            return $true
        } catch {
            Write-Host "    attempt $tries failed: $($_.Exception.Message)" -ForegroundColor Yellow
            Start-Sleep -Seconds 2
        }
    }
    return $false
}

Write-Host "============================================================" -ForegroundColor Cyan
Write-Host " Building Obsidian Notes Windows app (manual packaging)" -ForegroundColor Cyan
Write-Host " Root:     $ROOT"
Write-Host " Electron: $ELECTRON"
Write-Host "============================================================" -ForegroundColor Cyan

& (Join-Path $ROOT 'scripts\setup-docx.ps1')

# --- step 0: rebuild Vue bundle into clean temp dir ---
if (-not $SkipWebBuild) {
    Write-Host "`n==> [0/5] Building Vue.js bundle (into clean temp dir)..." -ForegroundColor Cyan
    if (-not (Test-Path (Join-Path $WEB_DIR 'node_modules'))) {
        Write-Host "  installing web dependencies..."
        $code = Invoke-Npm -WorkDir $WEB_DIR -NpmArgs @('install','--no-audit','--no-fund')
        Check-Step 'web npm install' $code
    }
    # Clean temp dir for vite output
    if (Test-Path $TMP_DIST) { Remove-Item -Recurse -Force $TMP_DIST -ErrorAction SilentlyContinue }
    New-Item -ItemType Directory -Force -Path $TMP_DIST | Out-Null

    # Build using --outDir CLI flag (no need to touch vite.config.js).
    # `--` separates npm-script args from CLI args passed to vite.
    $outArg = $TMP_DIST.Replace('\','/')
    Write-Host "  Building into: $outArg"
    $code = Invoke-Npm -WorkDir $WEB_DIR -NpmArgs @('run','build','--','--outDir',$outArg,'--emptyOutDir')
    Check-Step 'web build' $code
} else {
    # Use existing dist (but copy from a clean temp dir to avoid phantoms)
    if (Test-Path $TMP_DIST) { Remove-Item -Recurse -Force $TMP_DIST -ErrorAction SilentlyContinue }
    New-Item -ItemType Directory -Force -Path $TMP_DIST | Out-Null
    Write-Host "  Copying existing dist to temp dir..."
    Copy-RealFiles (Join-Path $WEB_DIR 'dist') $TMP_DIST
}

Write-Host "  Bundle in: $TMP_DIST" -ForegroundColor Green

# --- step 1: ensure Electron is installed ---
Write-Host "`n==> [1/5] Ensuring Electron runtime is present..." -ForegroundColor Cyan
if (-not (Test-Path (Join-Path $ELECTRON 'node_modules'))) {
    $code = Invoke-Npm -WorkDir $ELECTRON -NpmArgs @('install','--no-audit','--no-fund')
    Check-Step 'electron npm install' $code
}
$electronExe = Join-Path $ELECTRON 'node_modules\electron\dist\electron.exe'
if (-not (Test-Path $electronExe)) {
    Write-Host "  electron.exe missing, reinstalling..."
    Remove-Item -Recurse -Force (Join-Path $ELECTRON 'node_modules\electron') -ErrorAction SilentlyContinue
    $code = Invoke-Npm -WorkDir $ELECTRON -NpmArgs @('install','electron','--no-audit','--no-fund')
    Check-Step 'electron reinstall' $code
}
if (-not (Test-Path $electronExe)) {
    Write-Host "ERROR: electron.exe not found at $electronExe" -ForegroundColor Red
    exit 1
}
Write-Host "  electron.exe: $electronExe" -ForegroundColor Green

# Avoid removing a running portable installation before detecting locked files.
$runningApp = Get-Process -ErrorAction SilentlyContinue | Where-Object {
    try { $_.Path -and $_.Path.StartsWith($OUT_DIR + [IO.Path]::DirectorySeparatorChar, [StringComparison]::OrdinalIgnoreCase) } catch { $false }
} | Select-Object -First 1
if ($runningApp) { throw "The application is running from $OUT_DIR. Close it or use -OutputName dist_windows_update." }

# --- step 2: clean and prepare output ---
Write-Host "`n==> [2/5] Preparing output directory..." -ForegroundColor Cyan
if (Test-Path $OUT_DIR) { Remove-Item -Recurse -Force $OUT_DIR -ErrorAction SilentlyContinue }
New-Item -ItemType Directory -Force -Path $OUT_DIR | Out-Null

# --- step 3: copy Electron runtime files ---
Write-Host "`n==> [3/5] Copying Electron runtime..." -ForegroundColor Cyan
$electronDist = Split-Path $electronExe
Copy-RealFiles $electronDist $OUT_DIR

# Rename electron.exe to our app name
$electronExeCopy = Join-Path $OUT_DIR 'electron.exe'
if (Test-Path $electronExeCopy) {
    Rename-Item -Path $electronExeCopy -NewName 'Obsidian Notes.exe'
    Write-Host "  Renamed electron.exe -> 'Obsidian Notes.exe'" -ForegroundColor Green
} else {
    Write-Host "ERROR: electron.exe not copied to $electronExeCopy" -ForegroundColor Red
    exit 1
}

# --- step 4: copy our code into resources/app/ ---
Write-Host "`n==> [4/5] Copying app code..." -ForegroundColor Cyan
$appDir = Join-Path $OUT_DIR 'resources\app'
New-Item -ItemType Directory -Force -Path $appDir | Out-Null

# main.js, preload.js, sftp.js (SSH-sync transport module)
Copy-Item -Force (Join-Path $ELECTRON 'main.js') $appDir
Copy-Item -Force (Join-Path $ELECTRON 'preload.js') $appDir
Copy-Item -Force (Join-Path $ELECTRON 'sftp.js') $appDir
Copy-Item -Force (Join-Path $ELECTRON 'profiles.js') $appDir

foreach ($module in @('docx.js', 'documents-ipc.js', 'explorer.js')) {
    Copy-Item -LiteralPath (Join-Path $ELECTRON $module) -Destination $appDir -Force
}
foreach ($folder in @('vendor', 'templates')) {
    Copy-RealFiles (Join-Path $ELECTRON $folder) (Join-Path $appDir $folder)
}

# package.json (must be present so Electron knows the main entry)
$pkg = Get-Content (Join-Path $ELECTRON 'package.json') -Raw | ConvertFrom-Json
$pkg | Add-Member -NotePropertyName 'name' -NotePropertyValue 'obsidian-notes-desktop' -Force
$pkg | Add-Member -NotePropertyName 'version' -NotePropertyValue '1.0.0' -Force
$pkg | Add-Member -NotePropertyName 'main' -NotePropertyValue 'main.js' -Force
$pkg | ConvertTo-Json -Depth 10 | Set-Content (Join-Path $appDir 'package.json') -Encoding UTF8

# renderer (Vue bundle) - use the clean temp dir
$rendererDir = Join-Path $appDir 'renderer'
New-Item -ItemType Directory -Force -Path $rendererDir | Out-Null
Copy-RealFiles $TMP_DIST $rendererDir

# Strip crossorigin from index.html (safer for file:// loads)
$htmlPath = Join-Path $rendererDir 'index.html'
if (Test-Path $htmlPath) {
    $html = Get-Content $htmlPath -Raw
    $html = $html -replace ' crossorigin', ''
    Set-Content -Path $htmlPath -Value $html -NoNewline
}

# icon (optional)
$iconSrc = Join-Path $ELECTRON 'build\icon.png'
if (Test-Path $iconSrc) {
    New-Item -ItemType Directory -Force -Path (Join-Path $appDir 'build') | Out-Null
    Copy-Item -Force $iconSrc (Join-Path $appDir 'build\icon.png')
}

Write-Host "  App files copied" -ForegroundColor Green

# --- step 5: create portable ZIP ---
Write-Host "`n==> [5/5] Creating portable ZIP..." -ForegroundColor Cyan
$ok = Make-Zip $OUT_DIR $ZIP_OUT
if (-not $ok) {
    Write-Host "ERROR: ZIP creation failed after retries" -ForegroundColor Red
    Write-Host "       The portable folder is still available at: $OUT_DIR" -ForegroundColor Yellow
    exit 1
}
$size = (Get-Item $ZIP_OUT).Length / 1MB
Write-Host "  ZIP: $ZIP_OUT" -ForegroundColor Green
Write-Host "  Size: $([Math]::Round($size, 1)) MB" -ForegroundColor Green

# Cleanup temp dir
if (Test-Path $TMP_DIST) { Remove-Item -Recurse -Force $TMP_DIST -ErrorAction SilentlyContinue }

Write-Host "`n============================================================" -ForegroundColor Green
Write-Host " BUILD SUCCESS!" -ForegroundColor Green
Write-Host ""
Write-Host " Portable app folder:"
Write-Host "   $OUT_DIR"
Write-Host "   -> Run 'Obsidian Notes.exe' from there"
Write-Host ""
Write-Host " Portable ZIP:"
Write-Host "   $ZIP_OUT"
Write-Host "   -> Distribute to users. Extract anywhere and run."
Write-Host "============================================================" -ForegroundColor Green
