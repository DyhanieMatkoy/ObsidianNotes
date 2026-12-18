<template>
  <div class="modal-overlay" @click.self="!busy && $emit('close')"><div class="modal manager">
    <h3>Файлы проекта на Я.Диске</h3>
    <p class="muted small">{{ root }}{{ current ? '/' + current : '' }}</p>
    <div class="actions"><button :disabled="busy || !current" @click="up">↑ Назад</button><button :disabled="busy" @click="refresh">Обновить</button><button :disabled="busy" @click="mkdir">Новая папка</button><label class="upload">Загрузить<input type="file" multiple :disabled="busy" @change="upload" /></label></div>
    <div class="listing"><div v-for="item in entries" :key="item.name" class="row">
      <button class="name" :disabled="busy" @click="open(item)">{{ item.type === 'dir' ? '📁' : '📄' }} {{ item.name }}</button>
      <span class="muted small">{{ item.type === 'file' ? size(item.size) : '' }}</span>
      <button :disabled="busy" @click="rename(item)">Переименовать</button><button :disabled="busy" @click="transfer(item, false)">Переместить</button><button :disabled="busy" @click="transfer(item, true)">Копировать</button><button :disabled="busy" @click="remove(item)">Удалить</button>
    </div><p v-if="!entries.length" class="muted">Папка пуста.</p></div>
    <p class="muted small">Пути в Markdown при перемещении не меняются автоматически. Для сохранения постоянных ссылок вики переименовывайте опубликованные заметки в редакторе.</p>
    <p role="status">{{ message }}</p><div style="text-align:right"><button :disabled="busy" @click="$emit('close')">Готово</button></div>
  </div></div>
</template>
<script setup>
import { ref, onMounted } from 'vue'
import * as disk from '../yandex.js'
import { project } from '../project.js'
const emit = defineEmits(['close', 'changed'])
const root = project.rootPath.replace(/^\/+|\/+$/g, ''), token = project.yandexToken
const current = ref(''), entries = ref([]), busy = ref(false), message = ref('')
const join = (...p) => p.filter(Boolean).join('/')
const full = name => join(root, current.value, name)
const valid = name => name && name !== '.' && name !== '..' && !/[\\/:]/.test(name)
const size = n => n < 1024 ? `${n || 0} Б` : `${Math.round(n / 1024)} КБ`
async function load() { entries.value = (await disk.listDirectory(token, full(''))).filter(x => x.name !== '.obsidian-notes-wiki.json').sort((a,b) => (a.type === b.type ? a.name.localeCompare(b.name) : a.type === 'dir' ? -1 : 1)) }
async function action(fn, changed = false) { if (busy.value) return; busy.value = true; message.value = ''; try { await fn(); await load(); if (changed) emit('changed') } catch(e) { message.value = e.message } finally { busy.value = false } }
function refresh() { return action(async () => {}) }
function up() { current.value = current.value.split('/').slice(0,-1).join('/'); refresh() }
function open(item) { if (item.type === 'dir') { current.value = join(current.value, item.name); refresh() } else action(async () => { const bytes = await disk.downloadFile(token, full(item.name)); const url = URL.createObjectURL(new Blob([bytes])); const a = document.createElement('a'); a.href = url; a.download = item.name; a.click(); setTimeout(() => URL.revokeObjectURL(url), 1000) }) }
function mkdir() { const name = prompt('Имя новой папки:'); if (name === null) return; if (!valid(name)) { message.value = 'Некорректное имя папки'; return } action(() => disk.createDirectory(token, full(name)), true) }
function guarded(item) { if (item.type === 'dir' || /\.(md|markdown)$/i.test(item.name)) { message.value = 'Для сохранения ссылок перемещение и переименование заметок и папок пока выполняйте в редакторе.'; return true } return false }
function rename(item) { if (guarded(item)) return; const name = prompt('Новое имя:', item.name); if (name === null || name === item.name) return; if (!valid(name)) { message.value = 'Некорректное имя'; return } action(() => disk.transferResource(token, full(item.name), full(name)), true) }
function transfer(item, copy) { if (!copy && guarded(item)) return; const target = prompt('Папка назначения внутри проекта (пусто — корень):', current.value); if (target === null) return; const parts = target.split('/').filter(Boolean); if (parts.some(p => !valid(p))) { message.value = 'Некорректный путь'; return } action(() => disk.transferResource(token, full(item.name), join(root, ...parts, item.name), copy), true) }
function remove(item) { if (!confirm(`Удалить «${item.name}»?`)) return; action(() => disk.deletePath(token, full(item.name)), true) }
function upload(event) { const files = [...event.target.files]; event.target.value = ''; action(async () => { for (const file of files) { if (entries.value.some(e => e.name === file.name)) throw new Error(`Файл «${file.name}» уже существует.`); await disk.uploadFile(token, full(file.name), file) } }, true) }
onMounted(refresh)
</script>
<style scoped>
.manager{max-width:950px;max-height:90vh;overflow:auto}.actions,.row{display:flex;gap:7px;align-items:center;flex-wrap:wrap;margin:8px 0}.listing{max-height:55vh;overflow:auto}.row{padding:7px;border-bottom:1px solid var(--border)}.name{flex:1;text-align:left;overflow-wrap:anywhere;min-width:160px}.upload{border:1px solid var(--border);border-radius:5px;padding:5px 9px;cursor:pointer}.upload input{display:none}
</style>
