# ============================================================
# Build the Obsidian Notes APK from the Vue.js web app.
#
# This script builds the APK from scratch - no Gradle, no AndroidX.
# Uses only Android SDK command-line tools (aapt2, d8, zipalign,
# apksigner) and JDK 17.
#
# Pipeline:
#   0. (optional) rebuild Vue bundle -> web/dist
#   1. MainActivity.java -> classes (javac)
#   2. classes -> classes.dex (d8)
#   3. resources + manifest -> unsigned APK (aapt2)
#   4. Inject assets/ with forward slashes (critical on Windows!)
#   5. zipalign
#   6. Generate debug keystore (if missing)
#   7. Sign APK (apksigner, v1+v2+v3)
#
# Usage:
#   powershell -ExecutionPolicy Bypass -File build-apk.ps1
#   powershell -ExecutionPolicy Bypass -File build-apk.ps1 -SkipWebBuild
#   powershell -ExecutionPolicy Bypass -File build-apk.ps1 -Release
# ============================================================

param(
    [switch]$SkipWebBuild,
    [switch]$Release
)

$ErrorActionPreference = "Continue"

# --- paths (adapt to your system if needed) ---
$ROOT       = $PSScriptRoot
$WEB_DIR    = Join-Path $ROOT 'web'
$WEBAPP_DIR = Join-Path $ROOT 'android-webview'
$OUT_DIR    = Join-Path $WEBAPP_DIR 'build'
$FINAL_APK  = Join-Path $ROOT 'obsidian-notes.apk'

$SDK        = $env:ANDROID_SDK_ROOT
if (-not $SDK) { $SDK = "$env:LOCALAPPDATA\Android\Sdk" }
$BT         = Join-Path $SDK 'build-tools\34.0.0'
$PLAT       = Join-Path $SDK 'platforms\android-36\android.jar'

# Locate JDK: JAVA_HOME first, then common paths
$JAVA_HOME = $env:JAVA_HOME
if (-not $JAVA_HOME -or -not (Test-Path $JAVA_HOME)) {
    $candidates = @(
        'C:\Program Files\1C\1CE\components\axiom-jdk-full-17.0.16+12-x86_64',
        'D:\Program Files\Android\Android Studio\jbr',
        'C:\Program Files\Java\jdk-17',
        'C:\Program Files\Eclipse Adoptium\jdk-17.0.x'
    )
    $JAVA_HOME = $candidates | Where-Object { Test-Path $_ } | Select-Object -First 1
    if (-not $JAVA_HOME) { Write-Host "ERROR: JDK 17 not found. Set JAVA_HOME." -ForegroundColor Red; exit 1 }
}
$env:JAVA_HOME = $JAVA_HOME
$env:PATH      = "$JAVA_HOME\bin;$env:PATH"

function Check-Step($name, $exitCode) {
    if ($exitCode -ne 0) {
        Write-Host "$name FAILED (exit $exitCode)" -ForegroundColor Red
        exit 1
    }
    Write-Host "  $name OK" -ForegroundColor Green
}

Write-Host "============================================================" -ForegroundColor Cyan
Write-Host " Building Obsidian Notes APK" -ForegroundColor Cyan
Write-Host " Root:        $ROOT"
Write-Host " JAVA_HOME:   $JAVA_HOME"
Write-Host " SDK:         $SDK"
Write-Host " Build-tools: $BT"
Write-Host "============================================================" -ForegroundColor Cyan

# --- step 0: rebuild Vue bundle ---
if (-not $SkipWebBuild) {
    Write-Host "`n==> [0/7] Building Vue.js bundle..." -ForegroundColor Cyan
    Push-Location $WEB_DIR
    if (-not (Test-Path 'node_modules')) {
        Write-Host "  installing dependencies..."
        npm install --no-audit --no-fund 2>&1 | Select-Object -Last 3
    }
    npm run build 2>&1 | Select-Object -Last 5
    Pop-Location
    Check-Step 'web build' $LASTEXITCODE
}

# --- copy fresh Vue dist into android-webview/assets/www ---
$assetsWww = Join-Path $WEBAPP_DIR 'assets\www'
if (Test-Path $assetsWww) { Remove-Item -Recurse -Force $assetsWww }
New-Item -ItemType Directory -Force -Path $assetsWww | Out-Null
Copy-Item -Recurse -Force (Join-Path $WEB_DIR 'dist\*') $assetsWww

# Strip crossorigin (breaks WebView when loading from file://)
$htmlPath = Join-Path $assetsWww 'index.html'
if (Test-Path $htmlPath) {
    $html = Get-Content $htmlPath -Raw
    $html = $html -replace ' crossorigin', ''
    Set-Content -Path $htmlPath -Value $html -NoNewline
}
Write-Host "  Copied Vue bundle to assets/www" -ForegroundColor Green

# --- clean and prepare build/ ---
if (Test-Path $OUT_DIR) { Remove-Item -Recurse -Force $OUT_DIR }
New-Item -ItemType Directory -Force -Path $OUT_DIR | Out-Null
$obj = Join-Path $OUT_DIR 'obj'
New-Item -ItemType Directory -Force -Path $obj | Out-Null

# --- step 1: javac ---
Write-Host "`n==> [1/7] Compiling Java sources..." -ForegroundColor Cyan
$src = Get-ChildItem -Recurse -Path (Join-Path $WEBAPP_DIR 'src') -Filter '*.java' | Select-Object -ExpandProperty FullName
& javac -source 17 -target 17 -classpath $PLAT -d $obj $src 2>$null
Check-Step 'javac' $LASTEXITCODE

# --- step 2: d8 ---
Write-Host "`n==> [2/7] Dexing (d8)..." -ForegroundColor Cyan
$classFiles = Get-ChildItem -Recurse -Path $obj -Filter '*.class' | Select-Object -ExpandProperty FullName
& (Join-Path $BT 'd8.bat') --release --output $OUT_DIR --min-api 21 --lib $PLAT $classFiles 2>$null
Check-Step 'd8' $LASTEXITCODE

# --- step 3: aapt2 compile + link ---
Write-Host "`n==> [3/7] Packaging APK (aapt2)..." -ForegroundColor Cyan
$resDir = Join-Path $WEBAPP_DIR 'res'
& (Join-Path $BT 'aapt2.exe') compile --dir $resDir -o (Join-Path $OUT_DIR 'compiled-res.zip') 2>$null
Check-Step 'aapt2 compile' $LASTEXITCODE

$unsignedApk = Join-Path $OUT_DIR 'obsidian-notes-unsigned.apk'
# Do NOT pass -A - assets are injected manually (see step 4)
& (Join-Path $BT 'aapt2.exe') link `
    -I $PLAT `
    --manifest (Join-Path $WEBAPP_DIR 'AndroidManifest.xml') `
    --min-sdk-version 21 `
    --target-sdk-version 34 `
    -o $unsignedApk `
    (Join-Path $OUT_DIR 'compiled-res.zip') 2>$null
Check-Step 'aapt2 link' $LASTEXITCODE

# --- step 4: inject classes.dex + assets with forward slashes ---
Write-Host "`n==> [4/7] Injecting classes.dex + assets..." -ForegroundColor Cyan
Add-Type -AssemblyName System.IO.Compression.FileSystem
$classesDexPath = Join-Path $OUT_DIR 'classes.dex'
$zip = [System.IO.Compression.ZipFile]::Open($unsignedApk, 'Update')
try {
    if (Test-Path $classesDexPath) {
        $entry = $zip.GetEntry('classes.dex')
        if ($entry) { $entry.Delete() }
        $newEntry = $zip.CreateEntry('classes.dex')
        $stream = $newEntry.Open()
        $bytes = [System.IO.File]::ReadAllBytes($classesDexPath)
        $stream.Write($bytes, 0, $bytes.Length)
        $stream.Close()
        Write-Host "  classes.dex: $(($bytes.Length/1KB).ToString('N0')) KB" -ForegroundColor Green
    }
    $assetFiles = Get-ChildItem -Recurse -File $assetsWww
    foreach ($f in $assetFiles) {
        $rel = $f.FullName.Substring($assetsWww.Length).TrimStart('\','/') -replace '\\','/'
        $entryName = "assets/www/$rel"
        $existing = $zip.GetEntry($entryName)
        if ($existing) { $existing.Delete() }
        $entry = $zip.CreateEntry($entryName)
        $s = $entry.Open()
        $b = [System.IO.File]::ReadAllBytes($f.FullName)
        $s.Write($b, 0, $b.Length)
        $s.Close()
    }
    Write-Host "  $($assetFiles.Count) asset file(s)" -ForegroundColor Green
} finally { $zip.Dispose() }

# --- step 5: zipalign ---
Write-Host "`n==> [5/7] Zip-aligning..." -ForegroundColor Cyan
$alignedApk = Join-Path $OUT_DIR 'obsidian-notes-aligned.apk'
& (Join-Path $BT 'zipalign.exe') -f -p 4 $unsignedApk $alignedApk 2>$null
Check-Step 'zipalign' $LASTEXITCODE

# --- step 6: keystore ---
Write-Host "`n==> [6/7] Preparing keystore..." -ForegroundColor Cyan
if ($Release) {
    $keystore = Join-Path $ROOT 'release.keystore'
    $storePass = Read-Host "Enter release keystore password"
    if (-not (Test-Path $keystore)) {
        Write-Host "  Creating release keystore..."
        & keytool -genkeypair -v -keystore $keystore `
            -storepass $storePass -alias obsidian-notes -keypass $storePass `
            -keyalg RSA -keysize 2048 -validity 10000 `
            -dname "CN=Obsidian Notes,O=Obsidian Notes,C=RU" 2>$null | Out-Null
        Check-Step 'keytool (release)' $LASTEXITCODE
    }
    $alias = 'obsidian-notes'
} else {
    $keystore = Join-Path $env:USERPROFILE '.android\debug.keystore'
    $storePass = 'android'
    $alias = 'androiddebugkey'
    if (-not (Test-Path $keystore)) {
        New-Item -ItemType Directory -Force -Path (Split-Path $keystore) | Out-Null
        & keytool -genkeypair -v -keystore $keystore `
            -storepass android -alias androiddebugkey -keypass android `
            -keyalg RSA -keysize 2048 -validity 10000 `
            -dname "CN=Android Debug,O=Android,C=US" 2>$null | Out-Null
        Check-Step 'keytool (debug)' $LASTEXITCODE
    }
}
Write-Host "  keystore: $keystore" -ForegroundColor Green

# --- step 7: apksigner ---
Write-Host "`n==> [7/7] Signing APK..." -ForegroundColor Cyan
& (Join-Path $BT 'apksigner.bat') sign `
    --ks $keystore --ks-pass "pass:$storePass" --ks-key-alias $alias --key-pass "pass:$storePass" `
    --out $FINAL_APK $alignedApk 2>$null
Check-Step 'apksigner sign' $LASTEXITCODE

# Verify signature
Write-Host "`n==> Verifying signature..." -ForegroundColor Cyan
& (Join-Path $BT 'apksigner.bat') verify --verbose $FINAL_APK 2>$null | Select-Object -First 5

Write-Host "`n============================================================" -ForegroundColor Green
Write-Host " BUILD SUCCESS!" -ForegroundColor Green
Write-Host " APK:  $FINAL_APK"
$size = (Get-Item $FINAL_APK).Length / 1KB
Write-Host " Size: $([Math]::Round($size, 1)) KB"
Write-Host "`n Install on device:" -ForegroundColor Yellow
Write-Host "   adb uninstall com.obsidiannotes.webapp" -ForegroundColor Gray
Write-Host "   adb install $FINAL_APK" -ForegroundColor Gray
Write-Host "============================================================" -ForegroundColor Green
