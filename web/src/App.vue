<template>
  <div class="app-shell" :data-theme="theme">
    <!-- Top bar -->
    <header class="topbar">
      <div class="topbar-left">
        <span class="logo">◆ Obsidian Notes</span>
      </div>
      <div class="topbar-right">
        <button class="btn-sm" @click="theme = theme === 'dark' ? 'light' : 'dark'">
          {{ theme === 'dark' ? '☀' : '☾' }}
        </button>
        <button class="btn-sm" :class="{ active: viewMode === 'list' }" @click="viewMode = 'list'" title="List view">☰</button>
        <button class="btn-sm" :class="{ active: viewMode === 'kanban' }" @click="viewMode = 'kanban'" title="Kanban view">▦</button>
        <button class="btn-sm" @click="backupOpen = true">☁ Backup</button>
        <button class="btn-sm" @click="syncOpen = true">⟳ Sync</button>
      </div>
    </header>

    <div class="main">
      <!-- Sidebar: folder tree + note list -->
      <aside class="sidebar">
        <div class="search-bar">
          <input v-model="search" placeholder="Search notes…" />
          <button class="btn-primary btn-sm" @click="newNote">+ New</button>
        </div>

        <!-- Folder tree (YouGile imports + custom folders) -->
        <div v-if="folders.length > 0" class="folder-tree">
          <div class="folder-item" :class="{ active: currentFolder === '' }" @click="currentFolder = ''">
            <span class="folder-icon">📁</span> All notes
            <span class="folder-count">{{ notes.length }}</span>
          </div>
          <div v-for="f in folders" :key="f"
               class="folder-item"
               :class="{ active: currentFolder === f }"
               @click="currentFolder = f">
            <span class="folder-icon">📂</span> {{ f.replace('YouGile/', 'YG / ') }}
            <span class="folder-count">{{ notesInFolder(f).length }}</span>
          </div>
        </div>

        <div class="note-list">
          <div v-if="filteredNotes.length === 0" class="empty">
            No notes here. Click "+ New" to create one.
          </div>
          <!-- YouGile-style note card -->
          <div
            v-for="note in filteredNotes"
            :key="note.id"
            class="yg-card"
            :class="{ active: note.id === activeId, yougile: note.source === 'yougile' }"
            @click="selectNote(note.id)"
          >
            <div class="yg-card-title">
              <span v-if="note.encrypted" class="lock-icon">🔒</span>
              <span v-if="note.source === 'yougile'" class="source-badge" title="Imported from YouGile">YG</span>
              {{ note.name }}
            </div>
            <div class="yg-card-body">{{ preview(note.content) }}</div>
            <div class="yg-card-meta">
              <span v-if="note.format === 'html'" class="meta-tag">HTML</span>
              <span v-else class="meta-tag">MD</span>
              <span v-if="note.source === 'yougile' && note.sourceColumnTitle" class="meta-tag">{{ note.sourceColumnTitle }}</span>
              <span class="meta-date">{{ formatDate(note.modified) }}</span>
            </div>
          </div>
        </div>
      </aside>

      <!-- Editor / Preview / Kanban -->
      <main class="editor-area">
        <!-- KANBAN VIEW -->
        <div v-if="viewMode === 'kanban'" class="kanban-area">
          <div class="kanban-header">
            <h2>{{ currentFolder === '' ? 'All notes' : currentFolder.replace('YouGile/', 'YouGile / ') }}</h2>
            <p class="muted small">{{ filteredNotes.length }} notes — drag not implemented, click to open</p>
          </div>
          <div class="kanban-board">
            <div v-for="col in kanbanColumns" :key="col.name" class="kanban-col">
              <div class="kanban-col-header">
                <span>{{ col.name }}</span>
                <span class="kanban-col-count">{{ col.notes.length }}</span>
              </div>
              <div class="kanban-col-body">
                <div v-for="note in col.notes" :key="note.id"
                     class="kanban-card"
                     :class="{ yougile: note.source === 'yougile' }"
                     @click="selectNote(note.id)">
                  <div class="kanban-card-title">
                    <span v-if="note.encrypted" class="lock-icon">🔒</span>
                    {{ note.name }}
                  </div>
                  <div class="kanban-card-body">{{ preview(note.content) }}</div>
                  <div class="kanban-card-footer">
                    <span v-if="note.source === 'yougile'" class="source-badge">YG</span>
                    <span class="meta-date">{{ formatDate(note.modified) }}</span>
                  </div>
                </div>
                <div v-if="col.notes.length === 0" class="kanban-empty">No notes</div>
              </div>
            </div>
          </div>
        </div>

        <!-- EDITOR / PREVIEW -->
        <template v-else>
          <div v-if="!activeNote" class="no-selection">
            <p>Select a note or create a new one.</p>
          </div>
          <template v-else>
            <div class="editor-toolbar">
              <input v-model="activeNote.name" class="title-input" @input="markDirty" />
              <div class="toolbar-actions">
                <span v-if="activeNote.encrypted" class="badge" :class="{ locked: !unlocked }">
                  {{ activeNote.encrypted ? (unlocked ? 'encrypted' : 'locked') : '' }}
                </span>
                <!-- MD/HTML format toggle -->
                <button class="btn-sm" :class="{ active: activeNote.format === 'md' }"
                        @click="setFormat('md')" title="Markdown mode">MD</button>
                <button class="btn-sm" :class="{ active: activeNote.format === 'html' }"
                        @click="setFormat('html')" title="HTML mode">HTML</button>
                <button class="btn-sm" @click="toggleEncryption" :title="'Toggle encryption'">
                  {{ activeNote.encrypted ? '🔒' : '🔓' }}
                </button>
                <button class="btn-sm" @click="mode = mode === 'edit' ? 'preview' : 'edit'">
                  {{ mode === 'edit' ? '👁 Preview' : '✎ Edit' }}
                </button>
                <button class="btn-primary btn-sm" @click="saveNote" :disabled="!dirty">
                  {{ saving ? '…' : '✓ Save' }}
                </button>
              </div>
            </div>

            <div v-if="activeNote.encrypted && !unlocked" class="locked-banner">
              🔒 This note is encrypted and locked.
              <button class="btn-primary btn-sm" @click="passwordMode = 'unlock'; passwordDialog = true">Unlock</button>
              <button class="btn-sm" @click="passwordMode = 'set'; passwordDialog = true">Set password</button>
            </div>

            <!-- Formatting toolbar -->
            <div v-if="mode === 'edit' && activeNote.format === 'md'" class="fmt-toolbar">
              <button v-for="f in formats" :key="f.label" class="fmt-btn" @click="insertFormat(f)">
                {{ f.label }}
              </button>
            </div>
            <div v-else-if="mode === 'edit' && activeNote.format === 'html'" class="fmt-toolbar">
              <button v-for="f in htmlFormats" :key="f.label" class="fmt-btn" @click="insertFormat(f)">
                {{ f.label }}
              </button>
              <span class="muted small" style="margin-left:auto">HTML mode — raw HTML</span>
            </div>

            <!-- Editor -->
            <textarea
              v-if="mode === 'edit'"
              ref="editorRef"
              v-model="activeNote.content"
              class="editor"
              @input="onContentChange"
              :placeholder="activeNote.format === 'html'
                ? 'Write HTML here… <h1>Title</h1><p>Body</p>'
                : 'Write markdown here… Type pass: to add a secret.'"
            ></textarea>

            <!-- Preview -->
            <div v-else class="preview-area">
              <div class="markdown-body" v-html="previewHtml" @click="handlePreviewClick"></div>

              <!-- Secrets panel -->
              <div v-if="secretsList.length > 0" class="meta-panel">
                <h4>Secrets</h4>
                <div v-for="(s, i) in secretsList" :key="i" class="secret-row">
                  <span class="secret-label">pass:</span>
                  <span v-if="s.revealed && s.value">{{ s.value }}</span>
                  <span v-else-if="activeNote.encrypted && !unlocked">•••••••• (locked)</span>
                  <span v-else>••••••••</span>
                  <button v-if="s.value && (!activeNote.encrypted || unlocked)" class="btn-sm" @click="s.revealed = !s.revealed">
                    {{ s.revealed ? '🙈' : '👁' }}
                  </button>
                  <button v-if="s.value && (!activeNote.encrypted || unlocked)" class="btn-sm" @click="copySecret(s.value)">📋</button>
                </div>
              </div>

              <!-- Tags & links & backlinks -->
              <div class="meta-panel">
                <div v-if="meta.tags.length">
                  <h4>Tags</h4>
                  <div class="tag-list">
                    <span v-for="t in meta.tags" :key="t" class="tag">#{{ t }}</span>
                  </div>
                </div>
                <div v-if="meta.links.length">
                  <h4>Links</h4>
                  <div class="link-list">
                    <span v-for="l in meta.links" :key="l" class="link" @click="openLink(l)">[[{{ l }}]]</span>
                  </div>
                </div>
                <div v-if="backlinks.length">
                  <h4>Backlinks</h4>
                  <div class="link-list">
                    <span v-for="b in backlinks" :key="b.id" class="link" @click="selectNote(b.id)">{{ b.name }}</span>
                  </div>
                </div>
                <p v-if="!meta.tags.length && !meta.links.length && !backlinks.length" class="muted">
                  No tags, links or backlinks yet. Type pass: to add a secret.
                </p>
              </div>
            </div>
          </template>
        </template>
      </main>
    </div>

    <!-- Password dialog -->
    <div v-if="passwordDialog" class="modal-overlay" @click.self="passwordDialog = false">
      <div class="modal">
        <h3>{{ passwordMode === 'set' ? 'Set master password' : 'Unlock vault' }}</h3>
        <p v-if="passwordMode === 'set'" class="muted small">
          This password protects every encrypted pass: secret. It cannot be recovered.
        </p>
        <input type="password" v-model="passwordInput" placeholder="Master password" @keyup.enter="confirmPassword" style="margin-top:12px" />
        <input v-if="passwordMode === 'set'" type="password" v-model="passwordConfirm" placeholder="Confirm" style="margin-top:8px" />
        <p v-if="passwordError" class="error small">{{ passwordError }}</p>
        <div style="display:flex;gap:8px;margin-top:16px;justify-content:flex-end">
          <button @click="passwordDialog = false">Cancel</button>
          <button class="btn-primary" @click="confirmPassword">{{ passwordMode === 'set' ? 'Set' : 'Unlock' }}</button>
        </div>
      </div>
    </div>

    <BackupDialog v-if="backupOpen" @close="backupOpen = false" @toast="showToast" />
    <SyncDialog v-if="syncOpen" @close="syncOpen = false" @toast="showToast" @synced="onSynced" />

    <div v-if="toast" class="toast">{{ toast }}</div>
  </div>
</template>

<script setup>
import { ref, computed, watch, onMounted, nextTick } from 'vue'
import { getAllNotes, getNote, saveNote as persistNote, deleteNote, createNote, getSettings, saveSettings, listFolders } from './storage.js'
import { deriveKey, encrypt, decrypt, VERIFIER_PLAINTEXT, newSalt } from './crypto.js'
import { hasPlaintextSecret, hasEncryptedSecret, extractSecrets, maskForDisplay, encryptSecrets, decryptSecrets } from './secrets.js'
import { renderMarkdown, renderHtml, parseMetadata, readFrontMatterFlag, setFrontMatterFlag } from './markdown.js'
import BackupDialog from './components/BackupDialog.vue'
import SyncDialog from './components/SyncDialog.vue'

// ---- state ----
const notes = ref(getAllNotes())
const folders = ref(listFolders())
const currentFolder = ref('')
const activeId = ref(null)
const activeNote = ref(null)
const mode = ref('edit')
const viewMode = ref(getSettings().viewMode || 'list')  // 'list' | 'kanban'
const search = ref('')
const dirty = ref(false)
const saving = ref(false)
const theme = ref(getSettings().theme || 'dark')
const toast = ref('')
const editorRef = ref(null)

const sessionKey = ref(null)
const unlocked = ref(false)

const passwordDialog = ref(false)
const passwordMode = ref('unlock')
const passwordInput = ref('')
const passwordConfirm = ref('')
const passwordError = ref('')

const backupOpen = ref(false)
const syncOpen = ref(false)

// ---- computed ----
const scopedNotes = computed(() =>
  currentFolder.value === '' ? notes.value : notes.value.filter(n => (n.folder || '') === currentFolder.value)
)

const filteredNotes = computed(() => {
  let list = scopedNotes.value
  if (search.value.trim()) {
    const q = search.value.toLowerCase()
    list = list.filter(n => n.name.toLowerCase().includes(q) || n.content.toLowerCase().includes(q))
  }
  return list
})

// Kanban columns — group notes by sourceColumnTitle (for YouGile) or by folder, else "Notes"
const kanbanColumns = computed(() => {
  const colMap = new Map()
  for (const note of filteredNotes.value) {
    let colName = 'Notes'
    if (note.sourceColumnTitle) colName = note.sourceColumnTitle
    else if (note.folder) colName = note.folder.split('/').pop()
    if (!colMap.has(colName)) colMap.set(colName, [])
    colMap.get(colName).push(note)
  }
  return [...colMap.entries()].map(([name, notes]) => ({ name, notes }))
})

const meta = computed(() => activeNote.value ? parseMetadata(activeNote.value.name, activeNote.value.content) : { tags: [], links: [] })

const backlinks = computed(() => {
  if (!activeNote.value) return []
  const target = `[[${activeNote.value.name}]]`
  return notes.value.filter(n => n.id !== activeNote.value.id && n.content.includes(target))
})

const secretsList = computed(() => {
  if (!activeNote.value) return []
  return extractSecrets(activeNote.value.content).map(s => ({ ...s, revealed: false }))
})

const previewHtml = computed(() => {
  if (!activeNote.value) return ''
  const masked = maskForDisplay(activeNote.value.content)
  if (activeNote.value.format === 'html') {
    return renderHtml(masked) // sanitize only, no markdown parsing
  }
  return renderMarkdown(masked)
})

// ---- methods ----
function notesInFolder(f) { return notes.value.filter(n => (n.folder || '') === f) }
function preview(content) { return content.replace(/<[^>]+>/g, '').replace(/[#*`\[\]]/g, '').split('\n').find(l => l.trim()) || '' }
function formatDate(ts) {
  if (!ts) return ''
  const d = new Date(ts)
  const today = new Date()
  if (d.toDateString() === today.toDateString()) return d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
  return d.toLocaleDateString()
}

function refreshNotes() {
  notes.value = getAllNotes()
  folders.value = listFolders()
}

function selectNote(id) {
  if (dirty.value) saveNote()
  activeId.value = id
  activeNote.value = getNote(id)
  if (viewMode.value === 'kanban') mode.value = 'preview'
  dirty.value = false
}

function newNote() {
  const folder = currentFolder.value !== '' ? currentFolder.value : ''
  const note = createNote('Untitled', '', false, folder)
  refreshNotes()
  activeId.value = note.id
  activeNote.value = note
  dirty.value = false
  mode.value = 'edit'
  viewMode.value = 'list'
}

function markDirty() { dirty.value = true }

function setFormat(fmt) {
  if (!activeNote.value) return
  if (activeNote.value.format === fmt) return
  activeNote.value.format = fmt
  dirty.value = true
}

function onContentChange() {
  dirty.value = true
  if (activeNote.value && !activeNote.value.encrypted && hasPlaintextSecret(activeNote.value.content)) {
    activeNote.value.encrypted = true
    showToast('Encryption auto-enabled — set a master password before saving.')
  }
}

async function saveNote() {
  if (!activeNote.value) return
  saving.value = true
  try {
    if (activeNote.value.encrypted && sessionKey.value) {
      const enc = await encryptSecrets(activeNote.value.content, sessionKey.value)
      activeNote.value.content = setFrontMatterFlag(enc, 'encrypted', 'true') === enc
        ? setFrontMatterFlag(activeNote.value.content, 'encrypted', 'true')
        : activeNote.value.content
    }
    persistNote({ ...activeNote.value })
    refreshNotes()
    dirty.value = false
    showToast('Saved.')
  } catch (e) {
    showToast('Save failed: ' + e.message)
  }
  saving.value = false
}

function toggleEncryption() {
  if (!activeNote.value) return
  if (!activeNote.value.encrypted) {
    if (!sessionKey.value) { passwordMode.value = 'set'; passwordDialog.value = true; return }
    activeNote.value.encrypted = true
    showToast('Encryption on — secrets will be encrypted on save.')
  } else {
    activeNote.value.encrypted = false
    showToast('Encryption off.')
  }
  dirty.value = true
}

async function confirmPassword() {
  passwordError.value = ''
  if (passwordMode.value === 'set') {
    if (passwordInput.value !== passwordConfirm.value) { passwordError.value = 'Passwords do not match.'; return }
    const salt = newSalt()
    const key = await deriveKey(passwordInput.value, salt)
    const verifier = await encrypt(key, VERIFIER_PLAINTEXT)
    saveSettings({ ...getSettings(), salt: btoa(String.fromCharCode(...salt)), verifier })
    sessionKey.value = key
    unlocked.value = true
    if (activeNote.value?.encrypted) activeNote.value.content = await decryptSecrets(activeNote.value.content, key)
    if (activeNote.value && !activeNote.value.encrypted) activeNote.value.encrypted = true
    showToast('Master password set. Encryption enabled.')
  } else {
    const settings = getSettings()
    if (!settings.salt || !settings.verifier) { passwordError.value = 'No master password set yet.'; return }
    const salt = Uint8Array.from(atob(settings.salt), c => c.charCodeAt(0))
    const key = await deriveKey(passwordInput.value, salt)
    try {
      const plain = await decrypt(key, settings.verifier)
      if (plain !== VERIFIER_PLAINTEXT) throw new Error('mismatch')
      sessionKey.value = key
      unlocked.value = true
      if (activeNote.value?.encrypted) activeNote.value.content = await decryptSecrets(activeNote.value.content, key)
      showToast('Unlocked.')
    } catch { passwordError.value = 'Wrong password.'; return }
  }
  passwordDialog.value = false
  passwordInput.value = ''
  passwordConfirm.value = ''
}

function copySecret(value) { navigator.clipboard.writeText(value); showToast('Copied to clipboard.') }

function openLink(name) {
  const target = notes.value.find(n => n.name.toLowerCase() === name.toLowerCase())
  if (target) selectNote(target.id)
  else showToast(`Note "${name}" not found.`)
}

function handlePreviewClick(e) {
  const link = e.target.closest('.wiki-link')
  if (link) openLink(link.dataset.target)
}

const formats = [
  { label: 'H1', type: 'line', prefix: '# ' },
  { label: 'H2', type: 'line', prefix: '## ' },
  { label: 'B', type: 'wrap', pre: '**', post: '**' },
  { label: 'I', type: 'wrap', pre: '*', post: '*' },
  { label: '•', type: 'line', prefix: '- ' },
  { label: '☐', type: 'line', prefix: '- [ ] ' },
  { label: '[[ ]]', type: 'link' },
  { label: '</>', type: 'wrap', pre: '`', post: '`' },
]

const htmlFormats = [
  { label: 'H1', type: 'wrap', pre: '<h1>', post: '</h1>' },
  { label: 'H2', type: 'wrap', pre: '<h2>', post: '</h2>' },
  { label: 'B', type: 'wrap', pre: '<b>', post: '</b>' },
  { label: 'I', type: 'wrap', pre: '<i>', post: '</i>' },
  { label: 'P', type: 'wrap', pre: '<p>', post: '</p>' },
  { label: 'List', type: 'wrap', pre: '<ul><li>', post: '</li></ul>' },
  { label: 'Link', type: 'wrap', pre: '<a href="#">', post: '</a>' },
  { label: 'pass:', type: 'wrap', pre: 'pass:', post: '' },
]

function insertFormat(fmt) {
  const ta = editorRef.value
  if (!ta) return
  const start = ta.selectionStart, end = ta.selectionEnd
  const text = activeNote.value.content
  if (fmt.type === 'wrap') {
    const sel = text.slice(start, end)
    activeNote.value.content = text.slice(0, start) + fmt.pre + sel + fmt.post + text.slice(end)
    const pos = start + fmt.pre.length + sel.length + fmt.post.length
    nextTick(() => { ta.focus(); ta.setSelectionRange(pos, pos) })
  } else if (fmt.type === 'line') {
    const lineStart = text.lastIndexOf('\n', Math.max(0, start - 1)) + 1
    activeNote.value.content = text.slice(0, lineStart) + fmt.prefix + text.slice(lineStart)
    nextTick(() => { ta.focus(); ta.setSelectionRange(start + fmt.prefix.length, end + fmt.prefix.length) })
  } else if (fmt.type === 'link') {
    activeNote.value.content = text.slice(0, start) + '[[]]' + text.slice(end)
    nextTick(() => { ta.focus(); ta.setSelectionRange(start + 2, start + 2) })
  }
  onContentChange()
}

function onSynced() { refreshNotes() }

function showToast(msg) { toast.value = msg; setTimeout(() => { toast.value = '' }, 2500) }

watch(theme, (t) => saveSettings({ ...getSettings(), theme: t }))
watch(viewMode, (v) => saveSettings({ ...getSettings(), viewMode: v }))

onMounted(() => { if (notes.value.length > 0) selectNote(notes.value[0].id) })
</script>

<style scoped>
.app-shell { height: 100vh; display: flex; flex-direction: column; }
.topbar {
  display: flex; align-items: center; justify-content: space-between;
  padding: 8px 16px; background: var(--surface); border-bottom: 1px solid var(--border);
}
.logo { font-weight: 700; color: var(--primary); }
.topbar-right { display: flex; gap: 8px; align-items: center; }
.btn-sm.active { background: var(--primary); color: #1e1e2e; font-weight: 600; }
.main { flex: 1; display: flex; overflow: hidden; }
.sidebar { width: 300px; background: var(--surface); border-right: 1px solid var(--border); display: flex; flex-direction: column; }
.search-bar { display: flex; gap: 6px; padding: 12px; }
.search-bar input { flex: 1; }
.folder-tree { border-bottom: 1px solid var(--border); max-height: 200px; overflow-y: auto; }
.folder-item {
  display: flex; align-items: center; gap: 6px;
  padding: 6px 14px; cursor: pointer; font-size: 13px;
}
.folder-item:hover { background: var(--surface-2); }
.folder-item.active { background: var(--surface-2); border-left: 3px solid var(--primary); padding-left: 11px; }
.folder-icon { font-size: 14px; }
.folder-count { margin-left: auto; font-size: 11px; color: var(--muted); background: var(--surface-2); padding: 1px 6px; border-radius: 8px; }
.note-list { flex: 1; overflow-y: auto; padding: 8px; }

/* YouGile-style note card */
.yg-card {
  padding: 12px 14px; cursor: pointer; border-radius: 8px; margin-bottom: 6px;
  background: var(--surface-2); border: 1px solid var(--border);
  transition: border-color .12s, transform .12s;
}
.yg-card:hover { border-color: var(--primary); }
.yg-card.active { border-left: 3px solid var(--primary); background: var(--surface); }
.yg-card.yougile { border-left: 3px solid var(--secondary); }
.yg-card-title { font-weight: 600; font-size: 14px; display: flex; align-items: center; gap: 6px; }
.yg-card-body { font-size: 12px; color: var(--muted); margin: 4px 0; line-height: 1.4;
  display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; overflow: hidden; }
.yg-card-meta { display: flex; gap: 6px; align-items: center; font-size: 11px; }
.source-badge {
  font-size: 10px; font-weight: 700; padding: 1px 5px; border-radius: 3px;
  background: var(--secondary); color: #fff;
}
.meta-tag {
  padding: 1px 5px; border-radius: 3px; background: var(--surface);
  color: var(--muted); border: 1px solid var(--border);
}
.meta-date { color: var(--muted); margin-left: auto; }
.lock-icon { font-size: 11px; }
.empty { padding: 24px; text-align: center; color: var(--muted); font-size: 13px; }

/* Editor area */
.editor-area { flex: 1; display: flex; flex-direction: column; overflow: hidden; }
.no-selection { flex: 1; display: flex; align-items: center; justify-content: center; color: var(--muted); }
.editor-toolbar { display: flex; align-items: center; gap: 8px; padding: 8px 16px; border-bottom: 1px solid var(--border); }
.title-input { flex: 1; font-weight: 600; font-size: 16px; background: transparent; border: none; }
.title-input:focus { border: none; }
.toolbar-actions { display: flex; align-items: center; gap: 6px; }
.badge { font-size: 11px; padding: 2px 8px; border-radius: 4px; background: var(--primary-dim); color: #fff; }
.badge.locked { background: var(--error); }
.locked-banner { background: rgba(248,113,113,.15); padding: 8px 16px; display: flex; align-items: center; gap: 10px; font-size: 13px; }
.fmt-toolbar { display: flex; gap: 4px; padding: 6px 12px; background: var(--surface); border-bottom: 1px solid var(--border); align-items: center; }
.fmt-btn { background: var(--surface-2); border: 1px solid var(--border); font-size: 13px; min-width: 36px; }
.editor { flex: 1; border: none; outline: none; resize: none; padding: 20px; font-family: 'Consolas', 'Monaco', monospace; font-size: 15px; line-height: 1.6; background: var(--bg); color: var(--on-bg); }
.preview-area { flex: 1; overflow-y: auto; padding: 24px; }
.meta-panel { margin-top: 24px; padding: 16px; background: var(--surface); border-radius: var(--radius); }
.meta-panel h4 { font-size: 13px; color: var(--muted); margin-bottom: 6px; text-transform: uppercase; letter-spacing: .5px; }
.tag-list .tag { display: inline-block; margin-right: 6px; color: var(--tag); font-size: 13px; }
.link { display: inline-block; margin-right: 8px; color: var(--link); cursor: pointer; font-size: 13px; }
.link:hover { text-decoration: underline; }
.secret-row { display: flex; align-items: center; gap: 8px; padding: 4px 0; }
.secret-label { font-size: 12px; color: var(--muted); }
.muted { color: var(--muted); }
.small { font-size: 12px; }
.error { color: var(--error); }

/* Kanban view */
.kanban-area { flex: 1; display: flex; flex-direction: column; overflow: hidden; }
.kanban-header { padding: 16px 20px; border-bottom: 1px solid var(--border); }
.kanban-header h2 { font-size: 18px; }
.kanban-board { flex: 1; display: flex; gap: 16px; padding: 16px; overflow-x: auto; }
.kanban-col {
  min-width: 280px; max-width: 320px; flex: 1;
  background: var(--surface); border-radius: 10px;
  display: flex; flex-direction: column; max-height: 100%;
}
.kanban-col-header {
  padding: 12px 14px; font-weight: 600; font-size: 14px;
  border-bottom: 1px solid var(--border);
  display: flex; justify-content: space-between; align-items: center;
}
.kanban-col-count {
  font-size: 11px; background: var(--surface-2); color: var(--muted);
  padding: 1px 7px; border-radius: 10px;
}
.kanban-col-body { padding: 10px; overflow-y: auto; flex: 1; }
.kanban-card {
  background: var(--surface-2); border-radius: 8px; padding: 10px 12px;
  margin-bottom: 8px; cursor: pointer;
  border: 1px solid var(--border); border-left: 3px solid var(--primary-dim);
}
.kanban-card:hover { border-color: var(--primary); }
.kanban-card.yougile { border-left-color: var(--secondary); }
.kanban-card-title { font-size: 13px; font-weight: 600; display: flex; align-items: center; gap: 4px; }
.kanban-card-body { font-size: 12px; color: var(--muted); margin: 4px 0;
  display: -webkit-box; -webkit-line-clamp: 3; -webkit-box-orient: vertical; overflow: hidden; }
.kanban-card-footer { display: flex; justify-content: space-between; align-items: center; font-size: 11px; color: var(--muted); }
.kanban-empty { text-align: center; color: var(--muted); padding: 20px; font-size: 12px; }
</style>
