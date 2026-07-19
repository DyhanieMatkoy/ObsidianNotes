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

export function renderMarkdown(md) {
  // Convert [[wiki-links]] to clickable spans before marked processes them
  const withLinks = md.replace(LINK_RE, (_, name) => `<a class="wiki-link" data-target="${name}" href="#">${name}</a>`)
  const html = marked.parse(withLinks)
  return DOMPurify.sanitize(html, { ADD_ATTR: ['data-target'] })
}

/** Render already-HTML content (sanitize only, no markdown parsing). */
export function renderHtml(html) {
  return DOMPurify.sanitize(html)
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

