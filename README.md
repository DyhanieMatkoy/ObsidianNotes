# Obsidian Notes

A cross-platform **Obsidian-like** markdown note-taking app with **end-to-end encryption** of
secrets, **Yandex Disk backup**, **two-way YouGile sync**, and **self-hosted server sync
(HTTPS/SFTP)**. Three platforms share a single Vue.js codebase:

| Platform | Runtime | Build script | Output |
|----------|---------|--------------|--------|
| **Web** | Any modern browser | `npm run build` | `web/dist/` |
| **Windows** | Electron | `build-exe.ps1` | `dist_windows/Obsidian Notes.exe` + portable ZIP |
| **Android** | WebView host | `build-apk.ps1` | `obsidian-notes.apk` |

## DOCX export and Windows Explorer

Windows desktop: export the current Markdown note to DOCX using a bundled converter and a customizable Word reference template. Add/remove per-user Explorer commands from the ☰ menu. See [Russian usage guide](docs/DOCX_EXPORT.md).

## Project wiki on Yandex Disk

Publish selected Markdown pages and embedded images with persistent page links from the ☰ menu. The customer reader is deployed at https://abitek.su:18443/wiki/. See [publishing and server guide](docs/WIKI.md).

## Features

### Vault & editing
- **Folder vault** — notes live as entries in an encrypted vault stored in `localStorage`,
  organised into a tree of folders (YouGile-style cards in the sidebar).
- **📂 Project mode** — open any folder (local disk or Yandex Disk) as a project of
  `.md` files. Notes load straight from disk, every save writes back to the file, and
  renaming a note renames the file. Closing the project returns the app to the
  built-in vault. The native folder picker runs in the Electron desktop build; the
  browser build uses the File System Access API (Chromium only); Yandex Disk works
  everywhere.
- **🖼 Image support** — drop or paste an image (or click the 🖼 button in the format
  toolbar). In project mode the file is copied to `attachments/` and referenced by
  relative path; in vault mode it is embedded as a `data:` URL. Existing
  `![alt](path)` markdown, including Obsidian-style `![[image.png]]`, renders in the
  preview with images resolved from the project folder.
- **Markdown & HTML** — switch between Markdown and HTML editing per note with the `MD`/`</>`
  toggle in the editor toolbar.
- **Formatting toolbar** — headings, bold, italic, lists, tasks, code blocks, links.
- **Live preview** — toggle between editor and rendered view (DOMPurify-sanitised).
- **Kanban view** — flip the sidebar into a Kanban board layout, mirroring YouGile columns.

### 🔐 Encryption of secrets (`pass:` syntax)
- Write `pass:hunter2` anywhere in a note — everything after `pass:` to end of line is a secret.
- Secrets are encrypted with **AES-256-GCM**; the key is derived from a **master password**
  via **PBKDF2-HMAC-SHA256** (600k iterations). Master password is entered per-session; only
  a salt + verifier are persisted.
- On disk: `pass:ENC:<base64(AES-GCM ciphertext)>`. Plaintext never lands in storage.
- In preview, secrets are masked (`••••••••`); each one has 👁 reveal and 📋 copy buttons.

### ☁️ Yandex Disk backup
- One-click **Backup** / **Restore** to a Yandex Disk folder via the Yandex REST API.
- The whole vault is serialised into a single encrypted JSON blob — only encrypted secrets
  leave the device.

### 🔄 YouGile two-way sync
- Sync the vault to [YouGile](https://yougile.com) (API v2).
- Each note ↔ one YouGile task: task `title` = note name, task `description` = markdown body.
- The app auto-provisions project → board → column ("Obsidian Notes").
- **Two-way**: local edits push, remote edits pull, brand-new remote tasks import as notes.
- **Conflict policy**: a SHA-256 hash of the last-synced body is kept per note; if both sides
  changed, the YouGile version wins and the conflict is logged.
- Secrets stay **encrypted end-to-end** — only the `pass:ENC:` blob is synced.
- **Import extra projects** — the `📂 Projects` button in the sync dialog lists every YouGile
  project in your company and lets you import its tasks as notes.
- **Auto-sync on open** — when you open the sync dialog, it kicks off a sync automatically;
  the sidebar refreshes itself when sync completes.

### ⇅ Self-hosted server sync (SSH)
- Sync the whole vault two-way against **your own server** (e.g. `abitek.su`) — no third
  party in the loop. Two interchangeable transports over one dataset:
  - **HTTPS** — a tiny zero-dependency Node.js service (`server/`, deployed via SSH with the
    bundled `deploy.sh` + systemd unit). Works on **all three platforms** (browser, Windows,
    Android).
  - **SFTP** — the Windows desktop build reads/writes the service's data file directly over
    SSH (in-box `sftp.exe`, key-based auth, no extra dependencies).
- Full note fidelity: name, body, folder, MD/HTML format — not just the body.
- **Deletions propagate** — the server keeps tombstones; a note deleted on one device
  disappears on the others after their next sync.
- **Conflict handling** — SHA-256 hash per note (same scheme as YouGile sync); both-sides-
  changed notes go through the conflict resolver (keep local / keep remote / merge / skip),
  including edit-vs-delete conflicts.
- Note content is stored on the server as-is (your server, your rules); `pass:` secrets stay
  AES-GCM-encrypted end-to-end — the server never sees them in plaintext.
- See **[server/README.md](server/README.md)** for the API, deployment, and the nginx/TLS
  setup needed for browser access.

## Tech stack

| Layer       | Technology                                              |
|-------------|---------------------------------------------------------|
| UI          | Vue 3 (Composition API, `<script setup>`), Vite 6      |
| Markdown    | `marked` + `DOMPurify` (sanitised HTML)                |
| Crypto      | Web Crypto API — AES-256-GCM + PBKDF2                  |
| Persistence | `localStorage` vault (folder tree + per-note metadata) |
| Sync        | YouGile REST API v2 (fetch); Yandex Disk REST API; self-hosted sync service (HTTP + SFTP) |
| Desktop     | Electron 33 (manual packaging, no electron-builder)    |
| Mobile      | Android WebView host (no AndroidX, SDK-only build)     |
| Tests       | Vitest (109 unit tests across 7 suites)                |

## Project structure

```
.
├── web/                     # Vue.js app (the single codebase)
│   ├── src/
│   │   ├── App.vue          # Main UI: sidebar, editor, toolbars
│   │   ├── crypto.js        # AES-GCM + PBKDF2 primitives
│   │   ├── secrets.js       # Master-password session + verifier
│   │   ├── storage.js       # Encrypted vault (folders, source tracking)
│   │   ├── project.js       # Folder-project adapter (local / Yandex Disk)
│   │   ├── markdown.js      # marked + DOMPurify (MD & HTML modes, image src resolver)
│   │   ├── yougile.js       # YouGile API v2 client (projectId/boardId)
│   │   ├── yandex.js        # Yandex Disk backup/restore + project listing
│   │   ├── syncEngine.js    # Pure sync logic (hash-based conflict resolution)
│   │   ├── sshSyncEngine.js # Pure two-way engine for the self-hosted sync
│   │   ├── sshSyncApi.js    # HTTP client for the self-hosted sync service
│   │   ├── components/
│   │   │   ├── ProjectDialog.vue # Open/save a folder project (local or Yandex)
│   │   │   ├── SyncDialog.vue   # YouGile sync UI + project import
│   │   │   ├── SshSyncDialog.vue # Self-hosted sync UI (HTTPS/SFTP transport)
│   │   │   └── BackupDialog.vue # Yandex Disk backup/restore UI
│   │   └── styles.css
│   ├── test/                # Vitest suites (crypto/secrets/yougile/syncEngine)
│   ├── index.html
│   ├── vite.config.js
│   └── package.json
│
├── electron/                # Electron desktop shell
│   ├── main.js              # Single-instance, webSecurity off, loads renderer/
│   ├── sftp.js              # SSH-sync SFTP transport (in-box OpenSSH client)
│   ├── preload.js           # Minimal `desktop` IPC bridge
│   └── package.json         # electron-builder config (optional; manual packaging used)
│
├── android-webview/         # Android WebView host
│   ├── src/com/obsidiannotes/webapp/MainActivity.java
│   ├── assets/www/          # Built Vue bundle lands here
│   ├── res/drawable/ic_launcher.png
│   └── AndroidManifest.xml  # minSdk 21, targetSdk 34, INTERNET permission
│
├── server/                  # Self-hosted sync service (zero-dependency Node.js)
│   ├── server.js            # HTTP API (GET/PUT/DELETE /api/notes, bearer token)
│   ├── deploy.sh            # One-command SSH deploy (rsync + systemd)
│   ├── obsidian-sync.service # systemd unit
│   ├── integration-test.mjs # Two-device end-to-end check against a live service
│   └── README.md            # API reference + deployment guide
│
├── build-apk.ps1            # APK build pipeline (no Gradle / AndroidX)
├── build-exe.ps1            # Windows EXE build pipeline (manual Electron packaging)
├── TEST_REPORT.md           # Unit test results (Vitest)
├── YOUGILE_TEST_REPORT.md   # Live YouGile API integration test results
├── BUILD.md                 # Detailed build instructions
└── README.md                # This file
```

## Quick start (Web)

```bash
cd web
npm install
npm run dev        # dev server on http://localhost:5173
```

Build for production:
```bash
npm run build      # -> web/dist/
npm run preview    # serve the production build on http://localhost:4173
```

## Build the native apps

See **[BUILD.md](BUILD.md)** for the full walkthrough. TL;DR from PowerShell:

```powershell
# Android APK (uses Android SDK build-tools + JDK 17, no Gradle)
powershell -ExecutionPolicy Bypass -File build-apk.ps1

# Windows EXE (portable Electron app + ZIP)
powershell -ExecutionPolicy Bypass -File build-exe.ps1
```

Both scripts accept `-SkipWebBuild` to reuse an already-built `web/dist/`.

## Tests

```bash
cd web
npm run test                # 109 unit tests across 7 suites
npm run test:coverage       # line + function coverage report
```

See [TEST_REPORT.md](TEST_REPORT.md) for results and [YOUGILE_TEST_REPORT.md](YOUGILE_TEST_REPORT.md)
for the live YouGile API integration test (11/11 steps passing).

For the self-hosted sync there is also a two-device end-to-end check that runs
against a live service instance:

```bash
cd server
SYNC_TOKENS=testtoken123 PORT=18787 DATA_FILE=./data-it/sync.json node server.js &
node integration-test.mjs   # create/import/edit/delete/conflict/steady-state
```

## Using the app

1. **Create notes** — click `+ Note` in the sidebar; pick a folder from the dropdown.
2. **Format** — use the toolbar (headings, bold, lists, tasks, code) or write Markdown directly.
3. **Switch MD / HTML** — click `MD` or `</>` in the editor top bar.
4. **Add an image** — click 🖼 in the format toolbar to pick a file, or paste/drop an image
   into the editor. In project mode the image lands in `attachments/` and the markdown
   references it by relative path; in vault mode it's embedded as a `data:` URL.
5. **Add a secret** — type `pass:my-secret`. Encryption auto-enables; set a master password.
6. **Kanban view** — click the board icon on the sidebar header to switch between tree and Kanban.
7. **Open a project** — click `📂 Project` in the top bar. Pick a local folder (native picker
   in the desktop build, File System Access API in Chromium browsers) or sign into Yandex
   Disk and open a cloud folder. Notes become `.md` files; saves write straight to disk;
   renaming a note renames the file. Close the project to return to the localStorage vault.
8. **Backup** — click the 💾 icon, sign in to Yandex Disk, then Backup.
9. **Sync (YouGile)** — click the ☁ icon, paste your YouGile API token + company ID. A sync runs
   automatically; press `Sync now` to run again. Use `📂 Projects` to import other YouGile
   projects as notes.
10. **Sync (your own server)** — ☰ menu → `Sync (server / SSH)`. Pick the **HTTPS** transport
    (any platform; point it at your deployed service, e.g. `https://abitek.su`, and paste the
    sync token) or **SFTP** (desktop only; host + SSH user + private key + the server's
    `sync.json` path). `Sync now` runs a full two-way sync with conflict resolution.

## License

Provided as-is for your personal use.
