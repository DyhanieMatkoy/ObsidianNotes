import { describe, it, expect, vi } from 'vitest'
import { buildWikiBundle, newWikiState, ensurePageIds, movePageId, pageAddress, publishWiki, unpublishWiki, viewerAddress } from '../src/wiki.js'
import { pageHtml, validBundle } from '../src/wiki-viewer/content.js'
const png = new Uint8Array([137, 80, 78, 71])
const notes = () => [
  { key: 'ТЗ.md', title: 'Техническое задание', content: '---\nprivate: hidden-metadata\n---\n# Задание\n\n| Поле | Срок |\n|---|---|\n| A | B |\n\n[[Инструкция|Открыть]]\n\n[Далее](Инструкция.md)\n\n![[attachments/screen.png]]\n\npass:password-never-publish\n\n<script>alert(1)</script>\n\n```md\n[[literal]]\n```' },
  { key: 'Инструкция.md', title: 'Инструкция', content: 'Описание.\n\n![Экран](attachments/screen.png)' },
]
function diskMock() {
  let bytes
  return {
    verifyToken: vi.fn(async () => 'owner-login'),
    ensureFolder: vi.fn(async () => {}),
    downloadFile: vi.fn(async () => { if (!bytes) throw Object.assign(new Error('Not found'), { status: 404 }); return bytes }),
    uploadFile: vi.fn(async (_token, _path, value) => { bytes = value }),
    publishResource: vi.fn(async () => 'https://disk.yandex.ru/d/public-key'),
    unpublishResource: vi.fn(async () => {}),
  }
}
describe('wiki publication', () => {
  it('normalizes the viewer path so redirects cannot lose a project link', () => {
    expect(viewerAddress('https://example.com/wiki')).toBe('https://example.com/wiki/')
    expect(viewerAddress('https://example.com')).toBe('https://example.com/wiki/')
    expect(() => viewerAddress('https://example.com/other/')).toThrow('/wiki/')
  })
  it('builds selected pages, tables, page links and deduplicated images without secrets, metadata or scripts', async () => {
    const state = newWikiState('Проект')
    const { bundle, bytes } = await buildWikiBundle({ state, notes: notes(), readBinary: async () => png })
    expect(validBundle(bundle)).toBe(true)
    expect(bundle.pages).toHaveLength(2)
    expect(Object.keys(bundle.assets)).toHaveLength(1)
    expect(bundle.pages[0].html).toContain('<table>')
    expect(bundle.pages[0].html).toContain('#page=' + state.pages['Инструкция.md'].id)
    expect(bundle.pages[0].html).toContain('[[literal]]')
    const text = new TextDecoder().decode(bytes)
    expect(text).not.toContain('password-never-publish')
    expect(text).not.toContain('hidden-metadata')
    expect(text).not.toContain('<script>')
    expect(pageHtml(bundle.pages[0], bundle.assets)).toContain('data:image/png;base64,')
    expect(text).not.toContain('attachments/screen.png')
  })
  it('keeps links through edits, title changes and file renames in the app', async () => {
    const state = newWikiState('Проект'); ensurePageIds(state, notes()); state.publicUrl = 'https://disk.yandex.ru/d/public-key'
    const id = state.pages['ТЗ.md'].id
    const link = pageAddress(state, id)
    movePageId(state, 'ТЗ.md', 'Новое ТЗ.md')
    await buildWikiBundle({ state, notes: [{ key: 'Новое ТЗ.md', title: 'Новое имя', content: 'Другой текст' }] })
    expect(state.pages['Новое ТЗ.md'].id).toBe(id)
    expect(pageAddress(state, id)).toBe(link)
  })
  it('does not pull unselected pages into a publication', async () => {
    const state = newWikiState()
    const { bundle } = await buildWikiBundle({ state, notes: [{ key: 'one.md', title: 'Одна', content: '[[Секретная]] и [закрыто](private.md)' }] })
    expect(bundle.pages).toHaveLength(1)
    expect(bundle.pages[0].html).not.toContain('href=')
    expect(bundle.pages[0].html).not.toContain('private.md')
  })
  it('rejects missing attachments, traversal, external images and insecure reader URLs', async () => {
    for (const src of ['../../outside.png', 'https://example.com/image.png', 'file:///C:/private.png', '%2e%2e/%2e%2e/a.png']) {
      await expect(buildWikiBundle({ state: newWikiState(), notes: [{ key: 'page.md', title: 'Page', content: `![](${src})` }], readBinary: async () => png })).rejects.toThrow()
    }
    await expect(buildWikiBundle({ state: newWikiState(), notes: notes(), readBinary: async () => { throw new Error('Missing image') } })).rejects.toThrow('Missing image')
    const state = newWikiState(); state.viewerUrl = 'http://example.com/wiki/'
    await expect(publishWiki({ state, notes: [], token: 'test', disk: diskMock(), saveState: async () => {} })).rejects.toThrow('HTTPS')
  })
  it('persists IDs before upload, updates one snapshot, keeps links after token renewal, revokes sharing', async () => {
    const state = newWikiState('Проект'), disk = diskMock(), saveState = vi.fn(async () => {})
    const selected = [{ key: 'page.md', title: 'Страница', content: 'Первая версия' }]
    await publishWiki({ state, notes: selected, token: 'test', disk, saveState })
    expect(saveState.mock.invocationCallOrder[0]).toBeLessThan(disk.uploadFile.mock.invocationCallOrder[0])
    const url = pageAddress(state, state.pages['page.md'].id)
    await publishWiki({ state, notes: [{ ...selected[0], content: 'Обновлено' }], token: 'renewed-token', disk, saveState })
    expect(pageAddress(state, state.pages['page.md'].id)).toBe(url)
    expect(disk.uploadFile.mock.calls[1][1]).toBe(disk.uploadFile.mock.calls[0][1])
    await unpublishWiki({ state, token: 'renewed-token', disk, saveState })
    expect(state.publicUrl).toBe('')
    expect(disk.unpublishResource).toHaveBeenCalledOnce()
  })
  it('does not publish an incomplete upload and retains IDs for retry', async () => {
    const state = newWikiState(), disk = diskMock()
    disk.uploadFile.mockRejectedValueOnce(new Error('Offline'))
    const args = { state, notes: [{ key: 'one.md', title: 'Одна', content: 'Текст' }], token: 'test', disk, saveState: async () => {} }
    await expect(publishWiki(args)).rejects.toThrow('Offline')
    const id = state.pages['one.md'].id
    expect(disk.publishResource).not.toHaveBeenCalled()
    await publishWiki(args)
    expect(state.pages['one.md'].id).toBe(id)
  })
  it('detects an update from another device before overwriting it', async () => {
    const state = newWikiState(), disk = diskMock()
    disk.downloadFile.mockResolvedValue(new TextEncoder().encode(JSON.stringify({ id: state.id, revision: 'another-device' })))
    await expect(publishWiki({ state, notes: [{ key: 'one', title: 'Одна', content: 'Текст' }], token: 'test', disk, saveState: async () => {} })).rejects.toThrow('другом устройстве')
    expect(disk.uploadFile).not.toHaveBeenCalled()
  })
  it('rejects imported wiki settings that attempt to point outside its publication folder', async () => {
    const state = newWikiState(), disk = diskMock()
    state.id = '../private'
    await expect(publishWiki({ state, notes: [], token: 'test', disk, saveState: async () => {} })).rejects.toThrow('настройки')
    expect(disk.ensureFolder).not.toHaveBeenCalled()
  })
})
