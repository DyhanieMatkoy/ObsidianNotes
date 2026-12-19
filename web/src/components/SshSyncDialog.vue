<template>
  <div class="modal-overlay" @click.self="$emit('close')">
    <div class="modal" style="max-width:600px">
      <h3>⇅ Server Sync (SSH)</h3>
      <p class="muted small" style="margin-top:6px">
        Two-way sync against your own sync service on <code>{{ httpUrl || 'your server' }}</code>.
        Every note syncs as-is (name, body, folder, MD/HTML) with conflict resolution.
        Encrypted <code>pass:</code> secrets stay encrypted end-to-end.
      </p>

      <!-- Status -->
      <div class="status-card" :class="{ connected: connected }">
        <span>{{ connected ? '✓ Connected (' + transport + ')' : '○ Not connected' }}</span>
        <button v-if="connected" class="btn-sm" @click="disconnect">Disconnect</button>
      </div>

      <!-- Transport picker + config -->
      <div v-if="!connected" style="margin-top:14px">
        <div class="transport-tabs">
          <button :class="{ active: transport === 'http' }" @click="transport = 'http'">HTTPS service</button>
          <button :class="{ active: transport === 'sftp' }" @click="transport = 'sftp'"
                  :disabled="!sftpSupported" :title="sftpSupported ? '' : 'Desktop app only'">
            SFTP (desktop)
          </button>
        </div>

        <!-- HTTP config -->
        <div v-if="transport === 'http'">
          <label class="small muted">Server URL</label>
          <input v-model="httpUrl" placeholder="https://abitek.su" style="margin-top:4px" />
          <label class="small muted" style="margin-top:8px;display:block">Sync token</label>
          <input v-model="token" type="password" placeholder="Bearer token" style="margin-top:4px" />
          <p class="muted small" style="margin-top:6px">
            The service runs on your server (see server/README.md); the token comes
            from its <code>SYNC_TOKENS</code> setting.
          </p>
        </div>

        <!-- SFTP config -->
        <div v-if="transport === 'sftp'">
          <div style="display:grid;grid-template-columns:1fr 90px;gap:8px;margin-top:4px">
            <div>
              <label class="small muted">Host</label>
              <input v-model="sftp.host" placeholder="abitek.su" />
            </div>
            <div>
              <label class="small muted">Port</label>
              <input v-model="sftp.port" inputmode="numeric" placeholder="22" />
            </div>
          </div>
          <label class="small muted" style="margin-top:8px;display:block">SSH username</label>
          <input v-model="sftp.username" placeholder="root" style="margin-top:4px" />
          <label class="small muted" style="margin-top:8px;display:block">Private key file (optional)</label>
          <input v-model="sftp.keyPath" placeholder="C:\Users\you\.ssh\id_ed25519" style="margin-top:4px" />
          <label class="small muted" style="margin-top:8px;display:block">Remote sync file</label>
          <input v-model="sftp.remotePath" placeholder="/srv/obsidian-sync/data/sync.json" style="margin-top:4px" />
          <p class="muted small" style="margin-top:6px">
            Reads/writes the service's data file directly — key-based auth only.
            Give your SSH user write access to the data dir (see server/README.md).
          </p>
        </div>

        <label class="small muted" style="margin-top:8px;display:flex;align-items:center;gap:6px">
          <input type="checkbox" v-model="autoSyncOnOpen" style="width:auto" />
          Auto-start sync when opening this dialog
        </label>

        <button class="btn-primary" style="width:100%;margin-top:10px" @click="saveAndConnect"
                :disabled="busy || !configValid">
          {{ busy ? 'Connecting…' : 'Save & connect' }}
        </button>
      </div>

      <!-- Sync action -->
      <div v-if="connected" style="margin-top:12px">
        <button class="btn-primary" style="width:100%" @click="syncNow" :disabled="syncing">
          {{ syncing ? 'Syncing…' : '⇅ Sync now' }}
        </button>
        <div v-if="lastReport" class="report-card">
          pushed {{ lastReport.pushed }} · pulled {{ lastReport.pulled }} ·
          created {{ lastReport.created }} · imported {{ lastReport.imported }} ·
          deleted {{ lastReport.deleted }} · conflicts {{ lastReport.conflicts }} ·
          folders {{ lastReport.folders || 0 }} · errors {{ lastReport.errors }}
        </div>
        <div class="muted small" style="margin-top:6px">
          transport: <code>{{ transport }}</code> ·
          {{ transport === 'http' ? httpUrl : sftp.username + '@' + sftp.host + ':' + sftp.remotePath }}
        </div>
        <div v-if="folderLimit" class="muted small" role="note" style="margin-top:6px">{{ folderLimit }}</div>
        <div v-else class="muted small" style="margin-top:6px">
          Явные пустые папки передаются отдельным списком (объединение). Удаление пустой папки между устройствами не синхронизируется.
        </div>
      </div>

      <!-- Log -->
      <div v-if="logs.length" class="log-panel">
        <div v-for="(line, i) in logs" :key="i">{{ line }}</div>
      </div>

      <div style="display:flex;justify-content:flex-end;margin-top:16px">
        <button @click="$emit('close')">Close</button>
      </div>
    </div>

    <!-- Conflict resolver — shown when sync detects both-sides-changed notes -->
    <ConflictResolver
      v-if="pendingSync"
      :conflicts="pendingSync.conflicts"
      remote-label="Server"
      @resolved="onConflictsResolved"
      @cancel="onConflictsCancel"
    />
  </div>
</template>

<script setup>
import { withActivity } from '../activity.js'
import { ref, computed, onMounted } from 'vue'
import { getAllNotes, saveNote, deleteNote, getSettings, saveSettings, listExplicitFolders, mergeExplicitFolders } from '../storage.js'
import { buildSshSyncPlan, syncKeyOf, mergeSshFolders, sameFolderList } from '../sshSyncEngine.js'
import * as api from '../sshSyncApi.js'
import ConflictResolver from './ConflictResolver.vue'

const emit = defineEmits(['close', 'toast', 'synced'])

// ---- persisted config (settings.sshSync) ----------------------------------
//   { transport, url, token, sftp: { host, port, username, keyPath, remotePath },
//     autoSync }
// Sync bookkeeping lives in settings.sshHashMap ({ noteId -> lastSyncedHash }).

const saved = getSettings().sshSync || {}

const transport = ref(saved.transport || 'http')
const httpUrl = ref(saved.url || 'https://abitek.su')
const token = ref(saved.token || '')
const sftp = ref({ host: 'abitek.su', port: 22, username: '', keyPath: '', remotePath: '/srv/obsidian-sync/data/sync.json', ...(saved.sftp || {}) })
const autoSyncOnOpen = ref(saved.autoSync !== false)

const connected = ref(!!(saved.transport && (saved.token || saved.sftp?.username)))
const busy = ref(false)
const syncing = ref(false)
const logs = ref([])
const lastReport = ref(null)
const pendingSync = ref(null)
const folderLimit = ref('')

// SFTP is only possible in the Electron desktop build.
const sftpSupported = computed(() => typeof window !== 'undefined' && !!window.desktop?.sftpRead)

const configValid = computed(() =>
  transport.value === 'http'
    ? httpUrl.value.trim().startsWith('http') && token.value.trim()
    : sftp.value.host.trim() && sftp.value.username.trim() && sftp.value.remotePath.trim().startsWith('/')
)

function persistConfig() {
  saveSettings({
    ...getSettings(),
    sshSync: {
      transport: transport.value,
      url: httpUrl.value.trim(),
      token: token.value.trim(),
      sftp: { ...sftp.value },
      autoSync: autoSyncOnOpen.value,
    },
  })
}

async function saveAndConnect(...args) { return withActivity(() => operationImpl_saveAndConnect(...args)) }
async function operationImpl_saveAndConnect() {
  busy.value = true
  logs.value = []
  try {
    if (transport.value === 'http') {
      // listNotes is authed — verifies both reachability AND the token
      // (health is intentionally unauthenticated on the server).
      const notes = await api.listNotes(httpUrl.value, token.value)
      logs.value.push(`Service reachable at ${api.normalizeBaseUrl(httpUrl.value)} — ${notes.length} note(s) on server.`)
    } else {
      const bytes = await window.desktop.sftpRead(sftpConfig())
      logs.value.push(bytes === null
        ? 'Connected. No sync file yet — first sync will create it.'
        : `Connected. Sync file is ${bytes.length} bytes.`)
    }
    persistConfig()
    connected.value = true
    emit('toast', 'Server sync configured.')
    syncNow()
  } catch (e) {
    logs.value.push('Connection failed: ' + e.message)
    emit('toast', 'Connection failed: ' + e.message)
  }
  busy.value = false
}

function disconnect() {
  connected.value = false
  const s = getSettings()
  delete s.sshSync
  saveSettings(s)
  emit('toast', 'Server sync disconnected.')
}

function sftpConfig() {
  return {
    host: sftp.value.host.trim(),
    port: parseInt(sftp.value.port, 10) || 22,
    username: sftp.value.username.trim(),
    keyPath: sftp.value.keyPath.trim() || undefined,
    remotePath: sftp.value.remotePath.trim(),
  }
}

// ---- sha256 (same helper style as the YouGile dialog) -----------------------

async function sha256(...args) { return withActivity(() => operationImpl_sha256(...args)) }
async function operationImpl_sha256(str) {
  const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(str))
  return [...new Uint8Array(buf)].map(b => b.toString(16).padStart(2, '0')).join('')
}

// ---- sync -------------------------------------------------------------------

/**
 * Transport adapter — one interface over HTTP and SFTP. The SFTP variant
 * keeps the parsed data file in memory and writes it back once at the end
 * (one connection per sync instead of one per operation).
 */
function makeTransport() {
  if (transport.value === 'http') {
    const base = api.normalizeBaseUrl(httpUrl.value)
    const tk = token.value.trim()
    return {
      async list() { return api.listNotes(base, tk) },
      async put(note) { return api.putNote(base, tk, note) },
      async del(id) { return api.deleteNote(base, tk, id) },
      async listFolders() {
        try {
          return { supported: true, folders: await api.listFolders(base, tk) }
        } catch (error) {
          if (error?.status === 404 || error?.status === 405) return { supported: false, folders: [] }
          throw error
        }
      },
      async putFolders(folders) { return api.putFolders(base, tk, folders) },
      async flush() {},
    }
  }
  const cfg = sftpConfig()
  let dataset = null
  return {
    async list() {
      const bytes = await window.desktop.sftpRead(cfg)
      if (bytes === null) {
        dataset = { version: 1, notes: {}, folders: [] }
        return []
      }
      const text = new TextDecoder().decode(bytes)
      dataset = JSON.parse(text) // throws on corruption — surfaced to the user
      if (!dataset.notes || typeof dataset.notes !== 'object') throw new Error('Remote sync file is not a valid dataset')
      return Object.values(dataset.notes)
    },
    async put(note) {
      dataset.notes[note.id] = {
        ...note,
        deleted: false,
        updatedAt: Date.now(),
      }
    },
    async del(id) {
      const existing = dataset.notes[id]
      dataset.notes[id] = {
        id,
        name: existing?.name || '',
        content: existing?.content || '',
        format: existing?.format || 'md',
        folder: existing?.folder || '',
        created: existing?.created || Date.now(),
        modified: Date.now(),
        deleted: true,
        deletedAt: Date.now(),
        updatedAt: Date.now(),
      }
    },
    async listFolders() {
      return { supported: true, folders: Array.isArray(dataset.folders) ? dataset.folders : [] }
    },
    async putFolders(folders) { dataset.folders = folders },
    async flush() {
      const bytes = new TextEncoder().encode(JSON.stringify(dataset))
      await window.desktop.sftpWrite(cfg, bytes)
    },
  }
}

async function syncNow(...args) { return withActivity(() => operationImpl_syncNow(...args)) }
async function operationImpl_syncNow() {
  syncing.value = true
  logs.value = []
  const settings = getSettings()
  const hashMap = settings.sshHashMap || {}
  try {
    const tr = makeTransport()
    logs.value.push('Fetching remote notes…')
    const remoteNotes = await tr.list()
    const localNotes = getAllNotes()

    // Explicit empty folders are exchanged as a separate sorted list; union
    // merge preserves both sides. Servers without /api/folders only get notes.
    const remoteFolderState = await tr.listFolders()
    let folderSync
    if (!remoteFolderState.supported) {
      folderLimit.value = 'Сервер не поддерживает список папок (/api/folders). Явные пустые папки остаются только локально и не передаются — обновите сервер.'
      logs.value.push('Server does not support explicit empty folders; they stay local only.')
      folderSync = { supported: false, local: listExplicitFolders(), remote: [], merged: [] }
    } else {
      folderLimit.value = ''
      const localFolders = listExplicitFolders()
      const merged = mergeSshFolders(localFolders, remoteFolderState.folders)
      folderSync = { supported: true, local: localFolders, remote: remoteFolderState.folders, merged }
    }

    // Hashes are computed up front (Web Crypto is async; the engine is pure).
    const localHashes = {}
    for (const n of localNotes) localHashes[n.id] = await sha256(syncKeyOf(n))
    const remoteHashes = {}
    for (const n of remoteNotes) remoteHashes[n.id] = await sha256(syncKeyOf(n))

    const plan = buildSshSyncPlan({ localNotes, remoteNotes, localHashes, remoteHashes, hashMap })
    logs.value.push(
      `Plan: ${plan.summary.push} push, ${plan.summary.pull} pull, ${plan.summary.create} create, ` +
      `${plan.summary.import} import, ${plan.summary.deleteRemote + plan.summary.deleteLocal} delete, ` +
      `${plan.conflicts.length} conflict(s).`
    )

    if (plan.conflicts.length > 0) {
      pendingSync.value = { plan, tr, hashMap: plan.newHashMap, localHashes, remoteHashes, folderSync }
      syncing.value = false
      return
    }

    await applyPlan(tr, plan.operations, plan.newHashMap, null, folderSync)
  } catch (e) {
    logs.value.push('Sync failed: ' + e.message)
    emit('toast', 'Sync failed: ' + e.message)
    syncing.value = false
  }
}

/** Execute the plan's operations and persist the updated hash map. */
async function applyPlan(...args) { return withActivity(() => operationImpl_applyPlan(...args)) }
async function operationImpl_applyPlan(tr, operations, newHashMap, resolutions = null, folderSync = null) {
  syncing.value = true
  const report = { pushed: 0, pulled: 0, created: 0, imported: 0, deleted: 0, conflicts: 0, folders: 0, errors: 0 }
  let madeChanges = false

  const resolutionBy = resolutions ? new Map(resolutions.map(r => [r.noteId, r])) : null

  for (const op of operations) {
    try {
      if (op.type === 'push' || op.type === 'createRemote') {
        await tr.put(op.note)
        report[op.type === 'push' ? 'pushed' : 'created']++
        madeChanges = true
        logs.value.push(`${op.type === 'push' ? 'Pushed' : 'Created on server'}: "${op.note.name}".`)
      } else if (op.type === 'pull') {
        saveLocalFromRemote(op.remote)
        report.pulled++
        madeChanges = true
        logs.value.push(`Pulled: "${op.remote.name}".`)
      } else if (op.type === 'importRemote') {
        saveLocalFromRemote(op.remote, true)
        report.imported++
        madeChanges = true
        logs.value.push(`Imported: "${op.remote.name}".`)
      } else if (op.type === 'deleteRemote') {
        await tr.del(op.id)
        report.deleted++
        madeChanges = true
        logs.value.push('Deleted on server.')
      } else if (op.type === 'deleteLocal') {
        deleteNote(op.id)
        report.deleted++
        madeChanges = true
        logs.value.push('Deleted locally (removed on server).')
      } else if (op.type === 'forget') {
        // hashMap entry already dropped by the plan.
      }
    } catch (e) {
      report.errors++
      logs.value.push(`Error on ${op.id}: ${e.message}`)
    }
  }

  // Apply conflict resolutions (kind-aware — see the engine's conflict kinds).
  if (resolutionBy) {
    for (const c of pendingSync.value.plan.conflicts) {
      const r = resolutionBy.get(c.id)
      if (!r) continue
      try {
        await applyConflictResolution(c, r, tr, report)
        madeChanges = true
      } catch (e) {
        report.errors++
        logs.value.push(`Error resolving "${c.noteName}": ${e.message}`)
      }
    }
  }

  // Transfer explicit folder list (union). Notes are already on the server
  // by this point; folder failure is reported and never hides note errors.
  if (folderSync?.supported) {
    const remoteNeeds = !sameFolderList(folderSync.remote, folderSync.merged)
    const localNeeds = !sameFolderList(folderSync.local, folderSync.merged)
    let remoteOk = true
    if (remoteNeeds) {
      try {
        await tr.putFolders(folderSync.merged)
        report.folders += folderSync.merged.length
        madeChanges = true
      } catch (e) {
        remoteOk = false
        report.errors++
        logs.value.push('Failed to write folder list: ' + e.message)
      }
    }
    if (localNeeds && remoteOk) {
      try {
        const result = mergeExplicitFolders(folderSync.merged)
        report.folders += result.added
        madeChanges = madeChanges || result.added > 0
      } catch (e) {
        report.errors++
        logs.value.push('Failed to save remote folders locally: ' + e.message)
      }
    }
  }

  try { await tr.flush() } catch (e) {
    report.errors++
    logs.value.push('Failed to write back the sync file: ' + e.message)
  }

  saveSettings({ ...getSettings(), sshHashMap: newHashMap })
  lastReport.value = report
  emit('toast', `Sync done: ${report.pushed + report.created}↑ ${report.pulled + report.imported}↓ ${report.deleted}✕`)
  if (madeChanges) emit('synced')
  syncing.value = false
  pendingSync.value = null
}

/** Write a remote note into the local vault, preserving its id and local source identity. */
function saveLocalFromRemote(remote, isNew = false) {
  const existing = isNew ? null : getAllNotes().find(n => n.id === remote.id)
  const note = {
    id: remote.id,
    name: remote.name || 'Untitled',
    content: remote.content || '',
    encrypted: existing?.encrypted || false,
    folder: remote.folder || '',
    format: remote.format || 'md',
    source: existing?.source || 'local',
    created: remote.created || Date.now(),
    modified: remote.modified || Date.now(),
  }
  for (const key of ['sourceProjectId', 'sourceColumnId', 'sourceTaskId', 'sourceBoardTitle', 'sourceColumnTitle']) {
    if (existing?.[key] !== undefined) note[key] = existing[key]
  }
  saveNote(note)
}

/**
 * Map a ConflictResolver decision onto transport/vault operations for each
 * conflict kind. 'push' always means "keep local", 'pull' "keep remote"
 * (where "remote deleted" counts as the remote version).
 */
async function applyConflictResolution(...args) { return withActivity(() => operationImpl_applyConflictResolution(...args)) }
async function operationImpl_applyConflictResolution(c, r, tr, report) {
  const localHash = pendingSync.value.localHashes[c.id]
  const remoteHash = pendingSync.value.remoteHashes[c.id]

  if (c.kind === 'edit-edit') {
    if (r.action === 'push') {
      await tr.put(c.localNote)
      pendingSync.value.hashMap[c.id] = localHash
      report.pushed++
      logs.value.push(`Conflict "${c.noteName}" — kept local.`)
    } else if (r.action === 'pull') {
      saveLocalFromRemote(c.remoteNote)
      pendingSync.value.hashMap[c.id] = remoteHash
      report.pulled++
      logs.value.push(`Conflict "${c.noteName}" — kept server version.`)
    } else if (r.action === 'merge') {
      const merged = r.mergedContent ?? ''
      const note = { ...c.localNote, content: merged }
      saveNote(note)
      await tr.put(note)
      pendingSync.value.hashMap[c.id] = await sha256(syncKeyOf(note))
      report.pushed++
      logs.value.push(`Conflict "${c.noteName}" — applied merge.`)
    } else {
      report.conflicts++
      logs.value.push(`Conflict "${c.noteName}" — skipped.`)
    }
    return
  }

  if (c.kind === 'edit-delete-remote') {
    // Local edited, server deleted.
    if (r.action === 'push' || r.action === 'merge') {
      const note = r.action === 'merge' ? { ...c.localNote, content: r.mergedContent ?? '' } : c.localNote
      saveNote(note)
      await tr.put(note) // re-creates (un-tombstones) on the server
      pendingSync.value.hashMap[c.id] = await sha256(syncKeyOf(note))
      report.pushed++
      logs.value.push(`Conflict "${c.noteName}" — kept local (restored on server).`)
    } else if (r.action === 'pull') {
      deleteNote(c.id)
      delete pendingSync.value.hashMap[c.id]
      report.deleted++
      logs.value.push(`Conflict "${c.noteName}" — deleted locally too.`)
    } else {
      report.conflicts++
      logs.value.push(`Conflict "${c.noteName}" — skipped.`)
    }
    return
  }

  // edit-delete-local: local deleted, server edited.
  if (r.action === 'push') {
    await tr.del(c.id) // keep the local deletion
    delete pendingSync.value.hashMap[c.id]
    report.deleted++
    logs.value.push(`Conflict "${c.noteName}" — deletion pushed to server.`)
  } else if (r.action === 'pull') {
    saveLocalFromRemote(c.remoteNote, true) // resurrect from the server
    pendingSync.value.hashMap[c.id] = remoteHash
    report.pulled++
    logs.value.push(`Conflict "${c.noteName}" — restored from server.`)
  } else if (r.action === 'merge') {
    const note = { ...c.remoteNote, content: r.mergedContent ?? '' }
    saveLocalFromRemote(note, true)
    await tr.put(note)
    pendingSync.value.hashMap[c.id] = await sha256(syncKeyOf(note))
    report.pushed++
    logs.value.push(`Conflict "${c.noteName}" — merged version restored.`)
  } else {
    report.conflicts++
    logs.value.push(`Conflict "${c.noteName}" — skipped.`)
  }
}

async function onConflictsResolved(...args) { return withActivity(() => operationImpl_onConflictsResolved(...args)) }
async function operationImpl_onConflictsResolved(resolutions) {
  if (!pendingSync.value) return
  const { plan, tr, hashMap, localHashes, remoteHashes, folderSync } = pendingSync.value
  // Non-conflict ops first, then the resolutions patch hashMap in place.
  await applyPlan(tr, plan.operations, hashMap, resolutions, folderSync)
}

function onConflictsCancel() {
  pendingSync.value = null
  logs.value.push('Sync cancelled by user.')
  emit('toast', 'Sync cancelled.')
}

onMounted(() => {
  if (connected.value && autoSyncOnOpen.value) syncNow()
})
</script>

<style scoped>
.status-card {
  display: flex; justify-content: space-between; align-items: center;
  padding: 10px 14px; border-radius: 8px;
  background: var(--surface-2); margin-top: 12px;
}
.status-card.connected { border-left: 3px solid var(--success); }
.transport-tabs {
  display: flex; gap: 6px; margin-bottom: 10px;
}
.transport-tabs button {
  flex: 1; padding: 7px 10px; border-radius: 6px;
  background: var(--surface-2); border: 1px solid var(--border);
  color: var(--on-bg); font-size: 13px; cursor: pointer;
}
.transport-tabs button.active {
  background: var(--primary); color: #1e1e2e; font-weight: 600;
}
.transport-tabs button:disabled { opacity: .5; cursor: not-allowed; }
.report-card {
  margin-top: 8px; padding: 8px 12px; border-radius: 6px;
  background: var(--surface-2); font-size: 12px; color: var(--muted);
}
.log-panel {
  margin-top: 12px; padding: 10px; background: var(--surface-2);
  border-radius: 6px; font-family: monospace; font-size: 12px;
  max-height: 180px; overflow-y: auto;
}
.muted { color: var(--muted); }
.small { font-size: 12px; }
code { background: var(--surface-2); padding: 1px 5px; border-radius: 3px; }
label { display: block; }
input { width: 100%; }
</style>
