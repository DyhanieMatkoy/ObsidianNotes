<template>
  <div class="modal-overlay" @click.self="$emit('close')">
    <div class="modal project-modal" style="max-width:580px">
      <h3>📂 Project</h3>
      <p class="muted small" style="margin-top:6px">
        Open a folder of <code>.md</code> files. Notes load from disk / cloud,
        saves write straight back. Closing a project returns the app to the
        built-in localStorage vault.
      </p>

      <!-- Combobox of recent + commands -->
      <div class="combo-wrap">
        <select v-model="comboChoice" class="combo-select" @change="onComboChange">
          <option value="">— Pick a recent project or action —</option>
          <optgroup v-if="recents.length" label="Recent">
            <option v-for="r in recents" :key="r.id" :value="'recent:' + r.id">
              {{ kindIcon(r.kind) }} {{ r.label }}{{ r.kind === 'yandex' ? ' · ' + r.path : '' }}
            </option>
          </optgroup>
          <optgroup label="Open">
            <option value="cmd:local">📁 Open local folder…</option>
            <option value="cmd:yandex">☁ Open Yandex folder…</option>
            <option value="cmd:yougile">⟳ Open YouGile project…</option>
          </optgroup>
          <optgroup v-if="recents.length" label="Manage">
            <option value="cmd:clear">✕ Clear recent list</option>
          </optgroup>
        </select>
      </div>

      <!-- Inline panels (one per command) -->
      <div v-if="panel === 'yandex'" class="section">
        <div class="status-card" :class="{ connected: tokenVerified }">
          <span>{{ tokenVerified ? '✓ ' + (account ? account : 'Connected') : '○ Not connected' }}</span>
          <button v-if="tokenVerified" class="btn-sm" @click="disconnect">Disconnect</button>
        </div>
        <div v-if="!tokenVerified" style="margin-top:8px">
          <input v-model="token" placeholder="Yandex OAuth token" />
          <button class="btn-primary" style="width:100%;margin-top:6px"
                  @click="connect" :disabled="!token.trim() || busy">
            {{ busy ? 'Verifying…' : 'Connect' }}
          </button>
        </div>
        <div v-else style="margin-top:8px">
          <input v-model="remotePath" placeholder="Disk path, e.g. ObsidianNotes" />
          <button class="btn-primary" style="width:100%;margin-top:6px"
                  @click="openYandex" :disabled="busy">
            {{ busy ? 'Opening…' : '☁ Open Yandex folder' }}
          </button>
        </div>
      </div>

      <div v-if="panel === 'yougile'" class="section">
        <p class="muted small">
          YouGile is a sync source rather than a folder project — tasks come
          in as notes via the Sync dialog. Open it to pick a company project
          to import.
        </p>
        <button class="btn-primary" style="width:100%;margin-top:6px" @click="openYougile">
          ⟳ Open Sync dialog
        </button>
      </div>

      <!-- Recents list (always visible when there are any) -->
      <div v-if="recents.length" class="recents-panel">
        <div class="recents-header">
          <h4>Recent projects</h4>
          <button class="btn-sm" @click="clearAll">Clear all</button>
        </div>
        <div v-for="r in recents" :key="r.id" class="recent-row">
          <span class="recent-icon">{{ kindIcon(r.kind) }}</span>
          <div class="recent-info">
            <div class="recent-label">{{ r.label }}</div>
            <div class="muted small">{{ r.kind }} · {{ r.path }}</div>
          </div>
          <button class="btn-sm" @click="openRecent(r)" :disabled="busy">
            Open
          </button>
          <button class="btn-sm" @click="forget(r.id)" title="Remove from list">✕</button>
        </div>
      </div>

      <!-- Log -->
      <div v-if="log" class="log-panel">{{ log }}</div>

      <hr style="border:none;border-top:1px solid var(--border);margin:16px 0" />

      <div style="display:flex;justify-content:flex-end;gap:8px">
        <button v-if="projectOpen" class="btn-sm" @click="closeProj">Close project</button>
        <button @click="$emit('close')">Close</button>
      </div>
    </div>
  </div>
</template>

<script setup>
import { withActivity } from '../activity.js'
import { ref, computed } from 'vue'
import { getSettings, saveSettings } from '../storage.js'
import * as yandex from '../yandex.js'
import {
  project, openLocalProject, openYandexProject, closeProject,
  isProjectOpen, getRecentProjects, removeRecentProject, clearRecentProjects,
  reopenRecentProject,
} from '../project.js'

const emit = defineEmits(['close', 'toast', 'opened', 'closed', 'open-yougile'])

const recents = ref(getRecentProjects())
const token = ref(getSettings().ydToken || '')
const tokenVerified = ref(false)
const account = ref(null)
const remotePath = ref(getSettings().ydProjectPath || 'ObsidianNotes')
const busy = ref(false)
const log = ref('')
const comboChoice = ref('')
const panel = ref('')           // '' | 'yandex' | 'yougile'
const projectOpen = computed(isProjectOpen)

function kindIcon(kind) {
  return kind === 'yandex' ? '☁' : kind === 'yougile' ? '⟳' : '📁'
}

function onComboChange() {
  const c = comboChoice.value
  comboChoice.value = ''          // reset so the same item can be picked twice
  if (!c) return
  if (c.startsWith('recent:')) {
    const id = c.slice('recent:'.length)
    const r = recents.value.find(x => x.id === id)
    if (r) openRecent(r)
    return
  }
  if (c === 'cmd:local') { openLocal(); return }
  if (c === 'cmd:yandex') { panel.value = 'yandex'; if (token.value) connect(); return }
  if (c === 'cmd:yougile') { panel.value = 'yougile'; return }
  if (c === 'cmd:clear') { clearAll(); return }
}

async function connect(...args) { return withActivity(() => operationImpl_connect(...args)) }
async function operationImpl_connect() {
  busy.value = true; log.value = ''
  try {
    const login = await yandex.verifyToken(token.value.trim())
    if (login) {
      tokenVerified.value = true
      account.value = login
      saveSettings({ ...getSettings(), ydToken: token.value.trim() })
      emit('toast', 'Connected as ' + login)
    } else emit('toast', 'Token could not be verified.')
  } catch (e) { log.value = 'Connection failed: ' + e.message; emit('toast', 'Connection failed.') }
  busy.value = false
}

function disconnect() {
  tokenVerified.value = false
  account.value = null
  const s = getSettings(); delete s.ydToken; saveSettings(s)
  emit('toast', 'Disconnected.')
}

async function openLocal(...args) { return withActivity(() => operationImpl_openLocal(...args)) }
async function operationImpl_openLocal() {
  busy.value = true; log.value = ''
  try {
    const ok = await openLocalProject()
    if (ok) {
      recents.value = getRecentProjects()
      emit('toast', `Opened project "${project.rootName}"`)
      emit('opened')
      emit('close')
    } else {
      log.value = 'No folder selected.'
    }
  } catch (e) {
    log.value = 'Open failed: ' + e.message
    emit('toast', 'Open failed: ' + e.message)
  }
  busy.value = false
}

async function openYandex(...args) { return withActivity(() => operationImpl_openYandex(...args)) }
async function operationImpl_openYandex() {
  busy.value = true; log.value = ''
  try {
    saveSettings({ ...getSettings(), ydProjectPath: remotePath.value.trim() })
    await openYandexProject(token.value.trim(), remotePath.value.trim())
    recents.value = getRecentProjects()
    emit('toast', `Opened Yandex project "${project.rootName}"`)
    emit('opened')
    emit('close')
  } catch (e) {
    log.value = 'Open failed: ' + e.message
    emit('toast', 'Open failed: ' + e.message)
  }
  busy.value = false
}

async function openRecent(...args) { return withActivity(() => operationImpl_openRecent(...args)) }
async function operationImpl_openRecent(r) {
  busy.value = true; log.value = ''
  try {
    await reopenRecentProject(r)
    recents.value = getRecentProjects()
    emit('toast', `Opened "${r.label}"`)
    emit('opened')
    emit('close')
  } catch (e) {
    if (e.message === 'LOCAL_REPICK_NEEDED') {
      log.value = 'Local folder handles don\'t persist — re-picking…'
      // Trigger the picker; on success it overwrites this entry.
      await openLocal()
    } else {
      log.value = 'Open failed: ' + e.message
      emit('toast', 'Open failed: ' + e.message)
    }
  }
  busy.value = false
}

function forget(id) {
  removeRecentProject(id)
  recents.value = getRecentProjects()
  emit('toast', 'Removed from recent list.')
}

function clearAll() {
  clearRecentProjects()
  recents.value = []
  emit('toast', 'Cleared recent list.')
}

function openYougile() {
  emit('open-yougile')
  emit('close')
}

function closeProj() {
  closeProject()
  emit('closed')
  emit('toast', 'Returned to vault mode.')
  emit('close')
}

// Auto-connect if a token is saved (so the Yandex panel is ready immediately).
if (token.value && panel.value === 'yandex') connect()
</script>

<style scoped>
.project-modal { max-height: 90vh; overflow-y: auto; }
.combo-wrap { margin-top: 12px; }
.combo-select { width: 100%; padding: 8px 12px; }
.section { margin-top: 12px; padding: 12px; background: var(--surface-2); border-radius: 8px; }
.section h4 { font-size: 13px; margin-bottom: 8px; }
.status-card {
  display: flex; justify-content: space-between; align-items: center;
  padding: 8px 12px; border-radius: 6px; background: var(--surface);
}
.status-card.connected { border-left: 3px solid var(--success); }
.recents-panel {
  margin-top: 16px; padding: 12px; background: var(--surface-2);
  border-radius: 8px;
}
.recents-header { display: flex; justify-content: space-between; align-items: center; margin-bottom: 6px; }
.recents-panel h4 { font-size: 14px; margin: 0; }
.recent-row {
  display: flex; align-items: center; gap: 8px;
  padding: 8px 10px; background: var(--surface);
  border-radius: 6px; margin-top: 6px;
}
.recent-icon { font-size: 18px; }
.recent-info { flex: 1; min-width: 0; }
.recent-label { font-weight: 600; font-size: 13px; }
.recent-info .small { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.log-panel { margin-top: 12px; padding: 10px; background: var(--surface-2); border-radius: 6px; font-family: monospace; font-size: 12px; }
h4 { font-size: 14px; }
.muted { color: var(--muted); }
.small { font-size: 12px; }
code { background: var(--surface-2); padding: 1px 5px; border-radius: 3px; }
</style>
