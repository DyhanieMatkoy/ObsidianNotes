const { test } = require('node:test')
const assert = require('node:assert/strict')
const fs = require('fs/promises')
const path = require('path')
const os = require('os')
const { registerFsHandlers } = require('../fs-ipc')

function setup(root) {
  const handlers = new Map()
  const ipcMain = { handle: (name, fn) => handlers.set(name, fn) }
  const dialog = { showOpenDialog: async () => ({ canceled: false, filePaths: [root] }), showSaveDialog: async () => ({ canceled: true }) }
  let projectRoot = null
  registerFsHandlers({ ipcMain, dialog, app: {}, getWindow: () => null, getRoot: () => projectRoot, setRoot: value => { projectRoot = value } })
  const call = (name, ...args) => handlers.get('fs:' + name)(null, ...args)
  return { call, setRoot: () => { projectRoot = root } }
}

test('fs IPC: rejects traversal/symlink escape, enforces no-overwrite move/copy and recursive delete confirmation', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'obsidian-fsipc-'))
  const outside = await fs.mkdtemp(path.join(os.tmpdir(), 'obsidian-outside-'))
  try {
    const { call } = setup(root)
    await call('openFolderPicker')
    await fs.writeFile(path.join(root, 'a.md'), 'A')
    await fs.mkdir(path.join(root, 'docs'))
    await fs.writeFile(path.join(root, 'docs', 'n.md'), 'N')
    await fs.mkdir(path.join(root, 'empty'))
    await fs.writeFile(path.join(outside, 'secret.txt'), 'secret')

    // Lexical traversal and absolute paths outside the root are rejected.
    await assert.rejects(call('readFile', path.join(root, '..', 'x')), /outside/i)
    await assert.rejects(call('readFile', path.join(outside, 'secret.txt')), /outside/i)
    await assert.rejects(call('writeFile', '../../escape.md', new Uint8Array([1])), /outside/i)

    // Symlink/junction escape is blocked both on read and on write through it.
    let linked = false
    try {
      await fs.symlink(outside, path.join(root, 'link'), 'junction')
      linked = true
    } catch { /* creating links may be restricted on some systems */ }
    if (linked) {
      await assert.rejects(call('readFile', BuildPath(root, 'link', 'secret.txt')), /outside|symlink/i)
      await assert.rejects(call('writeFile', BuildPath(root, 'link', 'new.md'), new Uint8Array([1])), /outside|symlink/i)
      assert.equal(await fs.readFile(path.join(outside, 'secret.txt'), 'utf8'), 'secret')
    }

    // createDirectory fails for existing entries and missing parents.
    await assert.rejects(call('createDirectory', 'docs'), /существует/)
    await assert.rejects(call('createDirectory', 'missing/child'), /не найдена/)
    await call('createDirectory', 'newdir')
    assert.equal((await fs.stat(path.join(root, 'newdir'))).isDirectory(), true)

    // move never overwrites an existing destination or moves into itself.
    await assert.rejects(call('movePath', 'a.md', 'docs/n.md'), /существует/)
    await assert.rejects(call('movePath', 'docs', 'docs/inner'), /самой себя/)
    await call('movePath', 'a.md', 'docs/a.md')
    assert.equal(await fs.readFile(path.join(root, 'docs', 'a.md'), 'utf8'), 'A')
    await assert.rejects(call('readFile', 'a.md'), /ENOENT/)

    // copy keeps source, copies empty dirs recursively, and never overwrites.
    await call('copyPath', 'docs', 'copied')
    assert.equal(await fs.readFile(path.join(root, 'copied', 'n.md'), 'utf8'), 'N')
    assert.equal(await fs.readFile(path.join(root, 'docs', 'n.md'), 'utf8'), 'N')
    await assert.rejects(call('copyPath', 'docs', 'copied'), /существует/)
    await assert.rejects(call('copyPath', 'docs', 'docs/sub'), /самой себя/)

    // delete: non-empty dir requires recursive; files/empty dirs delete directly.
    await assert.rejects(call('deletePath', 'docs', { recursive: false }), /не пуста/i)
    await assert.rejects(call('deletePath', ''), /Недопустимый путь/)
    await call('deletePath', 'empty', { recursive: false })
    await call('deletePath', 'copied', { recursive: true })
    await call('deletePath', 'newdir', { recursive: false })
    await assert.rejects(fs.stat(path.join(root, 'copied')), /ENOENT/)
    // Reading directory lists all entries (including empty directories).
    const listing = await call('readDir', '')
    assert.ok(listing.some(entry => entry.name === 'docs' && entry.isDir))
  } finally {
    await fs.rm(root, { recursive: true, force: true })
    await fs.rm(outside, { recursive: true, force: true })
  }
})

function BuildPath(...parts) { return path.join(...parts) }
