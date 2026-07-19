package com.obsidiannotes.app.data.security

import android.content.Context
import androidx.datastore.preferences.core.edit
import androidx.datastore.preferences.core.stringPreferencesKey
import androidx.datastore.preferences.preferencesDataStore
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.flow.map
import javax.crypto.SecretKey

private val Context.securityDataStore by preferencesDataStore(name = "security_prefs")

/**
 * Owns the master-password lifecycle.
 *
 * What is persisted (DataStore):
 *  - `salt_b64`     — random salt used to derive the AES key from the password.
 *  - `verifier_b64` — `Crypto.VERIFIER_PLAINTEXT` encrypted with the derived key.
 *
 * What is NOT persisted:
 *  - the master password itself
 *  - the derived AES key (kept only in [sessionKey] for the lifetime of the process)
 *
 * To unlock a note's encrypted secrets we need [sessionKey] to be non-null, which
 * only happens after the user supplies the correct master password this session.
 */
class SecurityRepository(private val context: Context) {

    private val saltKey = stringPreferencesKey("salt_b64")
    private val verifierKey = stringPreferencesKey("verifier_b64")

    // In-memory only — cleared when the process dies.
    @Volatile
    var sessionKey: SecretKey? = null
        private set

    /** Emits true once a master password has been set up (salt + verifier exist). */
    val isInitialized: Flow<Boolean> = context.securityDataStore.data.map { prefs ->
        prefs[saltKey] != null && prefs[verifierKey] != null
    }

    val isUnlocked: Boolean
        get() = sessionKey != null

    /** True if a master password has been configured AND unlocked this session. */
    fun ready(): Boolean = sessionKey != null

    /**
     * Set or replace the master password. Generates a new salt and writes a fresh
     * verifier, then keeps the derived key in memory for the session.
     */
    suspend fun setPassword(password: CharArray) {
        val salt = Crypto.newSalt()
        val key = Crypto.deriveKey(password, salt)
        val verifier = Crypto.encrypt(key, Crypto.VERIFIER_PLAINTEXT)
        context.securityDataStore.edit { prefs ->
            prefs[saltKey] = android.util.Base64.encodeToString(salt, android.util.Base64.NO_WRAP)
            prefs[verifierKey] = verifier
        }
        sessionKey = key
    }

    /**
     * Try to unlock with [password]. Returns true on success (key remembered for
     * the session), false if the password is wrong / nothing is set up.
     */
    suspend fun unlock(password: CharArray): Boolean {
        val prefs = context.securityDataStore.data.first()
        val saltB64 = prefs[saltKey] ?: return false
        val storedVerifier = prefs[verifierKey] ?: return false
        val salt = runCatching {
            android.util.Base64.decode(saltB64, android.util.Base64.NO_WRAP)
        }.getOrNull() ?: return false

        val key = Crypto.deriveKey(password, salt)
        return try {
            val decrypted = Crypto.decrypt(key, storedVerifier)
            if (decrypted == Crypto.VERIFIER_PLAINTEXT) {
                sessionKey = key
                true
            } else false
        } catch (e: Exception) {
            false
        }
    }

    /** Forget the in-memory key. Does not wipe the persisted salt/verifier. */
    fun lock() {
        sessionKey = null
    }

    /** Wipe everything (salt, verifier) and the in-memory key. */
    suspend fun reset() {
        sessionKey = null
        context.securityDataStore.edit { it.clear() }
    }
}
