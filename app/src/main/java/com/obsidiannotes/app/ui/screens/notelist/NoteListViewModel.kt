package com.obsidiannotes.app.ui.screens.notelist

import android.app.Application
import androidx.lifecycle.AndroidViewModel
import androidx.lifecycle.viewModelScope
import com.obsidiannotes.app.NoteApp
import com.obsidiannotes.app.data.model.FileNode
import com.obsidiannotes.app.data.saf.EntryCapabilities
import com.obsidiannotes.app.data.saf.TreeQueries
import com.obsidiannotes.app.data.saf.VaultCapabilities
import kotlinx.coroutines.Job
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch

data class NoteListUiState(
    val vaultName: String = "Vault",
    val root: FileNode? = null,
    val query: String = "",
    val expanded: Set<String> = emptySet(), // expanded folder uris
    val activeFolderUri: String? = null,    // where new notes get created
    val loading: Boolean = true,
    val busy: Boolean = false,
    val message: String? = null,
    val accessProblem: String? = null,
    val capabilities: VaultCapabilities = VaultCapabilities.UNKNOWN,
)

class NoteListViewModel(app: Application) : AndroidViewModel(app) {

    private val repo = NoteApp.from(app).repository

    private val _state = MutableStateFlow(NoteListUiState())
    val state: StateFlow<NoteListUiState> = _state.asStateFlow()

    private var refreshJob: Job? = null

    init { refresh() }

    /** Reload the tree, preserving valid expansion and active folder state. */
    fun refresh() {
        refreshJob?.cancel()
        refreshJob = viewModelScope.launch { reload() }
    }

    private suspend fun reload() {
        val result = repo.loadTree()
        _state.update { s ->
            val root = result.root
            if (root == null) {
                s.copy(
                    root = null,
                    loading = false,
                    capabilities = result.capabilities,
                    accessProblem = result.access.problem ?: "Хранилище недоступно. Выберите папку заново.",
                    activeFolderUri = null,
                    expanded = emptySet(),
                )
            } else {
                val active = TreeQueries.resolveActiveFolder(root, s.activeFolderUri) ?: root.uri
                val base = if (s.root == null) setOf(root.uri) else TreeQueries.pruneExpanded(root, s.expanded) + root.uri
                val expanded = TreeQueries.expandAncestors(root, base, active)
                s.copy(
                    root = root,
                    vaultName = root.name.ifBlank { s.vaultName },
                    loading = false,
                    capabilities = result.capabilities,
                    accessProblem = null,
                    activeFolderUri = active,
                    expanded = expanded,
                )
            }
        }
    }

    fun setQuery(q: String) = _state.update { it.copy(query = q) }

    fun toggleFolder(uri: String) {
        _state.update { s ->
            val next = if (uri in s.expanded) s.expanded - uri else s.expanded + uri
            s.copy(expanded = next)
        }
    }

    fun setActiveFolder(uri: String) {
        val node = TreeQueries.findNode(_state.value.root, uri)
        if (node?.isDirectory == true) _state.update { it.copy(activeFolderUri = uri) }
    }

    fun clearMessage() = _state.update { it.copy(message = null) }

    /** Clear the stored vault URI and run [onCleared] so the picker can open. */
    fun changeVault(onCleared: () -> Unit) {
        viewModelScope.launch {
            repo.clearVault()
            _state.value = NoteListUiState()
            onCleared()
        }
    }

    /** Capabilities of the folder new notes/folders would be created in. */
    fun activeFolderCapabilities() =
        TreeQueries.findNode(
            _state.value.root,
            _state.value.activeFolderUri ?: _state.value.root?.uri ?: "",
        )?.capabilities ?: _state.value.root?.capabilities ?: EntryCapabilities.UNKNOWN

    private fun ensureAllowed(allowed: Boolean, reason: String?, fallback: String): Boolean {
        if (allowed) return true
        _state.update { it.copy(message = reason ?: fallback) }
        return false
    }

    fun createNote(name: String, onCreated: (String) -> Unit) {
        val s = _state.value
        val caps = activeFolderCapabilities()
        if (!ensureAllowed(caps.canCreate, caps.reasonFor("create") ?: s.capabilities.reasons.firstOrNull(), "Провайдер не поддерживает создание заметок.")) return
        val parent = s.activeFolderUri ?: s.root?.uri ?: return
        viewModelScope.launch {
            _state.update { it.copy(busy = true) }
            val result = repo.createNoteChecked(parent, name)
            reload()
            _state.update { it.copy(busy = false, message = result.message) }
            if (result.ok && result.newUri != null) onCreated(result.newUri)
        }
    }

    fun createFolder(name: String) {
        val s = _state.value
        val caps = activeFolderCapabilities()
        if (!ensureAllowed(caps.canCreate, caps.reasonFor("create") ?: s.capabilities.reasons.firstOrNull(), "Провайдер не поддерживает создание папок.")) return
        val parent = s.activeFolderUri ?: s.root?.uri ?: return
        viewModelScope.launch {
            _state.update { it.copy(busy = true) }
            val result = repo.createFolderChecked(parent, name)
            reload()
            _state.update { it.copy(busy = false, message = result.message) }
        }
    }

    fun rename(node: FileNode, newName: String) {
        if (!ensureAllowed(node.capabilities.canRename, node.capabilities.reasonFor("rename"), "Провайдер не поддерживает переименование.")) return
        viewModelScope.launch {
            _state.update { it.copy(busy = true) }
            val result = repo.renameChecked(node.uri, newName)
            if (result.ok && result.newUri != null) {
                val newUri = result.newUri
                _state.update { s ->
                    val expanded = if (node.uri in s.expanded) s.expanded - node.uri + newUri else s.expanded
                    val active = if (s.activeFolderUri == node.uri) newUri else s.activeFolderUri
                    s.copy(expanded = expanded, activeFolderUri = active)
                }
            }
            reload()
            _state.update { it.copy(busy = false, message = result.message) }
        }
    }

    fun move(node: FileNode, targetParentUri: String) {
        if (!ensureAllowed(node.capabilities.canMove, node.capabilities.reasonFor("move"), "Провайдер не поддерживает перемещение.")) return
        viewModelScope.launch {
            _state.update { it.copy(busy = true) }
            val result = repo.moveChecked(node.uri, targetParentUri)
            if (result.ok && result.newUri != null) {
                val newUri = result.newUri
                _state.update { s ->
                    val expanded = if (node.uri in s.expanded) s.expanded - node.uri + newUri else s.expanded
                    val withTarget = TreeQueries.expandAncestors(s.root, expanded, targetParentUri)
                    val active = if (s.activeFolderUri == node.uri) newUri else s.activeFolderUri
                    s.copy(expanded = withTarget, activeFolderUri = active)
                }
            }
            reload()
            _state.update { it.copy(busy = false, message = result.message) }
        }
    }

    fun delete(node: FileNode, recursive: Boolean) {
        if (!ensureAllowed(node.capabilities.canDelete, node.capabilities.reasonFor("delete"), "Провайдер не поддерживает удаление.")) return
        viewModelScope.launch {
            _state.update { it.copy(busy = true) }
            val result = repo.deleteChecked(node.uri, recursive)
            reload()
            _state.update { it.copy(busy = false, message = result.message) }
        }
    }

    fun moveTargets(sourceUri: String): List<FileNode> =
        TreeQueries.moveTargets(_state.value.root, sourceUri)

    fun countContents(node: FileNode) = TreeQueries.countContents(node)

    /**
     * Flattened list for UI. When a query is active we search inside the
     * active folder subtree and show each result's relative path.
     */
    fun flattenedForUi(): List<FileNode> {
        val s = _state.value
        val root = s.root ?: return emptyList()
        if (s.query.isBlank()) {
            return flattenTree(root, s.expanded)
        }
        val q = s.query.trim()
        val scope = TreeQueries.findNode(root, s.activeFolderUri ?: root.uri) ?: root
        return flattenAll(scope).filter { node ->
            !node.isDirectory && (node.noteName.contains(q, ignoreCase = true) || node.name.contains(q, ignoreCase = true))
        }
    }

    private fun flattenTree(node: FileNode, expanded: Set<String>): List<FileNode> {
        val result = mutableListOf<FileNode>()
        for (child in node.children) {
            result.add(child)
            if (child.isDirectory && child.uri in expanded) {
                result.addAll(flattenTree(child, expanded))
            }
        }
        return result
    }

    private fun flattenAll(node: FileNode): List<FileNode> {
        val result = mutableListOf<FileNode>()
        for (child in node.children) {
            result.add(child)
            if (child.isDirectory) result.addAll(flattenAll(child))
        }
        return result
    }
}
