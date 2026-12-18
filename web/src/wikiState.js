import { getSettings, saveSettings } from './storage.js'
import { getAdapter, project, isProjectOpen } from './project.js'
import { newWikiState, movePageId, validWikiState } from './wiki.js'

const SIDECAR = '.obsidian-notes-wiki.json'
export async function loadWikiState() {
  if (!isProjectOpen()) {
    const state = getSettings().wikiVault || newWikiState('Вики проекта')
    if (!validWikiState(state)) throw new Error('Некорректные настройки вики в профиле.')
    return state
  }
  const adapter = getAdapter()
  // Only an explicit not-found error permits creating a new project identity.
  try {
    const state = JSON.parse(await adapter.readFile(SIDECAR))
    if (!validWikiState(state)) throw new Error('Некорректный файл настроек вики.')
    return state
  } catch (e) {
    if (e.code === 'ENOENT' || e.status === 404 || /ENOENT|not found|DiskNotFoundError/i.test(e.message)) return newWikiState(project.rootName)
    throw e
  }
}
export async function saveWikiState(state) {
  if (isProjectOpen()) await getAdapter().writeFile(SIDECAR, JSON.stringify(state, null, 2))
  else saveSettings({ ...getSettings(), wikiVault: state })
}
export async function renameWikiPage(oldPath, newPath) {
  const state = await loadWikiState()
  if (state.pages[oldPath]) await saveWikiState(movePageId(state, oldPath, newPath))
}
