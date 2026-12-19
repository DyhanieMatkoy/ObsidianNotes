package com.obsidiannotes.app.data.sync

import android.content.Context
import com.obsidiannotes.app.data.model.FileNode
import com.obsidiannotes.app.data.network.yougile.YouGileApi
import com.obsidiannotes.app.data.prefs.SyncPreferences
import com.obsidiannotes.app.data.repository.VaultRepository
import com.obsidiannotes.app.data.saf.SyncMappingReconciler
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.withContext
import java.security.MessageDigest

/**
 * Two-way synchronisation between the local markdown vault and YouGile tasks.
 *
 * Mapping
 * -------
 * Each local `.md` note ↔ one YouGile task:
 *   - task title       = note file name (without `.md`)
 *   - task description = the full markdown text **as stored on disk** (so
 *     encrypted `pass:ENC:` secrets stay encrypted end-to-end and are never
 *     leaked to the cloud in plaintext).
 *
 * Conflict policy
 * ---------------
 * A SHA-256 hash of the last-synced body is kept per note. On each run:
 *   - local changed, remote unchanged  → push local to remote
 *   - remote changed, local unchanged  → pull remote into the local file
 *   - both changed (conflict)          → remote wins, conflict is logged
 *   - neither changed                  → skip
 * Brand-new tasks created directly in YouGile are pulled in as new local notes.
 */
class SyncService(
    private val context: Context,
    private val repo: VaultRepository,
    private val api: YouGileApi,
    private val prefs: SyncPreferences,
) {

    data class Report(
        val pushed: Int = 0,
        val pulled: Int = 0,
        val created: Int = 0,
        val conflicts: Int = 0,
        val skipped: Int = 0,
        val errors: Int = 0,
        val logs: List<String> = emptyList(),
    )

    /** True when the user has entered YouGile credentials. */
    suspend fun isConfigured(): Boolean = prefs.isConfigured.first()

    /** Save credentials (also clears the cached project/column so it re-provisions). */
    suspend fun configure(token: String, companyId: String) {
        prefs.setCredentials(token, companyId)
    }

    suspend fun clear() = prefs.clear()

    /**
     * Run a full two-way sync. [onLog] receives human-readable progress lines.
     */
    suspend fun fullSync(onLog: (String) -> Unit = {}): Report = withContext(Dispatchers.IO) {
        val logs = mutableListOf<String>()
        fun log(msg: String) { logs += msg; onLog(msg) }

        val tk = prefs.token.first()
        if (tk.isNullOrBlank()) {
            log("Not configured: enter your YouGile API key first.")
            return@withContext Report(errors = 1, logs = logs)
        }

        val tree = repo.buildTree()
        if (tree == null) {
            log("No vault open.")
            return@withContext Report(errors = 1, logs = logs)
        }

        val columnId = try {
            ensureContainer(tk, ::log)
        } catch (e: Exception) {
            log("YouGile setup failed: ${e.message}")
            return@withContext Report(errors = 1, logs = logs)
        }

        var pushed = 0; var pulled = 0; var created = 0; var conflicts = 0; var skipped = 0; var errors = 0
        val localNotes = mutableListOf<FileNode>()
        walk(tree) { if (!it.isDirectory && it.isNote) localNotes.add(it) }
        log("Found ${localNotes.size} local note(s).")

        // Read each note once, then re-link mappings for notes whose SAF URI
        // changed after a local rename/move (same last-synced content hash).
        val localBodies = mutableMapOf<String, String>()
        val localHashes = mutableMapOf<String, String>()
        for (note in localNotes) {
            try {
                val body = repo.readNoteChecked(note.uri)
                localBodies[note.uri] = body
                localHashes[note.uri] = sha256(body)
            } catch (e: Exception) {
                errors++
                log("Error reading \"${note.noteName}\": ${e.message}")
            }
        }
        val readableNotes = localNotes.filter { it.uri in localBodies }
        val oldHashMap = prefs.hashMapSnapshot()
        val reconcileInput = localNotes.map { note ->
            // Unreadable notes keep a sentinel hash so their mapping is neither
            // pruned nor matched by another moved file during this sync.
            note.uri to (localHashes[note.uri] ?: "\u0000unreadable:${oldHashMap[note.uri] ?: ""}")
        }
        val reconciled = SyncMappingReconciler.reconcile(
            taskMap = prefs.taskMapSnapshot(),
            hashMap = oldHashMap,
            localNotes = reconcileInput,
        )
        if (reconciled.relinked.isNotEmpty() || reconciled.ambiguous.isNotEmpty() || reconciled.pruned.isNotEmpty()) {
            prefs.replaceMaps(reconciled.taskMap, reconciled.hashMap)
            reconciled.relinked.forEach { (oldUri, newUri) ->
                log("Re-linked moved note to existing YouGile task (${reconciled.taskMap[newUri]}).")
            }
            reconciled.ambiguous.forEach { oldUri ->
                log("Moved note mapping ${oldUri} is ambiguous (several identical files); mapping dropped, not guessed.")
            }
        }
        val mapping = reconciled.taskMap

        for (note in readableNotes) {
            try {
                val localBody = localBodies.getValue(note.uri)
                val localHash = localHashes.getValue(note.uri)
                val title = note.noteName
                val taskId = mapping[note.uri]

                if (taskId != null) {
                    val remote = api.getTask(tk, taskId)
                    val remoteHash = sha256(remote.description)
                    val lastHash = reconciled.hashMap[note.uri]
                    val localChanged = localHash != lastHash
                    val remoteChanged = remoteHash != lastHash

                    when {
                        !localChanged && !remoteChanged -> skipped++
                        localChanged && !remoteChanged -> {
                            api.updateTask(tk, taskId, title, localBody)
                            prefs.setLastHash(note.uri, localHash); pushed++
                            log("Pushed \"$title\".")
                        }
                        remoteChanged && !localChanged -> {
                            repo.writeNote(note.uri, remote.description)
                            prefs.setLastHash(note.uri, remoteHash); pulled++
                            log("Pulled \"$title\" from YouGile.")
                        }
                        else -> {
                            repo.writeNote(note.uri, remote.description)
                            prefs.setLastHash(note.uri, remoteHash); conflicts++
                            log("Conflict on \"$title\" — kept YouGile version.")
                        }
                    }
                } else {
                    val newId = api.createTask(tk, columnId, title, localBody)
                    prefs.setTaskId(note.uri, newId)
                    prefs.setLastHash(note.uri, localHash); created++
                    log("Created task for \"$title\".")
                }
            } catch (e: Exception) {
                errors++; log("Error syncing \"${note.noteName}\": ${e.message}")
            }
        }

        // Pull brand-new tasks that were created directly in YouGile.
        try {
            val remoteTasks = api.listTasks(tk, columnId)
            // Re-read the mapping snapshot so tasks we just created aren't re-imported.
            val knownIds = prefs.taskMapSnapshot().values.toSet()
            for (task in remoteTasks) {
                if (task.id in knownIds) continue
                val safeName = task.title.ifBlank { "Untitled" }
                    .replace(Regex("[\\\\/:*?\"<>|]"), "").trim().ifBlank { "Untitled" }
                val newUri = repo.createNote(tree.uri, safeName)
                if (newUri != null) {
                    repo.writeNote(newUri, task.description)
                    prefs.setTaskId(newUri, task.id)
                    prefs.setLastHash(newUri, sha256(task.description))
                    pulled++; log("Imported new task \"${task.title}\" as a note.")
                } else {
                    errors++; log("Could not create local note for task \"${task.title}\" (name collision or provider restriction).")
                }
            }
        } catch (e: Exception) {
            log("Could not list remote tasks: ${e.message}")
        }

        log("Done. pushed=$pushed pulled=$pulled created=$created conflicts=$conflicts skipped=$skipped errors=$errors")
        Report(pushed, pulled, created, conflicts, skipped, errors, logs)
    }

    /**
     * Make sure the YouGile project / board / column that will hold the note
     * tasks exist, creating them on the fly. Returns the column id.
     */
    private suspend fun ensureContainer(token: String, log: (String) -> Unit): String {
        val storedColumn = prefs.columnId.first()
        if (!storedColumn.isNullOrBlank()) {
            runCatching { api.listTasks(token, storedColumn) }
                .onSuccess { return storedColumn }
        }

        val projectTitle = "Obsidian Notes"
        val boardTitle = "Notes"
        val columnTitle = "Notes"

        val projectId = api.listProjects(token).firstOrNull { it.second == projectTitle }?.first
            ?: api.createProject(token, projectTitle).also { log("Created YouGile project \"$projectTitle\".") }
        val boardId = api.listBoards(token, projectId).firstOrNull { it.second == boardTitle }?.first
            ?: api.createBoard(token, projectId, boardTitle)
        val columnId = api.listColumns(token, boardId).firstOrNull { it.second == columnTitle }?.first
            ?: api.createColumn(token, boardId, columnTitle)

        prefs.setProject(projectId, boardId, columnId)
        return columnId
    }

    private fun walk(node: FileNode, visit: (FileNode) -> Unit) {
        visit(node)
        node.children.forEach { walk(it, visit) }
    }

    private fun sha256(text: String): String {
        val digest = MessageDigest.getInstance("SHA-256").digest(text.toByteArray(Charsets.UTF_8))
        return digest.joinToString("") { "%02x".format(it) }
    }
}
