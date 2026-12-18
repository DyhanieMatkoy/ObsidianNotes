// SFTP transport for the self-hosted sync service — shared by main.js and
// main.dev.js.
//
// Uses the in-box Windows OpenSSH client (sftp.exe) in batch mode, so the
// app needs no native npm modules and the build stays dependency-free.
// Auth is key-based only (BatchMode=yes refuses password prompts); the
// renderer passes { host, port, username, keyPath, remotePath }.
//
// The remote file is the sync service's data file (same JSON the HTTP API
// serves), so SFTP and HTTP clients stay interoperable.

const { spawn } = require('child_process')
const fsp = require('fs/promises')
const os = require('os')
const path = require('path')

const SFTP_TIMEOUT_MS = 45_000

function findSftpExe() {
  const candidates = [
    path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'OpenSSH', 'sftp.exe'),
    'sftp', // PATH fallback (Linux/macOS/developer machines)
  ]
  return candidates[0]
}

async function pathExists(p) {
  try { await fsp.access(p); return true } catch { return false }
}

function validateCfg(cfg) {
  if (!cfg || typeof cfg !== 'object') throw new Error('Missing SFTP config')
  for (const field of ['host', 'username', 'remotePath']) {
    if (!cfg[field] || typeof cfg[field] !== 'string') {
      throw new Error(`SFTP config is missing "${field}"`)
    }
  }
  if (!cfg.remotePath.startsWith('/')) throw new Error('remotePath must be absolute')
  if (cfg.host.includes(' ')) throw new Error('Invalid host')
  if (cfg.username.includes(' ')) throw new Error('Invalid username')
}

/**
 * Run a list of sftp batch commands. Resolves with stdout; rejects with the
 * last meaningful stderr line on failure.
 */
async function runSftpBatch(cfg, commands) {
  const sftpExe = findSftpExe()
  if (sftpExe.endsWith('sftp.exe') && !(await pathExists(sftpExe))) {
    throw new Error('Windows OpenSSH client (sftp.exe) not found — enable the "OpenSSH Client" optional Windows feature')
  }

  const batchFile = path.join(os.tmpdir(), `obsidian-sftp-${Date.now()}.batch`)
  await fsp.writeFile(batchFile, commands.join('\n') + '\n', 'utf8')

  const args = [
    '-b', batchFile,
    '-P', String(cfg.port || 22),
    '-o', 'BatchMode=yes',
    '-o', 'StrictHostKeyChecking=accept-new',
    '-o', 'ConnectTimeout=10',
  ]
  if (cfg.keyPath) args.push('-i', cfg.keyPath)
  args.push(`${cfg.username}@${cfg.host}`)

  try {
    return await new Promise((resolve, reject) => {
      const child = spawn(sftpExe, args, { windowsHide: true })
      let stdout = '', stderr = ''
      const timer = setTimeout(() => {
        child.kill()
        reject(new Error('SFTP timed out'))
      }, SFTP_TIMEOUT_MS)

      child.stdout.on('data', d => { stdout += d })
      child.stderr.on('data', d => { stderr += d })
      child.on('error', (e) => reject(new Error('Failed to start sftp: ' + e.message)))
      child.on('close', (code) => {
        clearTimeout(timer)
        if (code === 0) return resolve(stdout)
        const lastErr = stderr.trim().split('\n').filter(Boolean).pop() || `sftp exited with code ${code}`
        const err = new Error(lastErr)
        if (/not found|no such file/i.test(stderr)) err.code = 'ENOENT'
        reject(err)
      })
    })
  } finally {
    fsp.unlink(batchFile).catch(() => {})
  }
}

/** Read the remote sync file. Returns bytes, or null when it doesn't exist yet. */
async function sftpRead(cfg) {
  validateCfg(cfg)
  const local = path.join(os.tmpdir(), `obsidian-sync-read-${Date.now()}.json`)
  try {
    await runSftpBatch(cfg, [`get "${cfg.remotePath}" "${local}"`])
    const buf = await fsp.readFile(local)
    // Structured-clone across IPC: copy into a fresh Uint8Array.
    return new Uint8Array(buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength))
  } catch (e) {
    if (e.code === 'ENOENT') return null
    throw e
  } finally {
    fsp.unlink(local).catch(() => {})
  }
}

/** Write the remote sync file (creates the parent dir if needed). */
async function sftpWrite(cfg, bytes) {
  validateCfg(cfg)
  const local = path.join(os.tmpdir(), `obsidian-sync-write-${Date.now()}.json`)
  await fsp.writeFile(local, Buffer.from(bytes))
  const parent = cfg.remotePath.replace(/\/[^/]*$/, '')
  try {
    // Leading '-' ignores failure (dir usually exists already).
    await runSftpBatch(cfg, [`-mkdir "${parent}"`, `put "${local}" "${cfg.remotePath}"`])
  } finally {
    fsp.unlink(local).catch(() => {})
  }
  return { ok: true }
}

function registerSftpHandlers(ipcMain) {
  ipcMain.handle('sftp:available', async () => {
    const exe = findSftpExe()
    return exe.endsWith('sftp.exe') ? await pathExists(exe) : true
  })
  ipcMain.handle('sftp:read', (_e, cfg) => sftpRead(cfg))
  ipcMain.handle('sftp:write', (_e, cfg, bytes) => sftpWrite(cfg, bytes))
}

module.exports = { registerSftpHandlers, sftpRead, sftpWrite }
