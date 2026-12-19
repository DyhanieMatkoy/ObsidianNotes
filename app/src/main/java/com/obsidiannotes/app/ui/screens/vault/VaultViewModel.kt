package com.obsidiannotes.app.ui.screens.vault

import android.app.Application
import android.net.Uri
import androidx.lifecycle.AndroidViewModel
import androidx.lifecycle.viewModelScope
import com.obsidiannotes.app.NoteApp
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.SharingStarted
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.combine
import kotlinx.coroutines.flow.map
import kotlinx.coroutines.flow.stateIn
import kotlinx.coroutines.launch

data class VaultUiState(
    val vaultUri: String? = null,
    val vaultName: String? = null,
    val ready: Boolean = false,
    val busy: Boolean = false,
    val error: String? = null,
)

class VaultViewModel(app: Application) : AndroidViewModel(app) {

    private val repo = NoteApp.from(app).repository
    private val error = MutableStateFlow<String?>(null)
    private val busy = MutableStateFlow(false)

    val state: StateFlow<VaultUiState> = combine(repo.vaultUri, error, busy) { uri, err, isBusy ->
        val name = uri?.let { runCatching { Uri.parse(it).lastPathSegment }.getOrNull() }
        VaultUiState(vaultUri = uri, vaultName = name, ready = uri != null, busy = isBusy, error = err)
    }.stateIn(viewModelScope, SharingStarted.Eagerly, VaultUiState())

    fun setVault(uri: Uri) {
        if (busy.value) return
        busy.value = true
        error.value = null
        viewModelScope.launch {
            val result = repo.setVault(uri)
            busy.value = false
            if (!result.ok) error.value = result.message ?: "Не удалось открыть выбранную папку."
            // A successful read-only grant still opens the vault; the vault
            // screen shows the restriction banner.
        }
    }

    fun clearVault() {
        viewModelScope.launch {
            repo.clearVault()
            error.value = null
        }
    }
}
