package com.obsidiannotes.app.data.repository

import android.content.Context
import android.net.Uri
import androidx.documentfile.provider.DocumentFile
import com.obsidiannotes.app.data.model.FileNode
import com.obsidiannotes.app.data.model.ParsedNote
import com.obsidiannotes.app.data.markdown.MarkdownProcessor
import com.obsidiannotes.app.data.prefs.VaultPreferences
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.withContext

/**
 * The single source of truth for the markdown vault.
 *
 * A "vault" is just a folder on the device that the user grants access to via
 * ACTION_OPEN_DOCUMENT_TREE. Everything (reading notes, creating files,
 * editing, deleting) goes through the Storage Access Framework so the app
 * never needs storage permissions and works with SD-card / cloud-provider
 * folders too.
 */
class VaultRepository(
    private val context: Context,
    private val prefs: VaultPreferences = VaultPreferences(context),
) {

    val vaultUri: Flow<String?> = prefs.vaultUri

    /** Persist the permission for the chosen tree URI and remember it. */
    suspend fun setVault(treeUri: Uri) {
        val flags = android.content.Intent.FLAG_GRANT_READ_URI_PERMISSION or
                android.content.Intent.FLAG_GRANT_WRITE_URI_PERMISSION
        runCatching {
            context.contentResolver.takePersistableUriPermission(treeUri, flags)
        }
        prefs.setVaultUri(treeUri.toString())
    }

    suspend fun clearVault() = prefs.setVaultUri(null)

    fun rootFor(uriString: String?): DocumentFile? {
        if (uriString.isNullOrBlank()) return null
        return runCatching { DocumentFile.fromTreeUri(context, Uri.parse(uriString)) }
            .getOrNull()?.takeIf { it.exists() }
    }

    /** Build a recursive [FileNode] tree of the whole vault. */
    suspend fun buildTree(): FileNode? = withContext(Dispatchers.IO) {
        val root = rootFor(currentUriSync()) ?: return@withContext null
        buildNode(root, depth = 0, parentUri = null)
    }

    private fun buildNode(doc: DocumentFile, depth: Int, parentUri: String?): FileNode {
        val children = if (doc.isDirectory) {
            doc.listFiles()
                .filter { it.name != null }
                .sortedWith(compareByDescending<DocumentFile> { it.isDirectory }.thenBy { it.name })
                .map { buildNode(it, depth + 1, doc.uri.toString()) }
        } else emptyList()

        return FileNode(
            name = doc.name ?: "unknown",
            isDirectory = doc.isDirectory,
            uri = doc.uri.toString(),
            depth = depth,
            parentUri = parentUri,
            children = children,
        )
    }

    /** Read the text content of a markdown note. */
    suspend fun readNote(uri: String): String = withContext(Dispatchers.IO) {
        val doc = DocumentFile.fromSingleUri(context, Uri.parse(uri))
            ?: return@withContext ""
        context.contentResolver.openInputStream(doc.uri)?.use { input ->
            input.bufferedReader().readText()
        } ?: ""
    }

    /** Parse a note's markdown into structured metadata. */
    suspend fun parseNote(node: FileNode): ParsedNote = withContext(Dispatchers.IO) {
        val content = readNote(node.uri)
        MarkdownProcessor.parse(node.noteName, content)
    }

    /** Save text content back to a note, creating it if it does not exist. */
    suspend fun writeNote(uri: String, content: String) = withContext(Dispatchers.IO) {
        val parsed = Uri.parse(uri)
        context.contentResolver.openOutputStream(parsed, "wt")?.use { out ->
            out.write(content.toByteArray())
        }
    }

    /** Create a new `.md` note inside [parentUri]. Returns the new file's uri or null. */
    suspend fun createNote(parentUri: String, name: String): String? = withContext(Dispatchers.IO) {
        val parent = DocumentFile.fromTreeUri(context, Uri.parse(parentUri)) ?: return@withContext null
        val safeName = sanitize(name).ifBlank { "Untitled" } + ".md"
        val existing = parent.findFile(safeName)
        val created = existing ?: parent.createFile("text/markdown", safeName)
        created?.uri?.toString()
    }

    /** Create a new sub-folder. Returns the new folder's uri or null. */
    suspend fun createFolder(parentUri: String, name: String): String? = withContext(Dispatchers.IO) {
        val parent = DocumentFile.fromTreeUri(context, Uri.parse(parentUri)) ?: return@withContext null
        val safeName = sanitize(name).ifBlank { "New Folder" }
        (parent.findFile(safeName) ?: parent.createDirectory(safeName))?.uri?.toString()
    }

    suspend fun delete(uri: String): Boolean = withContext(Dispatchers.IO) {
        val doc = DocumentFile.fromTreeUri(context, Uri.parse(uri))
            ?: DocumentFile.fromSingleUri(context, Uri.parse(uri))
            ?: return@withContext false
        doc.delete()
    }

    suspend fun rename(uri: String, newName: String): Boolean = withContext(Dispatchers.IO) {
        val doc = DocumentFile.fromTreeUri(context, Uri.parse(uri))
            ?: DocumentFile.fromSingleUri(context, Uri.parse(uri))
            ?: return@withContext false
        val target = if (doc.isDirectory || newName.endsWith(".md", true)) newName else "$newName.md"
        doc.renameTo(target)
    }

    /**
     * Find a note whose name (without extension) matches [name] anywhere in the
     * vault. Used to resolve `[[wiki-links]]` and backlinks.
     */
    suspend fun findNoteByName(name: String): FileNode? {
        val tree = buildTree() ?: return null
        return searchByName(tree, name.trim())
    }

    private fun searchByName(node: FileNode, name: String): FileNode? {
        if (!node.isDirectory && node.noteName.equals(name, ignoreCase = true)) return node
        for (child in node.children) {
            searchByName(child, name)?.let { return it }
        }
        return null
    }

    private fun sanitize(name: String): String =
        name.replace(Regex("[\\\\/:*?\"<>|]"), "").trim()

    private fun currentUriSync(): String? = runBlocking { prefs.vaultUri.first() }
}
