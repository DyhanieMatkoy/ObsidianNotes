'use strict'
const http = require('node:http')
const fs = require('node:fs/promises')
const path = require('node:path')
const MAX_BYTES = 20 * 1024 * 1024
const API = 'https://cloud-api.yandex.net/v1/disk/public/resources/download'

function publicKey(value) {
  let url
  try { url = new URL(value) } catch { throw Object.assign(new Error('Invalid public link'), { status: 400 }) }
  if (url.protocol !== 'https:' || !['disk.yandex.ru', 'disk.yandex.com', 'yadi.sk'].includes(url.hostname) || url.username || url.password || url.port || !/^\/[di]\/[A-Za-z0-9_-]+\/?$/.test(url.pathname) || url.search || url.hash) throw Object.assign(new Error('Invalid public link'), { status: 400 })
  return url.href
}
function downloadUrl(value) {
  const url = new URL(value)
  if (url.protocol !== 'https:' || url.username || url.password || url.port ||
    !['.yandex.net', '.yandex.ru', '.yandex.com'].some(suffix => url.hostname.endsWith(suffix))) throw new Error('Untrusted download endpoint')
  return url.href
}
async function boundedBody(response, limit) {
  const chunks = []; let size = 0
  if (Number(response.headers.get('content-length')) > limit) { await response.body?.cancel(); throw new Error('Publication too large') }
  for await (const chunk of response.body) {
    size += chunk.length
    if (size > limit) throw new Error('Publication too large')
    chunks.push(Buffer.from(chunk))
  }
  return Buffer.concat(chunks)
}
function validBundle(data) {
  return data?.version === 1 && typeof data.title === 'string' && Array.isArray(data.pages) && data.pages.length <= 1000 &&
    data.pages.every(p => /^[a-f0-9-]{36}$/.test(p.id) && typeof p.title === 'string' && typeof p.html === 'string') &&
    data.assets && typeof data.assets === 'object' && !Array.isArray(data.assets)
}
async function getPublication(key, fetcher = fetch) {
  const api = new URL(API)
  api.searchParams.set('public_key', publicKey(key))
  api.searchParams.set('path', '/project.json')
  const signal = AbortSignal.timeout(25000)
  const metadata = await fetcher(api.href, { signal, redirect: 'error' })
  if (!metadata.ok) throw Object.assign(new Error('Publication unavailable'), { status: [403, 404].includes(metadata.status) ? 404 : 502 })
  const link = JSON.parse((await boundedBody(metadata, 64 * 1024)).toString())
  let url = downloadUrl(link.href)
  for (let redirects = 0; redirects < 5; redirects++) {
    const response = await fetcher(url, { signal, redirect: 'manual' })
    if ([301, 302, 303, 307, 308].includes(response.status)) {
      await response.body?.cancel()
      url = downloadUrl(new URL(response.headers.get('location'), url).href)
      continue
    }
    if (!response.ok) throw Object.assign(new Error('Publication unavailable'), { status: [403, 404].includes(response.status) ? 404 : 502 })
    const bytes = await boundedBody(response, MAX_BYTES)
    const data = JSON.parse(bytes.toString('utf8'))
    if (!validBundle(data)) throw Object.assign(new Error('Invalid publication'), { status: 422 })
    return bytes
  }
  throw new Error('Too many redirects')
}
const SECURITY = {
  'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer', 'X-Robots-Tag': 'noindex, nofollow',
  'Content-Security-Policy': "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; connect-src 'self'; base-uri 'none'; frame-ancestors 'none'; form-action 'none'",
}
function createServer({ fetcher = fetch, publicDir = path.join(__dirname, 'public') } = {}) {
  let active = 0
  return http.createServer(async (req, res) => {
    const send = (status, type, body) => {
      res.writeHead(status, { ...SECURITY, 'Content-Type': type, 'Cache-Control': 'no-store' })
      res.end(body)
    }
    try {
      const url = new URL(req.url, 'http://localhost')
      if (req.method !== 'GET' && req.method !== 'HEAD') return send(405, 'text/plain', 'Method not allowed')
      if (url.pathname === '/wiki/health') return send(200, 'application/json', '{"status":"ok"}')
      if (url.pathname === '/wiki/api/project') {
        const key = publicKey(url.searchParams.get('key'))
        if (active >= 4) return send(503, 'text/plain', 'Busy')
        active++
        try { return send(200, 'application/json; charset=utf-8', await getPublication(key, fetcher)) }
        finally { active-- }
      }
      if (url.pathname === '/' || url.pathname === '/wiki') {
        res.writeHead(302, { ...SECURITY, Location: '/wiki/' + url.search }); return res.end()
      }
      let file
      if (url.pathname === '/wiki/' || url.pathname === '/wiki/wiki.html') file = 'wiki.html'
      else if (/^\/wiki\/assets\/[a-zA-Z0-9_.-]+\.(js|css)$/.test(url.pathname)) file = url.pathname.slice('/wiki/'.length)
      else return send(404, 'text/plain', 'Not found')
      const type = file.endsWith('.html') ? 'text/html; charset=utf-8' : file.endsWith('.css') ? 'text/css; charset=utf-8' : 'text/javascript; charset=utf-8'
      const bytes = await fs.readFile(path.join(publicDir, file))
      send(200, type, req.method === 'HEAD' ? '' : bytes)
    } catch (e) {
      const status = e.status || (e.code === 'ENOENT' ? 404 : 502)
      if (!res.headersSent) send(status, 'application/json', JSON.stringify({ error: status === 400 ? 'Invalid public link' : status === 404 ? 'Publication unavailable' : 'Could not load publication' }))
      else res.end()
    }
  })
}
if (require.main === module) {
  const port = Number(process.env.PORT || 8790)
  const host = process.env.HOST || '127.0.0.1'
  createServer().listen(port, host, () => console.log(`Wiki listening on ${host}:${port}`))
}
module.exports = { createServer, getPublication, publicKey, downloadUrl, boundedBody }
