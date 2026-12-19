/**
 * Shared tree/path contract for every storage adapter.
 *
 * Paths are relative to the storage root: root is `''`, segments are joined
 * with `/`, case is preserved. Absolute paths, empty segments, `.`/`..`,
 * backslash separators and control characters are rejected with an explicit
 * error describing the conflict. Names are validated per adapter via
 * `validateName` (the common rules live here, platform rules are passed in).
 */

export class TreeError extends Error {
  constructor(message, code = 'TREE_ERROR', details = {}) {
    super(message)
    this.name = 'TreeError'
    this.code = code
    Object.assign(this, details)
  }
}

const CONTROL_RE = /[\u0000-\u001f\u007f]/

export function splitPath(path) {
  if (typeof path !== 'string') throw new TreeError('Путь должен быть строкой.', 'INVALID_PATH')
  if (path === '') return []
  return path.split('/')
}

/** Validate a relative storage path. Root `''` is allowed by default. */
export function assertValidPath(path, { allowRoot = true } = {}) {
  if (typeof path !== 'string') throw new TreeError('Путь должен быть строкой.', 'INVALID_PATH')
  if (path === '') {
    if (allowRoot) return ''
    throw new TreeError('Корень хранилища нельзя использовать в этой операции.', 'ROOT_FORBIDDEN')
  }
  if (path.startsWith('/') || /^[a-zA-Z]:/.test(path) || path.startsWith('\\\\')) {
    throw new TreeError(`Абсолютный путь запрещён: «${path}».`, 'ABSOLUTE_PATH')
  }
  if (path.includes('\\')) {
    throw new TreeError(`Обратный слеш недопустим в пути (используйте /): «${path}».`, 'INVALID_SEPARATOR')
  }
  if (path.startsWith('~')) {
    throw new TreeError(`Путь не может начинаться с ~: «${path}».`, 'ABSOLUTE_PATH')
  }
  if (CONTROL_RE.test(path)) throw new TreeError(`Путь содержит управляющие символы: «${path}».`, 'INVALID_NAME')
  const parts = path.split('/')
  for (const part of parts) {
    if (part === '') throw new TreeError(`Пустой сегмент пути запрещён: «${path}».`, 'EMPTY_SEGMENT')
    if (part === '.' || part === '..') throw new TreeError(`Сегмент «${part}» недопустим в пути: «${path}».`, 'DOT_SEGMENT')
    if (part !== part.trim()) throw new TreeError(`Имя не должно начинаться или заканчиваться пробелом: «${part}» (путь «${path}»).`, 'INVALID_NAME')
  }
  return path
}

export function assertValidName(name, { platform = 'generic', reserved = [] } = {}) {
  if (typeof name !== 'string' || !name) throw new TreeError('Имя не может быть пустым.', 'INVALID_NAME')
  if (name === '.' || name === '..') throw new TreeError(`Недопустимое имя «${name}».`, 'DOT_SEGMENT')
  if (name.includes('/') || name.includes('\\')) {
    throw new TreeError(`Имя не должно содержать разделители пути: «${name}».`, 'SEPARATOR_IN_NAME')
  }
  if (CONTROL_RE.test(name)) throw new TreeError(`Имя содержит управляющие символы: «${name}».`, 'INVALID_NAME')
  if (name !== name.trim()) throw new TreeError(`Имя не должно начинаться или заканчиваться пробелом: «${name}».`, 'INVALID_NAME')
  if (platform === 'windows') {
    if (/[<>:"|?*]/.test(name)) throw new TreeError(`Имя содержит недопустимые в Windows символы: «${name}».`, 'INVALID_NAME')
    if (/[. ]$/.test(name)) throw new TreeError(`Имя не должно заканчиваться точкой или пробелом: «${name}».`, 'INVALID_NAME')
    const stem = name.split('.')[0].toUpperCase()
    if (/^(CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])$/.test(stem)) {
      throw new TreeError(`Зарезервированное имя Windows: «${name}».`, 'RESERVED_NAME')
    }
  }
  if (platform === 'yandex') {
    if (/[<>:"|?*]/.test(name)) throw new TreeError(`Имя содержит недопустимые для Яндекс Диска символы: «${name}».`, 'INVALID_NAME')
    if (/[. ]$/.test(name)) throw new TreeError(`Имя не должно заканчиваться точкой или пробелом: «${name}».`, 'INVALID_NAME')
  }
  if (platform === 'android') {
    if (/[<>:"|?*]/.test(name)) throw new TreeError(`Имя содержит недопустимые символы: «${name}».`, 'INVALID_NAME')
  }
  if (reserved.includes(name)) throw new TreeError(`Имя зарезервировано: «${name}».`, 'RESERVED_NAME')
  return name
}

export function joinPath(...parts) {
  const clean = []
  for (const part of parts) {
    if (part === undefined || part === null || part === '') continue
    const s = String(part)
    if (s.startsWith('/') || s.endsWith('/')) throw new TreeError(`Недопустимый сегмент пути: «${s}».`, 'INVALID_PATH')
    for (const seg of s.split('/')) {
      if (!seg || seg === '.' || seg === '..' || seg.includes('\\')) {
        throw new TreeError(`Недопустимый сегмент пути: «${s}».`, 'INVALID_PATH')
      }
      clean.push(seg)
    }
  }
  return clean.join('/')
}

export function dirname(path) {
  if (!path) return ''
  const i = path.lastIndexOf('/')
  return i < 0 ? '' : path.slice(0, i)
}

export function basename(path) {
  if (!path) return ''
  const i = path.lastIndexOf('/')
  return i < 0 ? path : path.slice(i + 1)
}

export function splitName(path) {
  return { dir: dirname(path), name: basename(path) }
}

/** True when `path` is inside `parent` (not equal). Root contains everything. */
export function isDescendant(path, parent) {
  if (parent === '') return path !== ''
  return path.startsWith(parent + '/')
}

export function isSameOrDescendant(path, parent) {
  return path === parent || isDescendant(path, parent)
}

/** Rewrite a path using a list of moves ({from,to,dir?}); first match wins. */
export function applyMove(path, moves) {
  const match = moves.find(m => path === m.from || (m.dir === true && path.startsWith(m.from + '/')))
  return match ? match.to + path.slice(match.from.length) : path
}

export function parentFolders(path) {
  const parts = path.split('/').filter(Boolean)
  const out = []
  let acc = ''
  for (const p of parts.slice(0, -1)) {
    acc = acc ? acc + '/' + p : p
    out.push(acc)
  }
  return out
}

export function ancestorFolders(folderPath, { includeSelf = false } = {}) {
  const parts = String(folderPath || '').split('/').filter(Boolean)
  const out = []
  let acc = ''
  const limit = includeSelf ? parts.length : Math.max(0, parts.length - 1)
  for (let i = 0; i < limit; i++) {
    acc = acc ? acc + '/' + parts[i] : parts[i]
    out.push(acc)
  }
  return out
}

export const MARKDOWN_RE = /\.(md|markdown)$/i

export function isMarkdownName(name) {
  return MARKDOWN_RE.test(name || '')
}

export function noteNameOf(name) {
  return isMarkdownName(name) ? name.replace(MARKDOWN_RE, '') : name
}

export function kindOfPath(path) {
  return isMarkdownName(basename(path)) ? 'note' : 'file'
}

/** Hidden directories and attachments stay out of the note tree, but are kept in operations. */
export function isHiddenSegment(segment) {
  return segment.startsWith('.')
}

export function isExcludedFromNoteTree(path) {
  const parts = path.split('/')
  return parts.some(isHiddenSegment) || parts.some(p => p === 'attachments')
}

export function normalizeEntry(entry) {
  const path = assertValidPath(entry.path, { allowRoot: false })
  return {
    path,
    name: entry.name || basename(path),
    kind: entry.kind || (entry.isDirectory || entry.type === 'dir' ? 'directory' : kindOfPath(path)),
    ...(entry.id !== undefined ? { id: entry.id } : {}),
    ...(entry.modified !== undefined ? { modified: entry.modified } : {}),
    ...(entry.hidden !== undefined ? { hidden: entry.hidden } : {}),
  }
}

/** Build a sorted nested tree from entries. Directories are included even when empty. */
export function buildTree(entries, { include = null } = {}) {
  const dirs = new Map()
  const roots = []
  const ensureDir = path => {
    if (!path) return null
    if (dirs.has(path)) return dirs.get(path)
    const node = { path, name: basename(path), kind: 'directory', children: [] }
    dirs.set(path, node)
    const parentPath = dirname(path)
    if (!parentPath) roots.push(node)
    else {
      const parent = ensureDir(parentPath)
      parent.children.push(node)
    }
    return node
  }
  const sorted = [...entries].map(normalizeEntry).sort((a, b) => a.path.localeCompare(b.path))
  for (const entry of sorted) {
    if (include && !include(entry)) continue
    const parts = entry.path.split('/')
    for (let i = 1; i < parts.length; i++) ensureDir(parts.slice(0, i).join('/'))
    if (entry.kind === 'directory') {
      const dir = ensureDir(entry.path)
      if (entry.modified !== undefined) dir.modified = entry.modified
      if (entry.id !== undefined) dir.id = entry.id
    } else {
      const parent = dirname(entry.path)
      const node = { ...entry, kind: entry.kind === 'note' ? 'note' : 'file', children: [] }
      if (parent) ensureDir(parent).children.push(node)
      else roots.push(node)
    }
  }
  const sortRec = node => {
    node.children.sort((a, b) => {
      const rank = node => node.kind === 'directory' ? 0 : node.kind === 'note' ? 1 : 2
      if (rank(a) !== rank(b)) return rank(a) - rank(b)
      return a.name.localeCompare(b.name)
    })
    for (const child of node.children) if (child.children?.length) sortRec(child)
  }
  sortRec({ children: roots })
  return roots
}

export function defaultCapabilities(overrides = {}) {
  return {
    list: true,
    read: true,
    write: true,
    createDirectory: true,
    move: true,
    copy: true,
    remove: true,
    rename: true,
    moveAtomic: true,
    copyAtomic: true,
    caseSensitive: true,
    notes: {},
    limitations: [],
    ...overrides,
  }
}

export function requireCapability(capabilities, name, label = '') {
  if (capabilities && capabilities[name] === false) {
    const reason = capabilities.notes?.[name] || capabilities.limitations?.find?.(l => l.key === name)?.text
    throw new TreeError(
      `Операция «${label || name}» не поддерживается этим хранилищем${reason ? ': ' + reason : '.'}`,
      'UNSUPPORTED',
      { capability: name },
    )
  }
  if (capabilities && capabilities[name] === 'unsupported') {
    throw new TreeError(`Операция «${label || name}» не поддерживается этим хранилищем.`, 'UNSUPPORTED', { capability: name })
  }
}

export function validateMove({ entries, from, to, caseSensitive = true }) {
  assertValidPath(from, { allowRoot: false })
  assertValidPath(to, { allowRoot: false })
  if (from === to) throw new TreeError(`Недопустимый путь перемещения: «${from}» совпадает с назначением.`, 'INVALID_MOVE')
  if (isDescendant(to, from)) {
    throw new TreeError(`Недопустимый путь перемещения: нельзя перенести «${from}» в его потомка «${to}».`, 'MOVE_INTO_SELF')
  }
  const norm = p => caseSensitive ? p : p.toLowerCase()
  const index = new Map(entries.map(e => [norm(e.path), e]))
  const source = index.get(norm(from))
  if (!source) throw new TreeError(`Источник не найден: «${from}».`, 'NOT_FOUND')
  const dest = index.get(norm(to))
  if (dest && norm(from) !== norm(to)) throw new TreeError(`Объект уже существует: «${to}».`, 'ALREADY_EXISTS')
  // Collision with another entry's case variant on case-sensitive stores is allowed,
  // but destination must not collide with a differently-cased existing path on
  // case-insensitive adapters (handled above through `index`).
  return source
}

export function formatPathList(paths, limit = 5) {
  const list = [...paths]
  if (list.length <= limit) return list.join(', ')
  return list.slice(0, limit).join(', ') + ` и ещё ${list.length - limit}`
}
