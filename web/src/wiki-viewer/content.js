export function validBundle(data) {
  return data?.version === 1 && typeof data.title === 'string' && Array.isArray(data.pages) && data.pages.length <= 1000 &&
    data.pages.every(p => /^[a-f0-9-]{36}$/.test(p.id) && typeof p.title === 'string' && typeof p.html === 'string') &&
    data.assets && typeof data.assets === 'object' && !Array.isArray(data.assets)
}
export function pageHtml(page, assets) {
  // Only trusted, bounded image MIME types are injected; HTML is sanitized afterwards.
  return page.html.replace(/wiki-asset:([a-f0-9]{64})/g, (_, id) => {
    const asset = assets[id]
    if (!asset || !/^image\/(png|jpeg|gif|webp|avif)$/.test(asset.mime) || !/^[A-Za-z0-9+/=]+$/.test(asset.base64)) return ''
    return `data:${asset.mime};base64,${asset.base64}`
  })
}
