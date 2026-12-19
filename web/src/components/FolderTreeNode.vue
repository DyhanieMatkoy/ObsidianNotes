<!--
  Recursive VSCode-style tree node. Renders a folder row with a
  chevron (▸/▾), folder icon, name, note count, and action buttons.
  When expanded, recurses into subfolders and lists the folder's direct notes.
  Actions unsupported by the current storage adapter are disabled with an
  explanatory tooltip provided by `capabilities`.
-->
<template>
  <div class="tree-branch" role="treeitem" :aria-expanded="isOpen">
    <!-- Folder row -->
    <div
      class="tree-node folder"
      :class="{ active: currentFolder === node.path, hover: hover }"
      :style="{ paddingLeft: 8 + depth * 14 + 'px' }"
      role="button" tabindex="0"
      :title="node.path"
      @keydown.enter.prevent="onSelectFolder"
      @keydown.space.prevent="onSelectFolder"
      @click="onSelectFolder"
      @mouseover="hover = true"
      @mouseleave="hover = false"
    >
      <button class="tree-chevron chevron-btn" :aria-label="isOpen ? 'Свернуть папку' : 'Развернуть папку'" @click.stop="toggle">{{ isOpen ? '▾' : '▸' }}</button>
      <span class="tree-icon" @click.stop="toggle">{{ isOpen ? '📂' : '📁' }}</span>
      <span class="tree-label">{{ label }}</span>
      <span v-if="node.path" class="tree-count" :title="`Заметок: ${totalNotes}, подпапок: ${totalFolders}`">{{ totalNotes }}</span>
      <div class="tree-actions" @click.stop>
        <button class="tree-action" :disabled="!can('write')" :title="actionTitle('write', 'Новая заметка здесь')" :aria-label="`Новая заметка в ${node.name}`" @click="onNewNote">＋</button>
        <button class="tree-action" :disabled="!can('createDirectory')" :title="actionTitle('createDirectory', 'Новая подпапка')" :aria-label="`Новая подпапка в ${node.name}`" @click="$emit('new-subfolder', node.path)">📁+</button>
        <button class="tree-action" :disabled="!can('move')" :title="actionTitle('move', 'Переименовать / переместить папку')" :aria-label="`Переименовать папку ${node.name}`" @click="$emit('rename-folder', node)">✎</button>
        <button class="tree-action danger" :disabled="!can('remove')" :title="actionTitle('remove', 'Удалить папку')" :aria-label="`Удалить папку ${node.name}`" @click="$emit('delete-folder', node)">🗑</button>
      </div>
    </div>

    <!-- Children: only when expanded -->
    <div v-if="isOpen">
      <!-- Notes directly in this folder (not in subfolders) -->
      <div
        v-for="note in directNotes"
        :key="note.id"
        class="tree-node file"
        :class="{ active: note.id === activeId }"
        :style="{ paddingLeft: 8 + (depth + 1) * 14 + 'px' }"
        role="button" tabindex="0"
        :title="note._path || note.name"
        @keydown.enter.prevent="$emit('select-note', note.id)"
        @keydown.space.prevent="$emit('select-note', note.id)"
        @click="$emit('select-note', note.id)"
        @mouseover="fileHover = note.id"
        @mouseleave="fileHover = null"
      >
        <span class="tree-chevron static">·</span>
        <span class="tree-icon">{{ note.encrypted ? '🔒' : '📄' }}</span>
        <span class="tree-label">{{ note.name }}</span>
        <div class="tree-actions" :class="{ always: fileHover === note.id }" @click.stop>
          <button class="tree-action" :disabled="!can('move')" :title="actionTitle('move', 'Переименовать / переместить заметку')" :aria-label="`Переименовать заметку ${note.name}`" @click="$emit('rename-note', note)">✎</button>
          <button class="tree-action danger" :disabled="!can('remove')" :title="actionTitle('remove', 'Удалить заметку')" :aria-label="`Удалить заметку ${note.name}`" @click="$emit('delete-note', note)">🗑</button>
        </div>
      </div>

      <!-- Subfolder recursion -->
      <FolderTreeNode
        v-for="child in node.children"
        :key="child.path"
        :node="child"
        :depth="depth + 1"
        :current-folder="currentFolder"
        :active-id="activeId"
        :notes-by-folder="notesByFolder"
        :expanded="expanded"
        :capabilities="capabilities"
        @toggle-folder="$emit('toggle-folder', $event)"
        @select-folder="$emit('select-folder', $event)"
        @select-note="$emit('select-note', $event)"
        @new-note-here="$emit('new-note-here', $event)"
        @new-subfolder="$emit('new-subfolder', $event)"
        @rename-note="$emit('rename-note', $event)"
        @delete-note="$emit('delete-note', $event)"
        @rename-folder="$emit('rename-folder', $event)"
        @delete-folder="$emit('delete-folder', $event)"
      />

      <div
        v-if="isOpen && directNotes.length === 0 && (!node.children || node.children.length === 0)"
        class="tree-node empty-folder"
        :style="{ paddingLeft: 8 + (depth + 1) * 14 + 'px' }"
      >пусто</div>
    </div>
  </div>
</template>

<script setup>
import { ref, computed } from 'vue'

const props = defineProps({
  node: { type: Object, required: true },      // { name, path, children: [] }
  depth: { type: Number, default: 0 },
  currentFolder: { type: String, default: '' },
  activeId: { type: [String, Number], default: null },
  notesByFolder: { type: Object, default: () => ({}) },  // folderPath -> note[]
  expanded: { type: Object, default: () => ({}) },       // folderPath -> boolean
  capabilities: { type: Object, default: () => ({}) },
})

const emit = defineEmits([
  'toggle-folder', 'select-folder', 'select-note',
  'new-note-here', 'new-subfolder', 'rename-note', 'delete-note',
  'rename-folder', 'delete-folder',
])

const hover = ref(false)
const fileHover = ref(null)

const isOpen = computed(() => !!props.expanded[props.node.path])
const label = computed(() => props.node.name)
const directNotes = computed(() => props.notesByFolder[props.node.path] || [])
const totalNotes = computed(() => {
  const count = (n) => {
    let total = (props.notesByFolder[n.path] || []).length
    for (const c of n.children || []) total += count(c)
    return total
  }
  return count(props.node)
})
const totalFolders = computed(() => {
  const count = (n) => {
    let total = 0
    for (const c of n.children || []) total += 1 + count(c)
    return total
  }
  return count(props.node)
})

function can(name) {
  return props.capabilities ? props.capabilities[name] !== false : true
}
function actionTitle(name, fallback) {
  if (can(name)) return fallback
  const reason = props.capabilities?.notes?.[name]
    || props.capabilities?.limitations?.find?.(l => l.key === name)?.text
  return reason || 'Операция не поддерживается этим хранилищем'
}
function toggle() { emit('toggle-folder', props.node.path) }
function onSelectFolder() { emit('select-folder', props.node.path) }
function onNewNote() { emit('new-note-here', props.node.path) }
</script>

<style scoped>
.tree-branch { user-select: none; }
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
.tree-node.file.active { border-left-color: var(--primary); }
.tree-node.empty-folder { color: var(--muted); font-size: 11px; cursor: default; font-style: italic; }
.tree-chevron {
  display: inline-block; width: 16px; text-align: center;
  color: var(--muted); font-size: 11px; cursor: pointer;
}
.chevron-btn { border: 0; background: transparent; padding: 0; height: 20px; }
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
.tree-actions { display: flex; gap: 2px; margin-left: 4px; opacity: 0.55; }
.tree-node:hover .tree-actions, .tree-actions.always, .tree-actions:focus-within { opacity: 1; }
.tree-action {
  background: transparent; border: none; color: var(--muted);
  font-size: 12px; padding: 0 3px; cursor: pointer; line-height: 1;
  border-radius: 3px;
}
.tree-action:hover:not(:disabled) { color: var(--on-bg); background: var(--surface); }
.tree-action:disabled { opacity: 0.35; cursor: not-allowed; }
.tree-action.danger:hover:not(:disabled) { color: var(--error); }
</style>
