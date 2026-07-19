/**
 * Yandex Disk REST API client for backup/restore.
 * Docs: https://yandex.ru/dev/disk/api/reference.html
 * Auth: Authorization: OAuth <token>
 * Base: https://cloud-api.yandex.net/v1/disk
 *
 * Uses a two-step upload/download model (get pre-signed URL, then transfer bytes).
 */

const BASE = 'https://cloud-api.yandex.net/v1'

async function apiCall(path, token, method = 'GET', body = null) {
  const opts = {
    method,
    headers: { 'Accept': 'application/json', 'Authorization': `OAuth ${token}` }
  }
  if (body) {
    opts.headers['Content-Type'] = 'application/json'
    opts.body = JSON.stringify(body)
  }
  const res = await fetch(`${BASE}${path}`, opts)
  const raw = await res.text()
  if (!res.ok) {
    let msg = `HTTP ${res.status}`
    try { msg = JSON.parse(raw).message || msg } catch {}
    throw new Error(msg)
  }
  return raw ? JSON.parse(raw) : {}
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
  await ensureFolder(token, remotePath.split('/').slice(0, -1).join('/'))
  const { href } = await apiCall(
    `/disk/resources/upload?path=${encodeURIComponent(remotePath)}&overwrite=true`, token
  )
  const res = await fetch(href, { method: 'PUT', body: bytes })
  if (!res.ok) throw new Error('Upload failed')
}

export async function downloadFile(token, remotePath) {
  const { href } = await apiCall(
    `/disk/resources/download?path=${encodeURIComponent(remotePath)}`, token
  )
  const res = await fetch(href)
  if (!res.ok) throw new Error('Download failed')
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
