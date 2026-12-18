import { afterEach, expect, it, vi } from 'vitest'

afterEach(() => vi.unstubAllGlobals())

it('opens an Explorer-authorized Windows folder and reads the requested Markdown using a relative id', async () => {
  vi.resetModules()
  const root = 'F:\\Заказчик & проект'
  const readFile = vi.fn(async () => new TextEncoder().encode('# Техническое задание'))
  vi.stubGlobal('window', { desktop: {
    isElectron: true,
    readDir: async () => [
      { name: 'Задание.md', isDir: false, mtime: 1 },
      { name: 'Детали.markdown', isDir: false, mtime: 2 },
      { name: 'ignore.docx', isDir: false },
    ],
    readFile,
  } })
  const project = await import('../src/project.js')
  project.openLaunchedProject(root)
  expect(project.isProjectOpen()).toBe(true)
  const notes = await project.listProjectNotes()
  expect(notes.map(note => note.path)).toEqual(['Детали.markdown', 'Задание.md'])
  expect(await project.readProjectFile('Задание.md')).toBe('# Техническое задание')
  expect(readFile).toHaveBeenCalledWith('F:/Заказчик & проект/Задание.md')
  project.closeProject()
})
