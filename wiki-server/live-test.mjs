// Creates only synthetic test content in its own UUID folder, then revokes and removes it.
import fs from 'node:fs/promises'
import assert from 'node:assert/strict'
import { newWikiState, publishWiki, unpublishWiki, movePageId, pageAddress } from '../web/src/wiki.js'
import * as disk from '../web/src/yandex.js'
const env = await fs.readFile(new URL('../.env', import.meta.url), 'utf8').catch(e => { if (e.code === 'ENOENT') return ''; throw e })
const token = process.env.YANDEX_DISK_TOKEN || /^yd_oauth_token\s*=\s*["']?([^\s"']+)/m.exec(env)?.[1]
if (!token) throw new Error('Set YANDEX_DISK_TOKEN or yd_oauth_token in the local .env file')
const state = newWikiState('Техническая проверка публикации')
if (process.env.WIKI_URL) state.viewerUrl = process.env.WIKI_URL
const notes = [
  { key: 'one.md', title: 'Проверка', content: '# Тест\n\nТолько синтетические данные.\n\n[[two|Вторая страница]]\n\npass:test-secret\n\n![](data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=)' },
  { key: 'two.md', title: 'Вторая страница', content: 'Тестовая инструкция.' },
]
const saveState = async () => {}
async function retry(check) {
  let error
  for (let attempt = 0; attempt < 8; attempt++) {
    try { return await check() } catch (e) { error = e; await new Promise(resolve => setTimeout(resolve, 1200)) }
  }
  throw error
}
const endpoint = () => new URL('api/project?key=' + encodeURIComponent(state.publicUrl), state.viewerUrl).href
let sharedKey
try {
  console.log('Publishing synthetic wiki to its own test folder…')
  await publishWiki({ state, notes, token, disk, saveState })
  sharedKey = state.publicUrl
  const firstUrl = pageAddress(state, state.pages['one.md'].id)
  const fetchBundle = async () => {
    const response = await fetch(endpoint(), { signal: AbortSignal.timeout(30000) })
    assert.equal(response.status, 200)
    return response.json()
  }
  const first = await retry(fetchBundle)
  assert.equal(first.pages.length, 2)
  assert.equal(Object.keys(first.assets).length, 1)
  assert.ok(!JSON.stringify(first).includes('test-secret'))
  console.log('Public HTTPS reader returned selected pages and embedded image; secrets masked.')
  movePageId(state, 'one.md', 'renamed.md')
  notes[0] = { key: 'renamed.md', title: 'Новое название', content: '# Обновлено\n\nВторая версия.' }
  await publishWiki({ state, notes: [notes[0]], token, disk, saveState })
  assert.equal(pageAddress(state, state.pages['renamed.md'].id), firstUrl)
  await retry(async () => {
    const next = await fetchBundle()
    assert.equal(next.pages.length, 1)
    assert.equal(next.pages[0].title, 'Новое название')
  })
  console.log('Republish/rename preserved the exact page URL; deselected page removed.')
  await unpublishWiki({ state, token, disk, saveState })
  await retry(async () => {
    const response = await fetch(new URL('api/project?key=' + encodeURIComponent(sharedKey), state.viewerUrl), { signal: AbortSignal.timeout(30000) })
    assert.equal(response.status, 404)
  })
  console.log('Revoked publication returns HTTP 404. Live test passed.')
} finally {
  if (state.remotePath) {
    try { await disk.unpublishResource(token, state.remotePath) } catch { /* may already be revoked */ }
    await disk.deletePath(token, state.remotePath)
    console.log('Removed the synthetic test folder from Disk.')
  }
}
