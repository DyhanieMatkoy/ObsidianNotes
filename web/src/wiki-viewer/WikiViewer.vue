<template>
  <header><span class="brand">Вики проекта</span><strong>{{ bundle?.title || 'Документы для заказчика' }}</strong></header>
  <main v-if="error" class="notice" role="alert"><h1>Не удалось открыть вики</h1><p>{{ error }}</p><button @click="load">Повторить</button></main>
  <main v-else-if="loading" class="notice" role="status">Загрузка проекта…</main>
  <main v-else-if="!bundle" class="notice"><h1>Вики проекта</h1><p>Откройте ссылку, которую вам отправили.</p></main>
  <div v-else class="layout">
    <aside><label>Найти страницу<input v-model="search" placeholder="Название страницы" /></label><nav aria-label="Страницы проекта"><a v-for="item in filtered" :key="item.id" :href="'#page=' + item.id" :class="{ active: item.id === page?.id }">{{ item.title }}</a></nav></aside>
    <main class="paper">
      <template v-if="page"><div class="page-tools"><span>Обновлено {{ new Date(bundle.publishedAt).toLocaleDateString('ru') }}</span><button @click="copy">{{ copied ? 'Скопировано' : 'Скопировать ссылку' }}</button></div><h1>{{ page.title }}</h1><article v-html="html"></article></template>
      <template v-else><h1>Страница недоступна</h1><p>Владелец мог убрать её из публикации. Выберите страницу в оглавлении.</p></template>
    </main>
  </div>
</template>
<script setup>
import { ref, computed, onMounted, onBeforeUnmount } from 'vue'
import DOMPurify from 'dompurify'
import { pageHtml, validBundle } from './content.js'
const bundle = ref(null), loading = ref(false), error = ref(''), search = ref(''), hash = ref(location.hash), copied = ref(false)
const filtered = computed(() => bundle.value?.pages.filter(p => p.title.toLocaleLowerCase().includes(search.value.toLocaleLowerCase())) || [])
const page = computed(() => {
  const id = new URLSearchParams(hash.value.slice(1)).get('page')
  return id ? bundle.value?.pages.find(p => p.id === id) : bundle.value?.pages[0]
})
const html = computed(() => page.value ? DOMPurify.sanitize(pageHtml(page.value, bundle.value.assets), {
  FORBID_TAGS: ['style', 'form', 'input', 'iframe', 'object', 'embed', 'svg', 'math'],
  FORBID_ATTR: ['style', 'srcset'],
}) : '')
function changePage() { hash.value = location.hash; copied.value = false; window.scrollTo(0, 0) }
async function load() {
  const project = new URLSearchParams(location.search).get('project')
  if (!project) return
  loading.value = true; error.value = ''
  try {
    const response = await fetch('/wiki/api/project?key=' + encodeURIComponent(project), { cache: 'no-store' })
    if (!response.ok) throw new Error(response.status === 404 ? 'Публикация закрыта или удалена.' : 'Сервис временно недоступен. Попробуйте позже.')
    const data = await response.json()
    if (!validBundle(data)) throw new Error('Неизвестный формат публикации.')
    bundle.value = data
    document.title = data.title + ' — Вики'
  } catch (e) { error.value = e.message }
  finally { loading.value = false }
}
async function copy() { try { await navigator.clipboard.writeText(location.href.split('#')[0] + '#page=' + page.value.id); copied.value = true } catch { alert('Скопируйте адрес страницы из адресной строки браузера.') } }
onMounted(() => { addEventListener('hashchange', changePage); load() })
onBeforeUnmount(() => removeEventListener('hashchange', changePage))
</script>
