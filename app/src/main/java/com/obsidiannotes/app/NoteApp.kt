package com.obsidiannotes.app

import android.app.Application
import com.obsidiannotes.app.data.backup.BackupService
import com.obsidiannotes.app.data.network.yandex.YandexDiskApi
import com.obsidiannotes.app.data.network.yougile.YouGileApi
import com.obsidiannotes.app.data.prefs.BackupPreferences
import com.obsidiannotes.app.data.prefs.SyncPreferences
import com.obsidiannotes.app.data.repository.VaultRepository
import com.obsidiannotes.app.data.security.SecurityRepository
import com.obsidiannotes.app.data.sync.SyncService
import okhttp3.OkHttpClient

/**
 * Application entry point. Holds shared singletons (repositories, the HTTP
 * client, the sync service) so every ViewModel works against the same state.
 */
class NoteApp : Application() {

    val repository: VaultRepository by lazy { VaultRepository(this) }

    val security: SecurityRepository by lazy { SecurityRepository(this) }

    val syncPreferences: SyncPreferences by lazy { SyncPreferences(this) }

    val backupPreferences: BackupPreferences by lazy { BackupPreferences(this) }

    val httpClient: OkHttpClient by lazy {
        OkHttpClient.Builder()
            .connectTimeout(30, java.util.concurrent.TimeUnit.SECONDS)
            .readTimeout(30, java.util.concurrent.TimeUnit.SECONDS)
            .build()
    }

    val yougileApi: YouGileApi by lazy { YouGileApi(httpClient) }

    val yandexDiskApi: YandexDiskApi by lazy { YandexDiskApi(httpClient) }

    val syncService: SyncService by lazy {
        SyncService(this, repository, yougileApi, syncPreferences)
    }

    val backupService: BackupService by lazy {
        BackupService(this, repository, yandexDiskApi, backupPreferences)
    }

    companion object {
        fun from(app: Application): NoteApp = app as NoteApp
    }
}
