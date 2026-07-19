/**
 * SecretProcessor — handles the `pass:` syntax inside markdown notes.
 *
 * Syntax: `pass:<value>` where the value runs to the END OF THE LINE.
 * When encryption is on, secrets are stored as `pass:ENC:<base64-ciphertext>`.
 * In preview, secrets are masked as `pass:••••••••`.
 */

import { encrypt, decrypt } from './crypto.js'

export const SECRET_PREFIX = 'pass:'
export const ENC_MARKER = 'ENC:'
const MASK = '••••••••'

/** True if the content contains plaintext `pass:` (not already ENC). */
export function hasPlaintextSecret(content) {
  return content.split('\n').some(l => indexOfSecret(l) !== -1 && !isEncryptedLine(l))
}

/** True if the content contains `pass:ENC:` tags. */
export function hasEncryptedSecret(content) {
  return content.split('\n').some(isEncryptedLine)
}

function indexOfSecret(line) {
  const idx = line.indexOf(SECRET_PREFIX)
  return idx >= 0 ? idx : -1
}

function isEncryptedLine(line) {
  const idx = indexOfSecret(line)
  if (idx === -1) return false
  return line.slice(idx + SECRET_PREFIX.length).startsWith(ENC_MARKER)
}

/** Extract every secret in the document for display (reveal / copy). */
export function extractSecrets(content) {
  const result = []
  content.split('\n').forEach((raw, i) => {
    const idx = indexOfSecret(raw)
    if (idx === -1) return
    const after = raw.slice(idx + SECRET_PREFIX.length)
    if (after.startsWith(ENC_MARKER)) {
      result.push({ line: i, prefix: raw.slice(0, idx), value: null, ciphertext: after.slice(ENC_MARKER.length).trim(), encrypted: true })
    } else {
      result.push({ line: i, prefix: raw.slice(0, idx), value: after, ciphertext: null, encrypted: false })
    }
  })
  return result
}

/** Mask all secrets for safe preview display. */
export function maskForDisplay(content) {
  return content.split('\n').map(line => {
    const idx = indexOfSecret(line)
    if (idx === -1) return line
    const prefix = line.slice(0, idx + SECRET_PREFIX.length)
    const after = line.slice(idx + SECRET_PREFIX.length)
    return after.startsWith(ENC_MARKER) ? `${prefix}🔒 locked` : `${prefix}${MASK}`
  }).join('\n')
}

/** Encrypt every plaintext pass: value → pass:ENC:<ciphertext> */
export async function encryptSecrets(content, key) {
  const lines = content.split('\n')
  for (let i = 0; i < lines.length; i++) {
    const idx = indexOfSecret(lines[i])
    if (idx === -1) continue
    const after = lines[i].slice(idx + SECRET_PREFIX.length)
    if (after.startsWith(ENC_MARKER)) continue
    const cipher = await encrypt(key, after)
    lines[i] = lines[i].slice(0, idx + SECRET_PREFIX.length) + ENC_MARKER + cipher
  }
  return lines.join('\n')
}

/** Decrypt every pass:ENC:<ciphertext> → pass:<plaintext> */
export async function decryptSecrets(content, key) {
  const lines = content.split('\n')
  for (let i = 0; i < lines.length; i++) {
    const idx = indexOfSecret(lines[i])
    if (idx === -1) continue
    const after = lines[i].slice(idx + SECRET_PREFIX.length)
    if (!after.startsWith(ENC_MARKER)) continue
    try {
      const plain = await decrypt(key, after.slice(ENC_MARKER.length).trim())
      lines[i] = lines[i].slice(0, idx + SECRET_PREFIX.length) + plain
    } catch { /* leave as-is on failure */ }
  }
  return lines.join('\n')
}
