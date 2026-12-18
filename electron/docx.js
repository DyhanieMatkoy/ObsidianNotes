const fs = require('fs/promises')
const path = require('path')
const os = require('os')
const { execFile } = require('child_process')
const { promisify } = require('util')
const run = promisify(execFile)
const resourcesDir = __dirname.replace(/app\.asar([\\/]|$)/, 'app.asar.unpacked$1')

function prepareMarkdown(text) {
  // Keep fenced code verbatim. Mask the application's pass: secrets in exports.
  let fence = null
  return text.split('\n').map(line => {
    const marker = /^\s{0,3}(`{3,}|~{3,})/.exec(line)
    if (marker) {
      if (!fence) fence = marker[1]
      else if (marker[1][0] === fence[0] && marker[1].length >= fence.length) fence = null
      return line
    }
    line = line.replace(/(^|[^\w])pass:.*$/i, '$1pass:[скрыто]')
    if (fence) return line
    return line.replace(/!\[\[([^\]|]+)(?:\|[^\]]*)?\]\]/g, (_, src) => `![](<${src}>)`)
      .replace(/\[\[([^\]|]+)(?:\|([^\]]+))?\]\]/g, (_, target, label) => `[${label || target}](<${target}>)`)
  }).join('\n')
}

async function convertDocx({ content, output, resourceDir, reference, pandoc = path.join(resourcesDir, 'vendor', 'pandoc', 'pandoc.exe') }) {
  if (typeof content !== 'string') throw new Error('Текст документа не передан.')
  if (path.extname(output).toLowerCase() !== '.docx') throw new Error('Выберите файл с расширением .docx.')
  await fs.access(pandoc).catch(() => { throw new Error('Конвертер отсутствует. Выполните scripts/setup-docx.ps1 и пересоберите приложение.') })
  reference ||= path.join(resourcesDir, 'templates', 'reference.docx')
  await fs.access(reference)
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'obsidian-docx-'))
  try {
    const input = path.join(tmp, 'input.md')
    const result = path.join(tmp, 'result.docx')
    await fs.writeFile(input, prepareMarkdown(content), 'utf8')
    const { stderr } = await run(pandoc, [input, '--from=markdown+pipe_tables+task_lists', '--to=docx',
      '--standalone', '--fail-if-warnings', '--reference-doc', reference,
      '--resource-path', resourceDir || tmp, '--output', result],
    { windowsHide: true, timeout: 120000, maxBuffer: 4 * 1024 * 1024, cwd: resourceDir || tmp })
    // Conversion finishes before touching the destination, including on missing images.
    await fs.copyFile(result, output)
    return { path: output, warnings: stderr.trim() }
  } catch (e) {
    throw new Error(e.stderr?.trim() || e.message)
  } finally { await fs.rm(tmp, { recursive: true, force: true }) }
}
module.exports = { prepareMarkdown, convertDocx }
