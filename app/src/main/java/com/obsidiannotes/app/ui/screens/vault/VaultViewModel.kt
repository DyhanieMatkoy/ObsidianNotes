package com.obsidiannotes.app.ui.screens.vault

import android.app.Application
import android.net.Uri
import androidx.lifecycle.AndroidViewModel
import androidx.lifecycle.viewModelScope
import com.obsidiannotes.app.NoteApp
import kotlinx.coroutines.flow.SharingStarted
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.map
import kotlinx.coroutines.flow.stateIn
import kotlinx.coroutines.launch

data class VaultUiState(
    val vaultUri: String? = null,
    val vaultName: String? = null,
    val ready: Boolean = false,
)

class VaultViewModel(app: Application) : AndroidViewModel(app) {

    private val repo = NoteApp.from(app).repository

    val state: StateFlow<VaultUiState> = repo.vaultUri
        .map { uri ->
            val name = uri?.let { runCatching { Uri.parse(it).lastPathSegment }.getOrNull() }
            VaultUiState(vaultUri = uri, vaultName = name, ready = uri != null)
        }
        .stateIn(viewModelScope, SharingStarted.Eagerly, VaultUiState())

    fun setVault(uri: Uri) {
        viewModelScope.launch { repo.setVault(uri) }
    }

    fun clearVault() {
        viewModelScope.launch { repo.clearVault() }
    }
}
