package com.obsidiannotes.app.data.repository

import android.content.Context
import android.content.Intent
import android.database.Cursor
import android.net.Uri
import android.provider.DocumentsContract
import androidx.documentfile.provider.DocumentFile
import com.obsidiannotes.app.data.markdown.MarkdownProcessor
import com.obsidiannotes.app.data.model.FileNode
import com.obsidiannotes.app.data.model.ParsedNote
import com.obsidiannotes.app.data.prefs.VaultPreferences
import com.obsidiannotes.app.data.saf.EntryCapabilities
import com.obsidiannotes.app.data.saf.SafCapabilityRules
import com.obsidiannotes.app.data.saf.SafNames
import com.obsidiannotes.app.data.saf.SafOperationResult
import com.obsidiannotes.app.data.saf.SetVaultResult
import com.obsidiannotes.app.data.saf.TreeLoadResult
import com.obsidiannotes.app.data.saf.VaultAccess
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.withContext
import java.io.IOException

/**
 * The single source of truth for the markdown vault on Android.
 *
 * A "vault" is a folder on the device granted via ACTION_OPEN_DOCUMENT_TREE.
 * All operations go through the Storage Access Framework (DocumentsContract)
 * rather than DocumentFile for child folders, because DocumentFile.fromTreeUri
 * always resolves back to the tree root and would create files in the wrong
 * directory. Provider document flags are read to determine supported
 * operations; unsupported actions return explanatory errors instead of
 * pretending to succeed.
 */
class VaultRepository(
    private val context: Context,
    private val prefs: VaultPreferences = VaultPreferences(context),
) {
    private data class DocRow(
        val docId: String,
        val name: String,
        val isDirectory: Boolean,
        val mime: String,
        val lastModified: Long,
        val flags: Int,
        val size: Long,
    )

    private data class TreeContext(
        val treeUri: Uri,
        val rootDocId: String,
        val rootDocUri: Uri,
        val rootSupportsCreate: Boolean,
        val rootCanCreate: Boolean,
        val readOnly: Boolean,
    )

    private class AccessException(message: String) : Exception(message)

    private data class FailedDelete(val uri: String, val name: String, val error: String)
    private data class DeleteOutcome(val deleted: Int, val failed: List<FailedDelete>)

    private data class CopyOutcome(
        val ok: Boolean,
        val newUri: Uri? = null,
        val created: List<Uri> = emptyList(),
        val error: String? = null,
        val rollbackErrors: List<String> = emptyList(),
    )

    val vaultUri: Flow<String?> = prefs.vaultUri

    private val fullProjection = arrayOf(
        DocumentsContract.Document.COLUMN_DOCUMENT_ID,
        DocumentsContract.Document.COLUMN_DISPLAY_NAME,
        DocumentsContract.Document.COLUMN_MIME_TYPE,
        DocumentsContract.Document.COLUMN_LAST_MODIFIED,
        DocumentsContract.Document.COLUMN_FLAGS,
        DocumentsContract.Document.COLUMN_SIZE,
    )

    private val basicProjection = arrayOf(
        DocumentsContract.Document.COLUMN_DOCUMENT_ID,
        DocumentsContract.Document.COLUMN_DISPLAY_NAME,
        DocumentsContract.Document.COLUMN_MIME_TYPE,
        DocumentsContract.Document.COLUMN_LAST_MODIFIED,
    )

    /** Persist the chosen tree URI permission and remember it. */
    suspend fun setVault(treeUri: Uri): SetVaultResult = withContext(Dispatchers.IO) {
        val flags = Intent.FLAG_GRANT_READ_URI_PERMISSION or Intent.FLAG_GRANT_WRITE_URI_PERMISSION
        var readOnly = false
        val full = runCatching { context.contentResolver.takePersistableUriPermission(treeUri, flags) }
        if (full.isFailure) {
            val ro = runCatching {
                context.contentResolver.takePersistableUriPermission(treeUri, Intent.FLAG_GRANT_READ_URI_PERMISSION)
            }
            if (ro.isFailure) {
                val reason = full.exceptionOrNull()?.message
                    ?: "провайдер не поддерживает постоянный доступ"
                return@withContext SetVaultResult(
                    false,
                    "Не удалось сохранить постоянный доступ к выбранной папке ($reason). " +
                        "Выберите папку в локальном хранилище или другом файловом менеджере.",
                )
            }
            readOnly = true
        }
        val rootUri = runCatching { rootDocumentUri(treeUri) }.getOrNull()
        val row = runCatching { rootUri?.let { queryDocUri(it) } }.getOrNull()
        if (rootUri == null || row == null || !row.isDirectory) {
            // The folder is unusable; do not keep a persisted grant for it.
            runCatching {
                context.contentResolver.releasePersistableUriPermission(
                    treeUri,
                    if (readOnly) Intent.FLAG_GRANT_READ_URI_PERMISSION
                    else (Intent.FLAG_GRANT_READ_URI_PERMISSION or Intent.FLAG_GRANT_WRITE_URI_PERMISSION),
                )
            }
            return@withContext SetVaultResult(false, "Выбранная папка недоступна. Выберите другую папку.")
        }
        prefs.setVaultUri(treeUri.toString())
        if (readOnly) {
            SetVaultResult(true, "Доступ выдан только для чтения: создание и изменение файлов будут недоступны.")
        } else {
            SetVaultResult(true)
        }
    }

    suspend fun clearVault() = prefs.setVaultUri(null)

    /** Synchronous check of persisted access and provider availability. */
    private fun checkAccessSync(): VaultAccess {
        val uriString = currentUriSync() ?: return VaultAccess.NO_VAULT
        val uri = runCatching { Uri.parse(uriString) }.getOrNull()
            ?: return VaultAccess.denied("Некорректный URI хранилища. Выберите папку заново.")
        val permission = runCatching { context.contentResolver.persistedUriPermissions }
            .getOrNull()
            ?.firstOrNull { it.uri.toString().trimEnd('/') == uriString.trimEnd('/') }
            ?: return VaultAccess.denied(
                "Постоянный доступ к папке не выдан или отозван системой. Выберите папку заново.",
            )
        if (!permission.isReadPermission && !permission.isWritePermission) {
            return VaultAccess.denied("Доступ к папке отозван. Выберите папку заново.")
        }
        val readOnly = !permission.isWritePermission
        val rootUri = runCatching { rootDocumentUri(uri) }.getOrNull()
            ?: return VaultAccess.denied("Некорректный URI папки. Выберите папку заново.")
        val row = try {
            queryDocUri(rootUri)
        } catch (e: SecurityException) {
            return VaultAccess.denied("Доступ к папке отозван. Выберите папку заново.")
        } catch (e: Exception) {
            return VaultAccess.denied("Не удалось открыть папку: ${describe(e)}")
        } ?: return VaultAccess.denied(
            "Папка недоступна: удалена, отключена или доступ отозван. Выберите другую папку.",
        )
        if (!row.isDirectory) return VaultAccess.denied("Выбранный URI не является папкой.")
        return VaultAccess.granted(uriString, readOnly)
    }

    suspend fun checkAccess(): VaultAccess = withContext(Dispatchers.IO) { checkAccessSync() }

    private fun requireWritableContext(): TreeContext {
        val access = checkAccessSync()
        if (!access.granted) throw AccessException(access.problem ?: "Нет доступа к хранилищу.")
        if (access.readOnly) throw AccessException("Доступ к папке только для чтения: изменение файлов недоступно.")
        return buildContext(access) ?: throw AccessException("Папка хранилища недоступна или удалена.")
    }

    private fun buildContext(access: VaultAccess): TreeContext? {
        if (!access.granted || access.treeUri.isNullOrBlank()) return null
        val treeUri = Uri.parse(access.treeUri)
        val rootDocId = DocumentsContract.getTreeDocumentId(treeUri)
        val rootDocUri = DocumentsContract.buildDocumentUriUsingTree(treeUri, rootDocId)
        val row = queryDocUri(rootDocUri) ?: return null
        val rootFlag = rootSupportsCreate(treeUri)
        val caps = SafCapabilityRules.evaluate(
            flags = row.flags,
            isDirectory = row.isDirectory,
            isRoot = true,
            rootSupportsCreate = rootFlag,
            treeCanCreate = false,
            writePermission = !access.readOnly,
        )
        return TreeContext(treeUri, rootDocId, rootDocUri, rootFlag, caps.canCreate, access.readOnly)
    }

    /** Read the whole vault tree and report revoked access / provider errors. */
    suspend fun loadTree(): TreeLoadResult = withContext(Dispatchers.IO) {
        val access = checkAccessSync()
        if (!access.granted) return@withContext TreeLoadResult(null, access, com.obsidiannotes.app.data.saf.VaultCapabilities.UNKNOWN)
        try {
            val ctx = buildContext(access)
                ?: return@withContext TreeLoadResult(
                    null,
                    VaultAccess.denied("Папка недоступна: удалена или доступ отозван. Выберите папку заново."),
                    com.obsidiannotes.app.data.saf.VaultCapabilities.UNKNOWN,
                )
            val rootRow = queryDocUri(ctx.rootDocUri)
                ?: return@withContext TreeLoadResult(
                    null,
                    VaultAccess.denied("Папка недоступна. Выберите папку заново."),
                    com.obsidiannotes.app.data.saf.VaultCapabilities.UNKNOWN,
                )
            val rootCaps = rowCaps(ctx, rootRow, isRoot = true)
            val writePermission = !ctx.readOnly
            val rootNode = buildNode(
                ctx = ctx,
                row = rootRow,
                docUri = ctx.rootDocUri,
                depth = 0,
                parentUri = null,
                path = "",
                caps = rootCaps,
                treeCanCreate = ctx.rootCanCreate,
                writePermission = writePermission,
            )
            TreeLoadResult(rootNode, access, SafCapabilityRules.rootSummary(rootCaps, ctx.readOnly))
        } catch (e: SecurityException) {
            TreeLoadResult(null, VaultAccess.denied("Доступ к папке отозван. Выберите папку заново."), com.obsidiannotes.app.data.saf.VaultCapabilities.UNKNOWN)
        } catch (e: Exception) {
            TreeLoadResult(null, VaultAccess.denied("Не удалось прочитать дерево: ${describe(e)}"), com.obsidiannotes.app.data.saf.VaultCapabilities.UNKNOWN)
        }
    }

    private fun buildNode(
        ctx: TreeContext,
        row: DocRow,
        docUri: Uri,
        depth: Int,
        parentUri: String?,
        path: String,
        caps: EntryCapabilities,
        treeCanCreate: Boolean,
        writePermission: Boolean,
    ): FileNode {
        val children = if (row.isDirectory) {
            listChildren(ctx.treeUri, row.docId).map { (childRow, childUri) ->
                val childPath = if (path.isEmpty()) childRow.name else "$path/${childRow.name}"
                val childCaps = SafCapabilityRules.evaluate(
                    flags = childRow.flags,
                    isDirectory = childRow.isDirectory,
                    isRoot = false,
                    treeCanCreate = treeCanCreate,
                    writePermission = writePermission,
                )
                buildNode(
                    ctx, childRow, childUri, depth + 1, docUri.toString(), childPath,
                    childCaps, treeCanCreate, writePermission,
                )
            }.sortedWith(
                compareBy<FileNode> { if (it.isDirectory) 0 else if (it.isNote) 1 else 2 }
                    .thenBy(String.CASE_INSENSITIVE_ORDER) { it.name },
            )
        } else emptyList()
        return FileNode(
            name = row.name,
            isDirectory = row.isDirectory,
            uri = docUri.toString(),
            depth = depth,
            parentUri = parentUri,
            children = children,
            path = path,
            modified = row.lastModified,
            capabilities = caps,
        )
    }

    private fun rowCaps(ctx: TreeContext, row: DocRow, isRoot: Boolean): EntryCapabilities =
        SafCapabilityRules.evaluate(
            flags = row.flags,
            isDirectory = row.isDirectory,
            isRoot = isRoot,
            rootSupportsCreate = if (isRoot) ctx.rootSupportsCreate else false,
            treeCanCreate = ctx.rootCanCreate,
            writePermission = !ctx.readOnly,
        )

    private fun rootDocumentUri(treeUri: Uri): Uri =
        DocumentsContract.buildDocumentUriUsingTree(treeUri, DocumentsContract.getTreeDocumentId(treeUri))

    private fun belongsToTree(treeUri: Uri, docUri: Uri): Boolean = runCatching {
        DocumentsContract.getTreeDocumentId(docUri) == DocumentsContract.getTreeDocumentId(treeUri)
    }.getOrDefault(false)

    private fun readDocRow(cursor: Cursor, full: Boolean): DocRow {
        val docId = cursor.getString(0) ?: ""
        val name = cursor.getString(1) ?: "unknown"
        val mime = cursor.getString(2) ?: "application/octet-stream"
        val last = if (cursor.isNull(3)) 0L else cursor.getLong(3)
        val flags = if (full && !cursor.isNull(4)) cursor.getInt(4) else 0
        val size = if (full && !cursor.isNull(5)) cursor.getLong(5) else -1L
        return DocRow(docId, name, mime == DocumentsContract.Document.MIME_TYPE_DIR, mime, last, flags, size)
    }

    private fun queryDocUri(uri: Uri): DocRow? {
        try {
            context.contentResolver.query(uri, fullProjection, null, null, null)?.use { cursor ->
                if (cursor.moveToFirst()) return readDocRow(cursor, true)
            }
        } catch (e: IllegalArgumentException) {
            context.contentResolver.query(uri, basicProjection, null, null, null)?.use { cursor ->
                if (cursor.moveToFirst()) return readDocRow(cursor, false)
            }
        }
        return null
    }

    private fun listChildren(treeUri: Uri, parentDocId: String): List<Pair<DocRow, Uri>> {
        val childrenUri = DocumentsContract.buildChildDocumentsUriUsingTree(treeUri, parentDocId)
        val out = mutableListOf<Pair<DocRow, Uri>>()
        try {
            context.contentResolver.query(childrenUri, fullProjection, null, null, null)?.use { cursor ->
                while (cursor.moveToNext()) addChildRow(cursor, true, treeUri, out)
                return out
            }
        } catch (e: IllegalArgumentException) {
            out.clear()
            context.contentResolver.query(childrenUri, basicProjection, null, null, null)?.use { cursor ->
                while (cursor.moveToNext()) addChildRow(cursor, false, treeUri, out)
                return out
            }
        }
        throw IOException("Провайдер не вернул список содержимого папки.")
    }

    private fun addChildRow(cursor: Cursor, full: Boolean, treeUri: Uri, out: MutableList<Pair<DocRow, Uri>>) {
        val row = readDocRow(cursor, full)
        if (row.docId.isNotBlank()) {
            val childUri = DocumentsContract.buildDocumentUriUsingTree(treeUri, row.docId)
            out.add(row to childUri)
        }
    }

    private fun rootSupportsCreate(treeUri: Uri): Boolean {
        val authority = treeUri.authority ?: return false
        val treeDocId = runCatching { DocumentsContract.getTreeDocumentId(treeUri) }.getOrNull() ?: return false
        val projection = arrayOf(
            DocumentsContract.Root.COLUMN_ROOT_ID,
            DocumentsContract.Root.COLUMN_FLAGS,
        )
        return runCatching {
            context.contentResolver.query(
                DocumentsContract.buildRootsUri(authority), projection, null, null, null,
            )?.use { cursor ->
                while (cursor.moveToNext()) {
                    val rootId = cursor.getString(0) ?: continue
                    if (treeDocId == rootId || treeDocId.startsWith("$rootId:") || treeDocId.startsWith("$rootId/")) {
                        return@use (cursor.getInt(1) and DocumentsContract.Root.FLAG_SUPPORTS_CREATE) != 0
                    }
                }
                false
            } ?: false
        }.getOrDefault(false)
    }

    private fun currentUriSync(): String? = runBlocking { prefs.vaultUri.first() }

    private fun describe(error: Throwable): String =
        error.message?.takeIf { it.isNotBlank() } ?: error::class.java.simpleName

    // ---- legacy helpers -------------------------------------------------

    fun rootFor(uriString: String?): DocumentFile? {
        if (uriString.isNullOrBlank()) return null
        return runCatching {
            val uri = Uri.parse(uriString)
            val rootUri = rootDocumentUri(uri)
            val row = queryDocUri(rootUri) ?: return@runCatching null
            if (row.isDirectory) DocumentFile.fromTreeUri(context, uri) else null
        }.getOrNull()
    }

    /** Build a recursive [FileNode] tree of the whole vault. */
    suspend fun buildTree(): FileNode? = loadTree().root

    /** Read the text content of a markdown note. */
    suspend fun readNote(uri: String): String = withContext(Dispatchers.IO) {
        val parsed = runCatching { Uri.parse(uri) }.getOrNull() ?: return@withContext ""
        runCatching {
            context.contentResolver.openInputStream(parsed)?.use { input ->
                input.bufferedReader().readText()
            } ?: ""
        }.getOrDefault("")
    }

    /** Read a note and throw when it cannot be opened (used by sync). */
    suspend fun readNoteChecked(uri: String): String = withContext(Dispatchers.IO) {
        val access = checkAccessSync()
        if (!access.granted) throw IOException(access.problem ?: "Нет доступа к хранилищу.")
        val parsed = runCatching { Uri.parse(uri) }.getOrNull()
            ?: throw IOException("Некорректный URI заметки.")
        val input = context.contentResolver.openInputStream(parsed)
            ?: throw IOException("Провайдер не открыл заметку для чтения.")
        input.use { it.bufferedReader().readText() }
    }

    /** Parse a note's markdown into structured metadata. */
    suspend fun parseNote(node: FileNode): ParsedNote = withContext(Dispatchers.IO) {
        val content = readNote(node.uri)
        MarkdownProcessor.parse(node.noteName, content)
    }

    /** Save text content back to a note; throws on failure so UI can report it. */
    suspend fun writeNote(uri: String, content: String): Unit = withContext(Dispatchers.IO) {
        val access = checkAccessSync()
        if (!access.granted) throw IOException(access.problem ?: "Нет доступа к хранилищу.")
        if (access.readOnly) throw IOException("Доступ к папке только для чтения: запись недоступна.")
        val parsed = runCatching { Uri.parse(uri) }.getOrNull()
            ?: throw IOException("Некорректный URI заметки.")
        val out = context.contentResolver.openOutputStream(parsed, "wt")
            ?: throw IOException("Провайдер не открыл файл для записи.")
        out.use { stream ->
            stream.write(content.toByteArray(Charsets.UTF_8))
            stream.flush()
        }
    }

    private fun resolveExisting(ctx: TreeContext, uriString: String): Pair<Uri, DocRow>? {
        val uri = runCatching { Uri.parse(uriString) }.getOrNull() ?: return null
        if (!belongsToTree(ctx.treeUri, uri)) return null
        val row = queryDocUri(uri) ?: return null
        return uri to row
    }

    private fun findParentInfo(ctx: TreeContext, targetDocId: String): Pair<Uri, DocRow>? {
        if (targetDocId == ctx.rootDocId) return null
        val queue = ArrayDeque<String>()
        val visited = HashSet<String>()
        queue.add(ctx.rootDocId)
        while (queue.isNotEmpty()) {
            val parentId = queue.removeFirst()
            if (!visited.add(parentId)) continue
            val children = listChildren(ctx.treeUri, parentId)
            for ((child, _) in children) {
                if (child.docId == targetDocId) {
                    val parentUri = DocumentsContract.buildDocumentUriUsingTree(ctx.treeUri, parentId)
                    val parentRow = queryDocUri(parentUri) ?: return null
                    return parentUri to parentRow
                }
                if (child.isDirectory) queue.add(child.docId)
            }
        }
        return null
    }

    private fun isInSubtree(ctx: TreeContext, source: DocRow, targetDocId: String): Boolean {
        if (source.docId == targetDocId) return true
        if (!source.isDirectory) return false
        val queue = ArrayDeque<String>()
        val visited = HashSet<String>()
        queue.add(source.docId)
        while (queue.isNotEmpty()) {
            val current = queue.removeFirst()
            if (!visited.add(current)) continue
            for ((child, _) in listChildren(ctx.treeUri, current)) {
                if (child.docId == targetDocId) return true
                if (child.isDirectory) queue.add(child.docId)
            }
        }
        return false
    }

    // ---- create ---------------------------------------------------------

    suspend fun createNoteChecked(parentUri: String, rawName: String): SafOperationResult =
        withContext(Dispatchers.IO) {
            try {
                val ctx = requireWritableContext()
                val validation = SafNames.validateNewName(rawName, note = true)
                if (!validation.valid) return@withContext SafOperationResult(false, validation.error ?: "Недопустимое имя.")
                val created = createDocumentInternal(ctx, parentUri, validation.normalized, "text/markdown", expectDirectory = false)
                created
            } catch (e: AccessException) {
                SafOperationResult(false, e.message ?: "Нет доступа к хранилищу.")
            } catch (e: SecurityException) {
                SafOperationResult(false, "Доступ к папке отозван. Выберите папку заново.")
            } catch (e: Exception) {
                SafOperationResult(false, "Не удалось создать заметку: ${describe(e)}")
            }
        }

    suspend fun createFolderChecked(parentUri: String, rawName: String): SafOperationResult =
        withContext(Dispatchers.IO) {
            try {
                val ctx = requireWritableContext()
                val validation = SafNames.validateNewName(rawName, note = false)
                if (!validation.valid) return@withContext SafOperationResult(false, validation.error ?: "Недопустимое имя.")
                createDocumentInternal(ctx, parentUri, validation.normalized, DocumentsContract.Document.MIME_TYPE_DIR, expectDirectory = true)
            } catch (e: AccessException) {
                SafOperationResult(false, e.message ?: "Нет доступа к хранилищу.")
            } catch (e: SecurityException) {
                SafOperationResult(false, "Доступ к папке отозван. Выберите папку заново.")
            } catch (e: Exception) {
                SafOperationResult(false, "Не удалось создать папку: ${describe(e)}")
            }
        }

    private fun createDocumentInternal(
        ctx: TreeContext,
        parentUriString: String,
        normalizedName: String,
        mime: String,
        expectDirectory: Boolean,
    ): SafOperationResult {
        val parent = resolveExisting(ctx, parentUriString)?.second
            ?: return SafOperationResult(false, "Папка для создания не найдена в текущем хранилище.")
        if (!parent.isDirectory) return SafOperationResult(false, "Родительский элемент не является папкой.")
        val caps = rowCaps(ctx, parent, isRoot = parent.docId == ctx.rootDocId)
        if (!caps.canCreate) {
            return SafOperationResult(false, caps.reasonFor("create") ?: "Провайдер не поддерживает создание файлов и папок.")
        }
        val existingNames = listChildren(ctx.treeUri, parent.docId).map { it.first.name }
        val collision = SafNames.containsCollision(existingNames, normalizedName)
        if (collision != null) {
            return SafOperationResult(
                false,
                "«$normalizedName» уже существует в этой папке (найдено: «$collision»). Перезапись запрещена.",
            )
        }
        val parentDocUri = DocumentsContract.buildDocumentUriUsingTree(ctx.treeUri, parent.docId)
        val createdUri = try {
            DocumentsContract.createDocument(context.contentResolver, parentDocUri, mime, normalizedName)
        } catch (e: Exception) {
            return SafOperationResult(false, "Провайдер не создал элемент «$normalizedName»: ${describe(e)}")
        } ?: return SafOperationResult(false, "Провайдер вернул пустой URI при создании «$normalizedName».")
        val createdRow = queryDocUri(createdUri)
        if (createdRow == null || createdRow.isDirectory != expectDirectory) {
            runCatching { DocumentsContract.deleteDocument(context.contentResolver, createdUri) }
            return SafOperationResult(false, "Провайдер сообщил о создании, но созданный элемент не найден при проверке.")
        }
        if (!createdRow.name.equals(normalizedName, ignoreCase = true)) {
            val rollback = runCatching { DocumentsContract.deleteDocument(context.contentResolver, createdUri) }
            val suffix = if (rollback.isFailure) " Не удалось удалить созданный элемент: ${describe(rollback.exceptionOrNull()!!)}." else ""
            return SafOperationResult(
                false,
                "Провайдер сохранил имя «${createdRow.name}» вместо «$normalizedName» — операция не подтверждена.$suffix",
                partial = rollback.isFailure,
                rollbackErrors = if (rollback.isFailure) listOf("${createdUri}: ${describe(rollback.exceptionOrNull()!!)}") else emptyList(),
            )
        }
        val kind = if (expectDirectory) "Папка" else "Заметка"
        return SafOperationResult(true, "$kind «${createdRow.name}» создана.", newUri = createdUri.toString())
    }

    /** Legacy wrappers: return the new URI or null on failure. */
    suspend fun createNote(parentUri: String, name: String): String? =
        createNoteChecked(parentUri, name).takeIf { it.ok }?.newUri

    suspend fun createFolder(parentUri: String, name: String): String? =
        createFolderChecked(parentUri, name).takeIf { it.ok }?.newUri

    /** Find a note whose name (without extension) matches [name] anywhere in the vault. */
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

    private fun fail(
        message: String,
        partial: Boolean = false,
        nonAtomic: Boolean = false,
        needsConfirmation: Boolean = false,
        newUri: String? = null,
        failedUris: List<String> = emptyList(),
        rollbackErrors: List<String> = emptyList(),
    ) = SafOperationResult(
        ok = false, message = message, newUri = newUri, partial = partial, nonAtomic = nonAtomic,
        needsConfirmation = needsConfirmation, failedUris = failedUris, rollbackErrors = rollbackErrors,
    )

    private fun chooseTargetName(source: DocRow, rawNewName: String?): Result<String> {
        if (rawNewName == null) return Result.success(source.name)
        val validation = SafNames.validateNewName(rawNewName, note = !source.isDirectory && SafNames.isMarkdown(source.name))
        if (!validation.valid) return Result.failure(IllegalArgumentException(validation.error ?: "Недопустимое имя."))
        return Result.success(validation.normalized)
    }

    // ---- rename ---------------------------------------------------------

    suspend fun renameChecked(uriString: String, rawNewName: String): SafOperationResult =
        withContext(Dispatchers.IO) {
            try {
                val ctx = requireWritableContext()
                val (docUri, row) = resolveExisting(ctx, uriString)
                    ?: return@withContext fail("Документ не найден в текущем хранилище (возможно, перемещён или удалён).")
                if (row.docId == ctx.rootDocId) return@withContext fail("Нельзя переименовать корень хранилища.")
                val caps = rowCaps(ctx, row, isRoot = false)
                if (!caps.canRename) {
                    return@withContext fail(caps.reasonFor("rename") ?: "Провайдер не поддерживает переименование.")
                }
                val validation = SafNames.validateNewName(rawNewName, note = !row.isDirectory && SafNames.isMarkdown(row.name))
                if (!validation.valid) return@withContext fail(validation.error ?: "Недопустимое имя.")
                val targetName = validation.normalized
                if (targetName == row.name) return@withContext fail("Имя не изменилось.")
                val parentInfo = findParentInfo(ctx, row.docId)
                    ?: return@withContext fail("Не удалось определить родительскую папку в текущем хранилище.")
                val siblingNames = listChildren(ctx.treeUri, parentInfo.second.docId)
                    .filter { it.first.docId != row.docId }
                    .map { it.first.name }
                val collision = SafNames.containsCollision(siblingNames, targetName)
                if (collision != null) {
                    return@withContext fail("«$targetName» уже существует в этой папке (найдено: «$collision»). Перезапись запрещена.")
                }
                val renamedUri = try {
                    DocumentsContract.renameDocument(context.contentResolver, docUri, targetName)
                } catch (e: Exception) {
                    return@withContext fail("Провайдер не переименовал «${row.name}»: ${describe(e)}.")
                }
                val newUri = renamedUri ?: docUri
                val newRow = queryDocUri(newUri)
                if (newRow == null) {
                    return@withContext fail(
                        "Провайдер сообщил о переименовании, но документ не найден при проверке. Обновите дерево.",
                        partial = true,
                    )
                }
                if (newRow.name != targetName) {
                    return@withContext SafOperationResult(
                        ok = false,
                        message = "Провайдер сохранил имя «${newRow.name}» вместо «$targetName» — проверьте результат.",
                        newUri = newUri.toString(),
                        partial = true,
                    )
                }
                if (newRow.docId != row.docId) {
                    val oldStill = runCatching { queryDocUri(docUri) }.getOrNull()
                    if (oldStill != null) {
                        return@withContext SafOperationResult(
                            ok = false,
                            message = "Переименование создало новый документ, но старый всё ещё доступен. Проверьте дубликаты.",
                            newUri = newUri.toString(),
                            partial = true,
                        )
                    }
                }
                SafOperationResult(true, "Переименовано: «${row.name}» → «${newRow.name}».", newUri = newUri.toString())
            } catch (e: AccessException) {
                fail(e.message ?: "Нет доступа к хранилищу.")
            } catch (e: SecurityException) {
                fail("Доступ к папке отозван. Выберите папку заново.")
            } catch (e: Exception) {
                fail("Переименование не выполнено: ${describe(e)}.")
            }
        }

    suspend fun rename(uri: String, newName: String): Boolean = renameChecked(uri, newName).ok

    // ---- delete ---------------------------------------------------------

    private fun deleteInternal(ctx: TreeContext, docUri: Uri, row: DocRow): DeleteOutcome {
        if (row.docId == ctx.rootDocId) {
            return DeleteOutcome(0, listOf(FailedDelete(docUri.toString(), row.name, "Корень хранилища удалить нельзя.")))
        }
        val caps = rowCaps(ctx, row, isRoot = false)
        if (!caps.canDelete) {
            return DeleteOutcome(0, listOf(FailedDelete(docUri.toString(), row.name, caps.reasonFor("delete") ?: "Провайдер не поддерживает удаление.")))
        }
        var deleted = 0
        val failures = mutableListOf<FailedDelete>()
        if (row.isDirectory) {
            val children = try {
                listChildren(ctx.treeUri, row.docId)
            } catch (e: Exception) {
                return DeleteOutcome(0, listOf(FailedDelete(docUri.toString(), row.name, "Не удалось прочитать содержимое папки: ${describe(e)}")))
            }
            for ((child, childUri) in children) {
                val outcome = deleteInternal(ctx, childUri, child)
                deleted += outcome.deleted
                failures += outcome.failed
            }
            if (failures.isNotEmpty()) {
                failures.add(
                    0,
                    FailedDelete(docUri.toString(), row.name, "Папка не удалена, так как не удалось удалить ${failures.size} вложенных элемент(ов)."),
                )
                return DeleteOutcome(deleted, failures)
            }
        }
        val removed = try {
            DocumentsContract.deleteDocument(context.contentResolver, docUri)
        } catch (e: Exception) {
            failures.add(FailedDelete(docUri.toString(), row.name, "Провайдер не удалил элемент: ${describe(e)}"))
            return DeleteOutcome(deleted, failures)
        }
        val stillExists = try {
            queryDocUri(docUri) != null
        } catch (e: Exception) {
            true
        }
        if (!removed || stillExists) {
            failures.add(FailedDelete(docUri.toString(), row.name, "Провайдер сообщил об удалении, но документ всё ещё доступен при проверке."))
            return DeleteOutcome(deleted, failures)
        }
        return DeleteOutcome(deleted + 1, failures)
    }

    suspend fun deleteChecked(uriString: String, recursive: Boolean = false): SafOperationResult =
        withContext(Dispatchers.IO) {
            try {
                val ctx = requireWritableContext()
                val (docUri, row) = resolveExisting(ctx, uriString)
                    ?: return@withContext fail("Документ не найден (возможно, уже удалён).")
                if (row.docId == ctx.rootDocId) return@withContext fail("Нельзя удалить корень хранилища.")
                val caps = rowCaps(ctx, row, isRoot = false)
                if (!caps.canDelete) {
                    return@withContext fail(caps.reasonFor("delete") ?: "Провайдер не поддерживает удаление.")
                }
                if (row.isDirectory && !recursive) {
                    val children = listChildren(ctx.treeUri, row.docId)
                    if (children.isNotEmpty()) {
                        return@withContext fail(
                            "Папка «${row.name}» не пуста (${children.size} эл.). Нужно явное подтверждение с предупреждением о содержимом.",
                            needsConfirmation = true,
                        )
                    }
                }
                val outcome = deleteInternal(ctx, docUri, row)
                if (outcome.failed.isEmpty()) {
                    SafOperationResult(
                        ok = true,
                        message = "Удалено элементов: ${outcome.deleted}.",
                        nonAtomic = row.isDirectory && outcome.deleted > 1,
                    )
                } else {
                    val remaining = outcome.failed.distinctBy { it.uri }
                    val first = remaining.firstOrNull()?.let { " «${it.name}»: ${it.error}" } ?: ""
                    fail(
                        message = "Удаление не завершено (рекурсивное удаление не атомарно): удалено ${outcome.deleted}, не удалось ${remaining.size}.$first",
                        partial = outcome.deleted > 0,
                        nonAtomic = true,
                        failedUris = remaining.map { it.uri },
                    )
                }
            } catch (e: AccessException) {
                fail(e.message ?: "Нет доступа к хранилищу.")
            } catch (e: SecurityException) {
                fail("Доступ к папке отозван. Выберите папку заново.")
            } catch (e: Exception) {
                fail("Удаление не выполнено: ${describe(e)}.")
            }
        }

    suspend fun delete(uri: String): Boolean = deleteChecked(uri, recursive = true).ok

    // ---- copy / move ----------------------------------------------------

    private fun rollbackCreated(created: List<Uri>): List<String> {
        val errors = mutableListOf<String>()
        for (uri in created.asReversed()) {
            val error = runCatching {
                DocumentsContract.deleteDocument(context.contentResolver, uri)
                if (runCatching { queryDocUri(uri) }.getOrNull() != null) "всё ещё существует после отката" else null
            }.getOrElse { describe(it) }
            if (error != null) errors.add("$uri: $error")
        }
        return errors
    }

    private fun copyRecursive(
        ctx: TreeContext,
        sourceUri: Uri,
        source: DocRow,
        destParentUri: Uri,
        targetName: String,
    ): CopyOutcome {
        val created = mutableListOf<Uri>()
        fun failCopy(message: String): CopyOutcome {
            val rollback = rollbackCreated(created)
            return CopyOutcome(false, null, created, message, rollback)
        }
        return try {
            if (source.isDirectory) {
                val destUri = DocumentsContract.createDocument(
                    context.contentResolver, destParentUri, DocumentsContract.Document.MIME_TYPE_DIR, targetName,
                ) ?: return CopyOutcome(false, error = "Провайдер не создал папку назначения «$targetName».")
                created.add(destUri)
                val destRow = queryDocUri(destUri)
                if (destRow == null || !destRow.isDirectory) {
                    return failCopy("Созданная папка назначения «$targetName» не найдена при проверке.")
                }
                for ((child, childUri) in listChildren(ctx.treeUri, source.docId)) {
                    val outcome = copyRecursive(ctx, childUri, child, destUri, child.name)
                    if (!outcome.ok || outcome.newUri == null) {
                        val rollback = rollbackCreated(created)
                        val errors = (outcome.rollbackErrors + rollback).distinct()
                        return CopyOutcome(
                            ok = false, newUri = null, created = created,
                            error = "Копирование «${child.name}» не удалось: ${outcome.error ?: "неизвестная ошибка"}",
                            rollbackErrors = errors,
                        )
                    }
                    created.addAll(outcome.created)
                }
                CopyOutcome(true, destUri, created, null, emptyList())
            } else {
                val input = context.contentResolver.openInputStream(sourceUri)
                    ?: return CopyOutcome(false, error = "Не удалось открыть исходный файл «${source.name}» для чтения.")
                try {
                    val createdUri = try {
                        DocumentsContract.createDocument(
                            context.contentResolver, destParentUri,
                            source.mime.ifBlank { "application/octet-stream" }, targetName,
                        )
                    } catch (e: Exception) {
                        return CopyOutcome(false, error = "Провайдер не создал файл «$targetName»: ${describe(e)}")
                    } ?: return CopyOutcome(false, error = "Провайдер не создал файл назначения «$targetName».")
                    created.add(createdUri)
                    val output = try {
                        context.contentResolver.openOutputStream(createdUri, "wt")
                    } catch (e: Exception) {
                        return failCopy("Провайдер не открыл файл «$targetName» для записи: ${describe(e)}")
                    } ?: return failCopy("Провайдер не открыл файл «$targetName» для записи.")
                    try {
                        output.use { out -> input.copyTo(out) }
                    } catch (e: Exception) {
                        return failCopy("Ошибка записи копии «$targetName»: ${describe(e)}")
                    }
                    val destRow = queryDocUri(createdUri)
                    if (destRow == null || destRow.isDirectory) {
                        return failCopy("Созданный файл «$targetName» не найден при проверке.")
                    }
                    if (source.size >= 0 && destRow.size >= 0 && source.size != destRow.size) {
                        return failCopy("Размер копии «$targetName» (${destRow.size}) не совпадает с исходником (${source.size}).")
                    }
                    CopyOutcome(true, createdUri, created, null, emptyList())
                } finally {
                    runCatching { input.close() }
                }
            }
        } catch (e: Exception) {
            failCopy("Ошибка копирования «${source.name}»: ${describe(e)}")
        }
    }

    private fun readChunk(input: java.io.InputStream, buffer: ByteArray): Int {
        var total = 0
        while (total < buffer.size) {
            val read = input.read(buffer, total, buffer.size - total)
            if (read < 0) break
            total += read
        }
        return total
    }

    /** Deep verification that destination matches source structure and bytes. */
    private fun verifyCopy(ctx: TreeContext, sourceUri: Uri, source: DocRow, destUri: Uri, dest: DocRow): List<String> {
        val problems = mutableListOf<String>()
        if (source.isDirectory != dest.isDirectory) {
            problems.add("Тип элемента «${source.name}» не совпадает с копией.")
            return problems
        }
        if (!source.isDirectory) {
            val src = try {
                context.contentResolver.openInputStream(sourceUri)
            } catch (e: Exception) {
                problems.add("Не удалось открыть исходник «${source.name}» для проверки: ${describe(e)}")
                null
            }
            val dst = try {
                context.contentResolver.openInputStream(destUri)
            } catch (e: Exception) {
                problems.add("Не удалось открыть копию «${dest.name}» для проверки: ${describe(e)}")
                null
            }
            if (src == null || dst == null) {
                problems.add("Не удалось открыть файлы «${source.name}» для проверки копии.")
            } else {
                src.use { a ->
                    dst.use { b ->
                        val ba = ByteArray(8192)
                        val bb = ByteArray(8192)
                        while (true) {
                            val na = readChunk(a, ba)
                            val nb = readChunk(b, bb)
                            if (na != nb || !ba.copyOf(na).contentEquals(bb.copyOf(nb))) {
                                problems.add("Содержимое копии «${source.name}» отличается от исходника.")
                                break
                            }
                            if (na == 0) break
                        }
                    }
                }
            }
            return problems
        }
        val srcChildren = listChildren(ctx.treeUri, source.docId).associateBy { it.first.name }
        val dstChildren = listChildren(ctx.treeUri, dest.docId).associateBy { it.first.name }
        if (srcChildren.size != dstChildren.size) {
            problems.add("Количество элементов в копии папки «${source.name}» не совпадает с исходником.")
        }
        for ((name, pair) in srcChildren) {
            val destPair = dstChildren[name]
            if (destPair == null) {
                problems.add("В копии отсутствует «$name».")
                continue
            }
            val destChildUri = DocumentsContract.buildDocumentUriUsingTree(ctx.treeUri, destPair.first.docId)
            problems += verifyCopy(ctx, pair.second, pair.first, destChildUri, destPair.first)
        }
        return problems
    }

    suspend fun copyChecked(
        sourceUriString: String,
        targetParentUriString: String,
        newName: String? = null,
    ): SafOperationResult = withContext(Dispatchers.IO) {
        try {
            val ctx = requireWritableContext()
            val (sourceUri, source) = resolveExisting(ctx, sourceUriString)
                ?: return@withContext fail("Исходный документ не найден в текущем хранилище.")
            if (source.docId == ctx.rootDocId) return@withContext fail("Нельзя скопировать корень хранилища.")
            val targetParent = resolveExisting(ctx, targetParentUriString)?.second
                ?: return@withContext fail("Папка назначения не найдена в текущем хранилище.")
            if (!targetParent.isDirectory) return@withContext fail("Назначение не является папкой.")
            val destCaps = rowCaps(ctx, targetParent, isRoot = targetParent.docId == ctx.rootDocId)
            if (!destCaps.canCreate) {
                return@withContext fail(destCaps.reasonFor("create") ?: "Провайдер не поддерживает создание в папке назначения.")
            }
            val targetName = chooseTargetName(source, newName).getOrElse {
                return@withContext fail(it.message ?: "Недопустимое имя.")
            }
            val collision = SafNames.containsCollision(
                listChildren(ctx.treeUri, targetParent.docId).map { it.first.name }, targetName,
            )
            if (collision != null) {
                return@withContext fail("В папке назначения уже есть «$collision». Перезапись запрещена.")
            }
            if (isInSubtree(ctx, source, targetParent.docId)) {
                return@withContext fail("Нельзя скопировать папку в саму себя или её потомка.")
            }
            val targetParentDocUri = DocumentsContract.buildDocumentUriUsingTree(ctx.treeUri, targetParent.docId)
            val copy = copyRecursive(ctx, sourceUri, source, targetParentDocUri, targetName)
            if (!copy.ok || copy.newUri == null) {
                val rb = if (copy.rollbackErrors.isNotEmpty()) {
                    " Ошибки отката: ${copy.rollbackErrors.joinToString("; ")}"
                } else ""
                return@withContext fail(
                    "${copy.error ?: "Копирование не удалось"}$rb",
                    nonAtomic = true,
                    rollbackErrors = copy.rollbackErrors,
                )
            }
            val destRow = queryDocUri(copy.newUri)
            if (destRow == null) {
                val rb = rollbackCreated(copy.created)
                return@withContext fail(
                    "Созданная копия не найдена при проверке." + rollbackSuffix(rb),
                    nonAtomic = true,
                    rollbackErrors = rb,
                )
            }
            val problems = verifyCopy(ctx, sourceUri, source, copy.newUri, destRow)
            if (problems.isNotEmpty()) {
                val rb = rollbackCreated(copy.created)
                return@withContext fail(
                    "Проверка копии не пройдена: ${problems.joinToString("; ")}. Копия удалена." + rollbackSuffix(rb),
                    nonAtomic = true,
                    rollbackErrors = rb,
                )
            }
            SafOperationResult(
                ok = true,
                message = "Скопировано: «${source.name}» → «${destRow.name}» (копирование не атомарно).",
                newUri = copy.newUri.toString(),
                nonAtomic = true,
            )
        } catch (e: AccessException) {
            fail(e.message ?: "Нет доступа к хранилищу.")
        } catch (e: SecurityException) {
            fail("Доступ к папке отозван. Выберите папку заново.")
        } catch (e: Exception) {
            fail("Копирование не выполнено: ${describe(e)}.")
        }
    }

    private fun rollbackSuffix(errors: List<String>): String =
        if (errors.isEmpty()) "" else " Ошибки отката: ${errors.joinToString("; ")}"

    suspend fun moveChecked(uriString: String, targetParentUriString: String): SafOperationResult =
        withContext(Dispatchers.IO) {
            try {
                val ctx = requireWritableContext()
                val (sourceUri, source) = resolveExisting(ctx, uriString)
                    ?: return@withContext fail("Исходный документ не найден в текущем хранилище.")
                if (source.docId == ctx.rootDocId) return@withContext fail("Нельзя переместить корень хранилища.")
                val targetParent = resolveExisting(ctx, targetParentUriString)?.second
                    ?: return@withContext fail("Папка назначения не найдена в текущем хранилище.")
                if (!targetParent.isDirectory) return@withContext fail("Назначение не является папкой.")
                val parentInfo = findParentInfo(ctx, source.docId)
                    ?: return@withContext fail("Не удалось определить исходную папку в текущем хранилище.")
                if (parentInfo.second.docId == targetParent.docId) {
                    return@withContext fail("Элемент «${source.name}» уже находится в этой папке.")
                }
                if (isInSubtree(ctx, source, targetParent.docId)) {
                    return@withContext fail("Нельзя переместить папку в саму себя или её потомка.")
                }
                val sourceCaps = rowCaps(ctx, source, isRoot = false)
                val destCaps = rowCaps(ctx, targetParent, isRoot = targetParent.docId == ctx.rootDocId)
                if (!destCaps.canCreate) {
                    return@withContext fail(destCaps.reasonFor("create") ?: "Провайдер не поддерживает создание в папке назначения.")
                }
                val collision = SafNames.containsCollision(
                    listChildren(ctx.treeUri, targetParent.docId).map { it.first.name }, source.name,
                )
                if (collision != null) {
                    return@withContext fail("В папке назначения уже есть «$collision». Перезапись запрещена.")
                }
                val targetParentDocUri = DocumentsContract.buildDocumentUriUsingTree(ctx.treeUri, targetParent.docId)
                val nativeMove = (source.flags and SafCapabilityRules.FLAG_SUPPORTS_MOVE) != 0
                if (nativeMove) {
                    var unsupported = false
                    val moved: Uri? = try {
                        DocumentsContract.moveDocument(context.contentResolver, sourceUri, parentInfo.first, targetParentDocUri)
                    } catch (e: UnsupportedOperationException) {
                        unsupported = true
                        null
                    } catch (e: IllegalArgumentException) {
                        unsupported = true
                        null
                    } catch (e: Exception) {
                        return@withContext fail("Провайдер не выполнил перемещение «${source.name}»: ${describe(e)}. Обновите дерево для проверки состояния.")
                    }
                    if (!unsupported && moved != null) {
                        val newRow = queryDocUri(moved)
                        if (newRow == null) {
                            val found = listChildren(ctx.treeUri, targetParent.docId)
                                .firstOrNull { it.first.name == source.name }
                            if (found == null) {
                                return@withContext fail(
                                    "Провайдер сообщил о перемещении, но элемент не найден в назначении при проверке.",
                                    partial = true,
                                )
                            }
                            return@withContext SafOperationResult(
                                true, "Перемещено: «${source.name}» → «${targetParent.name}».",
                                newUri = found.second.toString(),
                            )
                        }
                        if (newRow.docId != source.docId) {
                            val oldStill = runCatching { queryDocUri(sourceUri) }.getOrNull()
                            if (oldStill != null) {
                                return@withContext fail(
                                    "Перемещение создало элемент в назначении, но исходный документ ещё доступен. Проверьте дубликаты и обновите дерево.",
                                    partial = true,
                                    newUri = moved.toString(),
                                )
                            }
                        }
                        return@withContext SafOperationResult(
                            true, "Перемещено: «${source.name}» → «${targetParent.name}».",
                            newUri = moved.toString(),
                        )
                    }
                }
                // No usable native move: verified copy, then delete source. Non-atomic.
                if (!sourceCaps.canDelete) {
                    return@withContext fail(sourceCaps.reasonFor("delete") ?: "Провайдер не поддерживает удаление исходника; перемещение недоступно.")
                }
                val copy = copyRecursive(ctx, sourceUri, source, targetParentDocUri, source.name)
                if (!copy.ok || copy.newUri == null) {
                    return@withContext fail(
                        "${copy.error ?: "Копирование не удалось"}. Исходник сохранён." + rollbackSuffix(copy.rollbackErrors),
                        nonAtomic = true,
                        rollbackErrors = copy.rollbackErrors,
                    )
                }
                val destRow = queryDocUri(copy.newUri)
                if (destRow == null) {
                    val rb = rollbackCreated(copy.created)
                    return@withContext fail(
                        "Созданная копия не найдена при проверке. Исходник сохранён." + rollbackSuffix(rb),
                        nonAtomic = true,
                        rollbackErrors = rb,
                    )
                }
                val problems = verifyCopy(ctx, sourceUri, source, copy.newUri, destRow)
                if (problems.isNotEmpty()) {
                    val rb = rollbackCreated(copy.created)
                    return@withContext fail(
                        "Проверка копии перед удалением исходника не пройдена: ${problems.joinToString("; ")}. Исходник сохранён." + rollbackSuffix(rb),
                        nonAtomic = true,
                        rollbackErrors = rb,
                    )
                }
                val deletion = deleteInternal(ctx, sourceUri, source)
                if (deletion.failed.isEmpty()) {
                    return@withContext SafOperationResult(
                        ok = true,
                        message = "Перемещено копированием с проверкой и удалением исходника (не атомарно): «${source.name}» → «${targetParent.name}».",
                        newUri = copy.newUri.toString(),
                        nonAtomic = true,
                    )
                }
                val failedUris = deletion.failed.distinctBy { it.uri }.map { it.uri }
                if (deletion.deleted == 0) {
                    val rb = rollbackCreated(copy.created)
                    val reason = deletion.failed.firstOrNull()?.error ?: "ошибка удаления"
                    return@withContext fail(
                        "Не удалось удалить исходник «${source.name}»: $reason. Копия удалена, исходник не изменён." + rollbackSuffix(rb),
                        nonAtomic = true,
                        rollbackErrors = rb,
                    )
                }
                val first = deletion.failed.firstOrNull()?.let { " «${it.name}»: ${it.error}" } ?: ""
                fail(
                    "Исходник «${source.name}» удалён частично (удалено ${deletion.deleted}, осталось ${failedUris.size}) после проверенного копирования. Копия сохранена: «${destRow.name}» (${copy.newUri}).$first Требуется ручная проверка.",
                    partial = true,
                    nonAtomic = true,
                    newUri = copy.newUri.toString(),
                    failedUris = failedUris,
                )
            } catch (e: AccessException) {
                fail(e.message ?: "Нет доступа к хранилищу.")
            } catch (e: SecurityException) {
                fail("Доступ к папке отозван. Выберите папку заново.")
            } catch (e: Exception) {
                fail("Перемещение не выполнено: ${describe(e)}.")
            }
        }
}
