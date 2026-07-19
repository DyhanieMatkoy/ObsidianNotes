<!--
  Recursive VSCode-style tree node. Renders a folder row with a
  chevron (▸/▾), folder icon, name, count, and inline actions.
  When expanded, recurses into subfolders and lists the folder's
  direct markdown files.
-->
<template>
  <div class="tree-branch">
    <!-- Folder row -->
    <div
      class="tree-node folder"
      :class="{ active: currentFolder === node.path, hover: hover }"
      :style="{ paddingLeft: 8 + depth * 14 + 'px' }"
      @click="onSelectFolder"
      @mouseover="hover = true"
      @mouseleave="hover = false"
    >
      <span class="tree-chevron" @click.stop="toggle">{{ isOpen ? '▾' : '▸' }}</span>
      <span class="tree-icon" @click.stop="toggle">{{ isOpen ? '📂' : '📁' }}</span>
      <span class="tree-label" :title="node.path">{{ label }}</span>
      <span class="tree-count">{{ totalNotes }}</span>
      <div v-if="hover" class="tree-actions" @click.stop>
        <button class="tree-action" @click="onNewNote" title="New note here">＋</button>
        <button class="tree-action" @click="toggle" title="Expand / collapse">⋯</button>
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
        @click="$emit('select-note', note.id)"
        @mouseover="fileHover = note.id"
        @mouseleave="fileHover = null"
        :title="note._path || note.name"
      >
        <span class="tree-chevron static">·</span>
        <span class="tree-icon">{{ note.encrypted ? '🔒' : '📄' }}</span>
        <span class="tree-label">{{ note.name }}</span>
        <div v-if="fileHover === note.id" class="tree-actions" @click.stop>
          <button class="tree-action danger" @click="$emit('delete-note', note)" title="Delete">🗑</button>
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
        @toggle-folder="$emit('toggle-folder', $event)"
        @select-folder="$emit('select-folder', $event)"
        @select-note="$emit('select-note', $event)"
        @new-note-here="$emit('new-note-here', $event)"
        @delete-note="$emit('delete-note', $event)"
      />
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
})

const emit = defineEmits([
  'toggle-folder', 'select-folder', 'select-note',
  'new-note-here', 'delete-note',
])

const hover = ref(false)
const fileHover = ref(null)

const isOpen = computed(() => !!props.expanded[props.node.path])
const label = computed(() => props.node.name)
const directNotes = computed(() => props.notesByFolder[props.node.path] || [])
const totalNotes = computed(() => {
  // Recursive count of notes in this folder + all descendants.
  const count = (n) => {
    let total = (props.notesByFolder[n.path] || []).length
    for (const c of n.children || []) total += count(c)
    return total
  }
  return count(props.node)
})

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
.tree-actions { display: flex; gap: 2px; margin-left: 4px; }
.tree-action {
  background: transparent; border: none; color: var(--muted);
  font-size: 13px; padding: 0 4px; cursor: pointer; line-height: 1;
}
.tree-action:hover { color: var(--on-bg); }
.tree-action.danger:hover { color: var(--error); }
</style>
