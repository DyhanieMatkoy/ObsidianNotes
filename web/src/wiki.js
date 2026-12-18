import { Marked } from 'marked'
import { maskForDisplay } from './secrets.js'

export const DEFAULT_WIKI_URL = 'https://abitek.su:18443/wiki/'
export const MAX_WIKI_BYTES = 20 * 1024 * 1024
const escape = text => String(text).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]))
export async function digest(text) {
  return [...new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text)))].map(b => b.toString(16).padStart(2, '0')).join('')
}
export function newWikiState(title = '') {
  return { version: 1, id: crypto.randomUUID(), title, pages: {}, viewerUrl: DEFAULT_WIKI_URL, publicUrl: '', revision: null }
}
export function validWikiState(state) {
  const uuid = value => typeof value === 'string' && /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i.test(value)
  return state?.version === 1 && uuid(state.id) && state.pages && typeof state.pages === 'object' && !Array.isArray(state.pages) &&
    Object.values(state.pages).every(page => page && uuid(page.id))
}
export function viewerAddress(value) {
  const url = new URL(value)
  if (url.protocol !== 'https:' && !(url.protocol === 'http:' && ['localhost', '127.0.0.1'].includes(url.hostname))) throw new Error('Укажите HTTPS-адрес веб-приложения вики.')
  if (url.username || url.password || url.search || url.hash) throw new Error('Адрес вики не должен содержать пароль, параметры или #.')
  if (!['/', '/wiki', '/wiki/'].includes(url.pathname)) throw new Error('Укажите адрес веб-приложения с путём /wiki/.')
  url.pathname = '/wiki/'
  return url.href
}
export function pageAddress(state, pageId) {
  if (!state.publicUrl) return ''
  const url = new URL(viewerAddress(state.viewerUrl))
  url.searchParams.set('project', state.publicUrl)
  if (pageId) url.hash = 'page=' + pageId
  return url.href
}
export function ensurePageIds(state, notes) {
  for (const note of notes) if (!state.pages[note.key]) state.pages[note.key] = { id: crypto.randomUUID() }
  return state
}
export function movePageId(state, oldPath, newPath) {
  if (state.pages[oldPath]) {
    state.pages[newPath] = state.pages[oldPath]
    delete state.pages[oldPath]
  }
  return state
}
function normalizedPath(value, from = '') {
  let decoded
  try { decoded = decodeURIComponent(value) } catch { decoded = value }
  if (/^[a-z][a-z\d+.-]*:|^[/\\]/i.test(decoded)) throw new Error('Вложения должны находиться внутри проекта: ' + value)
  const parts = from.replace(/\\/g, '/').split('/').slice(0, -1)
  for (const part of decoded.replace(/\\/g, '/').split('/')) {
    if (!part || part === '.') continue
    if (part === '..') { if (!parts.length) throw new Error('Вложение вне папки проекта: ' + value); parts.pop() }
    else parts.push(part)
  }
  return parts.join('/')
}
function mimeFor(path) {
  return ({ png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp', avif: 'image/avif' })[path.split('.').pop().toLowerCase()]
}
function toBase64(bytes) {
  let binary = ''
  for (let offset = 0; offset < bytes.length; offset += 16384) binary += String.fromCharCode(...bytes.subarray(offset, offset + 16384))
  return btoa(binary)
}

/** A single self-contained snapshot makes replacing the public wiki atomic at file level. */
export async function buildWikiBundle({ state, notes, readBinary, progress = () => {} }) {
  if (!notes.length) throw new Error('Выберите хотя бы одну страницу.')
  if (notes.length > 1000) throw new Error('В одной вики можно опубликовать до 1000 страниц.')
  ensurePageIds(state, notes)
  const assets = {}
  const assetCache = new Map()
  let assetBytes = 0
  const resolvePage = (target, from) => {
    const [file] = target.split('#')
    const stem = value => value.replace(/\.(md|markdown)$/i, '')
    const matches = notes.filter(n => n.key === file || stem(n.key) === stem(file))
    if (matches.length === 1) return matches[0]
    try {
      const relative = normalizedPath(file, from)
      const exact = notes.find(n => stem(n.key) === stem(relative))
      if (exact) return exact
    } catch { /* not a project path */ }
    const byName = notes.filter(n => n.title === file || stem(n.key.split('/').pop()) === stem(file))
    return byName.length === 1 ? byName[0] : null
  }
  async function image(src, from) {
    const key = from + ':' + src
    if (assetCache.has(key)) return assetCache.get(key)
    let mime, base64
    const embedded = /^data:(image\/(?:png|jpeg|gif|webp|avif));base64,([A-Za-z0-9+/=\s]+)$/i.exec(src)
    if (embedded) { mime = embedded[1].toLowerCase(); base64 = embedded[2].replace(/\s/g, '') }
    else {
      const rel = normalizedPath(src, from)
      mime = mimeFor(rel)
      if (!mime) throw new Error('Поддерживаются изображения PNG, JPG, GIF, WebP и AVIF: ' + src)
      if (!readBinary) throw new Error('Не удалось прочитать вложение: ' + src)
      const bytes = await readBinary(rel)
      base64 = toBase64(bytes)
    }
    const id = await digest(mime + ':' + base64)
    if (!assets[id]) {
      assetBytes += base64.length
      if (assetBytes > MAX_WIKI_BYTES) throw new Error('Изображения превышают лимит вики 20 МБ.')
      assets[id] = { mime, base64 }
    }
    assetCache.set(key, id)
    return id
  }
  const pages = []
  for (const note of notes) {
    progress('Подготовка: ' + note.title)
    const md = maskForDisplay(note.content || '').replace(/^---\s*\r?\n[\s\S]*?\r?\n---\s*\r?\n?/, '')
    const imageIds = new Map()
    const parser = new Marked({ gfm: true, breaks: true, async: true, extensions: [{
      name: 'wikiReference', level: 'inline', start: src => src.search(/!?\[\[/),
      tokenizer(src) {
        const m = /^(!?)\[\[([^\]|]+)(?:\|([^\]]+))?\]\]/.exec(src)
        if (m) return { type: 'wikiReference', raw: m[0], embed: !!m[1], href: m[2], text: m[1] ? 'Изображение' : m[3] || m[2] }
      },
      renderer(token) {
        if (token.embed) return `<img src="wiki-asset:${imageIds.get(token.href)}" alt="${escape(token.text)}">`
        const target = resolvePage(token.href, note.key)
        return target ? `<a href="#page=${state.pages[target.key].id}">${escape(token.text)}</a>` : escape(token.text)
      },
    }], walkTokens: async token => {
      if (token.type === 'image' || (token.type === 'wikiReference' && token.embed)) imageIds.set(token.href, await image(token.href, note.key))
    }, renderer: {
      html() { return '' },
      image(token) { return `<img src="wiki-asset:${imageIds.get(token.href)}" alt="${escape(token.text)}">` },
      link(token) {
        const label = this.parser.parseInline(token.tokens)
        if (/^https?:\/\//i.test(token.href) || /^mailto:/i.test(token.href)) return `<a href="${escape(token.href)}" target="_blank" rel="noopener noreferrer">${label}</a>`
        const target = resolvePage(token.href, note.key)
        return target ? `<a href="#page=${state.pages[target.key].id}">${label}</a>` : label
      },
    } })
    const html = await parser.parse(md)
    pages.push({ id: state.pages[note.key].id, title: note.title, html })
  }
  const bundle = { version: 1, id: state.id, revision: crypto.randomUUID(), title: state.title || 'Вики проекта', publishedAt: new Date().toISOString(), pages, assets }
  const bytes = new TextEncoder().encode(JSON.stringify(bundle))
  if (bytes.length > MAX_WIKI_BYTES) throw new Error('Размер вики превышает 20 МБ. Уменьшите изображения или число страниц.')
  return { bundle, bytes }
}

export async function publishWiki({ state, notes, token, disk, saveState, readBinary, progress }) {
  if (!validWikiState(state)) throw new Error('Некорректные настройки вики. Восстановите файл настроек проекта.')
  viewerAddress(state.viewerUrl)
  if (!token?.trim()) throw new Error('Подключите Я.Диск.')
  const account = await disk.verifyToken(token.trim())
  if (typeof account !== 'string' || !account) throw new Error('Не удалось определить аккаунт Я.Диска.')
  const owner = await digest(account)
  if (state.owner && state.owner !== owner) throw new Error('Эта публикация связана с другим аккаунтом Я.Диска. Выберите исходный аккаунт.')
  const { bundle, bytes } = await buildWikiBundle({ state, notes, readBinary, progress })
  const parent = (state.publicationFolder || 'ObsidianNotesWiki').trim().replace(/^\/+|\/+$/g, '')
  if (!parent || parent.split('/').some(part => !part || part === '.' || part === '..' || /[\\:]/.test(part))) throw new Error('Укажите корректную папку публикации на Я.Диске.')
  const remotePath = `${parent}/${state.id}`
  if (state.remotePath && state.remotePath !== remotePath) throw new Error('Папка уже опубликованной вики не меняется: это изменит публичную ссылку.')
  state.owner = owner
  state.remotePath = remotePath
  await disk.ensureFolder(token, remotePath)
  try {
    const previous = JSON.parse(new TextDecoder().decode(await disk.downloadFile(token, `${remotePath}/project.json`)))
    if (previous.id !== state.id || ![state.revision, state.pendingRevision].includes(previous.revision)) throw new Error('Публикация изменена на другом устройстве. Откройте актуальные настройки проекта перед обновлением.')
  } catch (e) { if (e.status !== 404) throw e }
  state.pendingRevision = bundle.revision
  // Persist IDs before snapshot upload, including failed/retried publishes.
  await saveState(state)
  await disk.uploadFile(token, `${remotePath}/project.json`, bytes)
  state.publicUrl = await disk.publishResource(token, remotePath)
  state.revision = bundle.revision
  delete state.pendingRevision
  state.selected = notes.map(n => n.key)
  state.publishedAt = bundle.publishedAt
  await saveState(state)
  return state
}

export async function unpublishWiki({ state, token, disk, saveState }) {
  if (!validWikiState(state) || !state.remotePath || !state.remotePath.endsWith('/' + state.id) || state.remotePath.split('/').some(part => !part || part === '.' || part === '..' || /[\\:]/.test(part))) throw new Error('Вики ещё не опубликована или её настройки повреждены.')
  if (state.owner !== await digest(await disk.verifyToken(token.trim()))) throw new Error('Выберите исходный аккаунт Я.Диска.')
  await disk.unpublishResource(token, state.remotePath)
  state.publicUrl = ''
  await saveState(state)
}
