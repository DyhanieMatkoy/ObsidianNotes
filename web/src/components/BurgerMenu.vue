<template>
  <div ref="rootRef" class="burger-wrap" @keydown.esc.stop="closeMenu">
    <button ref="trigger" class="btn-sm burger-btn" :aria-expanded="open" aria-controls="main-menu" aria-label="Главное меню" @click="open = !open">☰ <span>Меню</span></button>
    <div v-if="open" id="main-menu" class="burger-menu" aria-label="Главное меню">
      <header><strong>Меню</strong><small>{{ projectOpen ? project.rootName : 'Личные заметки' }}</small></header>
      <section><h2>Проект и заметки</h2>
        <button class="item" @click="run('open-project')"><span class="icon">📂</span><span><b>Открыть проект</b><small>Папка на компьютере или Яндекс Диске</small></span></button>
        <button class="item" @click="run('file-manager')"><span class="icon">📁</span><span><b>Файлы проекта</b><small>{{ projectOpen ? 'Папки и файлы активного проекта' : 'Откройте локальную папку или проект на Яндекс Диске' }}</small></span></button>
        <button class="item" @click="run('save-as')"><span class="icon">💾</span><span><b>Сохранить заметку как файл</b><small>Создать копию текущей заметки · Ctrl Shift S</small></span></button>
      </section>
      <section><h2>Получить заметки</h2>
        <button class="item" @click="run('backup')"><span class="icon">☁</span><span><b>Восстановить с Яндекс Диска</b><small>Из резервной копии личных заметок</small></span></button>
        <button class="item" @click="run('sync')"><span class="icon">⟳</span><span><b>Получить из YouGile</b><small>Синхронизация выбранного хранилища</small></span></button>
        <button class="item" @click="run('import-bundle')"><span class="icon">⇩</span><span><b>Восстановить из файла</b><small>Настройки и личные заметки</small></span></button>
      </section>
      <section><h2>Отправить заказчику</h2>
        <button v-if="desktopAvailable" class="item" @click="run('export-docx')"><span class="icon">▤</span><span><b>Создать документ Word</b><small>Экспорт заметки в DOCX</small></span></button>
        <button class="item" @click="run('wiki-publish')"><span class="icon">↗</span><span><b>Опубликовать вики</b><small>Получить ссылки на страницы</small></span></button>
      </section>
      <section><h2>Дополнительно</h2>
        <details><summary><span class="icon">☁</span><span><b>Синхронизация и копии</b><small>Яндекс Диск, YouGile и сервер</small></span></summary><div class="subitems">
          <button @click="run('backup')">Резервная копия на Яндекс Диске…</button><button @click="run('sync')">Синхронизация с YouGile…</button><button @click="run('ssh-sync')">Синхронизация со своим сервером…</button><button @click="run('export-bundle')">Сохранить резервную копию в файл…</button><button @click="run('import-bundle')">Восстановить из файла…</button>
        </div></details>
        <details><summary><span class="icon">◐</span><span><b>Внешний вид</b><small>{{ theme === 'dark' ? 'Тёмная' : 'Светлая' }} тема · {{ viewMode === 'kanban' ? 'доска' : 'список' }}</small></span></summary><div class="subitems">
          <button @click="run('toggle-theme')">{{ theme === 'dark' ? 'Включить светлую тему' : 'Включить тёмную тему' }}</button><button @click="run('view-list')">Список заметок <span v-if="viewMode === 'list'">✓</span></button><button @click="run('view-kanban')">Доска заметок <span v-if="viewMode === 'kanban'">✓</span></button>
        </div></details>
        <details v-if="desktopAvailable"><summary><span class="icon">⚙</span><span><b>Word и Проводник</b><small>Шаблон документа и команды Windows</small></span></summary><div class="subitems">
          <button @click="run('docx-template')">Выбрать шаблон Word…</button><button @click="run('docx-template-copy')">Сохранить стандартный шаблон…</button><button @click="run('docx-template-default')">Вернуть стандартный шаблон</button><button @click="run('explorer-install')">Добавить / обновить команды Проводника</button><button @click="run('explorer-remove')">Удалить команды Проводника</button>
        </div></details>
        <details><summary><span class="icon">⚙</span><span><b>Перенос настроек</b><small>Сохранить или загрузить настройки</small></span></summary><div class="subitems"><button @click="run('export-settings')">Сохранить настройки в файл…</button><button @click="run('import-settings')">Загрузить настройки из файла…</button></div></details>
      </section>
    </div>
  </div>
</template>
<script setup>
import { ref, onMounted, onBeforeUnmount, nextTick } from 'vue'
import { project } from '../project.js'
defineProps({ theme: { type: String, default: 'dark' }, viewMode: { type: String, default: 'list' }, projectOpen: { type: Boolean, default: false } })
const emit = defineEmits(['action'])
const desktopAvailable = !!window.desktop?.exportDocx
const open = ref(false), rootRef = ref(null), trigger = ref(null)
function run(name) { emit('action', name); open.value = false }
function closeMenu() { if (open.value) { open.value = false; nextTick(() => trigger.value?.focus()) } }
function outside(event) { if (rootRef.value && !rootRef.value.contains(event.target)) open.value = false }
onMounted(() => document.addEventListener('mousedown', outside))
onBeforeUnmount(() => document.removeEventListener('mousedown', outside))
</script>
<style scoped>
.burger-wrap{position:relative;display:inline-block}.burger-btn{font-size:14px;padding:7px 10px}.burger-menu{position:absolute;top:calc(100% + 6px);right:0;width:min(380px,calc(100vw - 20px));max-height:calc(100vh - 70px);overflow-y:auto;background:var(--surface);border:1px solid var(--border);border-radius:10px;box-shadow:0 12px 35px #0004;z-index:50;padding:8px;overscroll-behavior:contain}header{display:flex;justify-content:space-between;align-items:center;gap:12px;padding:6px 8px 10px}header strong{font-size:16px}header small{color:var(--muted);max-width:60%;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}section{border-top:1px solid var(--border);padding:4px 0}h2{color:var(--muted);font-size:11px;letter-spacing:.04em;text-transform:uppercase;margin:8px 8px 4px}.item,summary{display:flex;align-items:center;gap:10px;text-align:left;width:100%;background:transparent;border:0;border-radius:6px;padding:8px;color:var(--on-bg);cursor:pointer;font:inherit}.item:hover,summary:hover,.subitems button:hover{background:var(--surface-2)}.item b,summary b{display:block;font-size:13px;font-weight:600;line-height:1.3}.item small,summary small{display:block;color:var(--muted);font-size:11px;line-height:1.35;margin-top:2px}.icon{width:24px;flex-shrink:0;text-align:center;font-size:16px}summary{list-style:none}summary::-webkit-details-marker{display:none}summary::after{content:'›';margin-left:auto;color:var(--muted);font-size:19px}details[open] summary::after{content:'⌄'}.subitems{padding:0 0 5px 34px}.subitems button{display:block;text-align:left;width:100%;padding:8px;border:0;border-radius:5px;background:transparent;color:var(--on-bg);font-size:12px;line-height:1.35;cursor:pointer}.subitems button span{float:right;color:var(--primary)}button:focus-visible,summary:focus-visible{outline:2px solid var(--primary);outline-offset:-2px}@media(max-width:480px){.burger-btn span{display:none}.burger-menu{max-height:calc(100dvh - 60px)}}
</style>
