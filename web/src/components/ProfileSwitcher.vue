<template>
  <div class="profile-switcher">
    <button ref="trigger" class="profile-trigger" @click="openPanel" aria-haspopup="dialog" :aria-expanded="open" aria-label="Переключить профиль или аккаунт">
      <span class="profile-avatar">{{ current.name.slice(0, 1).toUpperCase() }}</span>
      <span class="profile-trigger-text"><strong>{{ current.name }}</strong><small>Профиль и аккаунты</small></span>
      <span aria-hidden="true">⌄</span>
    </button>
    <Teleport to="body">
      <div v-if="open" class="switcher-backdrop" :data-theme="getSettings().theme || 'dark'" @click.self="closePanel" @keydown.esc.stop.prevent="closePanel" @keydown.tab="trapFocus">
        <section ref="panel" class="switcher-panel" role="dialog" aria-modal="true" aria-labelledby="switcher-title" tabindex="-1">
          <div class="sheet-grip" aria-hidden="true"></div>
          <header><div><h2 id="switcher-title">Профиль и аккаунты</h2><p>Ваше пространство для заметок</p></div><button @click="closePanel" aria-label="Закрыть" :disabled="busy">×</button></header>
          <div class="switcher-content">
            <h3>Профили <span>Отдельные заметки и настройки</span></h3>
            <button v-for="item in profilesState.items" :key="item.id" class="switcher-row" :class="{ selected: item.id === current.id }" :disabled="busy" @click="chooseProfile(item)">
              <span class="profile-avatar">{{ item.name.slice(0, 1).toUpperCase() }}</span>
              <span class="row-label"><strong>{{ item.name }}</strong><small :title="item.path">{{ item.path }}</small></span>
              <span v-if="item.id === current.id" class="selected-check" aria-label="Текущий профиль">✓</span>
            </button>
            <form v-if="adding" class="profile-create" @submit.prevent="addProfile">
              <label for="profile-name">Название нового профиля</label>
              <input id="profile-name" ref="nameInput" v-model="name" maxlength="80" placeholder="Например, Работа" :disabled="busy" />
              <div><button type="button" @click="adding = false" :disabled="busy">Отмена</button><button class="btn-primary" :disabled="busy || !name.trim()">Создать</button></div>
            </form>
            <button v-else class="add-row" @click="startAdding" :disabled="busy">＋ Создать профиль</button>
            <h3 class="accounts-heading">Аккаунты сервисов <span>В профиле «{{ current.name }}»</span></h3>
            <section v-for="service in SERVICES" :key="service.id" class="service-section" :aria-label="service.name">
              <h4><span class="service-icon">{{ service.icon }}</span>{{ service.name }}</h4>
              <p v-if="!groups[service.id]?.items.length" class="no-accounts">Нет сохранённых аккаунтов</p>
              <div v-for="account in groups[service.id]?.items || []" :key="account.id" class="account-line">
                <button class="switcher-row" :class="{ selected: groups[service.id].activeId === account.id }" :disabled="busy" @click="chooseAccount(service.id, account.id)">
                  <span class="account-dot"></span><span class="row-label"><strong>{{ account.name }}</strong><small>{{ groups[service.id].activeId === account.id ? 'Активный аккаунт' : 'Вход сохранён' }}</small></span>
                  <span v-if="groups[service.id].activeId === account.id" class="selected-check" aria-label="Активный аккаунт">✓</span>
                </button>
                <button class="rename-account" :disabled="busy" @click="renameAccount(service.id, account)" :aria-label="'Переименовать ' + account.name">✎</button>
              </div>
              <button class="add-row" :disabled="busy" @click="addAccount(service.id)">＋ Добавить аккаунт</button>
            </section>
            <p v-if="error" class="switcher-error" role="alert">{{ error }}</p>
            <p class="switcher-footnote">Аккаунты используют заметки текущего профиля. При смене профиля мастер-пароль нужно ввести заново.</p>
          </div>
        </section>
      </div>
    </Teleport>
  </div>
</template>

<script setup>
import { ref, computed, nextTick } from 'vue'
import { profilesState, createProfile, switchProfile, flushProfile } from '../profiles.js'
import { SERVICES, selectAccount } from '../accounts.js'
import { getSettings, saveSettings } from '../storage.js'
const props = defineProps({ beforeChange: { type: Function, required: true } })
const emit = defineEmits(['changed', 'connect'])
const open = ref(false), busy = ref(false), adding = ref(false), name = ref(''), error = ref('')
const panel = ref(null), trigger = ref(null), nameInput = ref(null), groups = ref({})
const current = computed(() => profilesState.items.find(p => p.id === profilesState.activeId) || { name: 'Основной' })
async function openPanel() {
  saveSettings(getSettings())
  groups.value = getSettings().serviceAccounts || {}
  error.value = ''; open.value = true
  await nextTick(); panel.value?.focus()
}
function closePanel() { if (!busy.value) { open.value = false; nextTick(() => trigger.value?.focus()) } }
function trapFocus(event) {
  const elements = [...panel.value.querySelectorAll('button:not(:disabled),input:not(:disabled)')]
  if (!elements.length) { event.preventDefault(); return }
  const first = elements[0], last = elements.at(-1)
  if (event.shiftKey && (document.activeElement === first || document.activeElement === panel.value)) { event.preventDefault(); last.focus() }
  else if (!event.shiftKey && (document.activeElement === last || document.activeElement === panel.value)) { event.preventDefault(); first.focus() }
}
async function perform(action) {
  if (busy.value) return
  busy.value = true; error.value = ''
  try {
    await props.beforeChange()
    await action()
  } catch (e) { error.value = e.message }
  finally { busy.value = false }
}
async function chooseProfile(item) {
  if (item.id === current.value.id) { closePanel(); return }
  await perform(async () => { await switchProfile(item.id); open.value = false; emit('changed') })
}
async function startAdding() { adding.value = true; name.value = ''; await nextTick(); nameInput.value?.focus() }
async function addProfile() {
  await perform(async () => {
    const item = await createProfile(name.value)
    await switchProfile(item.id)
    open.value = false; emit('changed')
  })
}
async function chooseAccount(service, id) {
  if (groups.value[service]?.activeId === id) { closePanel(); return }
  await perform(async () => {
    saveSettings(selectAccount(getSettings(), service, id)); await flushProfile()
    open.value = false; emit('changed')
  })
}
async function addAccount(service) {
  await perform(async () => {
    saveSettings(selectAccount(getSettings(), service, null)); await flushProfile()
    open.value = false; emit('connect', service)
  })
}
function renameAccount(service, account) {
  const value = window.prompt('Название аккаунта', account.name)
  if (!value?.trim()) return
  const settings = getSettings()
  settings.serviceAccounts[service].items.find(a => a.id === account.id).name = value.trim().slice(0, 80)
  saveSettings(settings); groups.value = getSettings().serviceAccounts
}
</script>

<style>
.profile-trigger { display:flex; align-items:center; gap:10px; width:100%; text-align:left; padding:10px; border:1px solid var(--border); background:var(--surface-2); }
.profile-avatar { display:grid; place-items:center; flex-shrink:0; width:36px; height:36px; border-radius:11px; background:var(--primary); color:var(--bg); font-weight:700; }
.profile-trigger-text,.row-label { flex:1; min-width:0; display:flex; flex-direction:column; gap:3px; }
.profile-trigger-text strong,.row-label strong { overflow:hidden; text-overflow:ellipsis; white-space:nowrap; font-size:14px; }
.profile-trigger-text small,.row-label small { color:var(--muted); font-size:11px; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }
.switcher-backdrop { position:fixed; inset:0; z-index:200; background:#0006; color:var(--on-bg); }
.switcher-panel { position:absolute; top:74px; left:14px; width:390px; max-height:calc(100dvh - 90px); display:flex; flex-direction:column; background:var(--surface); border:1px solid var(--border); border-radius:18px; box-shadow:0 24px 80px #0007; overflow:hidden; }
.switcher-panel header { display:flex; justify-content:space-between; align-items:center; gap:12px; padding:20px; border-bottom:1px solid var(--border); }
.switcher-panel h2 { font-size:18px; }.switcher-panel header p { font-size:12px; color:var(--muted); margin-top:5px; }
.switcher-panel header button { font-size:22px; padding:3px 12px; }
.switcher-content { padding:16px; overflow:auto; overscroll-behavior:contain; }
.switcher-content h3 { display:flex; flex-direction:column; gap:4px; font-size:12px; text-transform:uppercase; letter-spacing:.06em; margin-bottom:10px; }
.switcher-content h3 span { font-weight:400; text-transform:none; letter-spacing:0; font-size:12px; color:var(--muted); }
.switcher-row { display:flex; align-items:center; gap:10px; min-height:52px; width:100%; text-align:left; background:transparent; border:1px solid transparent; padding:9px; margin:3px 0; }
.switcher-row.selected { background:var(--surface-2); border-color:var(--primary); }
.selected-check { color:var(--primary); font-weight:700; }
.add-row { display:block; width:100%; text-align:left; min-height:44px; padding:9px; background:transparent; color:var(--primary); }
.accounts-heading { border-top:1px solid var(--border); margin-top:16px; padding-top:20px; }
.service-section { margin-top:16px; }.service-section h4 { display:flex; gap:8px; align-items:center; font-size:13px; margin-bottom:5px; }
.service-icon { display:grid; place-items:center; width:24px; height:24px; background:var(--surface-2); border-radius:7px; }
.account-line { display:flex; align-items:center; gap:4px; }.account-line .switcher-row { flex:1; min-width:0; }
.account-dot { width:8px; height:8px; border-radius:50%; background:var(--muted); }.selected .account-dot { background:var(--success); }
.rename-account { padding:10px; min-height:44px; background:transparent; color:var(--muted); }
.no-accounts,.switcher-footnote { font-size:12px; line-height:1.5; color:var(--muted); padding:7px 9px; }
.switcher-footnote { border-top:1px solid var(--border); margin-top:12px; padding-top:14px; }
.profile-create { display:flex; flex-direction:column; gap:8px; margin:12px 0; }.profile-create label { font-size:12px; }.profile-create>div { display:flex; justify-content:flex-end; gap:8px; }
.switcher-error { color:var(--error); font-size:13px; margin:10px 0; }.sheet-grip { display:none; }
.switcher-panel :focus-visible,.profile-trigger:focus-visible { outline:2px solid var(--primary); outline-offset:2px; }
@media(max-width:768px) {
  .switcher-panel { top:auto; bottom:0; left:0; width:100%; max-height:90dvh; border-radius:22px 22px 0 0; padding-bottom:env(safe-area-inset-bottom); }
  .sheet-grip { display:block; width:38px; height:4px; border-radius:4px; background:var(--muted); margin:10px auto 0; }
  .switcher-panel header { padding:14px 20px; }.switcher-row { min-height:56px; }
  .profile-trigger-text { display:none; }.profile-trigger { padding:4px; border:0; background:transparent; gap:4px; }.profile-avatar { width:32px; height:32px; }
}
</style>
