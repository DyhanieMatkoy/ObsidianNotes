<template>
  <div class="modal-overlay" @click.self="$emit('close')">
    <div class="modal sync-modal" style="max-width:680px">
      <h3>⟳ YouGile Sync</h3>
      <p class="muted small" style="margin-top:6px">
        Each note syncs as a YouGile task. Two-way. Encrypted secrets stay encrypted end-to-end.
      </p>

      <!-- Status -->
      <div class="status-card" :class="{ connected: configured }">
        <span>{{ configured ? '✓ Connected' : '○ Not connected' }}</span>
        <div style="display:flex;gap:6px">
          <button v-if="configured" class="btn-sm" @click="showProjects = !showProjects">📂 Projects</button>
          <button v-if="configured" class="btn-sm" @click="disconnect">Disconnect</button>
        </div>
      </div>

      <!-- Sync action -->
      <div v-if="configured" style="margin-top:12px">
        <button class="btn-primary" style="width:100%" @click="syncNow" :disabled="syncing">
          {{ syncing ? 'Syncing…' : '⟳ Sync now' }}
        </button>
        <div v-if="lastReport" class="report-card">
          pushed {{ lastReport.pushed }} · pulled {{ lastReport.pulled }} ·
          created {{ lastReport.created }} · conflicts {{ lastReport.conflicts }} ·
          imported {{ lastReport.imported }} · errors {{ lastReport.errors }}
        </div>
      </div>

      <!-- Manual setup -->
      <div v-if="!configured" style="margin-top:16px">
        <label class="small muted">API key</label>
        <input v-model="token" placeholder="YouGile API key" style="margin-top:4px" />
        <label class="small muted" style="margin-top:8px;display:block">Company ID</label>
        <input v-model="companyId" placeholder="Company ID" style="margin-top:4px" />
        <label class="small muted" style="margin-top:8px;display:block">
          <input type="checkbox" v-model="autoSyncOnOpen" style="width:auto;margin-right:6px;display:inline-block" />
          Auto-start sync when opening this dialog
        </label>
        <button class="btn-primary" style="width:100%;margin-top:8px" @click="saveCreds" :disabled="!token.trim() || !companyId.trim()">
          Save credentials
        </button>
      </div>

      <!-- Project import panel -->
      <div v-if="configured && showProjects" class="projects-panel">
        <div class="projects-header">
          <h4>📂 YouGile Projects — import as folders</h4>
          <button class="btn-sm" @click="refreshProjects" :disabled="loadingProjects">
            {{ loadingProjects ? 'Loading…' : '↻ Refresh' }}
          </button>
        </div>
        <p class="muted small">Pick which projects to import as folders. Each task becomes a note.</p>

        <div v-if="projectsList.length === 0 && !loadingProjects" class="muted small" style="padding:8px">
          No projects loaded yet. Click Refresh.
        </div>

        <div v-for="p in projectsList" :key="p.id" class="project-card">
          <div class="project-card-info">
            <div class="project-card-title">{{ p.title }}</div>
            <div class="muted small">{{ p.taskCount || '?' }} tasks</div>
          </div>
          <div class="project-card-actions">
            <label class="small muted" v-if="p.imported">
              <input type="checkbox" v-model="p.selected" style="width:auto" /> watch
            </label>
            <button class="btn-primary btn-sm" v-else @click="importProject(p)" :disabled="p.importing">
              {{ p.importing ? '…' : '⬇ Import' }}
            </button>
            <span v-if="p.imported" class="badge-ok">✓ imported</span>
          </div>
        </div>
      </div>

      <hr style="border:none;border-top:1px solid var(--border);margin:16px 0" />

      <h4>Generate key from login</h4>
      <input v-model="login" placeholder="YouGile login (email)" style="margin-top:8px" />
      <input v-model="password" type="password" placeholder="Password" style="margin-top:8px" />
      <div style="display:flex;gap:8px;margin-top:8px">
        <button @click="loadCompanies" :disabled="!login || !password">Load companies</button>
      </div>
      <div v-for="c in companies" :key="c.id" class="company-item">
        <div>
          <div>{{ c.name }}</div>
          <div class="muted small">{{ c.id }}</div>
        </div>
        <button class="btn-primary btn-sm" @click="createKey(c.id)">Create key</button>
      </div>

      <!-- Log -->
      <div v-if="logs.length" class="log-panel">
        <div v-for="(line, i) in logs" :key="i">{{ line }}</div>
      </div>

      <div style="display:flex;justify-content:flex-end;margin-top:16px">
        <button @click="$emit('close')">Close</button>
      </div>
    </div>

    <!-- Conflict resolver modal — shown when sync detects both-sides-changed notes -->
    <ConflictResolver
      v-if="pendingSync"
      :conflicts="pendingSync.conflicts"
      @resolved="onConflictsResolved"
      @cancel="onConflictsCancel"
    />
  </div>
</template>

<script setup>
import { withActivity } from '../activity.js'
import { ref, onMounted } from 'vue'
import { getAllNotes, saveNote, getSettings, saveSettings, createNote, findByYouGileSource } from '../storage.js'
import * as yg from '../yougile.js'
import { importDescriptionImages, embedImagesForExport } from '../yougileImages.js'
import { getAdapter } from '../project.js'
import ConflictResolver from './ConflictResolver.vue'

const emit = defineEmits(['close', 'toast', 'synced'])

// Pending sync state — when conflicts are detected in Pass 1, we stash
// the ops + metadata here and surface the resolver modal. After the user
// resolves (or cancels), this is cleared.
const pendingSync = ref(null)

const token = ref(getSettings().ygToken || '')
const companyId = ref(getSettings().ygCompanyId || '')
const login = ref('')
const password = ref('')
const companies = ref([])
const configured = ref(!!token.value && !!companyId.value)
const syncing = ref(false)
const lastReport = ref(null)
const logs = ref([])

// Auto-start
const autoSyncOnOpen = ref(getSettings().autoSyncOnOpen !== false)

// Projects panel
const showProjects = ref(false)
const projectsList = ref([])
const loadingProjects = ref(false)

function saveCreds() {
  saveSettings({
    ...getSettings(),
    ygToken: token.value.trim(),
    ygCompanyId: companyId.value.trim(),
    autoSyncOnOpen: autoSyncOnOpen.value,
  })
  configured.value = true
  emit('toast', 'Credentials saved.')
  // Kick off the first sync automatically after saving creds
  syncNow()
}

function disconnect() {
  token.value = ''
  companyId.value = ''
  configured.value = false
  const s = getSettings()
  delete s.ygToken
  delete s.ygCompanyId
  saveSettings(s)
  emit('toast', 'Disconnected.')
}

async function loadCompanies(...args) { return withActivity(() => operationImpl_loadCompanies(...args)) }
async function operationImpl_loadCompanies() {
  try {
    companies.value = await yg.getCompanies(login.value, password.value)
    emit('toast', `Found ${companies.value.length} companies.`)
  } catch (e) {
    emit('toast', 'Failed: ' + e.message)
  }
}

async function createKey(...args) { return withActivity(() => operationImpl_createKey(...args)) }
async function operationImpl_createKey(cId) {
  try {
    const key = await yg.createKey(login.value, password.value, cId)
    token.value = key
    companyId.value = cId
    saveCreds()
    emit('toast', 'API key created and saved.')
  } catch (e) {
    emit('toast', 'Failed: ' + e.message)
  }
}

async function syncNow(...args) { return withActivity(() => operationImpl_syncNow(...args)) }
async function operationImpl_syncNow() {
  syncing.value = true
  logs.value = []
  try {
    const tk = getSettings().ygToken
    logs.value.push('Preparing YouGile container…')
    const columnId = await yg.ensureContainer(tk)
    logs.value.push('Listing remote tasks…')
    const remoteTasks = await yg.listTasks(tk, columnId)

    const settings = getSettings()
    const taskMap = settings.ygTaskMap || {}
    const hashMap = settings.ygHashMap || {}

    const notes = getAllNotes()

    // ---------- Pass 1: collect work, detect conflicts --------------------
    // Everything is collected as ops first; if any conflicts exist, we
    // pause and surface them to the user before applying anything.
    const ops = []   // {kind:'push'|'pull'|'create'|'import'|'skip', note?, task?}
    const conflicts = [] // mirrors ops.conflict with the data the resolver needs

    for (const note of notes) {
      if (note.source === 'yougile' && note.sourceProjectId !== settings.ygObsProjectId) continue
      const taskId = taskMap[note.id]
      const localHash = await sha256(note.content)
      if (taskId) {
        try {
          const task = await yg.getTask(tk, taskId)
          const remoteHash = await sha256(task.description || '')
          const lastHash = hashMap[note.id]
          const localChanged = localHash !== lastHash
          const remoteChanged = remoteHash !== lastHash
          if (!localChanged && !remoteChanged) continue
          if (localChanged && !remoteChanged) {
            ops.push({ kind: 'push', note, taskId })
          } else if (remoteChanged && !localChanged) {
            ops.push({ kind: 'pull', note, taskId, task })
          } else {
            // Conflict — defer until user resolves.
            conflicts.push({
              noteId: note.id,
              noteName: note.name,
              noteFolder: note.folder || '',
              localContent: note.content,
              remoteContent: task.description || '',
              taskId,
            })
            ops.push({ kind: 'conflict', note, taskId, task, conflictIndex: conflicts.length - 1 })
          }
        } catch (e) {
          logs.value.push(`Error on "${note.name}": ${e.message}`)
        }
      } else {
        ops.push({ kind: 'create', note })
      }
    }

    // Import remote-only tasks as new notes.
    const knownIds = Object.values(taskMap)
    for (const task of remoteTasks) {
      if (knownIds.includes(task.id)) continue
      ops.push({ kind: 'import', task })
    }

    // ---------- Pass 2: if conflicts, pause for resolution ---------------
    if (conflicts.length > 0) {
      logs.value.push(`Found ${conflicts.length} conflict(s) — opening resolver…`)
      pendingSync.value = { ops, conflicts, taskMap, hashMap, settings, columnId }
      syncing.value = false
      return
    }

    // ---------- Pass 3: apply ops ----------------------------------------
    await applySyncOps(ops, { taskMap, hashMap, settings, columnId })
  } catch (e) {
    logs.value.push('Sync failed: ' + e.message)
    emit('toast', 'Sync failed: ' + e.message)
    syncing.value = false
  }
}

/**
 * Apply a list of sync ops (after conflict resolution, if any).
 * `conflictResolutions` is a Map<noteId, {action, mergedContent?}> from
 * the ConflictResolver; when present, 'conflict' ops use it instead of
 * the default remote-wins policy.
 */
async function applySyncOps(...args) { return withActivity(() => operationImpl_applySyncOps(...args)) }
async function operationImpl_applySyncOps(ops, { taskMap, hashMap, settings, columnId }, conflictResolutions = null) {
  syncing.value = true
  const tk = settings.ygToken
  const adapter = getAdapter()
  let pushed = 0, pulled = 0, created = 0, conflicts = 0, imported = 0
  let madeChanges = false

  for (const op of ops) {
    try {
      if (op.kind === 'push') {
        const desc = await embedImagesForExport(op.note.content, { adapter })
        await yg.updateTask(tk, op.taskId, op.note.name, desc)
        hashMap[op.note.id] = await sha256(op.note.content)
        pushed++; madeChanges = true
        logs.value.push(`Pushed "${op.note.name}".`)
      } else if (op.kind === 'pull') {
        const note = op.note
        const imported = await importDescriptionImages(op.task.description || '', { adapter })
        saveNote({ ...note, content: imported.content })
        hashMap[note.id] = await sha256(imported.content)
        pulled++; madeChanges = true
        logs.value.push(`Pulled "${note.name}".`)
      } else if (op.kind === 'create') {
        const desc = await embedImagesForExport(op.note.content, { adapter })
        const newId = await yg.createTask(tk, columnId, op.note.name, desc)
        taskMap[op.note.id] = newId
        hashMap[op.note.id] = await sha256(op.note.content)
        created++; madeChanges = true
        logs.value.push(`Created task for "${op.note.name}".`)
      } else if (op.kind === 'import') {
        const importedDesc = await importDescriptionImages(op.task.description || '', { adapter })
        const note = createNote(op.task.title || 'Untitled', importedDesc.content)
        taskMap[note.id] = op.task.id
        hashMap[note.id] = await sha256(importedDesc.content)
        pulled++; madeChanges = true
        logs.value.push(`Imported task "${op.task.title}" as a note.`)
      } else if (op.kind === 'conflict') {
        const resolution = conflictResolutions?.get(op.note.id) || { action: 'pull' }
        if (resolution.action === 'push') {
          const desc = await embedImagesForExport(op.note.content, { adapter })
          await yg.updateTask(tk, op.taskId, op.note.name, desc)
          hashMap[op.note.id] = await sha256(op.note.content)
          pushed++
          logs.value.push(`Conflict on "${op.note.name}" — pushed local.`)
        } else if (resolution.action === 'pull') {
          const imported = await importDescriptionImages(op.task.description || '', { adapter })
          saveNote({ ...op.note, content: imported.content })
          hashMap[op.note.id] = await sha256(imported.content)
          pulled++
          logs.value.push(`Conflict on "${op.note.name}" — kept YouGile version.`)
        } else if (resolution.action === 'merge') {
          const merged = resolution.mergedContent ?? ''
          saveNote({ ...op.note, content: merged })
          const desc = await embedImagesForExport(merged, { adapter })
          await yg.updateTask(tk, op.taskId, op.note.name, desc)
          hashMap[op.note.id] = await sha256(merged)
          pushed++
          logs.value.push(`Conflict on "${op.note.name}" — applied merge.`)
        } else {
          conflicts++
          logs.value.push(`Conflict on "${op.note.name}" — skipped.`)
        }
        madeChanges = true
      }
    } catch (e) {
      logs.value.push(`Error on "${op.note?.name || op.task?.title}": ${e.message}`)
    }
  }

  saveSettings({
    ...settings,
    ygTaskMap: taskMap,
    ygHashMap: hashMap,
    ygObsProjectId: settings.ygObsProjectId,
    ygObsColumnId: columnId,
  })
  lastReport.value = { pushed, pulled, created, conflicts, imported, errors: 0 }
  emit('toast', `Sync done: ${pushed}↑ ${pulled}↓ ${created}+`)
  if (madeChanges) emit('synced')
  syncing.value = false
  pendingSync.value = null
}

// ConflictResolver result handler.
async function onConflictsResolved(...args) { return withActivity(() => operationImpl_onConflictsResolved(...args)) }
async function operationImpl_onConflictsResolved(resolutions) {
  if (!pendingSync.value) return
  const map = new Map(resolutions.map(r => [r.noteId, r]))
  const { ops, taskMap, hashMap, settings, columnId } = pendingSync.value
  await applySyncOps(ops, { taskMap, hashMap, settings, columnId }, map)
}

function onConflictsCancel() {
  pendingSync.value = null
  logs.value.push('Sync cancelled by user.')
  emit('toast', 'Sync cancelled.')
}

async function refreshProjects(...args) { return withActivity(() => operationImpl_refreshProjects(...args)) }
async function operationImpl_refreshProjects() {
  loadingProjects.value = true
  try {
    const tk = getSettings().ygToken
    const list = await yg.listProjects(tk)
    // skip the Obsidian Notes mirror itself
    const obsId = getSettings().ygObsProjectId
    projectsList.value = list
      .filter(p => p.id !== obsId)
      .map(p => ({
        ...p,
        taskCount: null,
        importing: false,
        imported: getAllNotes().some(n => n.source === 'yougile' && n.sourceProjectId === p.id),
        selected: false,
      }))
    emit('toast', `Loaded ${projectsList.value.length} projects.`)
    // Lazy-load task counts in the background
    for (const p of projectsList.value) {
      yg.listTasksForProject(tk, p.id).then(tasks => {
        p.taskCount = tasks.length
      }).catch(() => {})
    }
  } catch (e) {
    emit('toast', 'Failed: ' + e.message)
  }
  loadingProjects.value = false
}

async function importProject(...args) { return withActivity(() => operationImpl_importProject(...args)) }
async function operationImpl_importProject(p) {
  p.importing = true
  try {
    const tk = getSettings().ygToken
    const tasks = await yg.listTasksForProject(tk, p.id)
    const folder = `YouGile/${p.title}`
    let count = 0
    let imagesDownloaded = 0
    const adapter = getAdapter()
    for (const t of tasks) {
      // Dedupe by YouGile source id
      const existing = findByYouGileSource(p.id, t.id)
      // Localise every image URL in the incoming description.
      const imported = await importDescriptionImages(t.description || '', { adapter })
      imagesDownloaded += imported.downloaded
      const body = imported.content
      if (existing) {
        if (existing.content !== body) {
          saveNote({ ...existing, content: body, name: t.title || existing.name })
        }
      } else {
        const note = createNote(t.title || 'Untitled', body, false, folder)
        note.source = 'yougile'
        note.sourceProjectId = p.id
        note.sourceColumnId = t.columnId
        note.sourceTaskId = t.id
        note.sourceBoardTitle = t.boardTitle
        note.sourceColumnTitle = t.columnTitle
        saveNote(note)
        count++
      }
    }
    p.imported = true
    const parts = [`Imported ${count} new task(s) from "${p.title}".`]
    if (imagesDownloaded > 0) parts.push(`${imagesDownloaded} image(s) localised.`)
    emit('toast', parts.join(' '))
    emit('synced')
  } catch (e) {
    emit('toast', 'Import failed: ' + e.message)
  }
  p.importing = false
}

async function sha256(...args) { return withActivity(() => operationImpl_sha256(...args)) }
async function operationImpl_sha256(text) {
  const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text))
  return [...new Uint8Array(buf)].map(b => b.toString(16).padStart(2, '0')).join('')
}

// On open: auto-start sync if configured and toggle is on
onMounted(() => {
  if (configured.value && autoSyncOnOpen.value) {
    syncNow()
  }
})
</script>

<style scoped>
.sync-modal { max-height: 90vh; overflow-y: auto; }
.status-card {
  display: flex; justify-content: space-between; align-items: center;
  padding: 10px 14px; border-radius: 8px; background: var(--surface-2); margin-top: 12px;
}
.status-card.connected { border-left: 3px solid var(--success); }
.report-card {
  margin-top: 8px; padding: 10px; border-radius: 6px;
  background: var(--primary-dim); font-size: 12px;
}
.projects-panel {
  margin-top: 16px; padding: 12px; background: var(--surface-2);
  border-radius: 8px; max-height: 320px; overflow-y: auto;
}
.projects-header {
  display: flex; justify-content: space-between; align-items: center; margin-bottom: 6px;
}
.projects-panel h4 { font-size: 14px; margin: 0; }
.project-card {
  display: flex; justify-content: space-between; align-items: center;
  padding: 10px 12px; background: var(--surface); border-radius: 6px;
  margin-top: 6px; border-left: 3px solid var(--primary);
}
.project-card-title { font-weight: 600; font-size: 14px; }
.project-card-actions { display: flex; align-items: center; gap: 8px; }
.badge-ok { font-size: 11px; padding: 2px 8px; border-radius: 4px; background: var(--success); color: #1e1e2e; font-weight: 600; }
.company-item {
  display: flex; justify-content: space-between; align-items: center;
  padding: 8px 12px; background: var(--surface-2); border-radius: 6px; margin-top: 6px;
}
.log-panel { margin-top: 12px; padding: 10px; background: var(--surface-2); border-radius: 6px; font-family: monospace; font-size: 12px; max-height: 180px; overflow-y: auto; }
h4 { font-size: 14px; margin-bottom: 4px; }
.muted { color: var(--muted); }
.small { font-size: 12px; }
</style>
