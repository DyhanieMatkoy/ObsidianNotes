<template>
  <div v-for="node in nodes" :key="node.path" role="treeitem" :aria-expanded="expanded[node.path] || false">
    <div class="tree-row" :class="{ active: current === node.path }" :style="{ paddingLeft: (depth * 15 + 3) + 'px' }">
      <button class="expander" :aria-label="expanded[node.path] ? 'Свернуть' : 'Развернуть'" @click="$emit('toggle', node.path)">{{ expanded[node.path] ? '▾' : '▸' }}</button>
      <button class="folder" @click="$emit('navigate', node.path)">📁 {{ node.name }}</button>
    </div>
    <FileTree v-if="expanded[node.path] && node.children.length" :nodes="node.children" :current="current" :expanded="expanded" :depth="depth+1" @navigate="$emit('navigate', $event)" @toggle="$emit('toggle', $event)" />
  </div>
</template>
<script setup>
defineProps({ nodes: Array, current: String, expanded: Object, depth: { type: Number, default: 0 } })
defineEmits(['navigate', 'toggle'])
</script>
<style scoped>
.tree-row{display:flex;align-items:center;min-width:0}.tree-row.active{background:var(--surface-2)}.expander,.folder{border:0;background:transparent;color:inherit;padding:5px;text-align:left}.expander{width:24px}.folder{flex:1;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
</style>
