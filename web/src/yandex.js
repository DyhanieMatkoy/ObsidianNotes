/**
 * Yandex Disk REST API client for backup/restore.
 * Docs: https://yandex.ru/dev/disk/api/reference.html
 * Auth: Authorization: OAuth <token>
 * Base: https://cloud-api.yandex.net/v1/disk
 *
 * Uses a two-step upload/download model (get pre-signed URL, then transfer bytes).
 */

const BASE = 'https://cloud-api.yandex.net/v1'

// All folder/file operations go through /disk/resources. Encode the path
// segment via encodeURIComponent so subfolders and spaces don't break.
const RES = '/disk/resources'

async function apiCall(path, token, method = 'GET', body = null) {
  const opts = {
    method,
    headers: { 'Accept': 'application/json', 'Authorization': `OAuth ${token}` }
  }
  if (body) {
    opts.headers['Content-Type'] = 'application/json'
    opts.body = JSON.stringify(body)
  }
  // Normalize: paths starting with '?' are shorthands for /disk/resources?<q>.
  const url = path.startsWith('?') ? `${BASE}${RES}${path}` : `${BASE}${path}`
  let res
  try {
    res = await fetch(url, opts)
  } catch (cause) {
    const error = new Error('Сетевая ошибка при обращении к Яндекс Диску: ' + (cause?.message || cause))
    error.network = true
    error.uncertain = true
    error.cause = cause
    throw error
  }
  const raw = await res.text()
  if (!res.ok) {
    let msg = `HTTP ${res.status}`
    let parsed = null
    try { parsed = JSON.parse(raw) } catch {}
    if (parsed) {
      msg = parsed.message || parsed.description || parsed.error || msg
      const error = new Error(msg)
      error.status = res.status
      error.errorCode = parsed.error || ''
      error.description = parsed.description || ''
      error.uncertain = res.status >= 500
      throw error
    }
    const error = new Error(msg)
    error.status = res.status
    error.uncertain = res.status >= 500
    throw error
  }
  return raw ? JSON.parse(raw) : {}
}

export async function getResource(token, path) {
  return apiCall(`?path=${encodeURIComponent(path)}`, token)
}

/** Return resource metadata or null when the path does not exist (404). */
export async function getResourceOrNull(token, path) {
  try { return await getResource(token, path) }
  catch (error) {
    if (error.status === 404 || error.errorCode === 'DiskNotFoundError') return null
    throw error
  }
}

export async function listDirectory(token, path) {
  const items = []
  const limit = 200
  let offset = 0
  for (;;) {
    const data = await apiCall(`?path=${encodeURIComponent(path)}&limit=${limit}&offset=${offset}`, token)
    const embedded = data._embedded || {}
    const page = embedded.items || []
    items.push(...page)
    const total = Number(embedded.total)
    if (page.length === 0) return items
    if (Number.isFinite(total) && total >= 0) {
      if (items.length >= total) return items
    } else if (page.length < limit) {
      return items
    }
    offset += page.length
  }
}
export async function createDirectory(token, path) {
  return apiCall(`?path=${encodeURIComponent(path)}`, token, 'PUT')
}

function operationError(message, details = {}) {
  const error = new Error(message)
  error.uncertain = true
  Object.assign(error, details)
  return error
}

/**
 * Wait for an asynchronous Yandex Disk operation. Unknown statuses and lost
 * polling responses are reported as `uncertain` instead of being retried
 * blindly — callers must reconcile remote state before retrying.
 */
export async function waitForOperation(token, href, { pollIntervalMs = 1000, maxAttempts = 60 } = {}) {
  let url
  try { url = new URL(href) } catch { throw operationError('Недопустимый адрес операции Я.Диска', { badHref: true }) }
  if (url.origin !== 'https://cloud-api.yandex.net') throw operationError('Недопустимый адрес операции Я.Диска', { badHref: true })
  const opPath = url.pathname.replace(/^\/v1/, '') + url.search
  const sleep = ms => new Promise(resolve => setTimeout(resolve, ms))
  for (let i = 0; i < maxAttempts; i++) {
    let state
    try {
      state = await apiCall(opPath, token)
    } catch (cause) {
      throw operationError('Не удалось получить статус операции Я.Диска: ' + cause.message + '. Проверьте состояние папки перед повтором.', { cause, unknownStatus: true })
    }
    const status = String(state?.status || '').toLowerCase()
    if (status === 'success') return { status: 'success' }
    if (status === 'failed') {
      const error = new Error('Операция Я.Диска завершилась ошибкой' + (state?.error ? ': ' + state.error : ''))
      error.operationFailed = true
      throw error
    }
    if (status !== 'in-progress' && status !== 'queued' && status !== 'pending' && status !== 'running' && status !== 'wait') {
      throw operationError(`Неизвестный статус операции Я.Диска: «${state?.status ?? 'нет статуса'}». Проверьте состояние папки перед повтором.`, { unknownStatus: true, status: state?.status ?? null })
    }
    if (i < maxAttempts - 1) await sleep(pollIntervalMs)
  }
  throw operationError('Операция Я.Диска ещё выполняется. Дождитесь завершения и проверьте состояние папки перед повтором.', { timeout: true })
}

export async function transferResource(token, from, to, copy = false, { pollIntervalMs, maxAttempts } = {}) {
  let result
  try {
    result = await apiCall(`/disk/resources/${copy ? 'copy' : 'move'}?from=${encodeURIComponent(from)}&path=${encodeURIComponent(to)}&overwrite=false`, token, 'POST')
  } catch (error) {
    if (error.status === 409 || error.errorCode === 'DiskPathExistsError' || error.errorCode === 'DiskResourceAlreadyExistsError') {
      error.conflict = true
    }
    throw error
  }
  if (result?.href?.includes('/operations/')) {
    await waitForOperation(token, result.href, { pollIntervalMs, maxAttempts })
  }
  return result
}

export async function publishResource(token, path) {
  await apiCall(`/disk/resources/publish?path=${encodeURIComponent(path)}`, token, 'PUT')
  for (let attempt = 0; attempt < 5; attempt++) {
    const resource = await getResource(token, path)
    if (resource.public_url) return resource.public_url
    await new Promise(resolve => setTimeout(resolve, 300))
  }
  throw new Error('Я.Диск ещё не выдал публичную ссылку. Повторите публикацию.')
}

export async function unpublishResource(token, path) {
  await apiCall(`/disk/resources/unpublish?path=${encodeURIComponent(path)}`, token, 'PUT')
}

export async function verifyToken(token) {
  const data = await apiCall('/disk', token)
  return data.user?.login || data.user || null
}

export async function ensureFolder(token, path) {
  const parts = path.split('/').filter(Boolean)
  let acc = ''
  for (const part of parts) {
    acc = acc ? `${acc}/${part}` : part
    let resource = null
    try { resource = await apiCall(`?path=${encodeURIComponent(acc)}`, token) }
    catch (error) {
      if (error.status !== 404 && error.errorCode !== 'DiskNotFoundError') throw error
    }
    if (resource) {
      if (resource.type && resource.type !== 'dir') {
        const error = new Error(`Путь на Яндекс Диске занят файлом: «${acc}».`)
        error.code = 'ALREADY_EXISTS'
        throw error
      }
      continue
    }
    try { await apiCall(`?path=${encodeURIComponent(acc)}`, token, 'PUT') }
    catch (createError) {
      if (createError.status !== 409 && createError.errorCode !== 'DiskPathExistsError' && createError.errorCode !== 'DiskResourceAlreadyExistsError') throw createError
    }
  }
}

export async function uploadFile(token, remotePath, bytes, { overwrite = true } = {}) {
  // Skip ensureFolder entirely for root-level files (parent path is empty).
  const parent = remotePath.split('/').slice(0, -1).join('/')
  if (parent) await ensureFolder(token, parent)
  let href
  try {
    ({ href } = await apiCall(
      `/disk/resources/upload?path=${encodeURIComponent(remotePath)}&overwrite=${overwrite ? 'true' : 'false'}`, token
    ))
  } catch (error) {
    if (!overwrite && (error.status === 409 || error.errorCode === 'DiskPathExistsError' || error.errorCode === 'DiskResourceAlreadyExistsError')) {
      error.conflict = true
    }
    throw error
  }
  const res = await fetch(href, { method: 'PUT', body: bytes })
  if (!res.ok) {
    const txt = await res.text().catch(() => '')
    throw new Error(`Upload failed (HTTP ${res.status}): ${txt.slice(0, 200)}`)
  }
}

export async function downloadFile(token, remotePath) {
  const { href } = await apiCall(
    `/disk/resources/download?path=${encodeURIComponent(remotePath)}`, token
  )
  const res = await fetch(href)
  if (!res.ok) throw new Error(`Download failed (HTTP ${res.status})`)
  return new Uint8Array(await res.arrayBuffer())
}

export async function listBackups(token, dir = 'ObsidianNotesBackup') {
  try {
    const data = await apiCall(`?path=${encodeURIComponent(dir)}&limit=1000`, token)
    return (data._embedded?.items || [])
      .filter(f => f.type === 'file' && f.name.endsWith('.json'))
      .sort((a, b) => (b.modified || '').localeCompare(a.modified || ''))
  } catch (error) {
    if (error.status === 404) return []
    throw error
  }
}

export async function deleteBackup(token, path) {
  await apiCall(`?path=${encodeURIComponent(path)}`, token, 'DELETE')
}

// ---- Project mode: folder-as-a-set-of-files -------------------------------
// These power the Yandex Disk backend of project.js. They treat a Disk
// folder as a flat list (recursive on the client side) of files with
// relative paths.

/**
 * Recursively list every entry (files + subfolders) under `dir`.
 * Each item: { name, path, type: 'file'|'dir', modified, size, mime }
 *
 * `path` is normalised to a project-relative form (no `disk:/` prefix,
 * no leading/trailing slash) so downstream code can do
 * `path.slice(root.length)` to get a clean relative path.
 */
export async function listFiles(token, dir) {
  const root = normSlash(dir)
  const out = []
  const stack = [root]
  while (stack.length) {
    const cur = stack.pop()
    let entries = []
    try {
      entries = await listDirectory(token, cur)
    } catch (e) {
      // Folder doesn't exist yet — that's fine; project creation will make it.
      if (e.status === 404 || e.errorCode === 'DiskNotFoundError' || /not\s*found|не удалось найти/i.test(e.message)) continue
      throw e
    }
    for (const it of entries) {
      // Yandex returns paths like "disk:/Apps/Notes/foo.md" — strip the
      // prefix so we can compare/slice cleanly against our root.
      const cleanedPath = stripDiskPrefix(it.path)
      const rel = cleanedPath.slice(root.length).replace(/^\/+/, '')
      const full = root + (rel ? '/' + rel : '')
      const item = {
        name: it.name,
        path: full,
        type: it.type,            // 'file' | 'dir'
        modified: it.modified,
        size: it.size,
        mime: it.mime_type,
      }
      out.push(item)
      if (it.type === 'dir') stack.push(full)
    }
  }
  return out
}

/** Delete a file or folder by path (used by project delete-file). */
export async function deletePath(token, path) {
  await apiCall(`?path=${encodeURIComponent(path)}`, token, 'DELETE')
}

function normSlash(p) {
  return (p || '').replace(/\\/g, '/').replace(/\/+/g, '/').replace(/^\/+|\/+$/g, '')
}

function stripDiskPrefix(p) {
  // "disk:/foo/bar" → "foo/bar"; "disk:/foo/bar/" → "foo/bar"
  let s = (p || '').trim()
  if (s.toLowerCase().startsWith('disk:')) s = s.slice(5)
  return normSlash(s)
}
