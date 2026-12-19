<template>
  <div class="modal-overlay" @click.self="!busy && $emit('close')"><div class="modal manager">
    <header class="header"><h3>Файлы проекта</h3><button class="icon" title="Закрыть" aria-label="Закрыть" :disabled="busy" @click="$emit('close')">&#xE74D;</button></header>
    <div class="toolbar" role="toolbar" aria-label="Команды файлового менеджера">
      <button class="icon" title="Назад (Alt+↑)" aria-label="Назад" :disabled="busy || !current" @click="up">&#xE74A;</button>
      <button class="icon" title="Обновить (Ctrl+R)" aria-label="Обновить" :disabled="busy" @click="refresh">&#xE72C;</button>
      <button class="icon" :title="actionTitle('createDirectory', 'Новая папка (F7)')" aria-label="Новая папка" :disabled="busy || !can('createDirectory')" @click="mkdir">&#xE8F4;</button>
      <button class="icon" :title="actionTitle('write', 'Загрузить')" aria-label="Загрузить" :disabled="busy || !can('write')" @click="uploadInput.click()">&#xE898;</button><input ref="uploadInput" hidden type="file" multiple @change="upload" />
      <button class="icon" title="Скачать выбранный файл" aria-label="Скачать" :disabled="busy || selectedItems.length !== 1 || selectedItems[0]?.kind === 'directory'" @click="download(selectedItems[0])">&#xE896;</button>
      <button class="icon" :title="actionTitle('move', 'Переименовать (F2)')" aria-label="Переименовать" :disabled="busy || !can('move') || selectedItems.length !== 1" @click="rename">&#xE8AC;</button>
      <button class="icon" :title="actionTitle('move', 'Переместить (F6)')" aria-label="Переместить" :disabled="busy || !can('move') || !selectedItems.length" @click="transfer(false)">&#xE8DE;</button>
      <button class="icon" :title="actionTitle('copy', 'Копировать (F5)')" aria-label="Копировать" :disabled="busy || !can('copy') || !selectedItems.length" @click="transfer(true)">&#xE8C8;</button>
      <button class="icon danger" :title="actionTitle('remove', 'Удалить (Delete)')" aria-label="Удалить" :disabled="busy || !can('remove') || !selectedItems.length" @click="remove">&#xE74D;</button>
      <span class="count">Выбрано: {{ selectedItems.length }}</span>
    </div>
    <div class="address" :title="address">{{ address }}</div>
    <div v-if="permissionNeeded" class="permission" role="alert">
      <span>Нет доступа к папке проекта: разрешение отозвано или требует подтверждения.</span>
      <button class="btn-primary btn-sm" @click="grantPermission">Разрешить доступ</button>
    </div>
    <p v-if="!can('move')" class="limit" role="note">{{ capabilityReason('move') }}</p>
    <div class="panes" @keydown="onKey">
      <aside role="tree" aria-label="Папки проекта"><button class="tree-root" :class="{active: !current}" @click="navigate('')">📁 {{ project.rootName }}</button><FileTree :nodes="tree" :current="current" :expanded="expanded" @navigate="navigate" @toggle="toggle" /></aside>
      <section class="listing" tabindex="0" aria-label="Файлы текущей папки">
        <div class="columns"><span>Имя</span><span>Тип</span><span>Изменён</span></div>
        <div v-if="current" class="row parent" @dblclick="up">📁 ..</div>
        <div v-for="(item,index) in entries" :key="item.path" class="row" :class="{selected:selected.includes(item.path)}" @click="select(item,index,$event)" @dblclick="open(item)" :title="item.path">
          <span class="name">{{ item.kind === 'directory' ? '📁' : item.kind === 'note' ? '📄' : '📎' }} {{ item.name }}</span><span>{{ kindLabel(item) }}</span><span>{{ item.modified ? new Date(item.modified).toLocaleDateString('ru') : '' }}</span>
        </div><p v-if="!entries.length" class="muted">Папка пуста.</p>
      </section>
    </div>
    <p class="hint">Ctrl — выбор нескольких файлов, Shift — диапазон. Двойной щелчок открывает папку или скачивает файл. Перемещение и переименование обновляют ссылки в заметках. После переноса опубликуйте вики повторно.</p>
    <p v-if="message" role="status" class="status" :class="{ error: hasError }">{{ message }}</p>
  </div></div>
</template>
<script setup>
import { ref, computed, onMounted } from 'vue'
import {
  project, getProjectCapabilities, getAdapter, listProjectEntries,
  createProjectDirectory, copyProjectEntry, removeProjectEntry,
  readProjectBinary, writeProjectBinary,
  requestProjectPermission,
} from '../project.js'
import { planProjectMoves, executeProjectMoves, describePlanIssues } from '../treeActions.js'
import { assertValidName, assertValidPath, basename, dirname, buildTree, requireCapability } from '../tree.js'
import FileTree from './FileTree.vue'

const emit = defineEmits(['close', 'changed'])
const current = ref(''), all = ref([]), expanded = ref({}), selected = ref([]), busy = ref(false), message = ref(''), hasError = ref(false), uploadInput = ref(null)
const permissionNeeded = ref(false)
let anchor = 0

const join = (...p) => p.filter(Boolean).join('/')
const capabilities = computed(() => { void project.mode; void project.rootPath; return getProjectCapabilities() || {} })
const address = computed(() => {
  const rootLabel = project.mode === 'yandex' ? project.rootPath : project.rootName
  return rootLabel + (current.value ? '/' + current.value : '')
})
function can(name) {
  const value = capabilities.value?.[name]
  return value !== false && value !== 'unsupported'
}
function capabilityReason(name) {
  return capabilities.value?.notes?.[name]
    || capabilities.value?.limitations?.find?.(l => l.key === name)?.text
    || 'Операция не поддерживается этим хранилищем.'
}
function actionTitle(name, fallback) {
  return can(name) ? fallback : capabilityReason(name)
}
function platform() {
  if (project.mode === 'yandex') return 'yandex'
  if (window.desktop?.isElectron) return (window.desktop.platform || 'win32') === 'win32' ? 'windows' : 'generic'
  return 'generic'
}
function validateName(name, label = 'Имя') {
  try { assertValidName(name, { platform: platform() }) }
  catch (e) { throw new Error(`${label}: ${e.message}`) }
  return name
}
function validatePath(path) {
  try { assertValidPath(path, { allowRoot: false }) }
  catch (e) { throw new Error(e.message) }
  return path
}

const entries = computed(() => {
  const prefix = current.value ? current.value + '/' : ''
  return all.value
    .filter(item => {
      if (!item.path.startsWith(prefix)) return false
      const rest = item.path.slice(prefix.length)
      return rest && !rest.includes('/')
    })
    .sort((a, b) => a.kind === b.kind ? a.name.localeCompare(b.name) : a.kind === 'directory' ? -1 : b.kind === 'directory' ? 1 : a.name.localeCompare(b.name))
})
const selectedItems = computed(() => all.value.filter(e => selected.value.includes(e.path)))
const tree = computed(() => buildTree(all.value.filter(e => e.kind === 'directory')))
function kindLabel(item) {
  return item.kind === 'directory' ? 'Папка' : item.kind === 'note' ? 'Заметка' : 'Файл'
}

async function load() {
  try {
    all.value = await listProjectEntries()
    const exists = current.value === '' || all.value.some(e => e.path === current.value && e.kind === 'directory')
    if (!exists) current.value = ''
    selected.value = selected.value.filter(path => all.value.some(e => e.path === path))
    permissionNeeded.value = false
  } catch (e) {
    if (e?.code === 'PERMISSION_DENIED' || /разрешен|permission|отозван/i.test(e?.message || '')) {
      permissionNeeded.value = true
      all.value = []
    }
    throw e
  }
}

async function action(fn, changed = false) {
  if (busy.value) return
  busy.value = true; message.value = ''; hasError.value = false
  let ok = false
  try {
    const result = await fn()
    ok = true
    await load()
    if (changed) emit('changed')
    if (typeof result === 'string' && result) message.value = result
  } catch (e) {
    hasError.value = true
    message.value = e.message || String(e)
    if (changed || !ok) {
      // Refresh after every error so the user sees the real state, including
      // partial changes or revoked permissions.
      try { await load(); if (changed) emit('changed') } catch (loadError) {
        message.value += '\n' + (loadError.message || String(loadError))
      }
    }
  } finally {
    busy.value = false
  }
}

function refresh() { return action(async () => {}) }

async function grantPermission() {
  busy.value = true; message.value = ''; hasError.value = false
  try {
    const state = await requestProjectPermission()
    if (state !== 'granted') throw new Error('Доступ не выдан. Нажмите кнопку ещё раз и подтвердите запрос браузера.')
    await load()
    emit('changed')
  } catch (e) {
    hasError.value = true; message.value = e.message
  } finally { busy.value = false }
}

function navigate(path) {
  current.value = path
  selected.value = []
  const parts = path.split('/').filter(Boolean)
  const next = { ...expanded.value }
  for (let i = 1; i <= parts.length; i++) next[parts.slice(0, i).join('/')] = true
  expanded.value = next
  refresh()
}
function toggle(path) { expanded.value = { ...expanded.value, [path]: !expanded.value[path] } }
function up() { navigate(dirname(current.value)) }

function select(item, index, event) {
  if (event.shiftKey) {
    const range = entries.value.slice(Math.min(anchor, index), Math.max(anchor, index) + 1).map(x => x.path)
    selected.value = event.ctrlKey || event.metaKey ? [...new Set([...selected.value, ...range])] : range
  } else if (event.ctrlKey || event.metaKey) {
    selected.value = selected.value.includes(item.path) ? selected.value.filter(x => x !== item.path) : [...selected.value, item.path]
    anchor = index
  } else { selected.value = [item.path]; anchor = index }
}
function open(item) { if (item.kind === 'directory') navigate(item.path); else download(item) }

function download(item) {
  if (!item) return
  action(async () => {
    const bytes = await readProjectBinary(item.path)
    const url = URL.createObjectURL(new Blob([bytes]))
    const a = document.createElement('a'); a.href = url; a.download = item.name; a.click()
    setTimeout(() => URL.revokeObjectURL(url), 1000)
  })
}

function mkdir() {
  if (!can('createDirectory')) { message.value = capabilityReason('createDirectory'); hasError.value = true; return }
  const name = prompt('Имя новой папки:')
  if (name === null) return
  try { validateName(name, 'Имя папки') } catch (e) { message.value = e.message; hasError.value = true; return }
  action(() => createProjectDirectory(join(current.value, name)), true)
}

async function moveEntries(moves) {
  const prepared = await planProjectMoves(moves)
  await executeProjectMoves(prepared.plan, prepared.wiki, prepared.adapter)
  return prepared.plan
}

function rename() {
  const item = selectedItems.value[0]
  if (!item) return
  if (!can('move')) { message.value = capabilityReason('move'); hasError.value = true; return }
  const name = prompt('Новое имя:', item.name)
  if (name === null || name === item.name) return
  try { validateName(name) } catch (e) { message.value = e.message; hasError.value = true; return }
  const to = join(dirname(item.path), name)
  action(async () => {
    const plan = await moveEntries([{ from: item.path, to, dir: item.kind === 'directory' }])
    selected.value = []
    const issues = describePlanIssues(plan)
    return ['Переименование завершено.' + (plan.ambiguousLinks.length ? ' Неоднозначные ссылки не изменены.' : ''), ...issues].join('\n')
  }, true)
}

function transfer(copy) {
  const picked = [...selectedItems.value]
  if (!picked.length) return
  const capability = copy ? 'copy' : 'move'
  if (!can(capability)) { message.value = capabilityReason(capability); hasError.value = true; return }
  const target = prompt(`Папка назначения внутри проекта (пусто — корень):`, current.value)
  if (target === null) return
  const rawParts = target.split('/').filter(Boolean)
  let destination = ''
  try {
    if (rawParts.length) {
      for (const part of rawParts) validateName(part, 'Путь назначения')
      destination = validatePath(rawParts.join('/'))
    }
  } catch (e) { message.value = e.message; hasError.value = true; return }
  if (destination && !all.value.some(x => x.kind === 'directory' && x.path.toLowerCase() === destination.toLowerCase())) {
    message.value = 'Папка назначения не найдена'; hasError.value = true; return
  }
  let moves
  try {
    moves = picked.map(item => {
      const parts = item.path.split('/')
      const name = parts.pop()
      const sourceDir = parts.join('/')
      if (sourceDir === destination) throw new Error(`Объект «${item.name}» уже находится в этой папке.`)
      if (item.kind === 'directory' && (destination === item.path || destination.startsWith(item.path + '/'))) {
        throw new Error(`Нельзя перенести или скопировать папку «${item.path}» внутрь неё самой.`)
      }
      return { from: item.path, to: join(destination, name), dir: item.kind === 'directory' }
    })
  } catch (e) {
    message.value = e.message
    hasError.value = true
    return
  }
  if (copy) {
    action(async () => {
      for (const m of moves) {
        if (all.value.some(e => e.path.toLowerCase() === m.to.toLowerCase())) {
          throw new Error(`Объект уже существует: «${m.to}». Перезапись запрещена.`)
        }
      }
      for (const m of moves) await copyProjectEntry(m.from, m.to)
      selected.value = []
    }, true)
  } else {
    action(async () => {
      const plan = await moveEntries(moves)
      selected.value = []
      const issues = describePlanIssues(plan)
      return ['Перемещение завершено. Для обновления опубликованной вики выполните публикацию повторно.',
        plan.ambiguousLinks.length ? 'Неоднозначные ссылки не изменены.' : '', ...issues].filter(Boolean).join('\n')
    }, true)
  }
}

function remove() {
  const items = [...selectedItems.value]
  if (!items.length) return
  if (!can('remove')) { message.value = capabilityReason('remove'); hasError.value = true; return }
  let warning = `Удалить выбранные объекты (${items.length})?`
  const nonEmptyInfo = []
  for (const item of items) {
    if (item.kind !== 'directory') continue
    const childCount = all.value.filter(e => e.path.startsWith(item.path + '/')).length
    if (childCount > 0) nonEmptyInfo.push(`«${item.path}» (${childCount} вложенных объектов)`)
  }
  if (nonEmptyInfo.length) {
    warning = `Внимание: непустые папки будут удалены со всем содержимым:\n${nonEmptyInfo.join('\n')}\n\n${warning}`
  }
  if (!confirm(warning)) return
  action(async () => {
    const failures = []
    for (const item of items) {
      try {
        await removeProjectEntry(item.path, { recursive: item.kind === 'directory' })
      } catch (e) {
        failures.push(`${item.path}: ${e.message}`)
        break
      }
    }
    selected.value = []
    if (failures.length) throw new Error('Удаление остановлено: ' + failures.join('; '))
  }, true)
}

function upload(event) {
  const files = [...event.target.files]
  event.target.value = ''
  if (!files.length) return
  if (!can('write')) { message.value = capabilityReason('write'); hasError.value = true; return }
  action(async () => {
    for (const file of files) {
      const name = validateName(file.name, 'Имя файла')
      const path = join(current.value, name)
      if (all.value.some(e => e.path.toLowerCase() === path.toLowerCase())) {
        throw new Error(`Файл «${name}» уже существует.`)
      }
      await writeProjectBinary(path, new Uint8Array(await file.arrayBuffer()))
    }
  }, true)
}

function onKey(e) {
  if (e.target.tagName === 'INPUT') return
  if (e.ctrlKey && e.key.toLowerCase() === 'r') { e.preventDefault(); refresh() }
  else if (e.ctrlKey && e.key.toLowerCase() === 'a') { e.preventDefault(); selected.value = entries.value.map(x => x.path) }
  else if (e.key === 'F2') { e.preventDefault(); if (selectedItems.value.length === 1) rename() }
  else if (e.key === 'F6') { e.preventDefault(); transfer(false) }
  else if (e.key === 'F5') { e.preventDefault(); transfer(true) }
  else if (e.key === 'F7') { e.preventDefault(); mkdir() }
  else if (e.key === 'Delete') { e.preventDefault(); remove() }
  else if (e.altKey && e.key === 'ArrowUp') { e.preventDefault(); up() }
  else if (e.key === 'Enter' && selectedItems.value.length === 1) { e.preventDefault(); open(selectedItems.value[0]) }
}
onMounted(refresh)
</script>
<style scoped>
.manager{width:min(1200px,96vw);max-width:1200px;height:min(800px,92vh);display:flex;flex-direction:column;overflow:hidden}.header,.toolbar{display:flex;align-items:center;gap:4px}.header h3{flex:1}.icon{font-family:'Segoe MDL2 Assets','Segoe UI Symbol',sans-serif;font-size:21px;line-height:1;width:40px;height:38px;padding:4px}.icon:disabled{opacity:.35;cursor:not-allowed}.count{margin-left:auto;font-size:12px}.toolbar{flex-wrap:wrap;padding:6px 0}.address{padding:8px;background:var(--surface-2);overflow:hidden;text-overflow:ellipsis;white-space:nowrap}.permission{display:flex;align-items:center;gap:8px;justify-content:space-between;padding:8px;margin:6px 0;border:1px solid var(--warning,#b58900);border-radius:6px}.limit{font-size:12px;color:var(--muted);margin:4px 0}.panes{display:grid;grid-template-columns:230px minmax(0,1fr);flex:1;min-height:180px;border:1px solid var(--border)}aside{overflow:auto;border-right:1px solid var(--border);padding:4px}.tree-root{width:100%;text-align:left;border:0;background:transparent}.tree-root.active,.row.selected{background:var(--surface-2)}.listing{overflow:auto;outline-offset:-2px}.columns,.row{display:grid;grid-template-columns:minmax(150px,1fr) 90px 105px;gap:8px;padding:6px 9px}.columns{position:sticky;top:0;background:var(--surface);font-size:12px}.row{cursor:default;border-bottom:1px solid var(--border)}.row span{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}.hint{font-size:12px;margin:8px 0}.status{white-space:pre-wrap;overflow-wrap:anywhere}.status.error{color:var(--error)}@media(max-width:700px){.panes{grid-template-columns:140px minmax(0,1fr)}.columns,.row{grid-template-columns:minmax(100px,1fr) 65px}.columns span:last-child,.row span:last-child{display:none}}
</style>
