<!--
  YouGile sync conflict resolver modal.

  Shown when sync detects both-sides-changed notes. For each conflict the
  user picks one of:
    · keep-local   — push the local version to YouGile (overwrites remote)
    · keep-remote  — overwrite local with the YouGile version
    · merge        — edit a combined view; the result is pushed AND saved
                     locally
    · skip         — leave unresolved; both sides stay diverged until next sync

  The "Apply to all" row sets a default policy that pre-fills every pending
  conflict. The merge editor is a plain textarea — no fancy diff UI, just
  local on the left, remote on the right, and the editable merged buffer.

  On "Apply resolutions", emits `resolved` with an array of
    { noteId, action: 'push'|'pull'|'skip'|'merge', mergedContent? }
  in the same order as the incoming conflicts list.
-->
<template>
  <div class="modal-overlay conflict-overlay">
    <div class="modal conflict-modal">
      <div class="conflict-header">
        <h3>⚠ Sync conflicts ({{ conflicts.length }})</h3>
        <span class="muted small">
          Both the local note and the {{ remoteLabel }} version changed since the
          last sync. Pick what to do for each.
        </span>
      </div>

      <!-- Apply-to-all -->
      <div class="bulk-row">
        <span>Apply to all pending:</span>
        <button class="btn-sm" @click="applyAll('push')">↑ Keep local</button>
        <button class="btn-sm" @click="applyAll('pull')">↓ Keep remote</button>
        <button class="btn-sm" @click="applyAll('skip')">○ Skip all</button>
        <span class="muted small" style="margin-left:auto">
          Resolved: {{ resolvedCount }} / {{ conflicts.length }}
        </span>
      </div>

      <!-- Conflict cards -->
      <div class="conflict-list">
        <div v-for="(c, i) in conflicts" :key="c.noteId" class="conflict-card">
          <div class="conflict-card-header">
            <span class="conflict-name">{{ c.noteName }}</span>
            <span class="muted small">{{ c.noteFolder || '(root)' }}</span>
            <span v-if="decisions[i]" class="badge resolved">{{ label(decisions[i]) }}</span>
          </div>

          <div class="diff-grid">
            <div class="diff-pane">
              <div class="diff-pane-header">
                <span>Local</span>
                <button class="btn-sm" @click="setMerge(i, c.localContent)" title="Copy to merge buffer">→</button>
              </div>
              <pre class="diff-body">{{ c.localContent || '(empty)' }}</pre>
            </div>
            <div class="diff-pane">
              <div class="diff-pane-header">
                <span>{{ remoteLabel }}</span>
                <button class="btn-sm" @click="setMerge(i, c.remoteContent)" title="Copy to merge buffer">→</button>
              </div>
              <pre class="diff-body">{{ c.remoteContent || '(empty)' }}</pre>
            </div>
          </div>

          <!-- Merge editor (only when action === 'merge') -->
          <div v-if="decisions[i]?.action === 'merge'" class="merge-row">
            <div class="merge-header">
              <span>Merged result</span>
              <span class="muted small">will be saved locally AND pushed to YouGile</span>
            </div>
            <textarea v-model="decisions[i].mergedContent" class="merge-editor"
                      :placeholder="'Edit the merged content here…'"></textarea>
          </div>

          <div class="actions-row">
            <button class="btn-sm" :class="{ active: decisions[i]?.action === 'push' }"
                    @click="setDecision(i, 'push')">↑ Keep local</button>
            <button class="btn-sm" :class="{ active: decisions[i]?.action === 'pull' }"
                    @click="setDecision(i, 'pull')">↓ Keep remote</button>
            <button class="btn-sm" :class="{ active: decisions[i]?.action === 'merge' }"
                    @click="setDecision(i, 'merge')">Merge…</button>
            <button class="btn-sm" :class="{ active: decisions[i]?.action === 'skip' }"
                    @click="setDecision(i, 'skip')">Skip</button>
            <span v-if="decisions[i]?.backup" class="muted small" style="margin-left:auto">
              backup saved
            </span>
          </div>
        </div>
      </div>

      <div class="footer">
        <span v-if="!allResolved" class="muted small">
          {{ conflicts.length - resolvedCount }} unresolved
        </span>
        <button @click="$emit('cancel')" class="btn-sm">Cancel sync</button>
        <button @click="apply" class="btn-primary" :disabled="resolvedCount === 0">
          Apply {{ resolvedCount }} resolution{{ resolvedCount === 1 ? '' : 's' }}
        </button>
      </div>
    </div>
  </div>
</template>

<script setup>
import { ref, computed, reactive } from 'vue'

const props = defineProps({
  // [{ noteId, noteName, noteFolder, localContent, remoteContent, taskId }]
  conflicts: { type: Array, required: true },
  // What to call the remote side in the UI ("YouGile", "Server", …).
  remoteLabel: { type: String, default: 'YouGile' },
})
const emit = defineEmits(['resolved', 'cancel'])

// decisions[i] = { action: 'push'|'pull'|'merge'|'skip', mergedContent?, backup? }
// null means "not yet decided".
const decisions = reactive(props.conflicts.map(() => null))

const resolvedCount = computed(() => decisions.filter(Boolean).length)
const allResolved = computed(() => decisions.every(Boolean))

function setDecision(i, action) {
  const c = props.conflicts[i]
  // For "merge", pre-fill with the local content (user typically wants to
  // patch the remote additions in). For "pull", we don't need a backup
  // because the user has just seen the local version in the diff.
  if (action === 'merge') {
    decisions[i] = {
      action,
      mergedContent: decisions[i]?.mergedContent ?? c.localContent,
      backup: false,
    }
  } else {
    decisions[i] = { action, backup: false }
  }
}

function setMerge(i, content) {
  if (!decisions[i] || decisions[i].action !== 'merge') {
    decisions[i] = { action: 'merge', mergedContent: content, backup: false }
  } else {
    decisions[i].mergedContent = content
  }
}

function applyAll(action) {
  for (let i = 0; i < props.conflicts.length; i++) {
    // Don't override already-decided merges (the user typed something).
    if (decisions[i]?.action === 'merge' && decisions[i].mergedContent) continue
    setDecision(i, action)
  }
}

function label(d) {
  if (!d) return ''
  return {
    push: '↑ local',
    pull: '↓ remote',
    merge: 'merge',
    skip: 'skip',
  }[d.action] || d.action
}

function apply() {
  // Build the final resolution list, defaulting unresolved to 'skip'.
  const out = props.conflicts.map((c, i) => {
    const d = decisions[i] || { action: 'skip' }
    return {
      noteId: c.noteId,
      taskId: c.taskId,
      action: d.action,
      mergedContent: d.action === 'merge' ? (d.mergedContent ?? '') : undefined,
    }
  })
  emit('resolved', out)
}
</script>

<style scoped>
.conflict-overlay { align-items: flex-start; padding-top: 40px; }
.conflict-modal {
  width: min(1100px, 96vw);
  max-height: 90vh;
  display: flex; flex-direction: column;
  overflow: hidden;
}
.conflict-header { padding: 16px 20px; border-bottom: 1px solid var(--border); }
.conflict-header h3 { margin: 0 0 4px 0; }

.bulk-row {
  display: flex; gap: 8px; align-items: center;
  padding: 10px 20px;
  background: var(--surface-2);
  border-bottom: 1px solid var(--border);
  font-size: 13px;
}

.conflict-list { flex: 1; overflow-y: auto; padding: 12px 20px; }
.conflict-card {
  background: var(--surface-2);
  border: 1px solid var(--border);
  border-radius: 8px;
  padding: 12px;
  margin-bottom: 12px;
}
.conflict-card-header {
  display: flex; gap: 10px; align-items: baseline;
  margin-bottom: 10px;
}
.conflict-name { font-weight: 600; }
.badge.resolved {
  margin-left: auto;
  background: var(--primary-dim); color: #fff;
  padding: 2px 8px; border-radius: 4px; font-size: 11px;
}

.diff-grid {
  display: grid; grid-template-columns: 1fr 1fr; gap: 8px;
}
.diff-pane {
  background: var(--surface); border: 1px solid var(--border);
  border-radius: 6px; overflow: hidden;
  display: flex; flex-direction: column;
}
.diff-pane-header {
  display: flex; justify-content: space-between; align-items: center;
  padding: 6px 10px;
  background: var(--surface-2);
  font-size: 12px; color: var(--muted);
  border-bottom: 1px solid var(--border);
}
.diff-body {
  margin: 0; padding: 10px;
  font-family: ui-monospace, Menlo, Consolas, monospace;
  font-size: 12px; line-height: 1.45;
  white-space: pre-wrap; word-break: break-word;
  max-height: 240px; overflow-y: auto;
  color: var(--on-bg);
}

.merge-row { margin-top: 10px; }
.merge-header {
  display: flex; gap: 8px; align-items: baseline;
  font-size: 12px; margin-bottom: 4px;
}
.merge-editor {
  width: 100%; min-height: 160px;
  font-family: ui-monospace, Menlo, Consolas, monospace;
  font-size: 12px;
  padding: 10px; border-radius: 6px;
  background: var(--surface);
}

.actions-row {
  display: flex; gap: 6px; align-items: center;
  margin-top: 10px;
}
.btn-sm.active {
  background: var(--primary); color: #1e1e2e; font-weight: 600;
}

.footer {
  display: flex; gap: 10px; align-items: center; justify-content: flex-end;
  padding: 12px 20px; border-top: 1px solid var(--border);
  background: var(--surface);
}
.muted { color: var(--muted); }
.small { font-size: 12px; }
</style>
