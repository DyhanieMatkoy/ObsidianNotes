package com.obsidiannotes.app.data.backup

import android.content.Context
import android.net.Uri
import androidx.documentfile.provider.DocumentFile
import com.obsidiannotes.app.data.network.yandex.YandexDiskApi
import com.obsidiannotes.app.data.prefs.BackupPreferences
import com.obsidiannotes.app.data.repository.VaultRepository
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.withContext
import java.io.ByteArrayOutputStream
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale
import java.util.zip.ZipEntry
import java.util.zip.ZipInputStream
import java.util.zip.ZipOutputStream

/**
 * Backs the markdown vault up to (and restores it from) Yandex Disk.
 *
 * Model
 * ----
 * A backup is a single zip of the vault tree, stored on Yandex Disk under a
 * fixed folder:
 *
 *     /ObsidianNotesBackup/vault-<timestamp>.zip
 *
 * The newest zip is the one that "restore" pulls back. Backups are plain zip
 * archives of the `.md` files (plus any other files the vault contains), so
 * they can also be opened manually on a desktop. Because encrypted secrets are
 * already stored as `pass:ENC:<ciphertext>` on disk, the backup never leaks
 * plaintext either.
 *
 * Restore writes the zip's contents back into the *current* vault folder (next
 * to whatever is already there) — it does not delete existing notes.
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

    /** Zip the whole vault and upload it to Yandex Disk. */
    suspend fun backup(onProgress: (String) -> Unit = {}): Report = withContext(Dispatchers.IO) {
        val tk = prefs.snapshotToken()
        if (tk.isNullOrBlank()) return@withContext Report(false, "Connect Yandex Disk first.")
        val rootUri = repo.vaultUri.first() ?: return@withContext Report(false, "No vault open.")
        val root = repo.rootFor(rootUri) ?: return@withContext Report(false, "Vault folder not found.")

        onProgress("Zipping vault…")
        val (zipBytes, fileCount) = zipVault(root)
        if (fileCount == 0) return@withContext Report(false, "Vault is empty, nothing to back up.")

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
            message = "Backed up $fileCount file(s) to Yandex Disk.",
            fileCount = fileCount,
            bytes = zipBytes.size.toLong(),
            backupName = name,
        )
    }

    /** Zip the [root] DocumentFile tree into memory, preserving relative paths. */
    private fun zipVault(root: DocumentFile): Pair<ByteArray, Int> {
        val baos = ByteArrayOutputStream()
        var count = 0
        ZipOutputStream(baos).use { zip ->
            walkZip(root, "", zip) { count++ }
        }
        return baos.toByteArray() to count
    }

    private fun walkZip(node: DocumentFile, prefix: String, zip: ZipOutputStream, onFile: () -> Unit) {
        if (!node.isDirectory) return
        for (child in node.listFiles()) {
            val childName = child.name ?: continue
            val childPath = if (prefix.isBlank()) childName else "$prefix/$childName"
            if (child.isDirectory) {
                // Add an explicit directory entry so empty folders are preserved.
                zip.putNextEntry(ZipEntry("$childPath/"))
                zip.closeEntry()
                walkZip(child, childPath, zip, onFile)
            } else {
                zip.putNextEntry(ZipEntry(childPath))
                context.contentResolver.openInputStream(child.uri)?.use { it.copyTo(zip) }
                zip.closeEntry()
                onFile()
            }
        }
    }

    // ---- restore ---------------------------------------------------------

    /** Download the most recent backup and extract it into the current vault. */
    suspend fun restore(onProgress: (String) -> Unit = {}): Report = withContext(Dispatchers.IO) {
        val tk = prefs.snapshotToken()
        if (tk.isNullOrBlank()) return@withContext Report(false, "Connect Yandex Disk first.")
        val rootUri = repo.vaultUri.first() ?: return@withContext Report(false, "No vault open.")
        val root = repo.rootFor(rootUri) ?: return@withContext Report(false, "Vault folder not found.")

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
        var restored = 0
        ZipInputStream(bytes.inputStream()).use { zin ->
            var entry = zin.nextEntry
            while (entry != null) {
                if (!entry.isDirectory) {
                    writeExtractedFile(root, entry.name, zin.readBytes())
                    restored++
                }
                entry = zin.nextEntry
            }
        }

        Report(
            ok = true,
            message = "Restored $restored file(s) from ${newest.name}.",
            fileCount = restored,
            bytes = newest.size,
            backupName = newest.name,
        )
    }

    /** Write a single file from the zip into the vault, creating parent folders. */
    private fun writeExtractedFile(root: DocumentFile, path: String, bytes: ByteArray) {
        val parts = path.split('/').filter { it.isNotBlank() }
        if (parts.isEmpty()) return
        var current = root
        for (i in parts.indices) {
            val part = parts[i]
            val existing = current.findFile(part)
            if (i == parts.lastIndex) {
                val file = existing ?: current.createFile("application/octet-stream", part)
                file?.let {
                    context.contentResolver.openOutputStream(it.uri, "wt")?.use { out ->
                        out.write(bytes)
                    }
                }
            } else {
                current = existing ?: current.createDirectory(part) ?: return
            }
        }
    }

    // ---- listing / deletion ---------------------------------------------

    suspend fun listBackups(): List<BackupEntry> = withContext(Dispatchers.IO) {
        val tk = prefs.snapshotToken() ?: return@withContext emptyList()
        val items = runCatching { api.listFolder(tk, BACKUP_DIR) }.getOrDefault(emptyList())
        items
            .filter { it.type == "file" && it.name.endsWith(".zip") }
            .sortedByDescending { it.modified }
    }

    suspend fun deleteBackup(path: String): Boolean = withContext(Dispatchers.IO) {
        val tk = prefs.snapshotToken() ?: return@withContext false
        runCatching { api.delete(tk, path) }.isSuccess
    }

    companion object {
        const val BACKUP_DIR = "ObsidianNotesBackup"
    }
}
