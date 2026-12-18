// Each account owns both its credentials and sync bookkeeping. Notes belong to the profile.
export const SERVICES = [
  { id: 'yandex', name: 'Яндекс Диск', icon: 'Я' },
  { id: 'yougile', name: 'YouGile', icon: 'Y' },
  { id: 'server', name: 'Свой сервер', icon: '⇅' },
]
const belongs = (service, key) => service === 'yougile' ? key.startsWith('yg') || key === 'autoSyncOnOpen'
  : service === 'yandex' ? key.startsWith('yd') : key === 'sshSync' || key === 'sshHashMap'
function identity(service, s) {
  if (service === 'yandex') return s.ydToken || ''
  if (service === 'yougile') return s.ygToken && s.ygCompanyId ? `${s.ygToken}:${s.ygCompanyId}` : ''
  const c = s.sshSync
  return c ? JSON.stringify([c.transport, c.url, c.token, c.sftp]) : ''
}
const copy = value => JSON.parse(JSON.stringify(value))
function fields(service, settings) {
  return Object.fromEntries(Object.entries(settings).filter(([k]) => belongs(service, k)))
}

export function rememberAccounts(settings, previous = {}) {
  const result = copy(settings)
  result.serviceAccounts = copy(settings.serviceAccounts || previous.serviceAccounts || {})
  for (const { id, name } of SERVICES) {
    const group = result.serviceAccounts[id] ||= { activeId: null, items: [] }
    const old = group.items.find(a => a.id === group.activeId)
    if (old && identity(id, previous) && identity(id, old.settings) === identity(id, previous)) old.settings = fields(id, previous)
    const key = identity(id, settings)
    if (!key) { group.activeId = null; continue }
    let item = group.items.find(a => identity(id, a.settings) === key)
    if (!item) {
      item = { id: crypto.randomUUID(), name: id === 'yougile' ? `Компания ${settings.ygCompanyId}`
        : id === 'server' ? settings.sshSync.url || settings.sshSync.sftp?.host || name
          : `Яндекс ${group.items.length + 1}`, settings: {} }
      group.items.push(item)
    }
    item.settings = fields(id, settings)
    group.activeId = item.id
  }
  return result
}

export function selectAccount(settings, service, id) {
  if (!SERVICES.some(s => s.id === service)) throw new Error('Неизвестный сервис')
  const result = rememberAccounts(settings, settings)
  const group = result.serviceAccounts[service]
  const account = id ? group.items.find(a => a.id === id) : null
  if (id && !account) throw new Error('Аккаунт не найден')
  for (const key of Object.keys(result)) if (belongs(service, key)) delete result[key]
  if (account) Object.assign(result, copy(account.settings))
  group.activeId = account?.id || null
  return result
}
