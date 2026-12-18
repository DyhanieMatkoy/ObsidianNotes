const { test } = require('node:test')
const assert = require('node:assert/strict')
const { createServer, getPublication, publicKey, downloadUrl } = require('../server')
const bundle = { version: 1, title: 'Тест проекта', pages: [{ id: '00000000-0000-0000-0000-000000000001', title: 'Задание', html: '<p>Текст</p>' }], assets: {} }
const key = 'https://disk.yandex.ru/d/test-key'
test('rejects arbitrary upstream URLs, credentials, query injection and local hosts', () => {
  for (const url of ['http://disk.yandex.ru/d/x', 'https://evil.test/d/x', 'https://127.0.0.1/d/x', 'https://disk.yandex.ru/d/x?a=b', 'https://user:pw@disk.yandex.ru/d/x']) assert.throws(() => publicKey(url))
  for (const url of ['http://downloader.disk.yandex.ru/x', 'https://evil.test/x', 'https://yandex.ru.evil.test/x']) assert.throws(() => downloadUrl(url))
  assert.equal(publicKey(key), key)
})
test('loads public project.json without an owner OAuth token', async () => {
  const calls = []
  const fetcher = async (url, opts) => {
    calls.push({ url, opts })
    return url.includes('cloud-api') ? Response.json({ href: 'https://downloader.disk.yandex.ru/file' }) : Response.json(bundle)
  }
  assert.deepEqual(JSON.parse(await getPublication(key, fetcher)), bundle)
  assert.equal(new URL(calls[0].url).searchParams.get('path'), '/project.json')
  assert.equal(calls[0].opts.headers, undefined)
})
test('does not follow a malicious redirect from a download endpoint', async () => {
  const fetcher = async url => url.includes('cloud-api') ? Response.json({ href: 'https://downloader.disk.yandex.ru/file' }) : new Response('', { status: 302, headers: { location: 'http://127.0.0.1/secret' } })
  await assert.rejects(getPublication(key, fetcher), /Untrusted/)
})
test('handles revoked sharing and invalid snapshots', async () => {
  await assert.rejects(getPublication(key, async () => new Response('', { status: 404 })), e => e.status === 404)
  await assert.rejects(getPublication(key, async url => url.includes('cloud-api') ? Response.json({ href: 'https://downloader.disk.yandex.ru/file' }) : Response.json({ pages: [] })), e => e.status === 422)
})
test('serves reader and API with no-store, CSP and friendly error status codes', async () => {
  const fetcher = async url => url.includes('cloud-api') ? Response.json({ href: 'https://downloader.disk.yandex.ru/file' }) : Response.json(bundle)
  const server = createServer({ fetcher })
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  const base = `http://127.0.0.1:${server.address().port}`
  try {
    const home = await fetch(base + '/wiki/')
    assert.equal(home.status, 200)
    assert.match(home.headers.get('content-security-policy'), /frame-ancestors 'none'/)
    const result = await fetch(base + '/wiki/api/project?key=' + encodeURIComponent(key))
    assert.deepEqual(await result.json(), bundle)
    assert.equal(result.headers.get('cache-control'), 'no-store')
    assert.equal((await fetch(base + '/wiki/api/project?key=http://localhost')).status, 400)
    assert.equal((await fetch(base + '/wiki/assets/..%2fserver.js')).status, 404)
    assert.equal((await fetch(base + '/wiki/api/project', { method: 'PUT' })).status, 405)
    const redirect = await fetch(base + '/wiki?project=test', { redirect: 'manual' })
    assert.equal(redirect.headers.get('location'), '/wiki/?project=test')
  } finally { await new Promise(resolve => server.close(resolve)) }
})
