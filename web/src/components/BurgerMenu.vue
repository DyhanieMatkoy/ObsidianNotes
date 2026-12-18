<!--
  Hamburger (burger) menu for the top-right of the top bar. Consolidates
  all the global commands that used to be a row of small buttons:
    · Theme toggle
    · View mode (list / kanban)
    · Project (open / save / close)
    · Backup (Yandex Disk)
    · Sync (YouGile)
    · Sync (self-hosted server over HTTPS/SFTP)
    · Import / Export settings (new)
  Plus a quick link to import/export everything as a bundle.
-->
<template>
  <div class="burger-wrap" ref="rootRef">
    <button
      class="btn-sm burger-btn"
      :class="{ active: open }"
      @click="open = !open"
      :title="open ? 'Close menu' : 'Open menu'"
      aria-label="Menu"
    >☰</button>

    <transition name="burger-pop">
      <div v-if="open" class="burger-menu" role="menu">
        <!-- Active state line (shows project / view at a glance) -->
        <div class="burger-header">
          <span v-if="projectOpen" class="burger-context">
            {{ project.mode === 'yandex' ? '☁' : '📁' }} {{ project.rootName }}
          </span>
          <span class="burger-context">{{ viewMode === 'kanban' ? '▦ Kanban' : '☰ List' }}</span>
          <span class="burger-context">{{ theme === 'dark' ? '☾ Dark' : '☀ Light' }}</span>
        </div>

        <div class="burger-section">
          <button class="burger-item" @click="run('toggle-theme')">
            <span class="ic">{{ theme === 'dark' ? '☀' : '☾' }}</span>
            <span>{{ theme === 'dark' ? 'Light theme' : 'Dark theme' }}</span>
          </button>
          <button class="burger-item" @click="run('view-list')">
            <span class="ic">☰</span><span>List view</span>
            <span v-if="viewMode === 'list'" class="check">✓</span>
          </button>
          <button class="burger-item" @click="run('view-kanban')">
            <span class="ic">▦</span><span>Kanban view</span>
            <span v-if="viewMode === 'kanban'" class="check">✓</span>
          </button>
        </div>

        <div class="burger-section">
          <button class="burger-item" @click="run('open-project')">
            <span class="ic">📂</span><span>Project…</span>
            <span v-if="projectOpen" class="check">●</span>
          </button>
          <button class="burger-item" @click="run('file-manager')"><span class="ic">📁</span><span>Файлы проекта…</span></button>
          <button class="burger-item" @click="run('wiki-publish')">
            <span class="ic">↗</span><span>Опубликовать вики…</span>
          </button>
          <button class="burger-item" @click="run('backup')">
            <span class="ic">☁</span><span>Backup (Yandex Disk)</span>
          </button>
          <button class="burger-item" @click="run('sync')">
            <span class="ic">⟳</span><span>Sync (YouGile)</span>
          </button>
          <button class="burger-item" @click="run('ssh-sync')">
            <span class="ic">⇅</span><span>Sync (server / SSH)</span>
          </button>
          <button class="burger-item" @click="run('save-as')">
            <span class="ic">💾</span><span>Save current note as…</span>
            <span class="kbd">Ctrl Shift S</span>
          </button>
        </div>

        <div v-if="desktopAvailable" class="burger-section">
          <button class="burger-item" @click="run('export-docx')">Экспорт в DOCX…</button>
          <button class="burger-item" @click="run('docx-template')">Выбрать шаблон DOCX…</button>
          <button class="burger-item" @click="run('docx-template-copy')">Сохранить стандартный шаблон…</button>
          <button class="burger-item" @click="run('docx-template-default')">Вернуть стандартный шаблон</button>
          <button class="burger-item" @click="run('explorer-install')">Добавить команды Проводника</button>
          <button class="burger-item" @click="run('explorer-remove')">Удалить команды Проводника</button>
        </div>

        <div class="burger-section">
          <button class="burger-item" @click="run('export-settings')">
            <span class="ic">⬇</span><span>Export settings…</span>
          </button>
          <button class="burger-item" @click="run('import-settings')">
            <span class="ic">⬆</span><span>Import settings…</span>
          </button>
        </div>

        <div class="burger-section">
          <button class="burger-item" @click="run('export-bundle')">
            <span class="ic">⬇</span><span>Export everything (backup file)…</span>
          </button>
          <button class="burger-item" @click="run('import-bundle')">
            <span class="ic">⬆</span><span>Import everything (restore)…</span>
          </button>
        </div>
      </div>
    </transition>
  </div>
</template>

<script setup>
import { ref, onMounted, onBeforeUnmount } from 'vue'
import { project } from '../project.js'

defineProps({
  theme:   { type: String, default: 'dark' },
  viewMode:{ type: String, default: 'list' },
  projectOpen: { type: Boolean, default: false },
})
const emit = defineEmits([
  'action',  // generic action name (string) — App.vue switches on it
])

const desktopAvailable = !!window.desktop?.exportDocx
const open = ref(false)
const rootRef = ref(null)

function run(name) {
  emit('action', name)
  open.value = false
}

// Close on outside click / Escape.
function onClickOutside(e) {
  if (rootRef.value && !rootRef.value.contains(e.target)) open.value = false
}
function onKey(e) { if (e.key === 'Escape') open.value = false }
onMounted(() => {
  document.addEventListener('mousedown', onClickOutside)
  document.addEventListener('keydown', onKey)
})
onBeforeUnmount(() => {
  document.removeEventListener('mousedown', onClickOutside)
  document.removeEventListener('keydown', onKey)
})
</script>

<style scoped>
.burger-wrap { position: relative; display: inline-block; }
.burger-btn { font-size: 16px; padding: 4px 10px; line-height: 1; }
.burger-btn.active { background: var(--surface-2); color: var(--on-bg); }

.burger-menu {
  position: absolute; top: calc(100% + 4px); right: 0;
  min-width: 280px;
  background: var(--surface);
  border: 1px solid var(--border);
  border-radius: 8px;
  box-shadow: 0 8px 32px rgba(0,0,0,0.25);
  z-index: 50;
  padding: 4px 0;
  user-select: none;
}

.burger-header {
  display: flex; gap: 8px; flex-wrap: wrap;
  padding: 8px 12px;
  border-bottom: 1px solid var(--border);
  font-size: 11px; color: var(--muted);
}
.burger-context {
  background: var(--surface-2);
  padding: 2px 6px; border-radius: 4px;
}

.burger-section { padding: 4px 0; border-bottom: 1px solid var(--border); }
.burger-section:last-child { border-bottom: none; }

.burger-item {
  display: flex; align-items: center; gap: 10px;
  width: 100%; text-align: left;
  padding: 8px 12px;
  background: transparent; border: none; color: var(--on-bg);
  font-size: 13px; cursor: pointer; line-height: 1;
}
.burger-item:hover { background: var(--surface-2); }
.burger-item .ic { width: 18px; text-align: center; }
.burger-item .check { margin-left: auto; color: var(--primary); }
.burger-item .kbd {
  margin-left: auto;
  font-size: 10px; color: var(--muted);
  background: var(--surface-2);
  padding: 1px 6px; border-radius: 4px;
  border: 1px solid var(--border);
}

/* Pop animation */
.burger-pop-enter-active, .burger-pop-leave-active {
  transition: transform 0.12s ease, opacity 0.12s ease;
  transform-origin: top right;
}
.burger-pop-enter-from, .burger-pop-leave-to {
  transform: scale(0.95) translateY(-4px);
  opacity: 0;
}
</style>
