package com.obsidiannotes.app.ui.screens.backup

import android.app.Application
import androidx.lifecycle.AndroidViewModel
import androidx.lifecycle.viewModelScope
import com.obsidiannotes.app.NoteApp
import com.obsidiannotes.app.data.backup.BackupService
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

data class BackupUiState(
    val token: String = "",
    val configured: Boolean = false,
    val account: String? = null,
    val busy: Boolean = false,
    val logs: List<String> = emptyList(),
    val backups: List<BackupService.BackupEntry> = emptyList(),
    val lastReport: BackupService.Report? = null,
    val message: String? = null,
)

class BackupViewModel(app: Application) : AndroidViewModel(app) {

    private val service = NoteApp.from(app).backupService

    private val _state = MutableStateFlow(BackupUiState())
    val state: StateFlow<BackupUiState> = _state.asStateFlow()

    init {
        viewModelScope.launch {
            val token = NoteApp.from(app).backupPreferences.token.first().orEmpty()
            _state.update { it.copy(token = token, configured = token.isNotBlank()) }
            if (token.isNotBlank()) refresh()
        }
    }

    fun setToken(v: String) = _state.update { it.copy(token = v) }

    fun connect() {
        val tk = _state.value.token.trim()
        if (tk.isBlank()) {
            _state.update { it.copy(message = "Paste a Yandex Disk OAuth token first.") }
            return
        }
        _state.update { it.copy(busy = true) }
        viewModelScope.launch {
            service.setToken(tk)
            val account = service.verify()
            _state.update {
                it.copy(
                    busy = false,
                    configured = account != null,
                    account = account,
                    message = if (account != null) "Connected as $account." else "Token could not be verified.",
                )
            }
            if (account != null) refresh()
        }
    }

    fun disconnect() {
        viewModelScope.launch {
            service.disconnect()
            _state.update {
                it.copy(
                    token = "",
                    configured = false,
                    account = null,
                    backups = emptyList(),
                    message = "Disconnected.",
                )
            }
        }
    }

    fun backupNow() {
        if (_state.value.busy) return
        _state.update { it.copy(busy = true, logs = emptyList(), message = null) }
        viewModelScope.launch {
            val report = service.backup { line -> _state.update { s -> s.copy(logs = s.logs + line) } }
            _state.update { it.copy(busy = false, lastReport = report, message = report.message) }
            refresh()
        }
    }

    fun restoreNow() {
        if (_state.value.busy) return
        _state.update { it.copy(busy = true, logs = emptyList(), message = null) }
        viewModelScope.launch {
            val report = service.restore { line -> _state.update { s -> s.copy(logs = s.logs + line) } }
            _state.update { it.copy(busy = false, lastReport = report, message = report.message) }
        }
    }

    fun deleteBackup(path: String) {
        viewModelScope.launch {
            val ok = service.deleteBackup(path)
            _state.update {
                it.copy(message = if (ok) "Backup deleted." else "Could not delete backup.")
            }
            refresh()
        }
    }

    private fun refresh() {
        viewModelScope.launch {
            val list = withContext(Dispatchers.IO) {
                runCatching { service.listBackups() }.getOrDefault(emptyList())
            }
            _state.update { it.copy(backups = list) }
        }
    }

    fun clearMessage() = _state.update { it.copy(message = null) }
}
