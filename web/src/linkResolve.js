/**
 * Resolve a wiki-link target (as clicked in preview or metadata) to a note
 * without guessing when several notes match.
 *
 * Supported forms:
 *   [[Заметка]]                — unique name anywhere in the tree
 *   [[A/Заметка]]              — path relative to the current note's folder
 *   [[A/Заметка.md]]           — explicit extension
 *   [[Заметка#Заголовок|алиас]] — anchors and aliases are ignored for lookup
 *   [[../Other/Заметка]]       — relative traversal, clamped at the root
 *
 * Returns `{ status: 'ok', id, path }`, `{ status: 'ambiguous', candidates }`
 * or `{ status: 'missing' }`.
 */

const split = p => String(p || '').replace(/\\/g, '/').split('/').filter(Boolean)
const stem = p => String(p || '').replace(/\.(md|markdown)$/i, '')

function parseTarget(raw) {
  let target = String(raw ?? '')
  const pipe = target.indexOf('|')
  if (pipe >= 0) target = target.slice(0, pipe)
  const hash = target.indexOf('#')
  if (hash >= 0) target = target.slice(0, hash)
  target = target.trim()
  if (!target) return null
  try { target = decodeURIComponent(target) } catch { /* keep raw */ }
  return target
}

function resolveRelative(target, baseFolder) {
  const base = split(baseFolder)
  const parts = target.replace(/\\/g, '/').split('/')
  for (const part of parts) {
    if (!part || part === '.') continue
    if (part === '..') {
      if (base.length) base.pop()
      continue
    }
    base.push(part)
  }
  return base.join('/')
}

export function resolveLinkTarget(raw, { notes = [], activeFolder = '', isProject = false } = {}) {
  const target = parseTarget(raw)
  if (!target) return { status: 'missing' }
  const rawTarget = target.replace(/^\/+/, '')
  const explicitRelative = /^\.{1,2}\//.test(rawTarget)
  const normalized = explicitRelative ? resolveRelative(rawTarget, activeFolder) : rawTarget
  const lowered = normalized.toLowerCase()
  const lowerRoot = rawTarget.toLowerCase()

  const candidates = notes.map(note => {
    const path = note._path || note.path || ''
    const fullLower = String(path).toLowerCase()
    return {
      note,
      path,
      fullLower,
      stemLower: stem(fullLower),
      nameLower: stem(String(note.name || '')).toLowerCase(),
    }
  }).filter(c => c.path)

  const hasSlash = lowered.includes('/')
  let matches = []
  if (hasSlash || explicitRelative) {
    const stemmedTarget = stem(lowered)
    matches = candidates.filter(c => c.fullLower === lowered || c.stemLower === stemmedTarget)
    if (!matches.length && !explicitRelative) {
      // Partial path suffix such as `Sub/Plan` for `A/Sub/Plan.md`.
      matches = candidates.filter(c => c.stemLower.endsWith('/' + stemmedTarget) || c.stemLower === stemmedTarget)
    }
  } else {
    const targetStem = stem(lowered)
    matches = candidates.filter(c => c.nameLower === targetStem || c.stemLower === targetStem || c.fullLower === lowerRoot)
  }

  // Deduplicate by note id (a note can match both name and path tests).
  const seen = new Set()
  const unique = []
  for (const m of matches) {
    const key = m.note.id ?? m.path
    if (seen.has(key)) continue
    seen.add(key)
    unique.push(m)
  }
  if (!unique.length) return { status: 'missing' }
  if (unique.length > 1) {
    return {
      status: 'ambiguous',
      candidates: unique.map(m => m.path).sort((a, b) => a.localeCompare(b)),
    }
  }
  const [only] = unique
  return { status: 'ok', id: only.note.id, path: only.path }
}
