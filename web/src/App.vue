<template>
  <div class="app-shell" :data-theme="theme">
    <!-- Top bar -->
    <header class="topbar">
      <div class="topbar-left">
        <span class="logo">◆ Obsidian Notes</span>
      </div>
      <div class="topbar-right">
        <ProfileSwitcher class="mobile-profile-switcher" :before-change="prepareContextChange" @changed="contextChanged" @connect="connectService" />
        <BurgerMenu
          :theme="theme"
          :view-mode="viewMode"
          :project-open="projectOpen"
          @action="onBurgerAction"
        />
      </div>
    </header>

    <div class="main">
      <!-- Sidebar: VSCode-style file tree + note list -->
      <aside class="sidebar">
        <ProfileSwitcher class="desktop-profile-switcher" :before-change="prepareContextChange" @changed="contextChanged" @connect="connectService" />
        <div class="search-bar">
          <input v-model="search" placeholder="Search notes…" />
          <button class="btn-primary btn-sm" @click="newNote" :title="projectOpen ? 'New note in current folder' : 'New note'">+ New</button>
        </div>

        <!-- Project root header (shown when a project is open) -->
        <div v-if="projectOpen" class="tree-root-header" :title="project.rootPath">
          <span class="tree-chevron static">{{ project.mode === 'yandex' ? '☁' : '📁' }}</span>
          <span class="tree-root-name">{{ project.rootName }}</span>
          <button class="btn-sm tree-action" @click="projectDialogOpen = true" title="Switch / close project">⇄</button>
        </div>

        <!-- VSCode-style tree: folders expand/collapse, files open on click -->
        <div class="file-tree">
          <div class="tree-node root-toggle" :class="{ active: currentFolder === '' }"
               @click="currentFolder = ''">
            <span class="tree-chevron static">▸</span>
            <span class="tree-icon">📦</span>
            <span class="tree-label">All notes</span>
            <span class="tree-count">{{ notes.length }}</span>
          </div>

          <!-- Recursive folder nodes -->
          <FolderTreeNode
            v-for="node in folderTree"
            :key="node.path"
            :node="node"
            :depth="0"
            :current-folder="currentFolder"
            :active-id="activeId"
            :notes-by-folder="notesByFolder"
            :expanded="expandedFolders"
            @toggle-folder="toggleFolder"
            @select-folder="currentFolder = $event"
            @select-note="selectNote($event)"
            @new-note-here="newNoteInFolder($event)"
            @delete-note="onDeleteNote($event)"
          />
        </div>

        <!-- Flat note list below the tree (filtered by currentFolder) -->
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
          <!-- Multi-note tab bar -->
          <div v-if="openTabs.length > 0" class="tab-bar">
            <div
              v-for="tab in openTabs"
              :key="tab.id"
              class="tab"
              :class="{ active: tab.id === activeId, dirty: tab.dirty }"
              :title="tab.path || tab.name"
              @click="selectNote(tab.id)"
              @middle-click.stop="closeTab(tab.id)"
            >
              <span v-if="tab.encrypted" class="tab-lock">🔒</span>
              <span class="tab-name">{{ tab.name }}</span>
              <button class="tab-close" @click.stop="closeTab(tab.id)" title="Close tab">×</button>
            </div>
          </div>

          <div v-if="!activeNote" class="no-selection">
            <p>Select a note or create a new one.</p>
          </div>
          <template v-else>
            <div class="editor-toolbar">
              <input v-model="activeNote.name" class="title-input" @input="markDirty" />
              <div class="toolbar-actions">
                <span v-if="projectOpen" class="badge project-badge" :title="'Project: ' + project.rootPath">
                  {{ project.mode === 'yandex' ? '☁' : '📁' }} {{ project.rootName }}
                </span>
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
                <button v-if="desktopAvailable" class="btn-sm" @click="exportCurrentDocx" :disabled="docxBusy">{{ docxBusy ? '…' : 'DOCX' }}</button>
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
              <button class="fmt-btn" @click="pickImage" title="Insert image">🖼</button>
              <span v-if="projectOpen" class="muted small" style="margin-left:auto">
                Images saved to <code>attachments/</code>
              </span>
            </div>
            <div v-else-if="mode === 'edit' && activeNote.format === 'html'" class="fmt-toolbar">
              <button v-for="f in htmlFormats" :key="f.label" class="fmt-btn" @click="insertFormat(f)">
                {{ f.label }}
              </button>
              <button class="fmt-btn" @click="pickImage" title="Insert image">🖼</button>
              <span class="muted small" style="margin-left:auto">HTML mode — raw HTML</span>
            </div>

            <!-- Editor -->
            <textarea
              v-if="mode === 'edit'"
              ref="editorRef"
              v-model="activeNote.content"
              class="editor"
              @input="onContentChange"
              @paste="onPaste"
              :placeholder="activeNote.format === 'html'
                ? 'Write HTML here… <h1>Title</h1><p>Body</p>'
                : 'Write markdown here… Type pass: to add a secret. Paste or drop an image to embed it.'"
            ></textarea>

            <!-- Preview -->
            <div v-else class="preview-area">
              <div class="markdown-body" v-html="resolvedHtml" @click="handlePreviewClick"></div>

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

    <FileManager v-if="fileManagerOpen" @close="fileManagerOpen = false" @changed="onProjectOpened" />
    <WikiPublishDialog v-if="wikiOpen" :notes="notes" @close="wikiOpen = false" />
    <BackupDialog v-if="backupOpen" @close="backupOpen = false" @toast="showToast" />
    <SyncDialog v-if="syncOpen" @close="syncOpen = false" @toast="showToast" @synced="onSynced" />
    <SshSyncDialog v-if="sshSyncOpen" @close="sshSyncOpen = false" @toast="showToast" @synced="onSynced" />
    <ProjectDialog v-if="projectDialogOpen"
                   @close="projectDialogOpen = false"
                   @toast="showToast"
                   @opened="onProjectOpened"
                   @closed="onProjectClosed"
                   @open-yougile="onOpenYougileFromProject" />

    <div v-if="profilesState.error" class="profile-save-error" role="alert">{{ profilesState.error }} <button @click="retryProfileSave">Повторить</button></div>
    <div v-if="toast" class="toast">{{ toast }}</div>
  </div>
</template>

<script setup>
import { ref, computed, watch, onMounted, onBeforeUnmount, nextTick } from 'vue'
import { getAllNotes, getNote, saveNote as persistNote, deleteNote, createNote, getSettings, saveSettings, listFolders, exportSettings, importSettings, exportBundle, importBundle } from './storage.js'
import { deriveKey, encrypt, decrypt, VERIFIER_PLAINTEXT, newSalt } from './crypto.js'
import { hasPlaintextSecret, extractSecrets, maskForDisplay, encryptSecrets, decryptSecrets } from './secrets.js'
import { renderMarkdown, renderHtml, parseMetadata, readFrontMatterFlag, setFrontMatterFlag, resolveImageSources } from './markdown.js'
import FileManager from './components/FileManager.vue'
import WikiPublishDialog from './components/WikiPublishDialog.vue'
import { renameWikiPage } from './wikiState.js'
import BackupDialog from './components/BackupDialog.vue'
import SyncDialog from './components/SyncDialog.vue'
import SshSyncDialog from './components/SshSyncDialog.vue'
import ProjectDialog from './components/ProjectDialog.vue'
import FolderTreeNode from './components/FolderTreeNode.vue'
import BurgerMenu from './components/BurgerMenu.vue'
import ProfileSwitcher from './components/ProfileSwitcher.vue'
import { profilesState, flushProfile } from './profiles.js'
import { activity, withActivity } from './activity.js'
import { closeProject, openLaunchedProject } from './project.js'
import {
  project, isProjectOpen, listProjectNotes, readProjectFile,
  writeProjectFile, deleteProjectFile, insertProjectImage, resolveImageUrl,
  joinPath, dirname, sanitizeFileName, reopenLastProject,
} from './project.js'

const desktopAvailable = !!window.desktop?.exportDocx
const docxBusy = ref(false)
async function exportCurrentDocx() {
  if (!activeNote.value) { showToast('Выберите заметку.'); return }
  if (activeNote.value.format === 'html') { showToast('Экспорт DOCX доступен для Markdown.'); return }
  if (docxBusy.value) return
  docxBusy.value = true
  try {
    let content = maskForDisplay(activeNote.value.content || '')
    // Cloud project images must be materialized before the local converter runs.
    if (project.mode === 'yandex') {
      content = await resolveImageSources(content, activeNote.value._path || '', async src => {
        const url = await resolveImageUrl(src, activeNote.value._path || '')
        if (!url || url === src) return src
        const blob = await (await fetch(url)).blob()
        return await new Promise((resolve, reject) => {
          const reader = new FileReader()
          reader.onload = () => resolve(reader.result)
          reader.onerror = reject
          reader.readAsDataURL(blob)
        })
      })
    }
    const result = await window.desktop.exportDocx({
      content, name: activeNote.value.name,
      relativePath: project.mode === 'local' ? activeNote.value._path : null,
    })
    if (result) { showToast('DOCX сохранён: ' + result.path); await window.desktop.revealDocx() }
  } catch (e) { alert('Не удалось создать DOCX:\n' + e.message) }
  finally { docxBusy.value = false }
}
let removeLaunchListener
let launchChain = Promise.resolve()
function processDocumentLaunches() {
  launchChain = launchChain.then(async () => {
    let request
    while ((request = await window.desktop.takeDocumentLaunch())) {
      try {
        await prepareContextChange()
        const opened = await window.desktop.openDocumentLaunch(request.file)
        openLaunchedProject(opened.root)
        await onProjectOpened()
        await selectNote(opened.name)
        if (request.action === 'export') await exportCurrentDocx()
      } catch (e) { alert('Не удалось открыть документ:\n' + e.message) }
    }
  }).catch(e => alert(e.message))
  return launchChain
}

// ---- state ----
const emit = defineEmits(['context-change'])
async function prepareContextChange() {
  if (activity.count || saving.value) throw new Error('Дождитесь завершения текущей операции.')
  if (dirty.value) {
    await saveNote()
    if (dirty.value) throw new Error('Сохраните заметку перед переключением.')
  }
  await flushProfile()
}
function contextChanged() {
  closeProject()
  sessionKey.value = null
  unlocked.value = false
  emit('context-change')
}
function connectService(service) {
  if (service === 'yandex') backupOpen.value = true
  else if (service === 'yougile') syncOpen.value = true
  else sshSyncOpen.value = true
}
async function retryProfileSave() { try { await flushProfile() } catch { /* visible banner stays */ } }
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

const fileManagerOpen = ref(false)
const wikiOpen = ref(false)
const backupOpen = ref(false)
const syncOpen = ref(false)
const sshSyncOpen = ref(false)
const projectOpen = ref(false)
const projectDialogOpen = ref(false)
const resolvedHtml = ref('')
const expandedFolders = ref({})   // folderPath -> boolean (VSCode tree state)
const confirmDelete = ref(null)   // note object pending delete confirmation
const openTabs = ref([])          // [{id, name, path, encrypted, dirty}] — open note tabs

// ---- computed ----
// scopedNotes — VSCode-style: clicking a folder shows notes in that folder
// AND its descendants. Vault mode uses exact folder match.
const scopedNotes = computed(() => {
  if (currentFolder.value === '') return notes.value
  const cf = currentFolder.value
  return notes.value.filter(n => {
    const f = n.folder || ''
    return f === cf || f.startsWith(cf + '/')
  })
})

// Group notes by their *direct* folder (for the tree's leaf rendering).
const notesByFolder = computed(() => {
  const map = {}
  for (const n of notes.value) {
    const f = n.folder || ''
    ;(map[f] = map[f] || []).push(n)
  }
  return map
})

// Build a VSCode-style tree from the union of (a) every note's folder and
// (b) every intermediate path segment. Empty folders (no notes) won't show
// in vault mode, but in project mode the file list already includes all
// `.md` paths so we get every folder that contains at least one note.
const folderTree = computed(() => {
  const root = { name: '', path: '', children: [] }
  const seen = new Set([''])
  function ensure(parts) {
    let cur = root
    let acc = ''
    for (const p of parts) {
      acc = acc ? acc + '/' + p : p
      if (!seen.has(acc)) {
        seen.add(acc)
        const node = { name: p, path: acc, children: [] }
        cur.children.push(node)
        cur = node
      } else {
        cur = cur.children.find(c => c.path === acc) || root
      }
    }
    return cur
  }
  // Insert every note's folder path (and its ancestors).
  for (const n of notes.value) {
    const f = n.folder || ''
    if (!f) continue
    ensure(f.split('/').filter(Boolean))
  }
  // Sort each level: folders first, then alphabetical.
  function sortRec(node) {
    node.children.sort((a, b) => a.name.localeCompare(b.name))
    for (const c of node.children) sortRec(c)
  }
  sortRec(root)
  return root.children
})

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

// Async preview: rewrites relative image sources into usable URLs, then
// renders. Vault mode (no project) skips the async resolver.
watch(
  [() => activeNote.value?.content, () => activeNote.value?._path,
   () => activeNote.value?.format, mode, projectOpen],
  async () => {
    if (!activeNote.value || mode.value !== 'preview') { resolvedHtml.value = ''; return }
    const masked = maskForDisplay(activeNote.value.content)
    if (activeNote.value.format === 'html') {
      resolvedHtml.value = renderHtml(masked)
      return
    }
    if (!isProjectOpen()) {
      resolvedHtml.value = renderMarkdown(masked)
      return
    }
    try {
      const notePath = activeNote.value._path || activeNote.value.id || ''
      const resolved = await resolveImageSources(masked, notePath, resolveImageUrl)
      resolvedHtml.value = renderMarkdown(resolved)
    } catch {
      resolvedHtml.value = renderMarkdown(masked)
    }
  },
  { immediate: true }
)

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

async function refreshNotes(...args) { return withActivity(() => operationImpl_refreshNotes(...args)) }
async function operationImpl_refreshNotes() {
  projectOpen.value = isProjectOpen()
  if (isProjectOpen()) {
    try {
      const files = await listProjectNotes()
      notes.value = files.map(f => ({
        id: f.path,
        _path: f.path,
        name: f.name,
        folder: f.folder || '',
        content: '',
        format: 'md',
        source: 'project',
        encrypted: false,
        modified: f.modified || Date.now(),
      }))
      // Derive folder tree from paths.
      folders.value = [...new Set(notes.value.map(n => n.folder).filter(Boolean))].sort()
    } catch (e) {
      showToast('Project listing failed: ' + e.message)
      notes.value = []
      folders.value = []
    }
  } else {
    notes.value = getAllNotes()
    folders.value = listFolders()
  }
}

async function selectNote(...args) { return withActivity(() => operationImpl_selectNote(...args)) }
async function operationImpl_selectNote(id) {
  if (dirty.value) await saveNote()
  activeId.value = id
  if (isProjectOpen()) {
    const note = notes.value.find(n => n.id === id)
    if (!note) { activeNote.value = null; return }
    try {
      const content = await readProjectFile(note._path)
      note.content = content
      note.encrypted = /encrypted:\s*true/i.test(content.split('\n').slice(0, 20).join('\n'))
      if (note.encrypted && sessionKey.value) {
        try { note.content = await decryptSecrets(note.content, sessionKey.value) } catch {}
      }
    } catch (e) {
      note.content = '# Read error\n\n' + e.message
    }
    activeNote.value = note
    project.note = note._path
    // Auto-expand every ancestor folder so the active note is visible.
    _expandAncestors(note.folder || '')
    _pushTab(note)
  } else {
    activeNote.value = getNote(id)
    _expandAncestors(activeNote.value?.folder || '')
    _pushTab(activeNote.value)
  }
  if (viewMode.value === 'kanban') mode.value = 'preview'
  dirty.value = false
}

function _expandAncestors(folder) {
  if (!folder) return
  const parts = folder.split('/').filter(Boolean)
  let acc = ''
  const next = { ...expandedFolders.value }
  for (const p of parts) {
    acc = acc ? acc + '/' + p : p
    next[acc] = true
  }
  expandedFolders.value = next
}

// ---- tab bar management --------------------------------------------------
// Every opened note lives in `openTabs`. The active note is `activeId`.
// Closing a tab: if dirty, ask to save first; if it's the last tab, clear
// the editor.

function _pushTab(note) {
  if (!note) return
  const exists = openTabs.value.find(t => t.id === note.id)
  if (exists) {
    exists.name = note.name
    exists.path = note._path || note.folder || ''
    exists.encrypted = !!note.encrypted
    return
  }
  openTabs.value.push({
    id: note.id,
    name: note.name,
    path: note._path || note.folder || '',
    encrypted: !!note.encrypted,
    dirty: false,
  })
}

function _syncTab(note) {
  const t = openTabs.value.find(t => t.id === note?.id)
  if (!t) return
  t.name = note.name
  t.path = note._path || note.folder || ''
  t.encrypted = !!note.encrypted
}

function _markTabDirty(id, isDirty) {
  const t = openTabs.value.find(t => t.id === id)
  if (t) t.dirty = isDirty
}

async function closeTab(...args) { return withActivity(() => operationImpl_closeTab(...args)) }
async function operationImpl_closeTab(id) {
  const idx = openTabs.value.findIndex(t => t.id === id)
  if (idx < 0) return
  const tab = openTabs.value[idx]
  if (tab.dirty) {
    const choice = confirm(`Save changes to "${tab.name}" before closing?`)
    if (choice) {
      // Activate the note first so saveNote() targets it.
      if (activeId.value !== id) await selectNote(id)
      await saveNote()
    }
  }
  openTabs.value.splice(idx, 1)
  if (activeId.value === id) {
    const next = openTabs.value[Math.min(idx, openTabs.value.length - 1)]
    if (next) await selectNote(next.id)
    else { activeId.value = null; activeNote.value = null }
  }
}

async function newNote(...args) { return withActivity(() => operationImpl_newNote(...args)) }
async function operationImpl_newNote() {
  const folder = currentFolder.value !== '' ? currentFolder.value : ''
  return _newNoteInFolder(folder)
}

async function newNoteInFolder(...args) { return withActivity(() => operationImpl_newNoteInFolder(...args)) }
async function operationImpl_newNoteInFolder(folder) {
  return _newNoteInFolder(folder)
}

async function _newNoteInFolder(...args) { return withActivity(() => operationImpl__newNoteInFolder(...args)) }
async function operationImpl__newNoteInFolder(folder) {
  if (isProjectOpen()) {
    try {
      let i = 1, path = joinPath(folder, 'untitled.md')
      while (notes.value.some(n => n._path === path)) {
        path = joinPath(folder, `untitled-${++i}.md`)
      }
      await writeProjectFile(path, '# Untitled\n\n')
      await refreshNotes()
      const note = notes.value.find(n => n._path === path)
      if (note) {
        activeId.value = note.id
        note.content = '# Untitled\n\n'
        activeNote.value = note
        project.note = note._path
        mode.value = 'edit'
        viewMode.value = 'list'
        // Expand the folder we just created the note in.
        if (folder) expandedFolders.value[folder] = true
        _pushTab(note)
      }
      dirty.value = false
      showToast('Created note. Rename via the title field.')
    } catch (e) {
      showToast('Create failed: ' + e.message)
    }
    return
  }
  const note = createNote('Untitled', '', false, folder)
  await refreshNotes()
  activeId.value = note.id
  activeNote.value = note
  dirty.value = false
  mode.value = 'edit'
  viewMode.value = 'list'
  _pushTab(note)
}

function toggleFolder(path) {
  expandedFolders.value = { ...expandedFolders.value, [path]: !expandedFolders.value[path] }
}

async function onDeleteNote(...args) { return withActivity(() => operationImpl_onDeleteNote(...args)) }
async function operationImpl_onDeleteNote(note) {
  if (!note) return
  if (!confirm(`Delete "${note.name}"? This cannot be undone.`)) return
  try {
    if (isProjectOpen()) {
      if (note._path) await deleteProjectFile(note._path)
    } else {
      deleteNote(note.id)
    }
    if (activeId.value === note.id) {
      activeId.value = null
      activeNote.value = null
    }
    // Remove from tabs if present.
    openTabs.value = openTabs.value.filter(t => t.id !== note.id)
    await refreshNotes()
    showToast('Note deleted.')
  } catch (e) {
    showToast('Delete failed: ' + e.message)
  }
}

function markDirty() {
  dirty.value = true
  _markTabDirty(activeId.value, true)
  _syncTab(activeNote.value)
}

function setFormat(fmt) {
  if (!activeNote.value) return
  if (activeNote.value.format === fmt) return
  activeNote.value.format = fmt
  dirty.value = true
  _markTabDirty(activeId.value, true)
}

function onContentChange() {
  dirty.value = true
  _markTabDirty(activeId.value, true)
  if (activeNote.value && !activeNote.value.encrypted && hasPlaintextSecret(activeNote.value.content)) {
    activeNote.value.encrypted = true
    _syncTab(activeNote.value)
    showToast('Encryption auto-enabled — set a master password before saving.')
  }
}

async function saveNote(...args) { return withActivity(() => operationImpl_saveNote(...args)) }
async function operationImpl_saveNote() {
  if (!activeNote.value) return
  saving.value = true
  try {
    if (activeNote.value.encrypted && hasPlaintextSecret(activeNote.value.content) && !sessionKey.value) {
      throw new Error('Введите мастер-пароль перед сохранением секретов.')
    }
    if (isProjectOpen()) {
      const oldPath = activeNote.value._path || ''
      const folder = dirname(oldPath)
      const rawName = (activeNote.value.name || 'untitled').trim() || 'untitled'
      const extension = /\.markdown$/i.test(oldPath) ? '.markdown' : '.md'
      const newName = sanitizeFileName(/\.(md|markdown)$/i.test(rawName) ? rawName : rawName + extension)
      const newPath = joinPath(folder, newName)
      let body = activeNote.value.content
      if (activeNote.value.encrypted && sessionKey.value) {
        body = await encryptSecrets(body, sessionKey.value)
        body = setFrontMatterFlag(body, 'encrypted', 'true')
      }
      await writeProjectFile(newPath, body)
      if (newPath !== oldPath && oldPath) {
        await renameWikiPage(oldPath, newPath)
        try { await deleteProjectFileSafe(oldPath) } catch {}
        activeNote.value._path = newPath
        activeNote.value.id = newPath
        project.note = newPath
      }
      activeNote.value.modified = Date.now()
      await refreshNotes()
      dirty.value = false
      _markTabDirty(activeNote.value.id, false)
      _syncTab(activeNote.value)
      showToast('Saved to project.')
      return
    }
    let storedContent = activeNote.value.content
    if (activeNote.value.encrypted && sessionKey.value) {
      storedContent = setFrontMatterFlag(await encryptSecrets(storedContent, sessionKey.value), 'encrypted', 'true')
    }
    persistNote({ ...activeNote.value, content: storedContent })
    await refreshNotes()
    dirty.value = false
    _markTabDirty(activeNote.value.id, false)
    _syncTab(activeNote.value)
    showToast('Saved.')
  } catch (e) {
    showToast('Save failed: ' + e.message)
  } finally {
    saving.value = false
  }
}

// deleteProjectFile lives in project.js; during a rename we swallow errors
// so we never lose the freshly-written new file.
async function deleteProjectFileSafe(...args) { return withActivity(() => operationImpl_deleteProjectFileSafe(...args)) }
async function operationImpl_deleteProjectFileSafe(path) {
  try { await deleteProjectFile(path) } catch { /* best effort */ }
}

// ---- save as (Ctrl-Shift-S) ---------------------------------------------
// Writes the current tab's text to a file chosen by the user via the OS
// save-as dialog. In Electron we use the native dialog (writes anywhere).
// In a browser we use the File System Access API when available, falling
// back to a plain download otherwise.

async function saveAsCurrentNote(...args) { return withActivity(() => operationImpl_saveAsCurrentNote(...args)) }
async function operationImpl_saveAsCurrentNote() {
  if (!activeNote.value) { showToast('No active note to save.'); return }
  const rawName = (activeNote.value.name || 'untitled').trim() || 'untitled'
  const defaultName = sanitizeFileName(rawName.toLowerCase().endsWith('.md') ? rawName : rawName + '.md')
  const text = activeNote.value.content || ''
  const bytes = new TextEncoder().encode(text)

  // 1) Electron — native save-as dialog.
  if (window.desktop?.saveAsDialog) {
    try {
      const saved = await window.desktop.saveAsDialog(defaultName, bytes)
      if (saved) showToast(`Saved to ${saved}`)
      else showToast('Save cancelled.')
    } catch (e) {
      showToast('Save as failed: ' + e.message)
    }
    return
  }

  // 2) Browser — File System Access API (Chromium-based browsers).
  if (typeof window.showSaveFilePicker === 'function') {
    try {
      const handle = await window.showSaveFilePicker({
        suggestedName: defaultName,
        types: [
          { description: 'Markdown', accept: { 'text/markdown': ['.md'] } },
          { description: 'Text', accept: { 'text/plain': ['.txt'] } },
        ],
      })
      const writable = await handle.createWritable()
      await writable.write(text)
      await writable.close()
      showToast(`Saved to ${handle.name}`)
    } catch (e) {
      if (e && e.name === 'AbortError') { showToast('Save cancelled.') }
      else showToast('Save as failed: ' + e.message)
    }
    return
  }

  // 3) Fallback — trigger a plain download (browser shows its save prompt).
  try {
    const blob = new Blob([text], { type: 'text/markdown' })
    const url = URL.createObjectURL(blob)
    const a = document.createElement('a')
    a.href = url
    a.download = defaultName
    document.body.appendChild(a)
    a.click()
    document.body.removeChild(a)
    setTimeout(() => URL.revokeObjectURL(url), 1000)
    showToast(`Downloaded ${defaultName}.`)
  } catch (e) {
    showToast('Save as failed: ' + e.message)
  }
}

function onKeyDown(e) {
  // Ctrl-Shift-S / Cmd-Shift-S → Save current tab as…
  if ((e.ctrlKey || e.metaKey) && e.shiftKey && (e.key === 'S' || e.key === 's')) {
    e.preventDefault()
    saveAsCurrentNote()
  }
}

// ---- image insertion -----------------------------------------------------

/** Hidden <input type=file> picker — invoked by the 🖼 toolbar button. */
function pickImage() {
  if (!activeNote.value) return
  const input = document.createElement('input')
  input.type = 'file'
  input.accept = 'image/*'
  input.onchange = async () => {
    const file = input.files && input.files[0]
    if (!file) return
    await insertImageFile(file)
  }
  input.click()
}

/** Paste handler — intercepts pasted image files (e.g. screenshots). */
function onPaste(e) {
  const items = e.clipboardData?.items
  if (!items) return
  for (const it of items) {
    if (it.kind === 'file' && it.type.startsWith('image/')) {
      e.preventDefault()
      const file = it.getAsFile()
      if (file) insertImageFile(file)
      return
    }
  }
}

async function insertImageFile(...args) { return withActivity(() => operationImpl_insertImageFile(...args)) }
async function operationImpl_insertImageFile(file) {
  if (!activeNote.value) return
  try {
    const notePath = isProjectOpen() ? (activeNote.value._path || '') : ''
    const snippet = await insertProjectImage(file, notePath)
    const ta = editorRef.value
    const text = activeNote.value.content || ''
    const start = ta ? ta.selectionStart : text.length
    const end = ta ? ta.selectionEnd : start
    const insert = snippet + (text.endsWith('\n') || text === '' ? '' : '\n')
    activeNote.value.content = text.slice(0, start) + insert + text.slice(end)
    onContentChange()
    // Persist the binary to disk in project mode so the markdown ref resolves.
    if (isProjectOpen()) await saveNote()
    showToast(`Inserted image (${formatBytes(file.size)}).`)
  } catch (e) {
    showToast('Image insert failed: ' + e.message)
  }
}

function formatBytes(n) {
  if (n < 1024) return n + ' B'
  if (n < 1048576) return (n / 1024).toFixed(1) + ' KB'
  return (n / 1048576).toFixed(1) + ' MB'
}

// ---- project lifecycle ---------------------------------------------------

async function onProjectOpened(...args) { return withActivity(() => operationImpl_onProjectOpened(...args)) }
async function operationImpl_onProjectOpened() {
  // Switching project context — drop any stale tabs from the previous mode.
  openTabs.value = []
  activeId.value = null
  activeNote.value = null
  await refreshNotes()
  if (notes.value.length > 0) await selectNote(notes.value[0].id)
}

async function onProjectClosed(...args) { return withActivity(() => operationImpl_onProjectClosed(...args)) }
async function operationImpl_onProjectClosed() {
  openTabs.value = []
  activeId.value = null
  activeNote.value = null
  await refreshNotes()
  if (notes.value.length > 0) selectNote(notes.value[0].id)
}

function onOpenYougileFromProject() {
  // "Open YouGile project" — surface the Sync dialog where users import
  // YouGile projects as notes.
  syncOpen.value = true
}

async function prepareWikiPublication() {
  try {
    if (dirty.value) { await saveNote(); if (dirty.value) return }
    await flushProfile()
    wikiOpen.value = true
  } catch (e) { showToast(e.message) }
}

// ---- burger menu dispatcher ---------------------------------------------
// Single switch-yard for every top-bar command. Export/import prompts the
// user with confirm/replace warnings before mutating localStorage.

async function onBurgerAction(...args) { return withActivity(() => operationImpl_onBurgerAction(...args)) }
async function operationImpl_onBurgerAction(name) {
  switch (name) {
    case 'toggle-theme':
      theme.value = theme.value === 'dark' ? 'light' : 'dark'
      break
    case 'view-list':
      viewMode.value = 'list'
      break
    case 'view-kanban':
      viewMode.value = 'kanban'
      break
    case 'open-project':
      projectDialogOpen.value = true
      break
    case 'file-manager':
      if (project.mode !== 'yandex') { showToast('Откройте проект на Я.Диске.'); break }
      if (dirty.value) { await saveNote(); if (dirty.value) break }
      fileManagerOpen.value = true
      break
    case 'wiki-publish':
      await prepareWikiPublication()
      break
    case 'backup':
      backupOpen.value = true
      break
    case 'sync':
      syncOpen.value = true
      break
    case 'ssh-sync':
      sshSyncOpen.value = true
      break
    case 'export-docx':
      await exportCurrentDocx()
      break
    case 'docx-template':
    case 'docx-template-copy':
    case 'docx-template-default':
      try {
        const result = await window.desktop.docxTemplate(name === 'docx-template' ? 'choose' : name === 'docx-template-copy' ? 'copy' : 'default')
        if (result) showToast('Шаблон DOCX: ' + result)
      } catch (e) { alert(e.message) }
      break
    case 'explorer-install':
    case 'explorer-remove':
      try {
        await window.desktop.explorerCommands(name === 'explorer-remove')
        showToast(name === 'explorer-remove' ? 'Команды Проводника удалены.' : 'Команды добавлены. В Windows 11: «Показать дополнительные параметры».')
      } catch (e) { alert(e.message) }
      break
    case 'save-as':
      await saveAsCurrentNote()
      break
    case 'export-settings':
      await doExport(exportSettings(), 'obsidian-settings.json')
      break
    case 'import-settings':
      await doImport('Import settings — this REPLACES the current settings.', importSettings, () => {
        // Re-read settings into reactive state.
        const s = getSettings()
        if (s.theme) theme.value = s.theme
        if (s.viewMode) viewMode.value = s.viewMode
      })
      break
    case 'export-bundle':
      await doExport(exportBundle(), 'obsidian-backup.json')
      break
    case 'import-bundle':
      await doImport('Import bundle — this REPLACES settings, vault and recent projects.', importBundle, async () => {
        // Reload everything from the freshly-written stores.
        await refreshNotes()
        if (notes.value.length > 0) selectNote(notes.value[0].id)
      })
      break
    default:
      console.warn('Unknown burger action', name)
  }
}

/** Trigger a browser download of `text` as `filename`. */
async function doExport(...args) { return withActivity(() => operationImpl_doExport(...args)) }
async function operationImpl_doExport(text, filename) {
  try {
    const blob = new Blob([text], { type: 'application/json' })
    const url = URL.createObjectURL(blob)
    const a = document.createElement('a')
    a.href = url
    a.download = filename
    document.body.appendChild(a)
    a.click()
    document.body.removeChild(a)
    setTimeout(() => URL.revokeObjectURL(url), 1000)
    showToast(`Downloaded ${filename}.`)
  } catch (e) {
    showToast('Export failed: ' + e.message)
  }
}

/** File picker → read → parse → apply. Warn before destructive imports. */
async function doImport(...args) { return withActivity(() => operationImpl_doImport(...args)) }
async function operationImpl_doImport(warning, applier, after) {
  if (!confirm(warning + ' Continue?')) return
  const input = document.createElement('input')
  input.type = 'file'
  input.accept = 'application/json,.json'
  input.onchange = async () => {
    const file = input.files && input.files[0]
    if (!file) return
    try {
      const text = await file.text()
      applier(text)
      if (after) await after()
      showToast('Imported successfully. Reload the page if anything looks off.')
    } catch (e) {
      showToast('Import failed: ' + e.message)
    }
  }
  input.click()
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

async function confirmPassword(...args) { return withActivity(() => operationImpl_confirmPassword(...args)) }
async function operationImpl_confirmPassword() {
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

onMounted(async () => {
  window.addEventListener('keydown', onKeyDown)
  if (desktopAvailable) {
    removeLaunchListener = window.desktop.onDocumentLaunch(processDocumentLaunches)
    await processDocumentLaunches()
    if (isProjectOpen()) return
  }
  // Try to reopen the last-used project (only Yandex can fully restore).
  try {
    const ok = await reopenLastProject()
    if (ok) {
      await refreshNotes()
      if (notes.value.length > 0) await selectNote(notes.value[0].id)
      return
    }
  } catch { /* ignore — fall through to vault mode */ }
  if (notes.value.length > 0) selectNote(notes.value[0].id)
})

onBeforeUnmount(() => {
  removeLaunchListener?.()
  window.removeEventListener('keydown', onKeyDown)
})
</script>

<style scoped>
.app-shell { height: 100vh; display: flex; flex-direction: column; }
.desktop-profile-switcher { padding:12px 12px 0; }
.mobile-profile-switcher { display:none; }
.profile-save-error { position:fixed; bottom:12px; left:12px; right:12px; z-index:210; background:var(--surface); border:1px solid var(--error); padding:12px; border-radius:10px; }
@media(max-width:768px) { .desktop-profile-switcher { display:none; }.mobile-profile-switcher { display:block; } }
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

/* Project root header */
.tree-root-header {
  display: flex; align-items: center; gap: 6px;
  padding: 6px 12px; border-bottom: 1px solid var(--border);
  background: var(--surface-2); font-size: 12px;
}
.tree-root-name {
  flex: 1; font-weight: 600; color: var(--on-bg);
  white-space: nowrap; overflow: hidden; text-overflow: ellipsis;
}

/* VSCode-style file tree */
.file-tree {
  border-bottom: 1px solid var(--border);
  max-height: 45%;
  overflow-y: auto;
  padding: 4px 0;
}
.tree-node {
  display: flex; align-items: center; gap: 4px;
  padding: 3px 8px 3px 0;
  cursor: pointer; font-size: 13px;
  border-left: 2px solid transparent;
  min-height: 24px;
}
.tree-node:hover { background: var(--surface-2); }
.tree-node.active {
  background: var(--surface-2);
  border-left-color: var(--primary);
}
.tree-chevron {
  display: inline-block; width: 12px; text-align: center;
  color: var(--muted); font-size: 11px; cursor: pointer;
}
.tree-chevron.static { cursor: default; }
.tree-icon { font-size: 13px; line-height: 1; }
.tree-label {
  flex: 1; white-space: nowrap; overflow: hidden; text-overflow: ellipsis;
}
.tree-count {
  font-size: 11px; color: var(--muted);
  background: var(--surface-2);
  padding: 0 6px; border-radius: 8px;
  min-width: 18px; text-align: center;
}
.root-toggle .tree-label { font-weight: 600; }
.note-list { flex: 1; overflow-y: auto; padding: 8px; }

/* Multi-note tab bar (top of editor) */
.tab-bar {
  display: flex; gap: 2px;
  padding: 4px 8px 0 8px;
  background: var(--surface);
  border-bottom: 1px solid var(--border);
  overflow-x: auto;
  scrollbar-width: thin;
}
.tab {
  display: flex; align-items: center; gap: 4px;
  padding: 6px 10px;
  background: var(--surface-2);
  border: 1px solid var(--border);
  border-bottom: none;
  border-radius: 6px 6px 0 0;
  cursor: pointer;
  font-size: 12px;
  white-space: nowrap;
  max-width: 200px;
  position: relative;
  color: var(--muted);
}
.tab:hover { background: var(--surface); color: var(--on-bg); }
.tab.active {
  background: var(--bg);
  color: var(--on-bg);
  border-bottom: 1px solid var(--bg);
  margin-bottom: -1px;           /* merge with editor below */
  z-index: 1;
}
.tab.dirty .tab-name::before {
  content: '●';
  margin-right: 4px;
  color: var(--primary);
  font-size: 10px;
}
.tab-lock { font-size: 11px; }
.tab-name {
  overflow: hidden; text-overflow: ellipsis; max-width: 140px;
}
.tab-close {
  background: transparent; border: none; color: var(--muted);
  font-size: 14px; cursor: pointer; padding: 0 4px; line-height: 1;
}
.tab-close:hover { color: var(--on-bg); background: var(--surface-2); border-radius: 3px; }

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
