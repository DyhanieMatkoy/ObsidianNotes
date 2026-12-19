<template>
  <div class="modal-overlay" @click.self="$emit('close')">
    <div class="modal" style="max-width:520px">
      <h3>☁ Yandex Disk Backup</h3>
      <p class="muted small" style="margin-top:8px">
        A backup exports your entire vault (as JSON) to Yandex Disk under <code>ObsidianNotesBackup/</code>.
        Restore downloads the newest backup and merges it into your vault. Encrypted <code>pass:</code> secrets
        stay encrypted in the backup. Versioned backups include explicit folders (including empty ones); restore
        unions folders with local ones, and older backups without a folder list are still accepted.
      </p>

      <!-- Status -->
      <div class="status-card" :class="{ connected: tokenVerified }">
        <span>{{ tokenVerified ? '✓ Connected' + (account ? ' as ' + account : '') : '○ Not connected' }}</span>
        <button v-if="tokenVerified" class="btn-sm" @click="disconnect">Disconnect</button>
      </div>

      <!-- Actions -->
      <div v-if="tokenVerified" style="display:flex;gap:8px;margin-top:12px">
        <button class="btn-primary" @click="doBackup" :disabled="busy">
          {{ busy ? 'Working…' : '⬆ Back up now' }}
        </button>
        <button @click="doRestore" :disabled="busy || backups.length === 0">
          ⬇ Restore latest
        </button>
      </div>
      <div v-if="busy" class="progress-bar"><div class="progress-fill"></div></div>

      <!-- Token input -->
      <div v-if="!tokenVerified" style="margin-top:16px">
        <label class="small muted">Yandex Disk OAuth token</label>
        <input v-model="token" placeholder="OAuth token" style="margin-top:4px" />
        <button class="btn-primary" style="width:100%;margin-top:8px" @click="connect" :disabled="!token.trim()">
          Connect & verify
        </button>
        <p class="muted small" style="margin-top:8px">
          Get a token at oauth.yandex.ru — grant access to disk.api and copy the resulting token.
        </p>
      </div>

      <!-- Backup list -->
      <div v-if="backups.length" style="margin-top:16px">
        <h4>Backups on Yandex Disk</h4>
        <div v-for="b in backups" :key="b.path" class="backup-item">
          <div>
            <div>{{ b.name }}</div>
            <div class="muted small">{{ formatSize(b.size) }} · {{ b.modified }}</div>
          </div>
          <button class="btn-sm" @click="delBackup(b.path)">Delete</button>
        </div>
      </div>

      <!-- Log -->
      <div v-if="log" class="log-panel">{{ log }}</div>

      <div style="display:flex;justify-content:flex-end;margin-top:16px">
        <button @click="$emit('close')">Close</button>
      </div>
    </div>
  </div>
</template>

<script setup>
import { withActivity } from '../activity.js'
import { ref, onMounted } from 'vue'
import { exportVault, importVault, summarizeVaultExport, getSettings, saveSettings } from '../storage.js'
import * as yandex from '../yandex.js'

const emit = defineEmits(['close', 'toast', 'restored'])

const token = ref(getSettings().ydToken || '')
const tokenVerified = ref(false)
const account = ref(null)
const busy = ref(false)
const backups = ref([])
const log = ref('')

async function connect(...args) { return withActivity(() => operationImpl_connect(...args)) }
async function operationImpl_connect() {
  busy.value = true
  try {
    const login = await yandex.verifyToken(token.value.trim())
    if (login) {
      tokenVerified.value = true
      account.value = login
      saveSettings({ ...getSettings(), ydToken: token.value.trim() })
      emit('toast', 'Connected as ' + login)
      await refreshBackups()
    } else {
      emit('toast', 'Token could not be verified.')
    }
  } catch (e) {
    emit('toast', 'Connection failed: ' + e.message)
  }
  busy.value = false
}

function disconnect() {
  tokenVerified.value = false
  account.value = null
  backups.value = []
  const s = getSettings()
  delete s.ydToken
  saveSettings(s)
  emit('toast', 'Disconnected.')
}

async function doBackup(...args) { return withActivity(() => operationImpl_doBackup(...args)) }
async function operationImpl_doBackup() {
  busy.value = true
  log.value = 'Backing up…'
  try {
    const json = exportVault()
    const bytes = new TextEncoder().encode(json)
    const ts = new Date().toISOString().replace(/[:.]/g, '-')
    await yandex.uploadFile(token.value.trim(), `ObsidianNotesBackup/vault-${ts}.json`, bytes)
    log.value = `Backed up ${summarizeVaultExport(json).notes} notes (${summarizeVaultExport(json).folders} folders).`
    emit('toast', 'Backup complete.')
    await refreshBackups()
  } catch (e) {
    log.value = 'Backup failed: ' + e.message
    emit('toast', 'Backup failed.')
  }
  busy.value = false
}

async function doRestore(...args) { return withActivity(() => operationImpl_doRestore(...args)) }
async function operationImpl_doRestore() {
  if (!confirm('Восстановить копию в хранилище текущего профиля? Заметки с совпадающими идентификаторами будут заменены, папки объединятся с локальными.')) return
  busy.value = true
  log.value = 'Downloading…'
  try {
    const newest = backups.value[0]
    const bytes = await yandex.downloadFile(token.value.trim(), newest.path)
    const json = new TextDecoder().decode(bytes)
    importVault(json)
    const summary = summarizeVaultExport(json)
    log.value = `Restored ${summary.notes} notes (${summary.folders} folders).`
    emit('restored')
    emit('toast', 'Копия восстановлена в хранилище профиля.')
  } catch (e) {
    log.value = 'Restore failed: ' + e.message
  }
  busy.value = false
}

async function refreshBackups(...args) { return withActivity(() => operationImpl_refreshBackups(...args)) }
async function operationImpl_refreshBackups() {
  backups.value = await yandex.listBackups(token.value.trim())
}

async function delBackup(...args) { return withActivity(() => operationImpl_delBackup(...args)) }
async function operationImpl_delBackup(path) {
  try {
    await yandex.deleteBackup(token.value.trim(), path)
    await refreshBackups()
    emit('toast', 'Backup deleted.')
  } catch (e) {
    emit('toast', 'Delete failed.')
  }
}

onMounted(() => { if (token.value.trim()) connect() })

function formatSize(bytes) {
  if (bytes < 1024) return bytes + ' B'
  if (bytes < 1048576) return (bytes / 1024).toFixed(1) + ' KB'
  return (bytes / 1048576).toFixed(1) + ' MB'
}

// auto-connect if token is saved
if (token.value) {
  connect()
}
</script>

<style scoped>
.status-card {
  display: flex; justify-content: space-between; align-items: center;
  padding: 10px 14px; border-radius: 8px;
  background: var(--surface-2); margin-top: 12px;
}
.status-card.connected { border-left: 3px solid var(--success); }
.backup-item {
  display: flex; justify-content: space-between; align-items: center;
  padding: 8px 0; border-bottom: 1px solid var(--border);
}
.progress-bar { height: 3px; background: var(--surface-2); border-radius: 2px; margin-top: 8px; overflow: hidden; }
.progress-fill { height: 100%; background: var(--primary); animation: pulse 1.5s infinite; }
@keyframes pulse { 0%{width:0} 50%{width:70%} 100%{width:100%} }
.log-panel { margin-top: 12px; padding: 10px; background: var(--surface-2); border-radius: 6px; font-family: monospace; font-size: 12px; }
h4 { font-size: 13px; color: var(--muted); margin-bottom: 6px; }
.muted { color: var(--muted); }
.small { font-size: 12px; }
code { background: var(--surface-2); padding: 1px 5px; border-radius: 3px; }
</style>
