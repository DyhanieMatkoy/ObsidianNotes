import { describe, it, expect } from 'vitest'
import { resolveLinkTarget } from '../src/linkResolve.js'

const notes = [
  { id: 'a', name: 'План', _path: 'A/План.md' },
  { id: 'b', name: 'План', _path: 'B/План.md' },
  { id: 'c', name: 'Итоги', _path: 'A/Sub/Итоги.markdown' },
  { id: 'd', name: 'Уникальная', _path: 'C/Уникальная.md' },
]

describe('resolveLinkTarget', () => {
  it('reports ambiguous name-only links instead of guessing', () => {
    const result = resolveLinkTarget('План', { notes, activeFolder: 'A' })
    expect(result.status).toBe('ambiguous')
    expect(result.candidates).toEqual(['A/План.md', 'B/План.md'])
  })

  it('resolves path links with anchors, aliases and extensions', () => {
    expect(resolveLinkTarget('A/План#Раздел|подпись', { notes, activeFolder: 'C' })).toMatchObject({ status: 'ok', id: 'a' })
    expect(resolveLinkTarget('B/План.md', { notes })).toMatchObject({ status: 'ok', id: 'b' })
    expect(resolveLinkTarget('Уникальная.md', { notes })).toMatchObject({ status: 'ok', id: 'd' })
  })

  it('supports relative traversal and suffix paths', () => {
    expect(resolveLinkTarget('../B/План', { notes, activeFolder: 'A' })).toMatchObject({ status: 'ok', id: 'b' })
    expect(resolveLinkTarget('./Sub/Итоги', { notes, activeFolder: 'A' })).toMatchObject({ status: 'ok', id: 'c' })
    expect(resolveLinkTarget('Sub/Итоги', { notes, activeFolder: 'A' })).toMatchObject({ status: 'ok', id: 'c' })
  })

  it('returns missing for unknown or empty targets', () => {
    expect(resolveLinkTarget('Нет такой', { notes }).status).toBe('missing')
    expect(resolveLinkTarget('   ', { notes }).status).toBe('missing')
  })
})
