/**
 * HTTP client for the self-hosted sync service (see server/server.js).
 *
 * The service is a tiny zero-dependency Node app deployed on your own host
 * (e.g. https://abitek.su). Auth is a static bearer token; notes are stored
 * under /api/notes keyed by the same id the local vault uses, with soft
 * deletes (tombstones) so deletions propagate between devices.
 *
 * The SFTP transport in the Electron build reads/writes the service's
 * on-disk data file directly — the HTTP API is just a thin wrapper around
 * the same JSON document, so both transports stay interoperable.
 */

/** Strip trailing slashes so `${base}/api/...` always joins cleanly. */
export function normalizeBaseUrl(url) {
  return (url || '').trim().replace(/\/+$/, '')
}

async function call(base, path, token, method = 'GET', body = null) {
  const opts = {
    method,
    headers: { 'Accept': 'application/json' },
  }
  if (token) opts.headers['Authorization'] = `Bearer ${token}`
  if (body !== null) {
    opts.headers['Content-Type'] = 'application/json'
    opts.body = JSON.stringify(body)
  }
  const res = await fetch(`${normalizeBaseUrl(base)}${path}`, opts)
  const raw = await res.text()
  if (!res.ok) {
    let msg = `HTTP ${res.status}`
    try { msg = JSON.parse(raw).error || msg } catch {}
    const error = new Error(msg)
    error.status = res.status
    throw error
  }
  return raw ? JSON.parse(raw) : {}
}

/** Verify the endpoint + token. Returns the health payload. */
export async function health(base, token) {
  return call(base, '/api/health', token)
}

/**
 * All notes on the server, tombstones included ({ deleted: true } entries).
 * The sync engine needs tombstones to detect remote deletions.
 */
export async function listNotes(base, token) {
  const data = await call(base, '/api/notes', token)
  return Array.isArray(data) ? data : (data.notes || [])
}

/**
 * Upsert a note. The server is keyed by note.id, so create and update are
 * the same call; uploading a note clears any tombstone (un-delete).
 */
export async function putNote(base, token, note) {
  return call(base, `/api/notes/${encodeURIComponent(note.id)}`, token, 'PUT', {
    name: note.name,
    content: note.content,
    format: note.format || 'md',
    folder: note.folder || '',
    created: note.created || Date.now(),
    modified: note.modified || Date.now(),
  })
}

/** Soft-delete (tombstone) a note on the server. */
export async function deleteNote(base, token, id) {
  return call(base, `/api/notes/${encodeURIComponent(id)}`, token, 'DELETE')
}

/**
 * Explicit (including empty) folder list stored alongside notes. Older
 * servers without /api/folders answer 404; callers should treat that as an
 * unsupported capability, not as an empty list to overwrite.
 */
export async function listFolders(base, token) {
  const data = await call(base, '/api/folders', token)
  return Array.isArray(data?.folders) ? data.folders : []
}

export async function putFolders(base, token, folders) {
  return call(base, '/api/folders', token, 'PUT', { folders })
}
