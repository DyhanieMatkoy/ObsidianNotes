const { execFile } = require('child_process')
const { promisify } = require('util')
const run = promisify(execFile)
const ROOT = 'HKCU\\Software\\Classes\\SystemFileAssociations'
function explorerEntries(executable, appPath) {
  const prefix = `"${executable}"${appPath ? ` "${appPath}"` : ''}`
  return ['.md', '.markdown'].flatMap(ext => [
    { key: `${ROOT}\\${ext}\\shell\\ObsidianNotes.Open`, label: 'Открыть в ObsidianNotes', command: `${prefix} --open-md "%1"` },
    { key: `${ROOT}\\${ext}\\shell\\ObsidianNotes.Docx`, label: 'Экспортировать в DOCX', command: `${prefix} --export-docx "%1"` },
  ])
}
async function setExplorerCommands(executable, appPath, remove = false) {
  if (process.platform !== 'win32') throw new Error('Команды Проводника доступны только в Windows.')
  for (const entry of explorerEntries(executable, appPath)) {
    if (remove) {
      try { await run('reg.exe', ['query', entry.key], { windowsHide: true }) } catch { continue }
      await run('reg.exe', ['delete', entry.key, '/f'], { windowsHide: true })
    } else {
      for (const args of [
        [entry.key, '/ve', '/d', entry.label],
        [entry.key, '/v', 'Icon', '/d', `"${executable}",0`],
        [entry.key, '/v', 'MultiSelectModel', '/d', 'Single'],
        [`${entry.key}\\command`, '/ve', '/d', entry.command],
      ]) await run('reg.exe', ['add', ...args, '/f'], { windowsHide: true })
    }
  }
}
function parseLaunch(argv) {
  const index = argv.findIndex(arg => arg === '--open-md' || arg === '--export-docx')
  if (index < 0 || !argv[index + 1]) return null
  const file = argv[index + 1]
  if (!/\.(md|markdown)$/i.test(file)) return null
  return { action: argv[index] === '--open-md' ? 'open' : 'export', file }
}
module.exports = { explorerEntries, setExplorerCommands, parseLaunch }
