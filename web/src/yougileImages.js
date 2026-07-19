/**
 * YouGile image import / export.
 *
 * YouGile task descriptions are raw text — sometimes markdown, sometimes
 * HTML — but image references inside them are usually absolute URLs
 * pointing at YouGile's CDN (`https://yougile.com/...` or similar). When
 * importing a task as a note we want to localise those URLs so the image
 * keeps rendering after a network hiccup, in offline mode, or after the
 * YouGile task is deleted.
 *
 * Two directions are supported:
 *
 *   importDescriptionImages(content, { adapter?, notePath? })
 *     Scans for every http(s) image URL, downloads the bytes, and rewrites
 *     the URL. In vault mode (adapter === null) the bytes are embedded as
 *     a `data:` URL; in project mode they're written to `attachments/`
 *     under the project root and the markdown points at the relative path.
 *
 *   embedImagesForExport(content, { adapter?, notePath? })
 *     Inverse — for every local image reference (data: URL, project
 *     relative path), resolves it to bytes and embeds as `data:` URL so
 *     the description YouGile receives is self-contained.
 *
 * Both functions are idempotent and best-effort: failed fetches leave the
 * original URL untouched.
 */

import { dirname, joinPath, sanitizeFileName } from './project.js'

// Heuristic list of extensions we'll treat as images. URL without an
// extension but with `image` in the content-type also counts.
const IMG_EXTS = ['png', 'jpg', 'jpeg', 'gif', 'webp', 'svg', 'bmp', 'avif']

// Match <img src="..."> and ![](…) forms, capturing the URL.
// Doesn't match data:/blob:/file: URLs — those are already local.
const IMG_URL_RE = /(!\[[^\]]*\]\(([^)\s]+)(?:\s+"[^)]*")?\))|(<img[^>]*\bsrc=["']([^"']+)["'][^>]*>)/gi

const ABS_URL_RE = /^https?:\/\//i

// In-memory cache: same URL → same data/ref string. Lives for the page
// session, so repeat imports of the same task don't re-download.
const _cache = new Map()

/**
 * Scan `content` for every image URL it references. Returns a list of
 * unique absolute http(s) URLs.
 */
export function extractImageUrls(content) {
  if (!content) return []
  const out = new Set()
  for (const m of content.matchAll(IMG_URL_RE)) {
    const url = m[2] || m[4]
    if (url && ABS_URL_RE.test(url)) out.add(url)
  }
  return [...out]
}

/**
 * Download `url` and return { bytes, mime }.
 * Swallows errors — returns null on failure.
 */
async function fetchImage(url) {
  try {
    const res = await fetch(url, { credentials: 'omit', redirect: 'follow' })
    if (!res.ok) return null
    const mime = (res.headers.get('content-type') || '').split(';')[0].trim() || 'application/octet-stream'
    const buf = await res.arrayBuffer()
    return { bytes: new Uint8Array(buf), mime }
  } catch {
    return null
  }
}

function mimeToExt(mime) {
  const map = {
    'image/png': 'png', 'image/jpeg': 'jpg', 'image/jpg': 'jpg',
    'image/gif': 'gif', 'image/webp': 'webp', 'image/svg+xml': 'svg',
    'image/bmp': 'bmp', 'image/avif': 'avif', 'image/x-icon': 'ico',
  }
  return map[mime.toLowerCase()] || 'bin'
}

function bytesToDataUrl(bytes, mime) {
  let bin = ''
  const chunk = 0x8000
  for (let i = 0; i < bytes.length; i += chunk) {
    bin += String.fromCharCode.apply(null, bytes.subarray(i, i + chunk))
  }
  return `data:${mime};base64,${btoa(bin)}`
}

/**
 * Pick a unique filename for `url` inside the project's `attachments/`
 * folder. De-dupe against `usedNames` so two URLs with the same basename
 * don't collide.
 */
function pickAttachmentName(url, mime, usedNames) {
  let base = 'image'
  try {
    const u = new URL(url)
    const file = u.pathname.split('/').pop()
    if (file && file.includes('.')) base = file
  } catch {}
  const safe = sanitizeFileName(base)
  const ext = IMG_EXTS.includes(safe.split('.').pop()?.toLowerCase())
    ? ''
    : '.' + mimeToExt(mime)
  let candidate = safe.endsWith(ext) ? safe : safe + ext
  let i = 1
  while (usedNames.has(candidate)) {
    const dot = safe.lastIndexOf('.')
    const stem = dot > 0 ? safe.slice(0, dot) : safe
    const origExt = dot > 0 ? safe.slice(dot) : ''
    candidate = `${stem}-${i++}${origExt || ext}`
  }
  usedNames.add(candidate)
  return candidate
}

// ---- import --------------------------------------------------------------

/**
 * Replace every absolute http(s) image URL in `content` with a local
 * reference. Downloads each image exactly once.
 *
 * Options:
 *   adapter   project.js adapter (null/undefined for vault mode)
 *   notePath  relative path of the host note inside the project (used to
 *             resolve attachment destinations)
 *
 * Returns { content, downloaded: number, failed: string[] }.
 */
export async function importDescriptionImages(content, opts = {}) {
  if (!content) return { content: content || '', downloaded: 0, failed: [] }
  const urls = extractImageUrls(content)
  if (urls.length === 0) return { content, downloaded: 0, failed: [] }

  const adapter = opts.adapter || null
  const usedNames = new Set()
  const failed = []
  let downloaded = 0

  // Pre-resolve every URL → replacement string.
  const replacements = await Promise.all(urls.map(async url => {
    if (_cache.has(url)) return { url, replacement: _cache.get(url) }
    const img = await fetchImage(url)
    if (!img) { failed.push(url); return { url, replacement: null } }
    let replacement
    if (adapter && adapter.kind === 'local') {
      // Local-electron project: write the image to disk and emit a
      // project-relative `attachments/...` path.
      const name = pickAttachmentName(url, img.mime, usedNames)
      const rel = joinPath('attachments', name)
      try {
        await adapter.writeBinary(rel, img.bytes)
        replacement = rel
        downloaded++
      } catch {
        // Fallback to data URL if the write fails (e.g. quota).
        replacement = bytesToDataUrl(img.bytes, img.mime)
        downloaded++
      }
    } else if (adapter && adapter.kind === 'yandex') {
      // Yandex project: same convention — upload to attachments/ and
      // reference relatively.
      const name = pickAttachmentName(url, img.mime, usedNames)
      const rel = joinPath('attachments', name)
      try {
        await adapter.writeBinary(rel, img.bytes)
        replacement = rel
        downloaded++
      } catch {
        replacement = bytesToDataUrl(img.bytes, img.mime)
        downloaded++
      }
    } else {
      // Vault mode — embed as data URL.
      replacement = bytesToDataUrl(img.bytes, img.mime)
      downloaded++
    }
    _cache.set(url, replacement)
    return { url, replacement }
  }))

  // Apply replacements: rewrite both `![alt](url)` and `<img src="url">`.
  let out = content
  for (const { url, replacement } of replacements) {
    if (!replacement) continue
    // Escape regex special chars in the URL.
    const esc = url.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
    // markdown form: ![alt](url)
    out = out.replace(new RegExp('(!\\[[^\\]]*\\]\\()' + esc + '(\\))', 'gi'), `$1${replacement}$2`)
    // html form: <img src="url">
    out = out.replace(new RegExp('(<img[^>]*\\bsrc=["\'])' + esc + '(["\'])', 'gi'), `$1${replacement}$2`)
  }
  return { content: out, downloaded, failed }
}

// ---- export --------------------------------------------------------------

/**
 * Walk every image reference in `content` and resolve it to bytes (via
 * the project adapter, or directly from data: URLs), then re-emit the
 * content with every image as a `data:` URL — so the description YouGile
 * receives is fully self-contained.
 *
 * Returns the rewritten content (string). On any error, the original
 * reference is kept untouched.
 */
export async function embedImagesForExport(content, opts = {}) {
  if (!content) return content || ''
  const adapter = opts.adapter || null

  const srcs = new Set()
  for (const m of content.matchAll(IMG_URL_RE)) {
    const src = m[2] || m[4]
    if (src) srcs.add(src)
  }
  if (srcs.size === 0) return content

  const embeds = await Promise.all([...srcs].map(async src => {
    // Already an absolute URL — leave alone (YouGile can fetch it itself).
    if (ABS_URL_RE.test(src)) return { src, replacement: null }
    // data: URLs pass through unchanged.
    if (/^data:/i.test(src)) return { src, replacement: null }

    // Resolve to bytes.
    let bytes = null, mime = 'image/png'
    try {
      if (adapter) {
        const url = await adapter.resolveImageUrl(src, opts.notePath || '')
        if (url && url.startsWith('data:')) {
          // Adapter already gave us a data URL — pass it through.
          return { src, replacement: url }
        }
        if (url) {
          const res = await fetch(url)
          if (res.ok) {
            mime = (res.headers.get('content-type') || '').split(';')[0].trim() || mime
            bytes = new Uint8Array(await res.arrayBuffer())
          }
        }
      } else if (src.startsWith('blob:')) {
        const res = await fetch(src)
        if (res.ok) {
          mime = (res.headers.get('content-type') || '').split(';')[0].trim() || mime
          bytes = new Uint8Array(await res.arrayBuffer())
        }
      }
    } catch { /* leave null */ }
    if (!bytes) return { src, replacement: null }
    return { src, replacement: bytesToDataUrl(bytes, mime) }
  }))

  let out = content
  for (const { src, replacement } of embeds) {
    if (!replacement) continue
    const esc = src.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
    out = out.replace(new RegExp('(!\\[[^\\]]*\\]\\()' + esc + '(\\))', 'gi'), `$1${replacement}$2`)
    out = out.replace(new RegExp('(<img[^>]*\\bsrc=["\'])' + esc + '(["\'])', 'gi'), `$1${replacement}$2`)
  }
  return out
}

/** Clear the in-memory URL→data cache (useful after a big import). */
export function clearImageCache() { _cache.clear() }
