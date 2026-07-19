import { describe, it, expect } from 'vitest'
import { deriveKey, encrypt, decrypt, newSalt, VERIFIER_PLAINTEXT } from '../src/crypto.js'

describe('crypto', () => {
  describe('newSalt', () => {
    it('produces a salt of the requested length', () => {
      const salt = newSalt(16)
      expect(salt).toBeInstanceOf(Uint8Array)
      expect(salt.length).toBe(16)
    })

    it('produces different salts on subsequent calls', () => {
      const a = newSalt(16)
      const b = newSalt(16)
      expect(Array.from(a)).not.toEqual(Array.from(b))
    })
  })

  describe('deriveKey', () => {
    it('derives an AES-GCM CryptoKey from a password + salt', async () => {
      const key = await deriveKey('correct horse battery staple', newSalt())
      expect(key).toBeInstanceOf(CryptoKey)
      expect(key.algorithm.name).toBe('AES-GCM')
      expect(key.algorithm.length).toBe(256)
      expect(key.usages).toContain('encrypt')
      expect(key.usages).toContain('decrypt')
    })

    it('derives different keys for different passwords', async () => {
      const salt = newSalt()
      const k1 = await deriveKey('password1', salt)
      const k2 = await deriveKey('password2', salt)
      const c1 = await encrypt(k1, 'secret')
      await expect(decrypt(k2, c1)).rejects.toThrow() // wrong key fails
    })

    it('derives different keys for different salts (same password)', async () => {
      const k1 = await deriveKey('same', newSalt())
      const k2 = await deriveKey('same', newSalt())
      const c1 = await encrypt(k1, 'secret')
      await expect(decrypt(k2, c1)).rejects.toThrow()
    })
  })

  describe('encrypt / decrypt round-trip', () => {
    it('round-trips a simple ASCII string', async () => {
      const key = await deriveKey('pw', newSalt())
      const cipher = await encrypt(key, 'hello world')
      const plain = await decrypt(key, cipher)
      expect(plain).toBe('hello world')
    })

    it('round-trips Unicode and emoji', async () => {
      const key = await deriveKey('pw', newSalt())
      const original = 'Привет 🌍 — 中文 — 日本語'
      const plain = await decrypt(key, await encrypt(key, original))
      expect(plain).toBe(original)
    })

    it('round-trips an empty string', async () => {
      const key = await deriveKey('pw', newSalt())
      const plain = await decrypt(key, await encrypt(key, ''))
      expect(plain).toBe('')
    })

    it('produces Base64 output that differs from the plaintext', async () => {
      const key = await deriveKey('pw', newSalt())
      const cipher = await encrypt(key, 'hunter2')
      expect(cipher).toMatch(/^[A-Za-z0-9+/]+={0,2}$/) // base64
      expect(cipher).not.toContain('hunter2')
    })

    it('produces different ciphertexts for the same plaintext (random IV)', async () => {
      const key = await deriveKey('pw', newSalt())
      const a = await encrypt(key, 'same secret')
      const b = await encrypt(key, 'same secret')
      expect(a).not.toBe(b)
    })

    it('detects tampering (GCM auth tag)', async () => {
      const key = await deriveKey('pw', newSalt())
      const cipher = await encrypt(key, 'top secret')
      // Flip a byte in the middle of the Base64-decoded blob.
      const bytes = Uint8Array.from(atob(cipher), c => c.charCodeAt(0))
      bytes[bytes.length - 1] ^= 0x01
      const tampered = btoa(String.fromCharCode(...bytes))
      await expect(decrypt(key, tampered)).rejects.toThrow()
    })
  })

  describe('verifier constant', () => {
    it('has the expected magic value', () => {
      expect(VERIFIER_PLAINTEXT).toBe('obsidian-notes-vault-verifier')
    })
  })
})
