package com.obsidiannotes.app.data.prefs

import android.content.Context
import androidx.datastore.preferences.core.edit
import androidx.datastore.preferences.core.stringPreferencesKey
import androidx.datastore.preferences.preferencesDataStore
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.flow.map

private val Context.backupDataStore by preferencesDataStore(name = "backup_prefs")

/**
 * Stores the Yandex Disk OAuth token used for backup/restore. Only the token is
 * persisted; no vault content ever lives here.
 */
class BackupPreferences(private val context: Context) {

    private val kToken = stringPreferencesKey("yd_token")

    val token: Flow<String?> = context.backupDataStore.data.map { it[kToken] }

    val isConfigured: Flow<Boolean> = token.map { !it.isNullOrBlank() }

    suspend fun setToken(token: String) {
        context.backupDataStore.edit { it[kToken] = token.trim() }
    }

    suspend fun clear() {
        context.backupDataStore.edit { it.clear() }
    }

    suspend fun snapshotToken(): String? = token.first()
}
