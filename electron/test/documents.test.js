const { test } = require('node:test')
const assert = require('node:assert/strict')
const fs = require('fs/promises')
const path = require('path')
const os = require('os')
const { execFile } = require('child_process')
const { promisify } = require('util')
const { EventEmitter } = require('events')
const { prepareMarkdown, convertDocx } = require('../docx')
const { parseLaunch, explorerEntries } = require('../explorer')
const { registerDocuments } = require('../documents-ipc')
const run = promisify(execFile)
const pandoc = path.join(__dirname, '../vendor/pandoc/pandoc.exe')

test('launch parsing and registry commands preserve Unicode, spaces and shell metacharacters', () => {
  const file = 'F:\\Заказчик & проект\\Техническое задание.md'
  assert.deepEqual(parseLaunch(['app.exe', '--open-md', file]), { action: 'open', file })
  assert.equal(parseLaunch(['app.exe', '--export-docx', 'bad.exe']), null)
  assert.equal(parseLaunch(['app.exe', '--open-md']), null)
  assert.equal(parseLaunch(['app.exe', '--export-docx', 'page.markdown']).action, 'export')
  const entries = explorerEntries('C:\\Программы\\Notes.exe')
  assert.equal(entries.length, 4)
  assert.equal(entries[0].command, '"C:\\Программы\\Notes.exe" --open-md "%1"')
  assert.match(entries[0].key, /^HKCU\\/)
  assert.match(explorerEntries('electron.exe', 'F:\\my app')[1].command, /"F:\\my app" --export-docx/)
})

test('wiki images and links convert; code remains literal; secrets are masked', () => {
  const result = prepareMarkdown('![[my image.png|200]]\n[[Page|Label]]\npass:password\n```md\n[[literal]]\n```')
  assert.match(result, /!\[\]\(<my image.png>\)/)
  assert.match(result, /\[Label\]\(<Page>\)/)
  assert.ok(!result.includes('password'))
  assert.match(result, /\[\[literal\]\]/)
})

test('real DOCX round trip: Russian, heading, table, local image, custom reference; failed conversion preserves destination', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'obsidian-export-test-'))
  try {
    const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=', 'base64')
    await fs.writeFile(path.join(dir, 'картинка с пробелами.png'), png)
    const output = path.join(dir, 'Результат & клиент.docx')
    const reference = path.join(dir, 'Шаблон клиента.docx')
    await fs.copyFile(path.join(__dirname, '../templates/reference.docx'), reference)
    await convertDocx({ content: '# Задание заказчика\n\n**Жирный** текст.\n\n| Поле | Значение |\n|---|---|\n| Срок | Завтра |\n\n![[картинка с пробелами.png]]\n\npass:private-value', output, resourceDir: dir, reference })
    const { stdout } = await run(pandoc, [output, '-t', 'json'], { windowsHide: true, maxBuffer: 8 * 1024 * 1024 })
    const ast = JSON.parse(stdout)
    assert.ok(ast.blocks.some(block => block.t === 'Header'))
    assert.ok(ast.blocks.some(block => block.t === 'Table'))
    assert.ok(stdout.includes('Image'))
    assert.ok(stdout.includes('Задание'))
    assert.ok(!stdout.includes('private-value'))
    const bytes = await fs.readFile(output)
    await assert.rejects(convertDocx({ content: '![](missing.png)', output, resourceDir: dir }), /missing|fetch|image/i)
    assert.deepEqual(await fs.readFile(output), bytes)
    await assert.rejects(convertDocx({ content: 'text', output: path.join(dir, 'bad.md') }), /docx/)
  } finally { await fs.rm(dir, { recursive: true, force: true }) }
})

test('IPC queues second-instance requests, authorizes file opening once, handles cancel and templates', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'obsidian-ipc-test-'))
  try {
    const file = path.join(dir, 'Заказ.md')
    await fs.writeFile(file, '# Заказ')
    const handlers = new Map()
    const app = new EventEmitter()
    app.getPath = () => dir
    let root = null
    let revealed = null
    const ipcMain = { handle: (name, fn) => handlers.set(name, fn) }
    const dialog = { showSaveDialog: async () => ({ canceled: true }), showOpenDialog: async () => ({ canceled: true }) }
    registerDocuments({ app, ipcMain, dialog, shell: { showItemInFolder: file => { revealed = file } }, getWindow: () => null, getRoot: () => root, setRoot: value => { root = value } })
    const call = (name, arg) => handlers.get('documents:' + name)(null, arg)
    assert.equal(call('takeLaunch'), null)
    app.emit('second-instance', null, ['app.exe', '--open-md', file])
    const request = call('takeLaunch')
    assert.equal(request.file, file)
    assert.deepEqual(await call('openLaunch', file), { root: dir, name: 'Заказ.md' })
    await assert.rejects(call('openLaunch', file), /путь/)
    assert.equal(await call('export', { name: 'Заказ', content: '# текст', relativePath: 'Заказ.md' }), null)
    assert.equal(await call('template', 'choose'), null)
    await call('template', 'default')
    assert.equal(await fs.readFile(path.join(dir, 'docx-settings.json'), 'utf8'), '{}')
    const output = path.join(dir, 'готово.docx')
    dialog.showSaveDialog = async () => ({ filePath: output, canceled: false })
    assert.equal((await call('export', { name: 'Заказ', content: '# текст', relativePath: 'Заказ.md' })).path, output)
    call('reveal')
    assert.equal(revealed, output)
    await assert.rejects(call('export', { content: 'x', relativePath: '../outside.md' }), /вне проекта/)
  } finally { await fs.rm(dir, { recursive: true, force: true }) }
})
