import { describe, expect, it } from 'vitest'
import {
  TreeError, assertValidPath, assertValidName, joinPath, dirname, basename,
  isDescendant, isSameOrDescendant, applyMove, parentFolders, ancestorFolders,
  isMarkdownName, noteNameOf, isExcludedFromNoteTree, normalizeEntry,
  buildTree, defaultCapabilities, requireCapability, validateMove, splitPath,
} from '../src/tree.js'

describe('path validation', () => {
  it('accepts root and relative slash paths, preserving case and unicode', () => {
    expect(assertValidPath('')).toBe('')
    expect(assertValidPath('Папка/Sub/файл.md')).toBe('Папка/Sub/файл.md')
    expect(splitPath('')).toEqual([])
    expect(splitPath('A/B')).toEqual(['A', 'B'])
    expect(joinPath('A', 'B/C')).toBe('A/B/C')
    expect(dirname('A/B/C')).toBe('A/B')
    expect(basename('A/B/C')).toBe('C')
    expect(dirname('root.md')).toBe('')
    expect(basename('')).toBe('')
  })

  it('rejects absolute paths, empty segments, dot segments, backslashes, traversal and control chars with explanations', () => {
    const bad = [
      ['/abs', /Абсолютный/],
      ['C:/win', /Абсолютный/],
      ['\\\\server\\share', /Абсолютный/],
      ['a\\b', /Обратный слеш/],
      ['a//b', /Пустой сегмент/],
      ['a/', /Пустой сегмент/],
      ['/a', /Абсолютный/],
      ['a/./b', /«\.»/],
      ['a/../b', /«\.\.»/],
      ['a/\u0001b', /управляющие/],
      [' leading', /пробел/],
      ['trailing ', /пробел/],
      ['~user', /~|Абсолютный/],
    ]
    for (const [path, re] of bad) {
      expect(() => assertValidPath(path), path).toThrow(re)
    }
    expect(() => assertValidPath('', { allowRoot: false })).toThrow(TreeError)
    expect(() => assertValidPath(null)).toThrow(/строкой/)
  })

  it('validates adapter specific names and reserved names', () => {
    expect(() => assertValidName('CON.txt', { platform: 'windows' })).toThrow(/Зарезервированное/)
    expect(() => assertValidName('lpt1', { platform: 'windows' })).toThrow(/Зарезервированное/)
    expect(() => assertValidName('a:b', { platform: 'windows' })).toThrow(/Windows/)
    expect(() => assertValidName('name.', { platform: 'windows' })).toThrow(/точкой/)
    expect(() => assertValidName('a:b', { platform: 'yandex' })).toThrow(/Яндекс/)
    expect(() => assertValidName('a?b', { platform: 'android' })).toThrow(/недопустимые/)
    expect(() => assertValidName('a/b')).toThrow(/разделители/)
    expect(() => assertValidName('..')).toThrow(/Недопустимое/)
    expect(() => assertValidName('')).toThrow(/пустым/)
    expect(() => assertValidName('custom', { reserved: ['custom'] })).toThrow(/зарезервировано/)
    expect(assertValidName('Обычное имя.md')).toBe('Обычное имя.md')
  })
})

describe('move and relation helpers', () => {
  it('computes descendants and folder chains without treating siblings as descendants', () => {
    expect(isDescendant('A/B', 'A')).toBe(true)
    expect(isDescendant('AB', 'A')).toBe(false)
    expect(isDescendant('A', 'A')).toBe(false)
    expect(isDescendant('A', '')).toBe(true)
    expect(isSameOrDescendant('A', 'A')).toBe(true)
    expect(parentFolders('A/B/c.md')).toEqual(['A', 'A/B'])
    expect(ancestorFolders('A/B', { includeSelf: true })).toEqual(['A', 'A/B'])
    expect(ancestorFolders('A/B')).toEqual(['A'])
  })

  it('maps exact moves always and descendants only for directory moves', () => {
    const moves = [
      { from: 'docs/one.md', to: 'one.md', dir: false },
      { from: 'docs', to: 'guide', dir: true },
    ]
    expect(applyMove('docs/one.md', moves)).toBe('one.md')
    expect(applyMove('docs/two.md', moves)).toBe('guide/two.md')
    const fileOnly = [{ from: 'docs', to: 'guide', dir: false }]
    expect(applyMove('docs', fileOnly)).toBe('guide')
    expect(applyMove('docs/two.md', fileOnly)).toBe('docs/two.md')
  })

  it('validateMove rejects root, self, into descendant and collisions', () => {
    const entries = [{ path: 'docs' }, { path: 'docs/a.md' }, { path: 'Other' }]
    expect(() => validateMove({ entries, from: '', to: 'x' })).toThrow(/Корень|ROOT|нельзя/i)
    expect(() => validateMove({ entries, from: 'docs', to: 'docs' })).toThrow(/совпадает/)
    expect(() => validateMove({ entries, from: 'docs', to: 'docs/a.md/inner' })).toThrow(/потомка/)
    expect(() => validateMove({ entries, from: 'docs', to: 'Other' })).toThrow(/существует/)
    expect(() => validateMove({ entries, from: 'missing', to: 'x' })).toThrow(/не найден/)
    expect(validateMove({ entries, from: 'docs', to: 'new', caseSensitive: false }).path).toBe('docs')
    expect(() => validateMove({ entries, from: 'docs', to: 'OTHER', caseSensitive: false })).toThrow(/существует/)
  })
})

describe('tree building and capabilities', () => {
  it('normalises entries and builds a deterministic tree including empty folders and non-note files', () => {
    const entries = [
      { path: 'Projects', kind: 'directory' },
      { path: 'Projects/Empty', kind: 'directory' },
      { path: 'Projects/Plan.md', kind: 'note', id: 'n1', modified: 5 },
      { path: 'Projects/data.bin', kind: 'file' },
      { path: 'Root.markdown', kind: 'note' },
      { path: '.hidden', kind: 'directory' },
      { path: '.hidden/secret.md', kind: 'note' },
    ]
    expect(normalizeEntry({ path: 'A/b.md', name: 'b.md', kind: 'note', id: 'x' })).toEqual({ path: 'A/b.md', name: 'b.md', kind: 'note', id: 'x' })
    expect(isMarkdownName('A.MD')).toBe(true)
    expect(isMarkdownName('A.markdown')).toBe(true)
    expect(noteNameOf('A.markdown')).toBe('A')
    expect(isExcludedFromNoteTree('attachments/a.png')).toBe(true)
    expect(isExcludedFromNoteTree('.git/config')).toBe(true)
    expect(isExcludedFromNoteTree('docs/attachments/a.md')).toBe(true)
    expect(isExcludedFromNoteTree('docs/a.md')).toBe(false)

    const tree = buildTree(entries)
    expect(tree.map(n => n.path)).toEqual(['.hidden', 'Projects', 'Root.markdown'])
    const projects = tree.find(n => n.path === 'Projects')
    expect(projects.children.map(n => n.path)).toEqual(['Projects/Empty', 'Projects/Plan.md', 'Projects/data.bin'])
    expect(projects.children.find(n => n.path === 'Projects/Empty').kind).toBe('directory')
    expect(projects.children.find(n => n.path === 'Projects/Empty').children).toEqual([])
    expect(projects.children.find(n => n.path === 'Projects/Plan.md').id).toBe('n1')

    // Implicit parent directories are created when only a child path is supplied.
    const implicit = buildTree([{ path: 'A/B/note.md', kind: 'note' }])
    expect(implicit[0].path).toBe('A')
    expect(implicit[0].children[0].path).toBe('A/B')
    // Filter callback can exclude hidden/attachment subtrees from the note tree.
    const filtered = buildTree(entries, { include: e => !isExcludedFromNoteTree(e.path) })
    expect(filtered.some(n => n.path === '.hidden')).toBe(false)
  })

  it('rejects unsupported capabilities with clear explanations', () => {
    const caps = defaultCapabilities({ copy: false, notes: { copy: 'Копирование недоступно в этом хранилище.' } })
    expect(() => requireCapability(caps, 'move')).not.toThrow()
    expect(() => requireCapability(caps, 'copy', 'Копирование')).toThrow(/Копирование.*не поддерживается.*Копирование недоступно/)
    expect(() => requireCapability({ move: 'unsupported' }, 'move')).toThrow(/не поддерживается/)
    expect(defaultCapabilities().limitations).toEqual([])
  })
})
