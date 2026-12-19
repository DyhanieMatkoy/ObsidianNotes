import { describe, expect, it } from 'vitest'
import { rewriteMarkdown, planMoves, executeMovePlan } from '../src/fileMoves.js'
const entries = ['docs', 'docs/one.md', 'docs/two.md', 'img', 'img/a.png', 'outside.md'].map(path => ({ path }))
const paths = entries.map(e => e.path)
const wiki = { pages: { 'docs/one.md': { id: 'one' }, 'docs/two.md': { id: 'two' } }, selected: ['docs/one.md'] }
describe('project file moves', () => {
  it('updates links inside moved and unmoved notes, preserving anchors, aliases and code', () => {
    const moves = [{ from: 'docs', to: 'guide', dir: true }]
    const outside = rewriteMarkdown('[[docs/one|Alias]] [text](docs/two.md#part) `[[docs/one]]`\n\n```md\n[[docs/one]]\n```\n', 'outside.md', paths, moves)
    expect(outside).toContain('[[guide/one|Alias]]')
    expect(outside).toContain('[text](guide/two.md#part)')
    expect(outside).toContain('`[[docs/one]]`')
    expect(outside).toContain('```md\n[[docs/one]]\n```')
    const inside = rewriteMarkdown('![image](../img/a.png) [[two]]', 'docs/one.md', paths, [{ from: 'docs/one.md', to: 'one.md', dir: false }])
    expect(inside).toContain('![image](img/a.png)')
    expect(inside).toContain('[[docs/two]]')
  })
  it('remaps descendants and selected pages without changing wiki IDs', () => {
    const plan = planMoves({ entries, moves: [{ from: 'docs', to: 'guide', dir: true }], notes: [], wiki })
    expect(plan.wiki.pages['guide/one.md'].id).toBe('one')
    expect(plan.wiki.selected).toEqual(['guide/one.md'])
    expect(wiki.pages['docs/one.md'].id).toBe('one')
  })
  it('updates reference definitions without changing external links', () => {
    const text = '[ref]: docs/one.md#part "Title"\n[external]: https://example.com/a\n'
    expect(rewriteMarkdown(text, 'outside.md', paths, [{ from: 'docs', to: 'guide', dir: true }])).toBe('[ref]: guide/one.md#part "Title"\n[external]: https://example.com/a\n')
  })
  it('rejects collisions and moving a folder into itself', () => {
    expect(() => planMoves({ entries, moves: [{ from: 'docs', to: 'img', dir: true }], notes: [], wiki })).toThrow('существует')
    expect(() => planMoves({ entries, moves: [{ from: 'docs', to: 'docs/nested', dir: true }], notes: [], wiki })).toThrow('Недопустимый')
  })
  it('reverses completed moves and writes when a later operation fails', async () => {
    const calls = []
    const io = { move: async (a,b) => calls.push(['move',a,b]), write: async (path,content) => { calls.push(['write',path,content]); if(content === 'new') throw Error('failed') }, saveWiki: async () => {} }
    await expect(executeMovePlan({ moves: [{from:'docs',to:'guide'}], updates: [{path:'guide/one.md',original:'old',content:'new'}] }, io, wiki)).rejects.toThrow('Изменения отменены')
    expect(calls).toEqual([['move','docs','guide'],['write','guide/one.md','new'],['write','guide/one.md','old'],['move','guide','docs']])
  })

  it('reports ambiguous links without guessing and leaves them unchanged', () => {
    const dupEntries = [
      { path: 'a', kind: 'directory' }, { path: 'a/dup.md', kind: 'note' },
      { path: 'b', kind: 'directory' }, { path: 'b/dup.md', kind: 'note' },
    ]
    const content = '[[dup]] [[a/dup]]'
    const moved = rewriteMarkdown(content, 'index.md', dupEntries.map(e => e.path), [{ from: 'a', to: 'c', dir: true }], null)
    // Ambiguity collector needs the optional issues array.
    const issues = []
    const rewritten = rewriteMarkdown(content, 'index.md', dupEntries.map(e => e.path), [{ from: 'a', to: 'c', dir: true }], issues)
    expect(rewritten).toBe('[[dup]] [[c/dup]]')
    expect(moved).toBe('[[dup]] [[c/dup]]')
    expect(issues).toHaveLength(1)
    expect(issues[0]).toMatchObject({ type: 'ambiguous-link', origin: 'index.md', target: 'dup' })
    expect(issues[0].candidates.sort()).toEqual(['a/dup.md', 'b/dup.md'])
    const plan = planMoves({
      entries: dupEntries,
      moves: [{ from: 'a', to: 'c', dir: true }],
      notes: [{ path: 'index.md', content }],
    })
    expect(plan.updates[0].content).toBe('[[dup]] [[c/dup]]')
    expect(plan.ambiguousLinks).toHaveLength(1)
  })

  it('rewrites encoded attachment links, anchors, titles and captions while leaving external URLs and code intact', () => {
    const entries = [
      { path: 'docs', kind: 'directory' }, { path: 'docs/a.md', kind: 'note' },
      { path: 'img', kind: 'directory' }, { path: 'img/my photo.png', kind: 'file' },
      { path: 'outside.md', kind: 'note' },
    ]
    const text = [
      '![alt](img/my%20photo.png "Title")',
      '[frag](img/my%20photo.png#part)',
      '![angle](<img/my photo.png>)',
      '![[img/my photo.png|caption]]',
      '![ext](https://example.com/a%20b.png)',
      '[ext](https://example.com/x "T")',
      '`![code](img/my%20photo.png)`',
      '```md',
      '![fenced](img/my%20photo.png)',
      '```',
      '',
    ].join('\n')
    const result = rewriteMarkdown(text, 'outside.md', entries.map(e => e.path), [{ from: 'img', to: 'assets', dir: true }])
    expect(result).toContain('![alt](assets/my%20photo.png "Title")')
    expect(result).toContain('[frag](assets/my%20photo.png#part)')
    expect(result).toContain('![angle](<assets/my photo.png>)')
    expect(result).toContain('![[assets/my photo.png|caption]]')
    expect(result).toContain('![ext](https://example.com/a%20b.png)')
    expect(result).toContain('[ext](https://example.com/x "T")')
    expect(result).toContain('`![code](img/my%20photo.png)`')
    expect(result).toContain('```md\n![fenced](img/my%20photo.png)\n```')
  })

  it('does not rewrite encrypted/locked notes and verifies destinations and capabilities before planning', () => {
    const plan = planMoves({
      entries: [
        { path: 'docs', kind: 'directory' }, { path: 'docs/one.md', kind: 'note' },
        { path: 'docs/secret.md', kind: 'note' }, { path: 'docs/raw.md', kind: 'note' },
      ],
      moves: [{ from: 'docs', to: 'guide', dir: true }],
      notes: [
        { path: 'docs/one.md', content: '[[docs/secret]]' },
        { path: 'docs/secret.md', content: '[[docs/one]]', encrypted: true },
        { path: 'docs/raw.md', content: '---\nencrypted: true\n---\n[[docs/one]]' },
      ],
      wiki: { pages: { 'docs/secret.md': { id: 's' } }, selected: ['docs/secret.md'] },
    })
    expect(plan.updates.map(u => u.oldPath)).toEqual(['docs/one.md'])
    expect(plan.lockedNotes.map(n => n.path).sort()).toEqual(['docs/raw.md', 'docs/secret.md'])
    expect(plan.wiki.pages['guide/secret.md'].id).toBe('s')
    expect(plan.wiki.selected).toEqual(['guide/secret.md'])
    expect(() => planMoves({
      entries: [{ path: 'a.md', kind: 'note' }],
      moves: [{ from: 'a.md', to: 'missing/a.md', dir: false }],
      notes: [],
    })).toThrow(/назначения не найдена/)
    expect(() => planMoves({
      entries: [{ path: 'a.md', kind: 'note' }],
      moves: [{ from: 'a.md', to: 'b.md', dir: false }],
      notes: [],
      capabilities: { move: false, notes: { move: 'Хранилище только для чтения.' } },
    })).toThrow(/не поддерживается.*только для чтения/)
    expect(() => planMoves({
      entries: [{ path: 'a.md', kind: 'note' }],
      moves: [{ from: 'a.md', to: 'b.md', dir: false }],
      notes: [{ path: 'a.md', content: 'x' }],
      capabilities: { move: true, write: false, notes: { write: 'Запись запрещена.' } },
    })).toThrow(/не поддерживается.*Запись запрещена/)
  })

  it('reports rollback failures and remaining operations, never claiming success', async () => {
    const calls = []
    const io = {
      move: async (from) => {
        calls.push(from)
        if (from === 'b') throw Object.assign(new Error('locked file'), { code: 'EBUSY' })
        if (from === 'a2') throw new Error('rollback denied')
      },
      write: async () => {},
      saveWiki: async () => {},
      verifyMove: async () => {},
    }
    const plan = {
      moves: [{ from: 'a', to: 'a2' }, { from: 'b', to: 'b2' }, { from: 'c', to: 'c2' }],
      updates: [{ path: 'b2.md', original: 'old', content: 'new' }],
      wikiChanged: false,
      wiki: wiki,
    }
    let error
    try { await executeMovePlan(plan, io, wiki) } catch (e) { error = e }
    expect(error).toBeTruthy()
    expect(error.message).toContain('locked file')
    expect(error.message).toContain('Не удалось откатить')
    expect(error.message).toContain('rollback denied')
    expect(error.message).toContain('Оставшиеся операции')
    expect(error.remaining).toEqual(['move b → b2', 'move c → c2', 'write b2.md'])
    expect(error.rollbackErrors[0]).toContain('rollback denied')
    expect(calls).toEqual(['a', 'b', 'a2'])
  })
})
