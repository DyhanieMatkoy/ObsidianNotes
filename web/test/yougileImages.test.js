/**
 * Tests for yougileImages: scan/extract/replace image URLs in note content.
 */
import { describe, it, expect, beforeEach, vi } from 'vitest'

// Mock fetch before importing the module under test.
const _fetchMock = vi.fn()
global.fetch = _fetchMock
global.btoa = (s) => Buffer.from(s, 'binary').toString('base64')

const { extractImageUrls, importDescriptionImages, embedImagesForExport, clearImageCache } =
  await import('../src/yougileImages.js')

describe('yougileImages', () => {
  beforeEach(() => {
    _fetchMock.mockReset()
    clearImageCache()
  })

  describe('extractImageUrls', () => {
    it('returns empty for empty content', () => {
      expect(extractImageUrls('')).toEqual([])
      expect(extractImageUrls(null)).toEqual([])
    })

    it('extracts markdown image URLs', () => {
      const md = '![pic](https://cdn.example.com/a.png) and ![](http://b.com/b.jpg)'
      expect(extractImageUrls(md).sort()).toEqual([
        'http://b.com/b.jpg',
        'https://cdn.example.com/a.png',
      ])
    })

    it('extracts HTML <img src> URLs', () => {
      const html = '<img src="https://x.example.com/photo.jpeg" alt="x">'
      expect(extractImageUrls(html)).toEqual(['https://x.example.com/photo.jpeg'])
    })

    it('ignores data: and blob: URLs', () => {
      const md = '![](data:image/png;base64,xxxx) ![](blob:https://x/y)'
      expect(extractImageUrls(md)).toEqual([])
    })

    it('deduplicates', () => {
      const md = '![](https://x.example.com/a.png) repeat ![](https://x.example.com/a.png)'
      expect(extractImageUrls(md)).toEqual(['https://x.example.com/a.png'])
    })
  })

  describe('importDescriptionImages', () => {
    it('downloads each URL once and embeds as data URL in vault mode', async () => {
      _fetchMock.mockImplementation(async (url) => ({
        ok: true,
        status: 200,
        headers: new Map([['content-type', 'image/png']]),
        arrayBuffer: async () => new Uint8Array([1, 2, 3, 4]).buffer,
      }))

      const result = await importDescriptionImages('![](https://x.example.com/a.png)', {})
      expect(result.downloaded).toBe(1)
      expect(result.failed).toEqual([])
      expect(result.content).toMatch(/^!\[\]\(data:image\/png;base64,/)
    })

    it('uses the cache for repeat URLs within one session', async () => {
      _fetchMock.mockResolvedValue({
        ok: true, status: 200,
        headers: new Map([['content-type', 'image/png']]),
        arrayBuffer: async () => new Uint8Array([1]).buffer,
      })
      await importDescriptionImages('![](https://x.example.com/a.png)', {})
      const r2 = await importDescriptionImages('![](https://x.example.com/a.png)', {})
      expect(_fetchMock).toHaveBeenCalledTimes(1)
      // Cached calls don't re-download — but the URL is still rewritten.
      expect(r2.downloaded).toBe(0)
      expect(r2.content).toMatch(/^!\[\]\(data:image\/png;base64,/)
    })

    it('leaves the URL untouched on fetch failure', async () => {
      _fetchMock.mockResolvedValue({ ok: false, status: 404, headers: new Map(), arrayBuffer: async () => new ArrayBuffer() })
      const r = await importDescriptionImages('![](https://x.example.com/missing.png)', {})
      expect(r.downloaded).toBe(0)
      expect(r.failed).toEqual(['https://x.example.com/missing.png'])
      expect(r.content).toBe('![](https://x.example.com/missing.png)')
    })

    it('returns empty content untouched', async () => {
      const r = await importDescriptionImages('', {})
      expect(r.content).toBe('')
      expect(r.downloaded).toBe(0)
    })

    it('rewrites HTML <img src> form too', async () => {
      _fetchMock.mockResolvedValue({
        ok: true, status: 200,
        headers: new Map([['content-type', 'image/png']]),
        arrayBuffer: async () => new Uint8Array([1, 2]).buffer,
      })
      const r = await importDescriptionImages('<img src="https://x.example.com/i.png" alt="x">', {})
      expect(r.content).toMatch(/<img src="data:image\/png;base64,/)
    })
  })

  describe('embedImagesForExport', () => {
    it('passes absolute http URLs through unchanged', async () => {
      const out = await embedImagesForExport('![](https://cdn.example.com/keep.png)')
      expect(out).toBe('![](https://cdn.example.com/keep.png)')
    })

    it('passes existing data: URLs through unchanged', async () => {
      const out = await embedImagesForExport('![](data:image/png;base64,AAAA)')
      expect(out).toBe('![](data:image/png;base64,AAAA)')
    })

    it('returns content with no images unchanged', async () => {
      const out = await embedImagesForExport('plain text only')
      expect(out).toBe('plain text only')
    })
  })
})
