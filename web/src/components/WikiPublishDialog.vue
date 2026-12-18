<template>
  <div class="modal-overlay" @click.self="!busy && $emit('close')">
    <div class="modal wiki-publish">
      <h3>Вики проекта на Я.Диске</h3>
      <p class="muted small">Выберите страницы для заказчика. Опубликованные тексты и изображения доступны любому, у кого есть ссылка. Значения pass: скрываются. Обновление сохраняет адреса страниц.</p>
      <p v-if="loading">Загрузка настроек…</p>
      <template v-else-if="state">
        <label>Название вики<input v-model="state.title" :disabled="busy" maxlength="200" /></label>
        <label>Адрес веб-приложения<input v-model="state.viewerUrl" :disabled="busy" placeholder="https://example.com/wiki/" /></label>
        <label>OAuth-токен Я.Диска<input v-model="token" type="password" :disabled="busy" autocomplete="off" placeholder="Используется подключённый аккаунт Я.Диска" /></label>
        <label>Папка публикации на Я.Диске<input v-model="state.publicationFolder" :disabled="busy || !!state.remotePath" placeholder="ObsidianNotesWiki" /></label>
        <p class="muted small">Публичная копия: {{ state.publicationFolder || 'ObsidianNotesWiki' }}/{{ state.id }}/. После первой публикации папка закрепляется за ссылкой.</p>
        <div class="wiki-tools">
          <button :disabled="busy" @click="selected = eligible.map(n => n.key)">Выбрать все</button>
          <button :disabled="busy" @click="selected = []">Снять выбор</button>
          <span>{{ selected.length }} из {{ eligible.length }}</span>
        </div>
        <div class="wiki-pages">
          <label v-for="note in eligible" :key="note.key" class="wiki-page">
            <input v-model="selected" :value="note.key" type="checkbox" :disabled="busy" />
            <span>{{ note.title }}</span>
            <button v-if="state.publicUrl && state.pages[note.key] && state.selected?.includes(note.key)" :disabled="busy" @click.prevent="copyPage(note.key)">Ссылка</button>
          </label>
          <p v-if="!eligible.length" class="muted">В проекте нет страниц Markdown.</p>
        </div>
        <p v-if="state.publishedAt" class="muted small">Последняя публикация: {{ new Date(state.publishedAt).toLocaleString() }}</p>
        <div class="wiki-tools">
          <button class="btn-primary" :disabled="busy || !selected.length || !token.trim()" @click="publish">{{ busy ? 'Подождите…' : state.publicUrl ? 'Обновить публикацию' : 'Опубликовать выбранное' }}</button>
          <button v-if="state.publicUrl" :disabled="busy" @click="copyPage()">Ссылка на вики</button>
          <button v-if="state.publicUrl" :disabled="busy" @click="revoke">Закрыть доступ</button>
        </div>
        <input v-if="lastLink" :value="lastLink" readonly aria-label="Ссылка для отправки" @focus="$event.target.select()" />
      </template>
      <p v-if="message" role="status" class="wiki-status">{{ message }}</p>
      <div style="text-align:right;margin-top:12px"><button :disabled="busy" @click="$emit('close')">Закрыть</button></div>
    </div>
  </div>
</template>
<script setup>
import { ref, computed, onMounted } from 'vue'
import { getSettings, saveSettings, getNote } from '../storage.js'
import { project, isProjectOpen, getAdapter, readProjectFile } from '../project.js'
import { loadWikiState, saveWikiState } from '../wikiState.js'
import { publishWiki, unpublishWiki, pageAddress } from '../wiki.js'
import * as disk from '../yandex.js'
import { withActivity } from '../activity.js'
import { flushProfile } from '../profiles.js'

const props = defineProps({ notes: { type: Array, required: true } })
defineEmits(['close'])
const state = ref(null), selected = ref([]), loading = ref(true), busy = ref(false), message = ref(''), lastLink = ref('')
const token = ref(project.yandexToken || getSettings().ydToken || '')
const eligible = computed(() => props.notes.filter(n => n.format !== 'html').map(n => ({ key: n._path || n.id, title: n.name || 'Без названия' })))
onMounted(async () => {
  try {
    state.value = await loadWikiState()
    selected.value = (state.value.selected || []).filter(key => eligible.value.some(n => n.key === key))
  } catch (e) { message.value = e.message }
  finally { loading.value = false }
})
async function operation(action) {
  if (busy.value) return
  busy.value = true
  message.value = ''
  try { await withActivity(action) } catch (e) { message.value = 'Ошибка: ' + e.message }
  finally { busy.value = false }
}
async function persist(value) { await saveWikiState(value); await flushProfile() }
function publish() {
  return operation(async () => {
    const notes = []
    for (const note of eligible.value.filter(n => selected.value.includes(n.key))) {
      notes.push({ ...note, content: isProjectOpen() ? await readProjectFile(note.key) : getNote(note.key)?.content || '' })
    }
    await publishWiki({ state: state.value, notes, token: token.value.trim(), disk, saveState: persist,
      readBinary: getAdapter()?.readBinary, progress: text => { message.value = text } })
    if (project.mode !== 'yandex') { saveSettings({ ...getSettings(), ydToken: token.value.trim() }); await flushProfile() }
    message.value = 'Вики опубликована. Скопируйте ссылку на нужную страницу и отправьте в WhatsApp.'
    lastLink.value = pageAddress(state.value)
  })
}
function revoke() {
  return operation(async () => {
    await unpublishWiki({ state: state.value, token: token.value.trim(), disk, saveState: persist })
    lastLink.value = ''
    message.value = 'Публичный доступ закрыт. Исходники и копия на вашем Я.Диске сохранены.'
  })
}
async function copyPage(key) {
  lastLink.value = pageAddress(state.value, key ? state.value.pages[key]?.id : null)
  try { await navigator.clipboard.writeText(lastLink.value); message.value = 'Ссылка скопирована.' }
  catch { message.value = 'Выделите ссылку в поле и скопируйте её.' }
}
</script>
<style scoped>
.wiki-publish { max-width:760px; max-height:90vh; overflow:auto; }
.wiki-publish > label { display:block; margin-top:12px; font-size:13px; }
.wiki-publish input:not([type=checkbox]) { width:100%; margin-top:5px; }
.wiki-publish p { margin:12px 0; line-height:1.5; }
.wiki-tools { display:flex; flex-wrap:wrap; gap:8px; align-items:center; margin:12px 0; }
.wiki-pages { max-height:32vh; overflow:auto; border:1px solid var(--border); border-radius:6px; }
.wiki-page { display:flex; gap:10px; align-items:center; padding:9px 12px; border-bottom:1px solid var(--border); }
.wiki-page span { flex:1; overflow-wrap:anywhere; }
.wiki-page input { width:auto; }
.wiki-status { white-space:pre-wrap; overflow-wrap:anywhere; }
</style>
