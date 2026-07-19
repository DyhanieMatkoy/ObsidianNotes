package com.obsidiannotes.app.data.security

import java.security.SecureRandom
import javax.crypto.Cipher
import javax.crypto.SecretKey
import javax.crypto.SecretKeyFactory
import javax.crypto.spec.GCMParameterSpec
import javax.crypto.spec.PBEKeySpec
import javax.crypto.spec.SecretKeySpec

/**
 * Low-level cryptographic primitives used to protect `pass:` secrets inside
 * markdown notes.
 *
 * Design:
 *  - A per-vault master password is stretched into a 256-bit AES key with
 *    PBKDF2-HMAC-SHA256 (a strong, slow KDF) using a random salt.
 *  - Each individual secret value is encrypted with AES-GCM. A fresh 12-byte
 *    IV is generated per encryption; the IV is prepended to the ciphertext
 *    so decryption is self-contained.
 *  - The GCM authentication tag (16 bytes) is appended by the JCE provider
 *    and validated on decrypt, so any tampering is detected.
 *
 * Output is Base64 so it can live safely on a single line of a markdown file.
 *
 * NOTE: plaintext secrets are never written to disk — only the Base64
 * ciphertext blob is stored inside the `.md` file as `pass:ENC:<blob>`.
 */
object Crypto {

    private const val KEY_LENGTH_BITS = 256
    private const val GCM_TAG_BITS = 128
    private const val IV_LENGTH_BYTES = 12
    private const val PBKDF2_ITERATIONS = 600_000
    private const val ALGORITHM = "AES"
    private const val TRANSFORMATION = "AES/GCM/NoPadding"

    /** A constant encrypted at setup time to validate a master password. */
    const val VERIFIER_PLAINTEXT = "obsidian-notes-vault-verifier"

    /** Generate a fresh random salt for key derivation. */
    fun newSalt(length: Int = 16): ByteArray {
        val bytes = ByteArray(length)
        SecureRandom().nextBytes(bytes)
        return bytes
    }

    /** Derive an AES key from a master password and salt using PBKDF2. */
    fun deriveKey(password: CharArray, salt: ByteArray): SecretKey {
        val spec = PBEKeySpec(password, salt, PBKDF2_ITERATIONS, KEY_LENGTH_BITS)
        return runCatching {
            SecretKeyFactory.getInstance("PBKDF2WithHmacSHA256")
                .generateSecret(spec)
                .let { SecretKeySpec(it.encoded, ALGORITHM) }
        }.getOrThrow()
    }

    /** Encrypt [plaintext] with [key]. Returns Base64( IV || ciphertext+tag ). */
    fun encrypt(key: SecretKey, plaintext: String): String {
        val iv = ByteArray(IV_LENGTH_BYTES).also { SecureRandom().nextBytes(it) }
        val cipher = Cipher.getInstance(TRANSFORMATION)
        cipher.init(Cipher.ENCRYPT_MODE, key, GCMParameterSpec(GCM_TAG_BITS, iv))
        val ciphertext = cipher.doFinal(plaintext.toByteArray(Charsets.UTF_8))
        val combined = ByteArray(iv.size + ciphertext.size).apply {
            System.arraycopy(iv, 0, this, 0, iv.size)
            System.arraycopy(ciphertext, 0, this, iv.size, ciphertext.size)
        }
        return android.util.Base64.encodeToString(combined, android.util.Base64.NO_WRAP)
    }

    /** Decrypt a [token] produced by [encrypt]. Throws on bad key / tampering. */
    fun decrypt(key: SecretKey, token: String): String {
        val combined = android.util.Base64.decode(token, android.util.Base64.NO_WRAP)
        require(combined.size > IV_LENGTH_BYTES) { "ciphertext too short" }
        val iv = combined.copyOfRange(0, IV_LENGTH_BYTES)
        val ciphertext = combined.copyOfRange(IV_LENGTH_BYTES, combined.size)
        val cipher = Cipher.getInstance(TRANSFORMATION)
        cipher.init(Cipher.DECRYPT_MODE, key, GCMParameterSpec(GCM_TAG_BITS, iv))
        return cipher.doFinal(ciphertext).toString(Charsets.UTF_8)
    }
}
