import { TreeError, assertValidPath, requireCapability } from './tree.js'

const split = path => String(path || '').split('/').filter(Boolean)
const dirname = path => split(path).slice(0, -1).join('/')
const basename = path => split(path).at(-1) || ''
const stem = path => String(path || '').replace(/\.(md|markdown)$/i, '')

function moved(path, moveList) {
  const match = moveList.find(m => path === m.from || (m.dir === true && path.startsWith(m.from + '/')))
  return match ? match.to + path.slice(match.from.length) : path
}

function resolveRelative(path, base) {
  const parts = split(base)
  for (const part of String(path).split('/')) {
    if (!part || part === '.') continue
    if (part === '..') { if (!parts.length) return null; parts.pop() } else parts.push(part)
  }
  return parts.join('/')
}

function relativePath(from, to) {
  const a = split(from), b = split(to)
  while (a.length && b.length && a[0] === b[0]) { a.shift(); b.shift() }
  const up = a.map(() => '..')
  const joined = [...up, ...b].join('/')
  if (joined) return joined
  return basename(to)
}

function isExternalTarget(target) {
  return !target || target.startsWith('#') || /^(?:[a-z][a-z\d+.-]*:|\/)/i.test(target)
}

/**
 * Resolve a link target against the pre-move tree. Never guesses when several
 * notes share the same name: returns `{ ambiguous: true, candidates }`.
 */
function resolveTarget(target, origin, all, wiki) {
  if (isExternalTarget(target)) return { external: true }
  let decoded
  try { decoded = decodeURIComponent(target) } catch { return { missing: true } }
  const exact = resolveRelative(decoded, dirname(origin))
  if (exact !== null) {
    const exactMatch = all.find(p => p === exact)
    if (exactMatch) return { path: exactMatch }
  }
  if (!wiki) return { missing: true }
  if (exact !== null) {
    const stemmed = all.filter(p => stem(p) === stem(exact))
    if (stemmed.length === 1) return { path: stemmed[0] }
    if (stemmed.length > 1) return { ambiguous: true, candidates: stemmed }
  }
  const rootMatches = all.filter(p => stem(p) === stem(decoded))
  if (rootMatches.length === 1) return { path: rootMatches[0] }
  if (rootMatches.length > 1) return { ambiguous: true, candidates: rootMatches }
  const base = basename(decoded)
  const named = all.filter(p => stem(basename(p)) === stem(base))
  if (named.length === 1) return { path: named[0] }
  if (named.length > 1) return { ambiguous: true, candidates: named }
  return { missing: true }
}

function rewriteTarget(raw, origin, newOrigin, all, moves, wiki, issues) {
  const parsed = /^([^#]*)(#[\s\S]*)?$/.exec(raw)
  if (!parsed) return raw
  const targetPart = parsed[1]
  const anchor = parsed[2] || ''
  const resolution = resolveTarget(targetPart, origin, all, wiki)
  if (resolution.ambiguous) {
    issues?.push({
      type: 'ambiguous-link',
      origin,
      target: raw,
      candidates: resolution.candidates,
      message: `Неоднозначная ссылка «${raw}» в «${origin || 'корень'}»: подходят ${resolution.candidates.join(', ')}. Ссылка оставлена без изменений.`,
    })
    return raw
  }
  if (!resolution.path) return raw
  const target = resolution.path
  const newTarget = moved(target, moves)
  if (newTarget === target && dirname(origin) === dirname(newOrigin)) return raw
  let result = relativePath(dirname(newOrigin), newTarget)
  if (wiki && !/\.(md|markdown)$/i.test(targetPart)) result = stem(result)
  // Preserve percent-encoding style: encoded links stay encoded, and new
  // spaces are encoded for normal Markdown destinations (angle brackets are
  // handled by the caller and keep their spaces).
  if (/%[0-9a-f]{2}/i.test(targetPart)) {
    result = result.split('/').map(encodeURIComponent).join('/')
  } else if (!wiki && / /.test(result)) {
    result = result.replace(/ /g, '%20')
  }
  return result + anchor
}

// Operate on text tokens so fenced and inline code remain byte-for-byte unchanged.
export function rewriteMarkdown(content, origin, all, moves, issues = null) {
  const text = String(content ?? '')
  const newOrigin = moved(origin, moves)
  const transform = raw => raw
    .replace(/(!?)\[\[([^\]|]+)(\|[^\]]*)?\]\]/g, (whole, bang, target, alias = '') => {
      const next = rewriteTarget(target, origin, newOrigin, all, moves, true, issues)
      return next === target ? whole : `${bang}[[${next}${alias}]]`
    })
    .replace(/(!?\[[^\]\n]*\]\()(<[^>\n]+>|[^\s)]+)([^\n)]*\))/g, (whole, start, rawTarget, end) => {
      const angle = rawTarget.startsWith('<'), target = angle ? rawTarget.slice(1, -1) : rawTarget
      const next = rewriteTarget(target, origin, newOrigin, all, moves, false, issues)
      if (next === target) return whole
      // Inside angle brackets a literal space is allowed; otherwise keep the
      // helper's %20 encoding.
      return `${start}${angle ? `<${next.replace(/%20/g, ' ')}>` : next}${end}`
    })
    .replace(/^(\s{0,3}\[[^\]\n]+\]:\s*)(<[^>\n]+>|[^\s]+)(.*)$/gm, (whole, start, rawTarget, end) => {
      const angle = rawTarget.startsWith('<'), target = angle ? rawTarget.slice(1, -1) : rawTarget
      const next = rewriteTarget(target, origin, newOrigin, all, moves, false, issues)
      if (next === target) return whole
      return `${start}${angle ? `<${next.replace(/%20/g, ' ')}>` : next}${end}`
    })
  // Process lines without parsing and reserializing: Markdown reference
  // definitions and blank lines must never disappear during a move.
  let fence = null
  return text.split(/(?<=\n)/).map(line => {
    const marker = /^\s{0,3}(`{3,}|~{3,})/.exec(line)
    if (marker) {
      if (!fence) fence = marker[1]
      else if (marker[1][0] === fence[0] && marker[1].length >= fence.length) fence = null
      return line
    }
    if (fence || /^(?: {4}|\t)/.test(line)) return line
    return line.split(/(`+[^`\n]*`+)/g).map((part, i) => i % 2 ? part : transform(part)).join('')
  }).join('')
}

function isLockedNote(note) {
  if (!note) return false
  if (note.unlocked === true) return false
  if (note.locked === true || note.encrypted === true) return true
  const content = String(note.content || '')
  const fm = /^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/.exec(content)
  return !!fm && /^encrypted:\s*true\s*$/mi.test(fm[1])
}

function cloneWiki(wiki) {
  try { return structuredClone(wiki) } catch { return JSON.parse(JSON.stringify(wiki)) }
}

/**
 * Build a move plan before touching the storage.
 *
 * `entries`: [{ path, kind? }] pre-move entries (files, folders, any types).
 * `moves`: [{ from, to, dir? }] where `dir: true` moves a whole subtree.
 * `notes`: [{ path, content, encrypted?, locked? }] text documents to update.
 * `wiki`:  wiki state ({ pages, selected, ... }).
 *
 * Returns updates only for documents whose content actually changes, plus
 * `issues`/`ambiguousLinks` for links that could not be resolved unambiguously
 * and `lockedNotes` for encrypted/locked notes whose content was left intact.
 */
export function planMoves({ entries, moves, notes = [], wiki = { pages: {}, selected: [] }, caseSensitive = true, capabilities = null }) {
  if (!Array.isArray(moves) || !moves.length) {
    return { moves: [], updates: [], wiki: cloneWiki(wiki), wikiChanged: false, issues: [], ambiguousLinks: [], lockedNotes: [] }
  }
  if (capabilities) {
    requireCapability(capabilities, 'move', 'Перемещение')
    if (notes.some(n => !isLockedNote(n))) requireCapability(capabilities, 'write', 'Сохранение заметок при перемещении')
  }
  const paths = entries.map(e => e.path)
  const norm = p => caseSensitive ? p : p.toLowerCase()
  const pathIndex = new Map(paths.map(p => [norm(p), p]))
  const entriesByPath = new Map(entries.map(e => [norm(e.path), e]))
  const sources = new Set(moves.map(m => norm(m.from)))
  const isDirectory = p => {
    const entry = entriesByPath.get(norm(p))
    if (entry?.kind === 'directory' || entry?.type === 'dir') return true
    if (entry?.kind === 'note' || entry?.kind === 'file' || entry?.type === 'file') return false
    const prefix = norm(p) + '/'
    return paths.some(candidate => norm(candidate).startsWith(prefix))
  }

  for (const m of moves) {
    if (!m.from || !m.to) throw new Error('Недопустимый путь перемещения: путь не может быть пустым.')
    assertValidPath(m.from, { allowRoot: false })
    assertValidPath(m.to, { allowRoot: false })
    if (m.from === m.to) throw new Error('Недопустимый путь перемещения: ' + m.from)
    if (m.to.startsWith(m.from + '/') || (m.dir === true && norm(m.to).startsWith(norm(m.from) + '/'))) throw new Error('Недопустимый путь перемещения: нельзя перенести папку в её потомка (' + m.from + ' → ' + m.to + ').')
    if (!pathIndex.has(norm(m.from))) throw new Error('Источник не найден: ' + m.from)
    if (!isDirectory(m.from) && m.dir === true) throw new Error('Источник не является папкой: ' + m.from)
    if (pathIndex.has(norm(m.to)) && !sources.has(norm(m.to))) throw new Error('Объект уже существует: ' + m.to)
    // Destination parent must already exist; creating intermediate folders is
    // a separate explicit operation and must not happen as a side effect of
    // planning a rename/move.
    const parent = split(m.to).slice(0, -1).join('/')
    if (parent && !(pathIndex.has(norm(parent)) && isDirectory(parent))) {
      throw new Error('Папка назначения не найдена: ' + parent)
    }
    if (moves.some(other => other !== m && (
      norm(other.from) === norm(m.from) ||
      norm(other.from).startsWith(norm(m.from) + '/') ||
      norm(m.from).startsWith(norm(other.from) + '/') ||
      norm(m.to) === norm(other.to) ||
      norm(m.to) === norm(other.from) ||
      norm(m.to) === norm(other.from) ||
      norm(m.to).startsWith(norm(other.to) + '/') ||
      norm(m.to).startsWith(norm(other.from) + '/') ||
      norm(m.from) === norm(other.to) ||
      norm(m.from).startsWith(norm(other.to) + '/')
    ))) throw new Error('Пересекающиеся перемещения недопустимы.')
  }

  const issues = []
  const lockedNotes = []
  const updates = []
  for (const note of notes) {
    const oldPath = note.path
    const newPath = moved(oldPath, moves)
    if (isLockedNote(note)) {
      if (newPath !== oldPath) lockedNotes.push({ path: oldPath, newPath })
      continue
    }
    const original = String(note.content ?? '')
    const content = rewriteMarkdown(original, oldPath, paths, moves, issues)
    if (content !== original) updates.push({ oldPath, path: newPath, original, content })
  }

  const nextWiki = cloneWiki(wiki)
  const pages = {}
  for (const [key, value] of Object.entries(wiki.pages || {})) {
    const next = moved(key, moves)
    if (pages[next]) throw new Error('Конфликт идентификаторов вики: ' + next)
    pages[next] = value
  }
  nextWiki.pages = pages
  if (Array.isArray(nextWiki.selected)) {
    nextWiki.selected = nextWiki.selected.map(key => moved(key, moves))
  }
  const ambiguousLinks = issues.filter(i => i.type === 'ambiguous-link')
  return {
    moves,
    updates,
    wiki: nextWiki,
    wikiChanged: JSON.stringify(wiki) !== JSON.stringify(nextWiki),
    issues,
    ambiguousLinks,
    lockedNotes,
  }
}

/**
 * Execute a move plan with best-effort rollback.
 *
 * Adapters document whether their underlying move is atomic; this helper
 * performs pre-move verification (in planMoves) and ordered moves, but cannot
 * make several filesystem operations transactional. On failure it reverses
 * completed moves/writes and reports both rollback failures and operations
 * that were never attempted. It never resolves/reports success after an error.
 */
export async function executeMovePlan(plan, io, originalWiki) {
  const completed = [], written = []
  let wikiWritten = false
  let current = null
  try {
    for (const move of plan.moves) {
      current = { type: 'move', move }
      await io.move(move.from, move.to)
      completed.push(move)
      if (io.verifyMove) await io.verifyMove(move.to, move.from, move)
      current = null
    }
    for (const update of plan.updates) {
      current = { type: 'write', update }
      written.push(update)
      await io.write(update.path, update.content)
      if (io.verifyWrite) await io.verifyWrite(update.path, update.content, update)
      current = null
    }
    if (plan.wikiChanged) {
      current = { type: 'wiki' }
      wikiWritten = true
      await io.saveWiki(plan.wiki)
      current = null
    }
  } catch (error) {
    const failures = []
    const remaining = []
    const remainingWiki = plan.wikiChanged && !wikiWritten ? ['save wiki state'] : []
    if (current?.type === 'move') {
      const idx = plan.moves.indexOf(current.move)
      const moveIdx = idx < 0 ? plan.moves.length : idx
      remaining.push(
        ...plan.moves.slice(moveIdx).map(m => `move ${m.from} → ${m.to}`),
        ...plan.updates.map(u => `write ${u.path}`),
        ...remainingWiki,
      )
    } else if (current?.type === 'write') {
      const idx = plan.updates.indexOf(current.update)
      const writeIdx = idx < 0 ? plan.updates.length : idx
      remaining.push(
        ...plan.updates.slice(writeIdx).map(u => `write ${u.path}`),
        ...remainingWiki,
      )
    } else if (current?.type === 'wiki' && plan.wikiChanged) {
      remaining.push('save wiki state')
    }
    if (wikiWritten) {
      try { await io.saveWiki(originalWiki) } catch (e) { failures.push('настройки вики: ' + e.message) }
    }
    for (const update of written.reverse()) {
      try { await io.write(update.path, update.original) } catch (e) { failures.push(update.path + ': ' + e.message) }
    }
    for (const move of completed.reverse()) {
      try {
        await io.move(move.to, move.from)
        if (io.verifyMove) await io.verifyMove(move.from, move.to, { ...move, from: move.to, to: move.from })
      } catch (e) { failures.push(move.to + ': ' + e.message) }
    }
    const details = [
      error.message,
      failures.length ? 'Не удалось откатить: ' + failures.join('; ') : 'Изменения отменены.',
      remaining.length ? 'Оставшиеся операции: ' + remaining.join(', ') : '',
    ].filter(Boolean).join('\n')
    const wrapped = new Error(details)
    wrapped.code = error.code || 'MOVE_FAILED'
    wrapped.cause = error
    wrapped.remaining = remaining
    wrapped.rollbackErrors = failures
    wrapped.completed = completed
    wrapped.written = written
    throw wrapped
  }
}

export { TreeError }
