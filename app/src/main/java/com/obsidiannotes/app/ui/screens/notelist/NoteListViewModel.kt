package com.obsidiannotes.app.ui.screens.notelist

import android.app.Application
import androidx.lifecycle.AndroidViewModel
import androidx.lifecycle.viewModelScope
import com.obsidiannotes.app.NoteApp
import com.obsidiannotes.app.data.model.FileNode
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
    val message: String? = null,
)

class NoteListViewModel(app: Application) : AndroidViewModel(app) {

    private val repo = NoteApp.from(app).repository

    private val _state = MutableStateFlow(NoteListUiState())
    val state: StateFlow<NoteListUiState> = _state.asStateFlow()

    init { refresh() }

    fun refresh() {
        viewModelScope.launch {
            val tree = repo.buildTree()
            _state.update {
                it.copy(
                    root = tree,
                    vaultName = tree?.name ?: "Vault",
                    activeFolderUri = tree?.uri,
                    loading = false,
                    // expand the top-level folder by default
                    expanded = if (tree != null) setOf(tree.uri) else emptySet(),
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
        _state.update { it.copy(activeFolderUri = uri) }
    }

    fun createNote(name: String, onCreated: (String) -> Unit) {
        val parent = _state.value.activeFolderUri ?: _state.value.root?.uri ?: return
        viewModelScope.launch {
            val newUri = repo.createNote(parent, name)
            refresh()
            if (newUri != null) onCreated(newUri)
        }
    }

    fun createFolder(name: String) {
        val parent = _state.value.activeFolderUri ?: _state.value.root?.uri ?: return
        viewModelScope.launch {
            repo.createFolder(parent, name)
            refresh()
        }
    }

    fun delete(uri: String) {
        viewModelScope.launch {
            repo.delete(uri)
            refresh()
        }
    }

    /**
     * Returns a flattened, search-filtered list of notes. When a query is
     * active we collapse the tree and show only matching notes across the
     * whole vault.
     */
    fun flattenedForUi(): List<FileNode> {
        val s = _state.value
        val root = s.root ?: return emptyList()
        if (s.query.isBlank()) {
            return flattenTree(root, s.expanded)
        }
        val q = s.query.trim()
        return flattenAll(root).filter {
            !it.isDirectory && it.noteName.contains(q, ignoreCase = true)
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
