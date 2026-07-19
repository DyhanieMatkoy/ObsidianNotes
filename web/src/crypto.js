/**
 * Cryptographic primitives for pass: secret encryption.
 *
 * Uses the Web Crypto API (AES-GCM + PBKDF2). The master password is stretched
 * into a CryptoKey with PBKDF2 (600k iterations); each secret is encrypted with
 * AES-GCM and a random IV. Output is Base64 so it fits on a single md line.
 */

const enc = new TextEncoder()
const dec = new TextDecoder()
const PBKDF2_ITERATIONS = 600_000
const IV_LENGTH = 12

// ---- Base64 helpers (work with Uint8Array) ----
function bufToB64(buf) {
  const bytes = buf instanceof Uint8Array ? buf : new Uint8Array(buf)
  let bin = ''
  for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i])
  return btoa(bin)
}

function b64ToBuf(b64) {
  const bin = atob(b64)
  const bytes = new Uint8Array(bin.length)
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i)
  return bytes
}

// ---- Salt generation ----
export function newSalt(length = 16) {
  return crypto.getRandomValues(new Uint8Array(length))
}

// ---- Key derivation ----
export async function deriveKey(password, salt) {
  const baseKey = await crypto.subtle.importKey(
    'raw', enc.encode(password), 'PBKDF2', false, ['deriveKey']
  )
  return crypto.subtle.deriveKey(
    { name: 'PBKDF2', salt, iterations: PBKDF2_ITERATIONS, hash: 'SHA-256' },
    baseKey,
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt', 'decrypt']
  )
}

// ---- Encrypt / decrypt ----
export async function encrypt(key, plaintext) {
  const iv = crypto.getRandomValues(new Uint8Array(IV_LENGTH))
  const ciphertext = new Uint8Array(
    await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, enc.encode(plaintext))
  )
  const combined = new Uint8Array(iv.length + ciphertext.length)
  combined.set(iv)
  combined.set(ciphertext, iv.length)
  return bufToB64(combined)
}

export async function decrypt(key, token) {
  const combined = b64ToBuf(token)
  const iv = combined.slice(0, IV_LENGTH)
  const ciphertext = combined.slice(IV_LENGTH)
  const plain = await crypto.subtle.decrypt({ name: 'AES-GCM', iv }, key, ciphertext)
  return dec.decode(plain)
}

export const VERIFIER_PLAINTEXT = 'obsidian-notes-vault-verifier'
