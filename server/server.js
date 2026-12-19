/**
 * Obsidian Notes — self-hosted sync service.
 *
 * A zero-dependency Node.js HTTP service that stores the sync dataset for
 * the "SSH server sync" feature of Obsidian Notes. Data lives in a single
 * JSON file on disk (DATA_FILE); notes are keyed by the client's note id
 * and deletes are soft (tombstones) so they propagate between devices.
 *
 * The file format is intentionally trivial:
 *   { "version": 1, "notes": { "<id>": { id, name, content, format, folder,
 *                                        created, modified, deleted,
 *                                        updatedAt, deletedAt } } }
 * The Electron desktop build can sync over plain SFTP by reading/writing
 * this same file — the HTTP API below is just a thin wrapper around it.
 *
 * Configuration (environment variables):
 *   PORT          listen port                      (default 8787)
 *   HOST          bind address                     (default 127.0.0.1 — put a
 *                 reverse proxy in front for public exposure)
 *   DATA_FILE     path to the JSON data file       (default ./data/sync.json)
 *   SYNC_TOKENS   comma-separated bearer tokens    (REQUIRED — the server
 *                 refuses to start without at least one)
 *   MAX_BODY_MB   request body cap in megabytes    (default 20)
 *   TOMBSTONE_DAYS days to keep tombstones before pruning (default 90)
 *
 * Run:  SYNC_TOKENS=secretpointer node server.js
 */

'use strict'

const http = require('http')
const fs = require('fs')
const path = require('path')
const crypto = require('crypto')

const PORT = parseInt(process.env.PORT || '8787', 10)
const HOST = process.env.HOST || '127.0.0.1'
const DATA_FILE = process.env.DATA_FILE || path.join(__dirname, 'data', 'sync.json')
const TOKENS = (process.env.SYNC_TOKENS || '')
  .split(',').map(s => s.trim()).filter(Boolean)
const MAX_BODY = parseInt(process.env.MAX_BODY_MB || '20', 10) * 1024 * 1024
const TOMBSTONE_TTL_MS = parseInt(process.env.TOMBSTONE_DAYS || '90', 10) * 24 * 60 * 60 * 1000

if (TOKENS.length === 0) {
  console.error('FATAL: SYNC_TOKENS is not set. Generate one with:')
  console.error('  node -e "console.log(require(\'crypto\').randomBytes(24).toString(\'base64url\'))"')
  process.exit(1)
}

// Field caps — generous for notes, small enough to abuse only politely.
const MAX_NAME = 512
const MAX_FOLDER = 512
const MAX_CONTENT = 16 * 1024 * 1024
const MAX_FOLDERS = 5000
const CONTROL_RE = /[\u0000-\u001f\u007f]/
const ID_RE = /^[A-Za-z0-9_.-]{1,128}$/

// ---- storage ----------------------------------------------------------------

let store = { version: 1, notes: {} }
let saveTimer = null

function loadStore() {
  try {
    const raw = fs.readFileSync(DATA_FILE, 'utf8')
    const parsed = JSON.parse(raw)
    if (parsed && typeof parsed === 'object' && parsed.notes && typeof parsed.notes === 'object') {
      store = parsed
    } else {
      console.warn(`WARN: ${DATA_FILE} is not a valid sync store — starting fresh (old file kept as .bak)`)
      try { fs.copyFileSync(DATA_FILE, DATA_FILE + '.bak') } catch {}
      store = { version: 1, notes: {} }
    }
  } catch (e) {
    if (e.code !== 'ENOENT') {
      console.warn(`WARN: could not read ${DATA_FILE} (${e.message}) — starting fresh`)
      try { fs.copyFileSync(DATA_FILE, DATA_FILE + '.bak') } catch {}
    }
    store = { version: 1, notes: {} }
  }
}

/** Atomic write: temp file in the same directory, then rename over. */
function persistStore(sync = false) {
  if (sync) {
    if (saveTimer) { clearTimeout(saveTimer); saveTimer = null }
    writeStoreNow()
    return
  }
  // Debounce: a sync run issues many small writes in a burst.
  if (saveTimer) return
  saveTimer = setTimeout(() => { saveTimer = null; writeStoreNow() }, 250)
}

function writeStoreNow() {
  fs.mkdir(path.dirname(DATA_FILE), { recursive: true }, (err) => {
    if (err) return console.error('ERROR: cannot create data dir:', err.message)
    const tmp = DATA_FILE + '.tmp'
    try {
      fs.writeFileSync(tmp, JSON.stringify(store))
      fs.renameSync(tmp, DATA_FILE)
    } catch (e) {
      console.error('ERROR: cannot persist store:', e.message)
    }
  })
}

/** Drop tombstones older than TOMBSTONE_TTL_MS. Returns true if any pruned. */
function pruneTombstones() {
  const cutoff = Date.now() - TOMBSTONE_TTL_MS
  let pruned = false
  for (const [id, note] of Object.entries(store.notes)) {
    if (note.deleted && note.deletedAt && note.deletedAt < cutoff) {
      delete store.notes[id]
      pruned = true
    }
  }
  return pruned
}

// ---- helpers ------------------------------------------------------------------

function sendJson(res, status, obj) {
  const body = JSON.stringify(obj)
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(body),
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Methods': 'GET, PUT, DELETE, OPTIONS',
    'Access-Control-Allow-Headers': 'Authorization, Content-Type',
    'Cache-Control': 'no-store',
  })
  res.end(body)
}

function sendError(res, status, message) {
  sendJson(res, status, { error: message })
}

/** Constant-time token check across all configured tokens. */
function isAuthorized(req) {
  const header = req.headers['authorization'] || ''
  const m = /^Bearer\s+(.+)$/i.exec(header)
  if (!m) return false
  const given = Buffer.from(m[1])
  for (const token of TOKENS) {
    const expected = Buffer.from(token)
    // Lengths aren't secret; timingSafeEqual throws on mismatched lengths.
    if (given.length !== expected.length) continue
    if (crypto.timingSafeEqual(given, expected)) return true
  }
  return false
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = []
    let size = 0
    req.on('data', (chunk) => {
      size += chunk.length
      if (size > MAX_BODY) {
        reject(new Error('Payload too large'))
        req.destroy()
        return
      }
      chunks.push(chunk)
    })
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')))
    req.on('error', reject)
  })
}

function isValidFolderPath(value) {
  if (typeof value !== 'string' || !value || value.length > MAX_FOLDER) return false
  if (CONTROL_RE.test(value)) return false
  if (value.startsWith('/') || value.endsWith('/') || value.includes('\\')) return false
  return value.split('/').every(part => part && part !== '.' && part !== '..' && part === part.trim())
}

function normalizeFolders(list) {
  if (!Array.isArray(list)) return null
  if (list.length > MAX_FOLDERS) return null
  const out = new Set()
  for (const folder of list) {
    if (!isValidFolderPath(folder)) return null
    out.add(folder)
  }
  return [...out].sort()
}

function validateNotePayload(payload) {
  if (!payload || typeof payload !== 'object') return 'Body must be a JSON object'
  const str = (v, max, label) => {
    if (v === undefined || v === null) return ''
    if (typeof v !== 'string') return `${label} must be a string`
    if (v.length > max) return `${label} exceeds ${max} characters`
    return null
  }
  return (
    str(payload.name, MAX_NAME, 'name') ||
    str(payload.content, MAX_CONTENT, 'content') ||
    str(payload.folder, MAX_FOLDER, 'folder') ||
    (payload.format !== undefined && payload.format !== 'md' && payload.format !== 'html'
      ? "format must be 'md' or 'html'"
      : null)
  )
}

// ---- request handling ---------------------------------------------------------

async function handle(req, res) {
  const url = new URL(req.url, `http://${req.headers.host || 'localhost'}`)
  const parts = url.pathname.split('/').filter(Boolean) // ['api', 'notes', id?]

  // CORS preflight for every path.
  if (req.method === 'OPTIONS') {
    res.writeHead(204, {
      'Access-Control-Allow-Origin': '*',
      'Access-Control-Allow-Methods': 'GET, PUT, DELETE, OPTIONS',
      'Access-Control-Allow-Headers': 'Authorization, Content-Type',
      'Access-Control-Max-Age': '86400',
    })
    res.end()
    return
  }

  if (parts[0] !== 'api') return sendError(res, 404, 'Not found')

  // /api/health — liveness probe. Reveals nothing beyond service identity.
  if (req.method === 'GET' && parts[1] === 'health') {
    return sendJson(res, 200, { ok: true, service: 'obsidian-notes-sync', version: 1 })
  }

  // Everything below requires a valid token.
  if (!isAuthorized(req)) return sendError(res, 401, 'Unauthorized')

  // /api/folders — explicit/empty folder list (optional extension, old
  // clients/servers ignore it; the data file field is backward compatible).
  if (parts[1] === 'folders') {
    if (parts[2] !== undefined) return sendError(res, 404, 'Not found')
    if (req.method === 'GET') {
      return sendJson(res, 200, { folders: normalizeFolders(store.folders || []) || [] })
    }
    if (req.method === 'PUT') {
      let payload
      try {
        payload = JSON.parse(await readBody(req))
      } catch {
        return sendError(res, 400, 'Invalid JSON body')
      }
      const folders = normalizeFolders(payload && payload.folders)
      if (!folders) return sendError(res, 400, 'Invalid folders list')
      store.folders = folders
      persistStore()
      return sendJson(res, 200, { ok: true, folders: folders.length })
    }
    return sendError(res, 405, 'Method not allowed')
  }

  if (parts[1] !== 'notes') return sendError(res, 404, 'Not found')
  const id = parts[2] !== undefined ? decodeURIComponent(parts[2]) : null

  if (req.method === 'GET' && !id) {
    if (pruneTombstones()) persistStore()
    return sendJson(res, 200, Object.values(store.notes))
  }

  if (req.method === 'PUT' && id) {
    if (!ID_RE.test(id)) return sendError(res, 400, 'Invalid note id')
    let payload
    try {
      payload = JSON.parse(await readBody(req))
    } catch {
      return sendError(res, 400, 'Invalid JSON body')
    }
    const invalid = validateNotePayload(payload)
    if (invalid) return sendError(res, 400, invalid)
    const existing = store.notes[id] || {}
    store.notes[id] = {
      id,
      name: payload.name || 'Untitled',
      content: payload.content || '',
      format: payload.format || 'md',
      folder: payload.folder || '',
      created: typeof payload.created === 'number' ? payload.created : (existing.created || Date.now()),
      modified: typeof payload.modified === 'number' ? payload.modified : Date.now(),
      deleted: false, // uploading always un-deletes
      updatedAt: Date.now(),
    }
    persistStore()
    return sendJson(res, 200, { ok: true, id })
  }

  if (req.method === 'DELETE' && id) {
    if (!ID_RE.test(id)) return sendError(res, 400, 'Invalid note id')
    if (store.notes[id]) {
      store.notes[id].deleted = true
      store.notes[id].deletedAt = Date.now()
      store.notes[id].updatedAt = Date.now()
    } else {
      // Tombstone an id we've never seen (device deleted before ever syncing
      // the create — legal, keeps other devices from re-importing it).
      store.notes[id] = {
        id, name: '', content: '', format: 'md', folder: '',
        created: Date.now(), modified: Date.now(),
        deleted: true, deletedAt: Date.now(), updatedAt: Date.now(),
      }
    }
    persistStore()
    return sendJson(res, 200, { ok: true, id })
  }

  return sendError(res, 405, 'Method not allowed')
}

// ---- boot ---------------------------------------------------------------------

loadStore()
if (pruneTombstones()) persistStore(true)

const server = http.createServer((req, res) => {
  handle(req, res).catch((e) => {
    console.error('ERROR handling request:', e.message)
    if (!res.headersSent) sendError(res, e.message === 'Payload too large' ? 413 : 500, e.message)
  })
})

server.listen(PORT, HOST, () => {
  console.log(`obsidian-notes-sync listening on http://${HOST}:${PORT}`)
  console.log(`  data file: ${DATA_FILE}`)
  console.log(`  notes:     ${Object.keys(store.notes).length}`)
  console.log(`  tokens:    ${TOKENS.length} configured`)
})

// Flush pending writes on shutdown so a sync burst is never lost.
function shutdown() {
  persistStore(true)
  server.close(() => process.exit(0))
  setTimeout(() => process.exit(0), 2000).unref()
}
process.on('SIGINT', shutdown)
process.on('SIGTERM', shutdown)
