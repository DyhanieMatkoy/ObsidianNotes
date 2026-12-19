package com.obsidiannotes.app.data.backup

import android.content.Context
import androidx.documentfile.provider.DocumentFile
import com.obsidiannotes.app.data.network.yandex.YandexDiskApi
import com.obsidiannotes.app.data.prefs.BackupPreferences
import com.obsidiannotes.app.data.repository.VaultRepository
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.withContext
import java.io.IOException
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale

/**
 * Backs the vault up to (and restores it from) Yandex Disk as a zip archive
 * (`/ObsidianNotesBackup/vault-<timestamp>.zip`).
 *
 * The archive stores explicit directory entries for every folder, including
 * empty ones, so restoring a backup reproduces the folder tree. Restore is a
 * non-atomic merge: existing files with the same path are overwritten, files
 * not present in the archive are kept, and every written file is read back to
 * verify the bytes. Partial failures are reported instead of treated as success.
 */
class BackupService(
    private val context: Context,
    private val repo: VaultRepository,
    private val api: YandexDiskApi,
    private val prefs: BackupPreferences,
) {

    data class Report(
        val ok: Boolean,
        val message: String,
        val fileCount: Int = 0,
        val folderCount: Int = 0,
        val failedCount: Int = 0,
        val bytes: Long = 0,
        val backupName: String? = null,
    )

    data class BackupEntry(
        val name: String,
        val path: String,
        val size: Long,
        val modified: String,
    )

    suspend fun isConfigured(): Boolean = prefs.isConfigured.first()

    suspend fun setToken(token: String) = prefs.setToken(token)

    suspend fun disconnect() = prefs.clear()

    /** Verify the token with Yandex; returns the account login or null. */
    suspend fun verify(): String? = withContext(Dispatchers.IO) {
        val tk = prefs.snapshotToken() ?: return@withContext null
        runCatching {
            api.verifyToken(tk).optJSONObject("user")?.optString("login")
                ?.ifBlank { null }
                ?: api.verifyToken(tk).optString("user").ifBlank { null }
        }.getOrNull()
    }

    // ---- backup ----------------------------------------------------------

    /** Zip the whole vault (including empty folders) and upload it to Yandex Disk. */
    suspend fun backup(onProgress: (String) -> Unit = {}): Report = withContext(Dispatchers.IO) {
        val tk = prefs.snapshotToken()
        if (tk.isNullOrBlank()) return@withContext Report(false, "Connect Yandex Disk first.")
        val rootUri = repo.vaultUri.first() ?: return@withContext Report(false, "No vault open.")
        val root = repo.rootFor(rootUri) ?: return@withContext Report(false, "Vault folder not found or access was revoked.")

        onProgress("Zipping vault…")
        val items = try {
            collectZipItems(root)
        } catch (e: Exception) {
            return@withContext Report(false, "Could not read vault: ${e.message ?: e::class.java.simpleName}")
        }
        val fileCount = items.count { !it.isDirectory }
        val folderCount = items.count { it.isDirectory }
        if (items.isEmpty()) return@withContext Report(false, "Vault is empty, nothing to back up.")
        val zipBytes = try {
            VaultZip.write(items)
        } catch (e: Exception) {
            return@withContext Report(false, "Could not create archive: ${e.message ?: e::class.java.simpleName}")
        }

        val timestamp = SimpleDateFormat("yyyy-MM-dd-HHmmss", Locale.US).format(Date())
        val name = "vault-$timestamp.zip"
        val remotePath = "$BACKUP_DIR/$name"

        runCatching {
            onProgress("Uploading (${"%,d".format(zipBytes.size.toLong())} bytes)…")
            api.ensureFolder(tk, BACKUP_DIR)
            api.uploadFile(tk, remotePath, zipBytes, overwrite = true)
        }.onFailure {
            return@withContext Report(false, "Upload failed: ${it.message}")
        }

        Report(
            ok = true,
            message = "Backed up $fileCount file(s) and $folderCount folder(s) to Yandex Disk.",
            fileCount = fileCount,
            folderCount = folderCount,
            bytes = zipBytes.size.toLong(),
            backupName = name,
        )
    }

    /** Collect files (bytes) and explicit folder entries with relative paths. */
    private fun collectZipItems(root: DocumentFile): List<VaultZipItem> {
        val items = mutableListOf<VaultZipItem>()
        fun walk(dir: DocumentFile, prefix: String) {
            val children = dir.listFiles().sortedWith(
                compareBy<DocumentFile> { !it.isDirectory }
                    .thenBy(String.CASE_INSENSITIVE_ORDER) { it.name ?: "" },
            )
            for (child in children) {
                val childName = child.name ?: continue
                val childPath = if (prefix.isEmpty()) childName else "$prefix/$childName"
                if (child.isDirectory) {
                    items.add(VaultZipItem(childPath, isDirectory = true))
                    walk(child, childPath)
                } else {
                    val bytes = context.contentResolver.openInputStream(child.uri)?.use { it.readBytes() }
                        ?: throw IOException("Не удалось прочитать «$childName»")
                    items.add(VaultZipItem(childPath, isDirectory = false, bytes = bytes))
                }
            }
        }
        walk(root, "")
        return items
    }

    // ---- restore ---------------------------------------------------------

    /** Download the most recent backup and extract it into the current vault. */
    suspend fun restore(onProgress: (String) -> Unit = {}): Report = withContext(Dispatchers.IO) {
        val tk = prefs.snapshotToken()
        if (tk.isNullOrBlank()) return@withContext Report(false, "Connect Yandex Disk first.")
        val rootUri = repo.vaultUri.first() ?: return@withContext Report(false, "No vault open.")
        val root = repo.rootFor(rootUri) ?: return@withContext Report(false, "Vault folder not found or access was revoked.")

        onProgress("Listing backups…")
        val backups = runCatching { listBackups() }.getOrElse {
            return@withContext Report(false, "Could not list backups: ${it.message}")
        }
        val newest = backups.firstOrNull() ?: return@withContext Report(false, "No backups found.")

        onProgress("Downloading ${newest.name}…")
        val bytes = runCatching { api.downloadFile(tk, newest.path) }.getOrElse {
            return@withContext Report(false, "Download failed: ${it.message}")
        }

        onProgress("Extracting…")
        val parsed = VaultZip.read(bytes)
        val errors = mutableListOf<String>()
        parsed.invalidEntries.forEach { errors.add("Отклонено недопустимое имя в архиве: $it") }
        parsed.errors.forEach { errors.add(it) }
        var restoredFiles = 0
        var restoredFolders = 0
        for (item in parsed.items) {
            val segments = item.path.split('/')
            try {
                if (item.isDirectory) {
                    ensureDirectory(root, segments)
                    restoredFolders++
                } else {
                    writeExtractedFile(root, segments, item.bytes)
                    restoredFiles++
                }
            } catch (e: Exception) {
                errors.add("${item.path}: ${e.message ?: e::class.java.simpleName}")
            }
        }

        val totalRestored = restoredFiles + restoredFolders
        when {
            errors.isNotEmpty() && totalRestored == 0 -> Report(
                ok = false,
                message = "Restore failed: ${errors.take(3).joinToString("; ")}",
                failedCount = errors.size,
                backupName = newest.name,
            )
            errors.isNotEmpty() -> Report(
                ok = false,
                message = "Restore partially completed (не атомарно): $restoredFiles file(s), $restoredFolders folder(s), ${errors.size} error(s): ${errors.take(3).joinToString("; ")}",
                fileCount = restoredFiles,
                folderCount = restoredFolders,
                failedCount = errors.size,
                bytes = newest.size,
                backupName = newest.name,
            )
            else -> Report(
                ok = true,
                message = "Restored $restoredFiles file(s) and $restoredFolders folder(s) from ${newest.name}.",
                fileCount = restoredFiles,
                folderCount = restoredFolders,
                bytes = newest.size,
                backupName = newest.name,
            )
        }
    }

    /** Ensure a nested directory chain exists; returns the deepest folder. */
    private fun ensureDirectory(root: DocumentFile, segments: List<String>): DocumentFile {
        var current = root
        for (segment in segments) {
            val existing = current.findFile(segment)
            if (existing != null) {
                if (!existing.isDirectory) {
                    throw IOException("Конфликт типов: «$segment» уже существует как файл.")
                }
                current = existing
            } else {
                val created = current.createDirectory(segment)
                    ?: throw IOException("Не удалось создать папку «$segment».")
                if (!created.exists() || !created.isDirectory) {
                    throw IOException("Папка «$segment» не найдена после создания.")
                }
                current = created
            }
        }
        return current
    }

    /** Write one file from the archive, creating parents and verifying bytes. */
    private fun writeExtractedFile(root: DocumentFile, segments: List<String>, bytes: ByteArray) {
        if (segments.isEmpty()) throw IOException("Пустой путь файла.")
        val parent = ensureDirectory(root, segments.dropLast(1))
        val name = segments.last()
        val existing = parent.findFile(name)
        if (existing != null && existing.isDirectory) {
            throw IOException("Конфликт типов: «$name» уже существует как папка.")
        }
        val file = existing
            ?: parent.createFile("application/octet-stream", name)
            ?: throw IOException("Не удалось создать файл «$name».")
        val output = context.contentResolver.openOutputStream(file.uri, "wt")
            ?: throw IOException("Провайдер не открыл файл «$name» для записи.")
        output.use { it.write(bytes) }
        val readBack = context.contentResolver.openInputStream(file.uri)?.use { it.readBytes() }
        if (!file.exists() || readBack == null || !readBack.contentEquals(bytes)) {
            throw IOException("Проверка записи файла «$name» не пройдена.")
        }
    }

    // ---- listing / deletion ----------------------------------------------

    suspend fun listBackups(): List<BackupEntry> = withContext(Dispatchers.IO) {
        val tk = prefs.snapshotToken() ?: return@withContext emptyList()
        val items = runCatching { api.listFolder(tk, BACKUP_DIR) }.getOrDefault(emptyList())
        items
            .filter { it.type == "file" && it.name.endsWith(".zip") }
            .sortedByDescending { it.modified }
            .map { BackupEntry(name = it.name, path = it.path, size = it.size, modified = it.modified) }
    }

    suspend fun deleteBackup(path: String): Boolean = withContext(Dispatchers.IO) {
        val tk = prefs.snapshotToken() ?: return@withContext false
        runCatching { api.delete(tk, path) }.isSuccess
    }

    companion object {
        const val BACKUP_DIR = "ObsidianNotesBackup"
    }
}
