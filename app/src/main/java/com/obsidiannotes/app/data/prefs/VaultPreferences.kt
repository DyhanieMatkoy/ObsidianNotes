package com.obsidiannotes.app.data.prefs

import android.content.Context
import androidx.datastore.preferences.core.edit
import androidx.datastore.preferences.core.stringPreferencesKey
import androidx.datastore.preferences.preferencesDataStore
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.map

private val Context.vaultDataStore by preferencesDataStore(name = "vault_prefs")

/**
 * Persists the chosen vault tree URI across app launches.
 *
 * The URI permission itself is persisted via [android.content.ContentResolver.takePersistableUriPermission]
 * at the time the user picks the folder (see VaultRepository). This class only
 * remembers *which* URI that was.
 */
class VaultPreferences(private val context: Context) {

    private val key = stringPreferencesKey("vault_tree_uri")

    val vaultUri: Flow<String?> = context.vaultDataStore.data.map { it[key] }

    suspend fun setVaultUri(uri: String?) {
        context.vaultDataStore.edit { prefs ->
            if (uri == null) prefs.remove(key) else prefs[key] = uri
        }
    }
}
