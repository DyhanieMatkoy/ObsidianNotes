// Dev launcher: starts the Vite dev server in ../web, waits until it's
// accepting connections, then launches Electron pointed at the dev server.
//
// No build step, no EXE packaging — every renderer change hot-reloads.
//
// Cross-platform (Windows/macOS/Linux) — uses only Node's child_process.
const { spawn, execSync } = require('child_process')
const http = require('http')
const path = require('path')

const WEB_DIR = path.resolve(__dirname, '..', '..', 'web')
const ELECTRON_DIR = path.resolve(__dirname, '..')
const VITE_URL = process.env.VITE_DEV_SERVER_URL || 'http://localhost:5173'
const VITE_PORT = parseInt(new URL(VITE_URL).port || '5173', 10)

function log(tag, msg) { console.log(`[\x1b[36m${tag}\x1b[0m] ${msg}`) }

function isPortOpen(port) {
  return new Promise(resolve => {
    const req = http.get({ host: '127.0.0.1', port, path: '/', timeout: 800 }, res => {
      res.resume()
      resolve(res.statusCode < 500)
    })
    req.on('error', () => resolve(false))
    req.on('timeout', () => { req.destroy(); resolve(false) })
  })
}

async function waitForVite() {
  for (let i = 0; i < 60; i++) {     // up to ~30 s
    if (await isPortOpen(VITE_PORT)) return true
    await new Promise(r => setTimeout(r, 500))
  }
  return false
}

// Launch `npm run dev` in the web folder. Inherits stdio so HMR output shows.
const npmCmd = process.platform === 'win32' ? 'npm.cmd' : 'npm'
const vite = spawn(npmCmd, ['run', 'dev'], { cwd: WEB_DIR, stdio: 'inherit' })
vite.on('exit', code => {
  log('vite', `exited (code ${code})`)
  process.exit(code ?? 0)
})

;(async () => {
  log('dev', `waiting for Vite at ${VITE_URL} ...`)
  const ok = await waitForVite()
  if (!ok) {
    console.error('\x1b[31mVite did not start within 30 s. Aborting.\x1b[0m')
    vite.kill('SIGTERM')
    process.exit(1)
  }
  log('dev', 'Vite is up — launching Electron (dev mode) ...')

  // Locate the Electron binary. Try local install first, then global.
  let electronBin
  try {
    electronBin = require.resolve('electron/cli.js')
  } catch {
    try {
      // `npm exec --no -- electron --version` would also work but adds overhead.
      const which = process.platform === 'win32' ? 'where' : 'which'
      const out = execSync(`${which} electron`, { encoding: 'utf8' }).trim().split(/\r?\n/)[0]
      if (out) electronBin = out
    } catch { /* ignore */ }
  }
  if (!electronBin) {
    console.error('\n\x1b[31mElectron is not installed.\x1b[0m')
    console.error('Install it once with:  cd electron && npm install\n')
    vite.kill('SIGTERM')
    process.exit(1)
  }

  const mainDev = path.join(ELECTRON_DIR, 'main.dev.js')
  const env = { ...process.env, VITE_DEV_SERVER_URL: VITE_URL }
  // For the cli.js form we need `node <electronBin> main.dev.js`. For a direct
  // binary path, `<electronBin> main.dev.js` works.
  const args = electronBin.endsWith('.js')
    ? [process.execPath, electronBin, mainDev]
    : [electronBin, mainDev]
  const app = spawn(args[0], args.slice(1), {
    cwd: ELECTRON_DIR,
    env,
    stdio: 'inherit',
  })
  app.on('exit', code => {
    log('electron', `exited (code ${code})`)
    vite.kill('SIGTERM')
    process.exit(code ?? 0)
  })
  process.on('SIGINT', () => { app.kill('SIGTERM'); vite.kill('SIGTERM'); process.exit(130) })
  process.on('SIGTERM', () => { app.kill('SIGTERM'); vite.kill('SIGTERM'); process.exit(0) })
})()
