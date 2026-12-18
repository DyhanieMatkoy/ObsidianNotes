import { beforeEach, afterEach, describe, it, expect, vi } from 'vitest'

let profiles, storage, files, native
beforeEach(async () => {
  vi.resetModules()
  const cache = new Map()
  vi.stubGlobal('localStorage', {
    getItem: key => cache.get(key) ?? null,
    setItem: (key, value) => cache.set(key, String(value)),
    removeItem: key => cache.delete(key),
  })
  files = new Map()
  native = {
    profilesList: async () => [{ id: 'default', name: 'Основной', path: '/profiles/default' }],
    profilesCreate: async name => ({ id: 'other', name, path: '/profiles/other' }),
    profilesRead: async id => files.get(id) ?? null,
    profilesWrite: vi.fn(async (id, data) => { files.set(id, structuredClone(data)) }),
  }
  vi.stubGlobal('window', { desktop: native })
  profiles = await import('../src/profiles.js')
  storage = await import('../src/storage.js')
})
afterEach(async () => {
  try { await profiles.flushProfile() } catch { /* failure test */ }
  vi.unstubAllGlobals()
})

describe('folder profiles', () => {
  it('preserves legacy data on migration and separates notes, master password, credentials and recent folders', async () => {
    localStorage.setItem('obsidian_notes_settings', JSON.stringify({ salt: 'old-salt', ydToken: 'old-token' }))
    localStorage.setItem('obsidian_notes_vault', JSON.stringify({ legacy: { id: 'legacy', name: 'Old note' } }))
    await profiles.initializeProfiles()
    expect(storage.getNote('legacy').name).toBe('Old note')
    expect(files.get('default').obsidian_notes_settings).toContain('old-token')
    const second = await profiles.createProfile('Работа')
    await profiles.switchProfile(second.id)
    expect(storage.getAllNotes()).toEqual([])
    expect(storage.getSettings()).toEqual({})
    storage.saveSettings({ salt: 'work-salt', ydToken: 'work-token' })
    storage.createNote('Work')
    profiles.profileStorage.setItem('obsidian_notes_recent_projects', '["work-folder"]')
    await profiles.switchProfile('default')
    expect(storage.getAllNotes()).toHaveLength(1)
    expect(storage.getSettings().salt).toBe('old-salt')
    expect(profiles.profileStorage.getItem('obsidian_notes_recent_projects')).toBeNull()
    await profiles.switchProfile(second.id)
    expect(storage.getAllNotes()[0].name).toBe('Work')
    expect(storage.getSettings().salt).toBe('work-salt')
  })
  it('loads the selected profile from disk after restart', async () => {
    files.set('default', { obsidian_notes_settings: '{"salt":"disk"}' })
    localStorage.setItem('obsidian_notes_settings', '{"salt":"stale-cache"}')
    await profiles.initializeProfiles()
    expect(storage.getSettings().salt).toBe('disk')
  })
  it('refuses to switch when writing the current folder fails', async () => {
    await profiles.initializeProfiles()
    await profiles.createProfile('Work')
    native.profilesWrite.mockRejectedValue(new Error('Disk full'))
    await expect(profiles.switchProfile('other')).rejects.toThrow('Disk full')
    expect(profiles.profilesState.activeId).toBe('default')
    expect(profiles.profilesState.error).toContain('Disk full')
  })
  it('does not overwrite malformed files', async () => {
    files.set('default', { obsidian_notes_vault: { invalid: 'not serialized' } })
    await expect(profiles.initializeProfiles()).rejects.toThrow('Некорректный')
    expect(native.profilesWrite).not.toHaveBeenCalled()
  })
})
