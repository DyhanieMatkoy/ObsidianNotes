package com.obsidiannotes.app.data.backup

import com.obsidiannotes.app.data.saf.SafNames
import java.io.ByteArrayInputStream
import java.io.ByteArrayOutputStream
import java.util.zip.ZipEntry
import java.util.zip.ZipInputStream
import java.util.zip.ZipOutputStream

data class VaultZipItem(
    val path: String,
    val isDirectory: Boolean = false,
    val bytes: ByteArray = ByteArray(0),
)

data class VaultZipReadResult(
    val items: List<VaultZipItem>,
    /** Archive entry names rejected by path validation (never extracted). */
    val invalidEntries: List<String>,
    /** Structural problems such as duplicates or oversized entries. */
    val errors: List<String>,
)

/**
 * Pure zip codec for vault backups. Keeps directory entries (including empty
 * folders) and validates every entry path before restore touches SAF.
 */
object VaultZip {
    const val MAX_ENTRY_BYTES = 64 * 1024 * 1024

    fun write(items: List<VaultZipItem>): ByteArray {
        val baos = ByteArrayOutputStream()
        val seen = HashSet<String>()
        ZipOutputStream(baos).use { zip ->
            for (item in items) {
                val segments = SafNames.validateArchivePath(item.path)
                    ?: throw IllegalArgumentException("Invalid archive path: ${item.path}")
                val normalized = segments.joinToString("/")
                val name = if (item.isDirectory) "$normalized/" else normalized
                if (!seen.add(name)) continue
                zip.putNextEntry(ZipEntry(name))
                if (!item.isDirectory && item.bytes.isNotEmpty()) zip.write(item.bytes)
                zip.closeEntry()
            }
        }
        return baos.toByteArray()
    }

    fun read(bytes: ByteArray): VaultZipReadResult {
        val items = mutableListOf<VaultZipItem>()
        val invalid = mutableListOf<String>()
        val errors = mutableListOf<String>()
        val seen = HashSet<String>()
        ZipInputStream(ByteArrayInputStream(bytes)).use { zin ->
            var entry = zin.nextEntry
            while (entry != null) {
                val rawName = entry.name ?: ""
                val isDirectory = entry.isDirectory || rawName.endsWith("/")
                val segments = SafNames.validateArchivePath(rawName)
                if (segments == null) {
                    invalid.add(rawName)
                } else {
                    val normalized = segments.joinToString("/")
                    val key = if (isDirectory) "$normalized/" else normalized
                    if (!seen.add(key)) {
                        errors.add("Повторяющаяся запись архива: $rawName")
                    } else if (isDirectory) {
                        items.add(VaultZipItem(normalized, isDirectory = true))
                    } else {
                        val data = readLimited(zin, MAX_ENTRY_BYTES)
                        if (data == null) errors.add("Слишком большой файл в архиве: $rawName")
                        else items.add(VaultZipItem(normalized, isDirectory = false, bytes = data))
                    }
                }
                entry = zin.nextEntry
            }
        }
        return VaultZipReadResult(items, invalid, errors)
    }

    private fun readLimited(zin: ZipInputStream, max: Int): ByteArray? {
        val out = ByteArrayOutputStream()
        val buffer = ByteArray(8192)
        var total = 0
        while (true) {
            val read = zin.read(buffer)
            if (read < 0) break
            total += read
            if (total > max) return null
            out.write(buffer, 0, read)
        }
        return out.toByteArray()
    }
}
