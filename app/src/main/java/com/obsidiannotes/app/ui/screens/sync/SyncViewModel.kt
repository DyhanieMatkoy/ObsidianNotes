package com.obsidiannotes.app.ui.screens.sync

import android.app.Application
import androidx.lifecycle.AndroidViewModel
import androidx.lifecycle.viewModelScope
import com.obsidiannotes.app.NoteApp
import com.obsidiannotes.app.data.network.yougile.YouGileApi
import com.obsidiannotes.app.data.sync.SyncService
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

data class SyncUiState(
    val token: String = "",
    val companyId: String = "",
    val login: String = "",
    val password: String = "",
    val companies: List<YouGileApi.Company> = emptyList(),
    val configured: Boolean = false,
    val syncing: Boolean = false,
    val logs: List<String> = emptyList(),
    val lastReport: SyncService.Report? = null,
    val message: String? = null,
)

class SyncViewModel(app: Application) : AndroidViewModel(app) {

    private val service = NoteApp.from(app).syncService
    private val api = NoteApp.from(app).yougileApi
    private val prefs = NoteApp.from(app).syncPreferences

    private val _state = MutableStateFlow(SyncUiState())
    val state: StateFlow<SyncUiState> = _state.asStateFlow()

    init {
        viewModelScope.launch {
            val token = prefs.token.first().orEmpty()
            val company = prefs.companyId.first().orEmpty()
            _state.update { it.copy(token = token, companyId = company, configured = token.isNotBlank() && company.isNotBlank()) }
        }
    }

    fun setToken(v: String) = _state.update { it.copy(token = v) }
    fun setCompanyId(v: String) = _state.update { it.copy(companyId = v) }
    fun setLogin(v: String) = _state.update { it.copy(login = v) }
    fun setPassword(v: String) = _state.update { it.copy(password = v) }

    /** Persist the entered token + company id. */
    fun saveCredentials() {
        val s = _state.value
        viewModelScope.launch {
            service.configure(s.token.trim(), s.companyId.trim())
            _state.update {
                it.copy(configured = true, message = "Credentials saved.")
            }
        }
    }

    /** Step 1 of the login flow: list companies for the account. */
    fun loadCompanies() {
        val s = _state.value
        viewModelScope.launch {
            try {
                val list = withContext(Dispatchers.IO) { api.getCompanies(s.login, s.password) }
                _state.update {
                    it.copy(companies = list, message = "Found ${list.size} company(ies).")
                }
            } catch (e: Exception) {
                _state.update { it.copy(message = "Failed: ${e.message}") }
            }
        }
    }

    /** Step 2: create an API key for the chosen company and save it. */
    fun createKeyFor(companyId: String) {
        val s = _state.value
        viewModelScope.launch {
            try {
                val key = withContext(Dispatchers.IO) { api.createKey(s.login, s.password, companyId) }
                service.configure(key, companyId)
                _state.update {
                    it.copy(token = key, companyId = companyId, configured = true, message = "API key created and saved.")
                }
            } catch (e: Exception) {
                _state.update { it.copy(message = "Failed: ${e.message}") }
            }
        }
    }

    fun syncNow() {
        if (_state.value.syncing) return
        _state.update { it.copy(syncing = true, logs = emptyList(), message = null) }
        viewModelScope.launch {
            val report = service.fullSync { line -> _state.update { s -> s.copy(logs = s.logs + line) } }
            _state.update { it.copy(syncing = false, lastReport = report) }
        }
    }

    fun clearMessage() = _state.update { it.copy(message = null) }

    fun disconnect() {
        viewModelScope.launch {
            service.clear()
            _state.update {
                it.copy(token = "", companyId = "", configured = false, message = "YouGile credentials cleared.")
            }
        }
    }
}
