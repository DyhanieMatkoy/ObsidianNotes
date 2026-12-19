import { reactive } from 'vue'

const KEYS = [
  'obsidian_notes_vault',
  'obsidian_notes_vault_journal',
  'obsidian_notes_settings',
  'obsidian_notes_recent_projects',
  'obsidian_notes_last_project',
  'obsidian_notes_tree_state',
]
const ACTIVE = 'obsidian_notes_active_profile'
let backend = null
let pending = Promise.resolve()
let timer
export const profilesState = reactive({ items: [], activeId: 'default', error: '', ready: false })
const cacheKey = (id, key) => id === 'default' ? key : `profile:${id}:${key}`

export const profileStorage = {
  getItem(key) { return localStorage.getItem(cacheKey(profilesState.activeId, key)) },
  setItem(key, value) {
    localStorage.setItem(cacheKey(profilesState.activeId, key), value)
    scheduleFlush()
  },
  removeItem(key) {
    localStorage.removeItem(cacheKey(profilesState.activeId, key))
    scheduleFlush()
  },
}

function snapshot(id) {
  return Object.fromEntries(KEYS.map(key => [key, localStorage.getItem(cacheKey(id, key))]))
}

function scheduleFlush() {
  if (!backend) return
  clearTimeout(timer)
  timer = setTimeout(() => { flushProfile().catch(() => {}) }, 150)
}

export async function flushProfile() {
  clearTimeout(timer)
  if (!backend) return
  const id = profilesState.activeId
  const data = snapshot(id)
  pending = pending.catch(() => {}).then(() => backend.write(id, data))
  try {
    await pending
    profilesState.error = ''
  } catch (e) {
    profilesState.error = 'Не удалось сохранить папку профиля: ' + e.message
    throw e
  }
}

export async function initializeProfiles() {
  if (window.desktop?.profilesList) {
    backend = {
      list: () => window.desktop.profilesList(),
      create: name => window.desktop.profilesCreate(name),
      read: id => window.desktop.profilesRead(id),
      write: (id, data) => window.desktop.profilesWrite(id, data),
    }
  } else if (window.NativeProfiles) {
    const call = (method, ...args) => {
      const result = JSON.parse(window.NativeProfiles[method](...args))
      if (result.error) throw new Error(result.error)
      return result.value
    }
    backend = {
      list: async () => call('list'), create: async name => call('create', name),
      read: async id => call('read', id), write: async (id, data) => call('write', id, JSON.stringify(data)),
    }
  }
  profilesState.items = backend ? await backend.list() : JSON.parse(localStorage.getItem('obsidian_notes_profiles') || '[]')
  if (!profilesState.items.length) {
    profilesState.items = [{ id: 'default', name: 'Основной', path: 'Хранилище браузера' }]
  }
  const saved = localStorage.getItem(ACTIVE)
  const target = profilesState.items.find(p => p.id === saved) || profilesState.items[0]
  await loadProfile(target.id)
  profilesState.ready = true
}

async function loadProfile(id) {
  if (backend) {
    const data = await backend.read(id)
    // A missing default file means the first run after upgrading: preserve legacy data.
    if (data !== null) {
      if (!data || typeof data !== 'object' || Array.isArray(data) || KEYS.some(k => data[k] != null && typeof data[k] !== 'string')) {
        throw new Error('Некорректный файл профиля')
      }
      for (const key of KEYS) {
        if (data[key] == null) localStorage.removeItem(cacheKey(id, key))
        else localStorage.setItem(cacheKey(id, key), data[key])
      }
    }
  }
  profilesState.activeId = id
  localStorage.setItem(ACTIVE, id)
  await flushProfile()
}

export async function switchProfile(id) {
  if (!profilesState.items.some(p => p.id === id)) throw new Error('Профиль не найден')
  await flushProfile()
  await loadProfile(id)
}

export async function createProfile(name) {
  name = name.trim()
  if (!name || name.length > 80) throw new Error('Введите название до 80 символов')
  const item = backend ? await backend.create(name) : { id: crypto.randomUUID(), name, path: 'Хранилище браузера' }
  profilesState.items.push(item)
  if (!backend) localStorage.setItem('obsidian_notes_profiles', JSON.stringify(profilesState.items))
  return item
}
