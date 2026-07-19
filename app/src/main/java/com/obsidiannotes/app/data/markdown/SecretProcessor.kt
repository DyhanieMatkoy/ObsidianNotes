package com.obsidiannotes.app.data.markdown

import com.obsidiannotes.app.data.security.Crypto
import javax.crypto.SecretKey

/**
 * Handles the `pass:` secret syntax inside markdown notes.
 *
 * Syntax
 * ------
 * A secret is introduced by the literal token `pass:`. Everything from just after
 * that token to the **end of the line** is the secret value. Example:
 *
 * ```
 * Server credentials pass:hunter2 some trailing text is also part of it
 * ```
 *
 * Storage
 * -------
 * When a note is saved with encryption *enabled* (see the per-note `encrypted`
 * front-matter flag), every plaintext `pass:<value>` is replaced on disk by an
 * encrypted tag:
 *
 * ```
 * pass:ENC:<base64(AES-GCM ciphertext)>
 * ```
 *
 * so the plaintext never lands in the `.md` file. Loading the note with the
 * correct master password decrypts the tags back to `pass:<value>` in memory.
 */
object SecretProcessor {

    const val SECRET_PREFIX = "pass:"
    const val ENC_MARKER = "ENC:"
    private const val MASK = "••••••••"
    private const val LOCKED_MASK = "🔒 locked (set master password)"

    data class Secret(
        val lineNumber: Int,
        /** Text on the line before `pass:` (kept verbatim when masking). */
        val prefix: String,
        /** Plaintext value when known, null when encrypted-and-locked. */
        val value: String?,
        val ciphertext: String?,
        val encrypted: Boolean,
    )

    // ---- detection -------------------------------------------------------

    /** True if the content contains any plaintext `pass:` (not already ENC). */
    fun hasPlaintextSecret(content: String): Boolean =
        content.lineSequence().any { line ->
            indexOfSecret(line) != null && !isEncryptedLine(line)
        }

    /** True if the content contains any `pass:ENC:` tag. */
    fun hasEncryptedSecret(content: String): Boolean =
        content.lineSequence().any { isEncryptedLine(it) }

    private fun isEncryptedLine(line: String): Boolean {
        val idx = indexOfSecret(line) ?: return false
        return line.regionMatches(idx + SECRET_PREFIX.length, ENC_MARKER, 0, ENC_MARKER.length)
    }

    private fun indexOfSecret(line: String): Int? {
        val idx = line.indexOf(SECRET_PREFIX)
        return if (idx >= 0) idx else null
    }

    // ---- extraction ------------------------------------------------------

    /** Extract every secret in the document for display (reveal / copy). */
    fun extract(content: String): List<Secret> {
        val result = mutableListOf<Secret>()
        content.lineSequence().forEachIndexed { i, raw ->
            val idx = indexOfSecret(raw) ?: return@forEachIndexed
            val prefix = raw.substring(0, idx)
            val after = raw.substring(idx + SECRET_PREFIX.length)
            if (after.startsWith(ENC_MARKER)) {
                val ct = after.substring(ENC_MARKER.length).trim()
                result.add(Secret(i, prefix, value = null, ciphertext = ct, encrypted = true))
            } else {
                result.add(Secret(i, prefix, value = after, ciphertext = null, encrypted = false))
            }
        }
        return result
    }

    // ---- masking for preview --------------------------------------------

    /**
     * Produce a copy of [content] safe for the markdown preview: plaintext
     * `pass:` values become `pass:••••••••`, encrypted-and-locked ones become
     * `pass:🔒 locked`. Lines are processed independently.
     */
    fun maskForDisplay(content: String): String =
        content.lineSequence().joinToString("\n") { line -> maskLine(line) }

    private fun maskLine(line: String): String {
        val idx = indexOfSecret(line) ?: return line
        val prefix = line.substring(0, idx + SECRET_PREFIX.length)
        val after = line.substring(idx + SECRET_PREFIX.length)
        return if (after.startsWith(ENC_MARKER)) "$prefix$LOCKED_MASK"
        else "$prefix$MASK"
    }

    // ---- encrypt / decrypt ----------------------------------------------

    /**
     * Replace every plaintext `pass:<value>` with `pass:ENC:<ciphertext>` using
     * [key]. Already-encrypted tags are left untouched. Returns the new text.
     */
    fun encryptSecrets(content: String, key: SecretKey): String {
        val lines = content.split("\n").toMutableList()
        for (i in lines.indices) {
            val line = lines[i]
            val idx = indexOfSecret(line) ?: continue
            val after = line.substring(idx + SECRET_PREFIX.length)
            if (after.startsWith(ENC_MARKER)) continue // already encrypted
            val cipher = Crypto.encrypt(key, after)
            lines[i] = line.substring(0, idx + SECRET_PREFIX.length) + ENC_MARKER + cipher
        }
        return lines.joinToString("\n")
    }

    /**
     * Replace every `pass:ENC:<ciphertext>` with `pass:<plaintext>` using [key].
     * Tokens that fail to decrypt are left as-is. Returns the new text.
     */
    fun decryptSecrets(content: String, key: SecretKey): String {
        val lines = content.split("\n").toMutableList()
        for (i in lines.indices) {
            val line = lines[i]
            val idx = indexOfSecret(line) ?: continue
            val after = line.substring(idx + SECRET_PREFIX.length)
            if (!after.startsWith(ENC_MARKER)) continue
            val cipher = after.substring(ENC_MARKER.length).trim()
            val plain = runCatching { Crypto.decrypt(key, cipher) }.getOrNull() ?: continue
            lines[i] = line.substring(0, idx + SECRET_PREFIX.length) + plain
        }
        return lines.joinToString("\n")
    }
}
