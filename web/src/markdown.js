/**
 * Markdown rendering + metadata extraction.
 */
import { marked } from 'marked'
import DOMPurify from 'dompurify'

// Configure marked
marked.setOptions({ breaks: true, gfm: true })

const TAG_RE = /(?<![\w#])#([\w/-]+)/g
const LINK_RE = /\[\[([^\]]+)]]/g
const FM_RE = /^---\s*\n([\s\S]*?)\n---\s*\n?([\s\S]*)$/

// Images: ![alt](src "title")  — capture src + (optional) title.
// Doesn't match wiki-style ![[foo.png]] — those are handled separately below.
const IMG_RE = /!\[([^\]]*)\]\(([^)\s]+)(?:\s+"([^)]*)")?\)/g
// Obsidian-style embedded image: ![[path.png]]
const EMBED_RE = /!\[\[([^\]]+\.(?:png|jpe?g|gif|webp|svg|bmp|avif))\]\]/gi

// Allow `data:image/...`, `blob:` and `file:` URLs in <img src>. DOMPurify
// strips data: URIs by default; the hook keeps image MIME types through.
DOMPurify.addHook('uponSanitizeAttribute', (node, data) => {
  if (data.attrName !== 'src') return
  const v = String(data.attrValue || '')
  if (/^data:image\//i.test(v) || /^blob:/i.test(v) || /^file:/i.test(v)) {
    data.keepAttr = true
  }
})

export function renderMarkdown(md) {
  // Convert [[wiki-links]] to clickable spans before marked processes them
  const withLinks = md.replace(LINK_RE, (_, name) => `<a class="wiki-link" data-target="${name}" href="#">${name}</a>`)
  const html = marked.parse(withLinks)
  return DOMPurify.sanitize(html, {
    ADD_ATTR: ['data-target', 'loading'],
    ADD_TAGS: ['img'],
  })
}

/** Render already-HTML content (sanitize only, no markdown parsing). */
export function renderHtml(html) {
  return DOMPurify.sanitize(html, { ADD_TAGS: ['img'], ADD_ATTR: ['loading'] })
}

/**
 * Pre-render pass: rewrite every image reference in `md` using an async
 * resolver. The resolver receives the original src (and the note's path for
 * relative resolution) and returns a usable URL (file://, blob:, data:,
 * https://). Wiki-style `![[foo.png]]` embeddings are converted to standard
 * `![](foo.png)` first so the resolver sees them too.
 *
 * Returns the rewritten markdown (safe to feed to renderMarkdown).
 */
export async function resolveImageSources(md, notePath, resolver) {
  if (!md) return md
  let out = md.replace(EMBED_RE, (_, name) => `![](${name})`)
  const matches = [...out.matchAll(IMG_RE)]
  if (matches.length === 0) return out
  const rewrites = await Promise.all(matches.map(async m => ({
    raw: m[0],
    alt: m[1] || '',
    src: m[2],
    title: m[3] || '',
    newSrc: await resolver(m[2], notePath),
  })))
  for (const r of rewrites) {
    if (!r.newSrc || r.newSrc === r.src) continue
    const title = r.title ? ` "${r.title}"` : ''
    out = out.replace(r.raw, `![${r.alt}](${r.newSrc}${title})`)
  }
  return out
}

/** Return the unique list of image src strings referenced in this note. */
export function extractImageSources(md) {
  if (!md) return []
  const set = new Set()
  for (const m of md.matchAll(IMG_RE)) set.add(m[2])
  const expanded = md.replace(EMBED_RE, (_, name) => `![](${name})`)
  for (const m of expanded.matchAll(IMG_RE)) set.add(m[2])
  return [...set]
}

export function parseMetadata(name, content) {
  const fmMatch = FM_RE.exec(content)
  let fm = {}, body = content
  if (fmMatch) {
    body = fmMatch[2]
    for (const line of fmMatch[1].split('\n')) {
      const idx = line.indexOf(':')
      if (idx > 0) fm[line.slice(0, idx).trim()] = line.slice(idx + 1).trim()
    }
  }

  const tags = new Set()
  ;(fm.tags || '').split(/[\s,]+/).filter(Boolean).forEach(t => tags.add(t.replace(/^#/, '')))
  ;[...body.matchAll(TAG_RE)].forEach(m => tags.add(m[1]))

  const links = [...content.matchAll(LINK_RE)].map(m => m[1].trim())
  const uniqueLinks = [...new Set(links)]

  let title = fm.title?.trim() || name
  if (!title || title === 'Untitled') {
    const heading = body.split('\n').find(l => l.startsWith('#') && l.length > 1)
    title = heading ? heading.replace(/^#+\s*/, '').trim() : name
  }

  return { title, content, tags: [...tags], links: uniqueLinks }
}

export function readFrontMatterFlag(content, key) {
  const m = FM_RE.exec(content)
  if (!m) return false
  const line = m[1].split('\n').find(l => l.startsWith(key + ':'))
  return line ? line.split(':')[1].trim().toLowerCase() === 'true' : false
}

export function setFrontMatterFlag(content, key, value) {
  const m = FM_RE.exec(content)
  if (m) {
    const lines = m[1].split('\n')
    const idx = lines.findIndex(l => l.startsWith(key + ':'))
    if (value) {
      if (idx >= 0) lines[idx] = `${key}: ${value}`
      else lines.push(`${key}: ${value}`)
    } else {
      if (idx >= 0) lines.splice(idx, 1)
      if (lines.length === 0) return m[2]
    }
    return `---\n${lines.join('\n')}\n---\n${m[2]}`
  }
  return value ? `---\n${key}: ${value}\n---\n${content}` : content
}

