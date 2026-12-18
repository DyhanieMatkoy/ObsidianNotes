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
  const res = await fetch(url, opts)
  const raw = await res.text()
  if (!res.ok) {
    let msg = `HTTP ${res.status}`
    try { msg = JSON.parse(raw).message || msg } catch {}
    const error = new Error(msg)
    error.status = res.status
    throw error
  }
  return raw ? JSON.parse(raw) : {}
}

export async function getResource(token, path) {
  return apiCall(`?path=${encodeURIComponent(path)}`, token)
}

export async function listDirectory(token, path) {
  const items = []
  for (let offset = 0; ; offset += 200) {
    const data = await apiCall(`?path=${encodeURIComponent(path)}&limit=200&offset=${offset}`, token)
    const page = data._embedded?.items || []
    items.push(...page)
    if (page.length < 200) return items
  }
}
export async function createDirectory(token, path) {
  return apiCall(`?path=${encodeURIComponent(path)}`, token, 'PUT')
}
export async function transferResource(token, from, to, copy = false) {
  const result = await apiCall(`/disk/resources/${copy ? 'copy' : 'move'}?from=${encodeURIComponent(from)}&path=${encodeURIComponent(to)}&overwrite=false`, token, 'POST')
  if (result.href?.includes('/operations/')) {
    const url = new URL(result.href)
    if (url.origin !== 'https://cloud-api.yandex.net') throw new Error('Недопустимый адрес операции Я.Диска')
    for (let i = 0; i < 60; i++) {
      const state = await apiCall(url.pathname.replace(/^\/v1/, '') + url.search, token)
      if (state.status === 'success') return
      if (state.status === 'failed') throw new Error('Операция Я.Диска завершилась ошибкой')
      await new Promise(resolve => setTimeout(resolve, 1000))
    }
    throw new Error('Операция ещё выполняется. Обновите список позднее.')
  }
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
  try {
    await apiCall(`?path=${encodeURIComponent(path)}`, token)
    return // exists
  } catch {
    // create it (and parents)
    const parts = path.split('/').filter(Boolean)
    let acc = ''
    for (const p of parts) {
      acc = acc ? `${acc}/${p}` : p
      try {
        await apiCall(`?path=${encodeURIComponent(acc)}`, token)
      } catch {
        try { await apiCall(`?path=${encodeURIComponent(acc)}`, token, 'PUT') } catch {}
      }
    }
  }
}

export async function uploadFile(token, remotePath, bytes) {
  // Skip ensureFolder entirely for root-level files (parent path is empty).
  const parent = remotePath.split('/').slice(0, -1).join('/')
  if (parent) await ensureFolder(token, parent)
  const { href } = await apiCall(
    `/disk/resources/upload?path=${encodeURIComponent(remotePath)}&overwrite=true`, token
  )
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
  } catch {
    return []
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
      const data = await apiCall(`?path=${encodeURIComponent(cur)}&limit=1000`, token)
      entries = data._embedded?.items || []
    } catch (e) {
      // Folder doesn't exist yet — that's fine; project creation will make it.
      if (!/not\s*found|disk.*not/i.test(e.message)) throw e
      continue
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
