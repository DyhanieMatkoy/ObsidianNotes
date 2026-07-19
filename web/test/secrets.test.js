import { describe, it, expect } from 'vitest'
import {
  hasPlaintextSecret,
  hasEncryptedSecret,
  extractSecrets,
  maskForDisplay,
  encryptSecrets,
  decryptSecrets,
  SECRET_PREFIX,
  ENC_MARKER,
} from '../src/secrets.js'
import { deriveKey, newSalt } from '../src/crypto.js'

async function makeKey() {
  return deriveKey('test-password', newSalt())
}

describe('SecretProcessor', () => {
  describe('hasPlaintextSecret', () => {
    it('detects pass: on a line by itself', () => {
      expect(hasPlaintextSecret('pass:hunter2')).toBe(true)
    })
    it('detects pass: with trailing text (value runs to end of line)', () => {
      expect(hasPlaintextSecret('server creds pass:hunter2 more text')).toBe(true)
    })
    it('detects pass: anywhere in the document', () => {
      const md = '# Title\n\nsome text\n\nAPI key pass:abc123\nmore'
      expect(hasPlaintextSecret(md)).toBe(true)
    })
    it('returns false when there is no pass: token', () => {
      expect(hasPlaintextSecret('no secrets here')).toBe(false)
    })
    it('returns false when the only pass: is already encrypted', () => {
      expect(hasPlaintextSecret('pass:ENC:abcdef==')).toBe(false)
    })
  })

  describe('hasEncryptedSecret', () => {
    it('detects pass:ENC: tag', () => {
      expect(hasEncryptedSecret('pass:ENC:base64data==')).toBe(true)
    })
    it('returns false for plaintext pass:', () => {
      expect(hasEncryptedSecret('pass:plaintext')).toBe(false)
    })
  })

  describe('extractSecrets', () => {
    it('extracts a plaintext secret with its value', () => {
      const secrets = extractSecrets('pass:hunter2')
      expect(secrets).toHaveLength(1)
      expect(secrets[0]).toMatchObject({
        value: 'hunter2',
        ciphertext: null,
        encrypted: false,
      })
    })
    it('value runs to the end of the line (including spaces)', () => {
      const secrets = extractSecrets('pass:my secret with spaces')
      expect(secrets[0].value).toBe('my secret with spaces')
    })
    it('extracts an encrypted secret with its ciphertext', () => {
      const secrets = extractSecrets('pass:ENC:ABCdef==')
      expect(secrets[0]).toMatchObject({
        value: null,
        ciphertext: 'ABCdef==',
        encrypted: true,
      })
    })
    it('extracts multiple secrets from different lines with correct line numbers', () => {
      const md = 'intro\npass:first\nmiddle\npass:ENC:second==\nend'
      const secrets = extractSecrets(md)
      expect(secrets).toHaveLength(2)
      expect(secrets[0].line).toBe(1)
      expect(secrets[1].line).toBe(3)
    })
    it('preserves the text prefix before pass:', () => {
      const secrets = extractSecrets('API key pass:abc')
      expect(secrets[0].prefix).toBe('API key ')
    })
    it('returns an empty array when there are no secrets', () => {
      expect(extractSecrets('nothing here')).toEqual([])
    })
  })

  describe('maskForDisplay', () => {
    it('masks a plaintext secret', () => {
      expect(maskForDisplay('pass:hunter2')).toBe('pass:••••••••')
    })
    it('masks the value to end of line, not just the first token', () => {
      const masked = maskForDisplay('pass:my long secret')
      expect(masked).toBe('pass:••••••••')
      expect(masked).not.toContain('my long secret')
    })
    it('shows a locked marker for encrypted secrets', () => {
      expect(maskForDisplay('pass:ENC:abc==')).toBe('pass:🔒 locked')
    })
    it('preserves surrounding text on the line', () => {
      expect(maskForDisplay('API: pass:secret')).toBe('API: pass:••••••••')
    })
    it('leaves lines without secrets untouched', () => {
      const md = '# Title\nnormal text\npass:secret\nmore'
      expect(maskForDisplay(md)).toBe('# Title\nnormal text\npass:••••••••\nmore')
    })
  })

  describe('encryptSecrets / decryptSecrets round-trip', () => {
    it('encrypts a plaintext pass: value to pass:ENC:<ciphertext>', async () => {
      const key = await makeKey()
      const encrypted = await encryptSecrets('pass:hunter2', key)
      expect(encrypted).toMatch(/^pass:ENC:[A-Za-z0-9+/]+={0,2}$/)
      expect(encrypted).not.toContain('hunter2')
    })

    it('round-trips: encrypt then decrypt returns the original', async () => {
      const key = await makeKey()
      const original = 'API token pass:sk-abc-123-xyz more text'
      const roundTrip = await decryptSecrets(await encryptSecrets(original, key), key)
      expect(roundTrip).toBe(original)
    })

    it('encrypts multiple secrets on different lines independently', async () => {
      const key = await makeKey()
      const md = 'pass:first\nmiddle\npass:second value'
      const encrypted = await encryptSecrets(md, key)
      const lines = encrypted.split('\n')
      expect(lines[0]).toMatch(/^pass:ENC:/)
      expect(lines[2]).toMatch(/^pass:ENC:/)
      // Each ciphertext should differ (random IV)
      expect(lines[0]).not.toBe(lines[2])
      const decrypted = await decryptSecrets(encrypted, key)
      expect(decrypted).toBe(md)
    })

    it('does not double-encrypt already-encrypted secrets', async () => {
      const key = await makeKey()
      const once = await encryptSecrets('pass:secret', key)
      const twice = await encryptSecrets(once, key)
      expect(twice).toBe(once) // unchanged
    })

    it('leaves non-secret lines untouched', async () => {
      const key = await makeKey()
      const md = '# Title\n\npass:secret\n\nmore text'
      const encrypted = await encryptSecrets(md, key)
      expect(encrypted).toContain('# Title')
      expect(encrypted).toContain('more text')
    })

    it('fails gracefully decrypting with the wrong key (leaves ENC tag)', async () => {
      const k1 = await makeKey()
      const k2 = await makeKey()
      const encrypted = await encryptSecrets('pass:secret', k1)
      const decrypted = await decryptSecrets(encrypted, k2)
      // Wrong key -> decryption throws inside, secret is left as ENC
      expect(decrypted).toContain('pass:ENC:')
    })
  })

  describe('constants', () => {
    it('exposes the expected prefix and marker', () => {
      expect(SECRET_PREFIX).toBe('pass:')
      expect(ENC_MARKER).toBe('ENC:')
    })
  })
})
