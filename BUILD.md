# Build instructions

This document explains how to build the three platform variants of **Obsidian Notes**
from source:

1. **Web** — production bundle of the Vue.js app.
2. **Windows EXE** — portable Electron desktop app.
3. **Android APK** — WebView host wrapping the Vue bundle.

All three share the same Vue.js codebase under `web/`. The native wrappers (Electron and
Android WebView) simply load `web/dist/index.html`.

---

## 1. Prerequisites

### Common (required for all platforms)
- **Node.js 18+** and **npm 9+** — for the Vue.js toolchain.
- **PowerShell 5+** (Windows ships with it).

### For the Android APK
- **JDK 17** — set `JAVA_HOME` or rely on the auto-detected paths in `build-apk.ps1`.
- **Android SDK build-tools 34.0.0** and **platform `android-36`** — set `ANDROID_SDK_ROOT`
  or rely on the default `%LOCALAPPDATA%\Android\Sdk`.

### For the Windows EXE
- Nothing extra beyond Node.js — Electron is installed on demand by the build script.

> **No Gradle required.** Both native build scripts (`build-apk.ps1`, `build-exe.ps1`)
> intentionally avoid Gradle / Android Studio / electron-builder so they run from a bare
> shell with just the SDK + JDK installed.

---

## 2. Web build

```bash
cd web
npm install         # first time only
npm run dev         # http://localhost:5173 (dev server with HMR)
npm run build       # -> web/dist/   (production bundle)
npm run preview     # http://localhost:4173 (serve the production bundle)
```

`web/dist/` is what the native wrappers package into their apps, so always run
`npm run build` before invoking either native build script (or let the scripts do it
themselves — they call `npm run build` if you don't pass `-SkipWebBuild`).

---

## 3. Android APK

### What it does

`build-apk.ps1` builds the APK **without Gradle and without AndroidX**, using only the
SDK command-line tools. The pipeline is:

```
MainActivity.java  ──javac──►  *.class  ──d8──►  classes.dex
                                                           │
AndroidManifest.xml + res/  ──aapt2──►  base.apk ◄─────────┤
                                                            │
                                       assets/www/* ◄────── inject (forward slashes!)
                                                            │
                                       zipalign ──► apksigner ──► obsidian-notes.apk
```

### Key workarounds baked into the script

1. **No AndroidX** — AndroidX resources contain 9-patch PNGs that crash AAPT2 on Windows
   due to a libpng bug. The WebView host uses only the unbundled `android.app.*` APIs, so
   no AndroidX dependency is needed at all.
2. **Forward slashes in `assets/` paths** — when injecting the built bundle into the APK,
   Windows-style backslashes produce `assets\www\index.html` which Android does not find
   (returns `net::ERR_FILE_NOT_FOUND`). The script rewrites all paths to forward slashes.
3. **`setAllowFileAccessFromFileURLs(true)`** in `MainActivity.java` — Vite emits
   `<script type="module" crossorigin>`. Android WebView treats ES-module loads from
   `file://` as cross-origin and silently refuses them. The flag plus stripping the
   `crossorigin` attribute from `index.html` fixes the resulting white screen.

### Run it

```powershell
# from the project root
powershell -ExecutionPolicy Bypass -File build-apk.ps1
```

Options:
```powershell
# Skip rebuilding the Vue bundle (use existing web/dist/)
powershell -ExecutionPolicy Bypass -File build-apk.ps1 -SkipWebBuild

# Build a release-signed APK using a provided keystore
powershell -ExecutionPolicy Bypass -File build-apk.ps1 -Release
```

Output: `obsidian-notes.apk` in the project root (~130 KB).

### Install on a device

```powershell
adb install -r obsidian-notes.apk
```

Or copy the APK to the phone and tap it (enable "Install from unknown sources" first).

---

## 4. Windows EXE

### What it does

`build-exe.ps1` packages the app as a **portable Electron distribution** without going
through `electron-builder` (which fails on systems without admin rights because the
`winCodeSign` step tries to create symbolic links).

The pipeline:

```
vite build --outDir <temp dir>     ──►  clean Vue bundle (avoids phantom files)
                                                │
Electron runtime (electron.exe + DLLs) ─────────┤
                                                │
                              resources/app/ ◄───┤
                                  main.js
                                  preload.js
                                  package.json
                                  renderer/   ◄── Vue bundle
                                                │
                          electron.exe  ──rename──►  Obsidian Notes.exe
                                                │
                          Compress-Archive / .NET ZipFile  ──►  ObsidianNotes-Windows.zip
```

### Key workarounds baked into the script

1. **`Invoke-Npm` helper** — calls `npm.cmd` (the batch wrapper) instead of `npm.ps1`
   (the PowerShell wrapper). Under `$ErrorActionPreference = "Stop"` the PowerShell wrapper
   treats every line npm writes to stderr as a terminating error. The batch wrapper does
   not.
2. **`--outDir` CLI flag** — vite is told where to emit via the `vite build --outDir <path>`
   CLI flag rather than by rewriting `vite.config.js`. Rewriting the config file in place
   races with virus scanners that open it for inspection.
3. **`Copy-RealFiles` helper** — uses `[System.IO.File]::Exists()` to verify each file
   before copying. The Vue project's `web/dist/assets/` directory has been known to acquire
   "phantom" entries (visible in directory listings but unreadable) after a failed build;
   `Copy-Item` aborts on them while `[System.IO.File]::Copy` simply skips them.
4. **`Make-Zip` helper** — wraps .NET's `System.IO.Compression.ZipFile.CreateFromDirectory`
   in a 5-attempt retry loop. The default `Compress-Archive` cmdlet sometimes fails when
   Windows Defender briefly opens a freshly emitted file (notably `default_app.asar`) for
   scanning.

### Run it

```powershell
# from the project root
powershell -ExecutionPolicy Bypass -File build-exe.ps1
```

Options:
```powershell
# Skip rebuilding the Vue bundle (use existing web/dist/)
powershell -ExecutionPolicy Bypass -File build-exe.ps1 -SkipWebBuild
```

Outputs:
- `dist_windows\` — the runnable portable app folder. Launch **`Obsidian Notes.exe`** from
  here. No installation required.
- `ObsidianNotes-Windows.zip` — zipped copy of the above for distribution.

### Run without packaging

For development you can run Electron directly on the source Vue bundle:

```powershell
cd electron
npm install
# Make sure web/dist/ exists (cd ../web; npm run build; cd ../electron)
$env:ELECTRON_RENDERER_DIR = "../web/dist"   # optional override
npm start                                      # runs `electron .`
```

By default `electron/main.js` loads `electron/renderer/index.html`. For dev work, either
copy `web/dist/*` into `electron/renderer/` or temporarily edit `main.js` to point at
`../web/dist/index.html`.

---

## 5. Common build issues and fixes

| Symptom | Cause | Fix |
|---------|-------|-----|
| APK installs but shows **white screen** | ES module + `crossorigin` attribute rejected from `file://` | Already handled by `setAllowFileAccessFromFileURLs(true)` in `MainActivity.java` and `crossorigin` stripping in both build scripts. |
| APK build fails with `aapt2 ... libpng error` | AndroidX 9-patch PNGs crash AAPT2 on Windows | The WebView host intentionally has no AndroidX dependency, so this can't happen. If you added one, remove it. |
| APK installs as `net::ERR_FILE_NOT_FOUND` for `index.html` | Backslashes in `assets/` paths inside the APK | Already handled — the script rewrites paths to forward slashes before injection. |
| YouGile sync returns `400 Bad Request` | Code sent `project`/`board` instead of `projectId`/`boardId` | Already fixed in `web/src/yougile.js`. |
| Windows EXE build fails with `winCodeSign ... symlink` | `electron-builder` needs admin to extract symlinks | Already worked around — `build-exe.ps1` does manual packaging without `electron-builder`. |
| Windows EXE build fails with `Set-Content ... used by another process` on `vite.config.js` | Virus scanner inspects the file mid-rewrite | Already worked around — the script uses the `vite build --outDir` CLI flag instead of rewriting the config. |
| ZIP step fails with `default_app.asar ... used by another process` | Windows Defender scanning the freshly copied file | Already worked around — `Make-Zip` retries up to 5 times with 2 s backoff. |
| `Copy-Item` aborts on a phantom `index-*.js` in `web/dist/assets/` | Stale filesystem entry from a previous failed build | Already worked around — `Copy-RealFiles` skips files that fail `[System.IO.File]::Exists()`. |
| PowerShell parse error inside `build-*.ps1` | Non-ASCII (e.g. Cyrillic) content saved with wrong encoding | Both scripts are English-only. Keep them that way; put Russian text in `.md`/`.vue`/`.js` files instead. |

---

## 6. Reproducible clean rebuild

```powershell
# from project root
Remove-Item -Recurse -Force web\dist, dist_windows, obsidian-notes.apk, ObsidianNotes-Windows.zip -ErrorAction SilentlyContinue
powershell -ExecutionPolicy Bypass -File build-apk.ps1
powershell -ExecutionPolicy Bypass -File build-exe.ps1
```

Expected runtime: ~30 s for the APK (mostly `d8` and `apksigner`), ~60 s for the EXE
(mostly `npm install electron` on first run; ~10 s on subsequent runs).

Expected sizes:
- `obsidian-notes.apk` — ~130 KB
- `dist_windows/Obsidian Notes.exe` — ~180 MB (Electron runtime)
- `ObsidianNotes-Windows.zip` — ~75 MB (compressed)
