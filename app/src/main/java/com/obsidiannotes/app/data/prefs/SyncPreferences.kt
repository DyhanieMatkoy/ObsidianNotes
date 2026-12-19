package com.obsidiannotes.app.data.prefs

import android.content.Context
import androidx.datastore.preferences.core.edit
import androidx.datastore.preferences.core.stringPreferencesKey
import androidx.datastore.preferences.preferencesDataStore
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.flow.map
import org.json.JSONObject

private val Context.syncDataStore by preferencesDataStore(name = "sync_prefs")

/**
 * Persists the YouGile sync configuration and the note↔task mapping table.
 *
 * The mapping (note document uri → YouGile task id) and the per-note "last
 * synced body hash" are stored as JSON strings inside DataStore so we can
 * do two-way sync with change detection.
 */
class SyncPreferences(private val context: Context) {

    private val kToken = stringPreferencesKey("yg_token")
    private val kCompanyId = stringPreferencesKey("yg_company_id")
    private val kProjectId = stringPreferencesKey("yg_project_id")
    private val kBoardId = stringPreferencesKey("yg_board_id")
    private val kColumnId = stringPreferencesKey("yg_column_id")
    private val kTaskMap = stringPreferencesKey("yg_task_map")     // {uri: taskId}
    private val kHashMap = stringPreferencesKey("yg_hash_map")     // {uri: hash}

    val token: Flow<String?> = context.syncDataStore.data.map { it[kToken] }
    val companyId: Flow<String?> = context.syncDataStore.data.map { it[kCompanyId] }
    val projectId: Flow<String?> = context.syncDataStore.data.map { it[kProjectId] }
    val columnId: Flow<String?> = context.syncDataStore.data.map { it[kColumnId] }

    val isConfigured: Flow<Boolean> = context.syncDataStore.data.map {
        !it[kToken].isNullOrBlank() && !it[kCompanyId].isNullOrBlank()
    }

    suspend fun setCredentials(token: String, companyId: String) {
        context.syncDataStore.edit {
            it[kToken] = token
            it[kCompanyId] = companyId
        }
    }

    suspend fun setProject(projectId: String, boardId: String, columnId: String) {
        context.syncDataStore.edit {
            it[kProjectId] = projectId
            it[kBoardId] = boardId
            it[kColumnId] = columnId
        }
    }

    suspend fun clear() {
        context.syncDataStore.edit { it.clear() }
    }

    // ---- mapping ---------------------------------------------------------

    suspend fun getTaskId(noteUri: String): String? {
        val map = readMap(kTaskMap)
        return map.optString(noteUri).takeIf { it.isNotBlank() }
    }

    suspend fun setTaskId(noteUri: String, taskId: String) {
        editMap(kTaskMap) { it.put(noteUri, taskId) }
    }

    suspend fun removeTaskId(noteUri: String) {
        editMap(kTaskMap) { it.remove(noteUri) }
    }

    suspend fun getLastHash(noteUri: String): String? {
        val map = readMap(kHashMap)
        return map.optString(noteUri).takeIf { it.isNotBlank() }
    }

    suspend fun setLastHash(noteUri: String, hash: String) {
        editMap(kHashMap) { it.put(noteUri, hash) }
    }

    /** Snapshot of the task map (uri -> taskId) for a full sync. */
    suspend fun taskMapSnapshot(): Map<String, String> {
        val obj = readMap(kTaskMap)
        return obj.keys().asSequence().associateWith { obj.optString(it) }
    }

    /** Snapshot of the last-synced body hash map (uri -> sha256). */
    suspend fun hashMapSnapshot(): Map<String, String> {
        val obj = readMap(kHashMap)
        return obj.keys().asSequence().associateWith { obj.optString(it) }
    }

    /** Replace both mapping tables in a single DataStore edit. */
    suspend fun replaceMaps(taskMap: Map<String, String>, hashMap: Map<String, String>) {
        val taskObj = JSONObject()
        taskMap.forEach { (uri, taskId) -> taskObj.put(uri, taskId) }
        val hashObj = JSONObject()
        hashMap.forEach { (uri, hash) -> hashObj.put(uri, hash) }
        context.syncDataStore.edit { prefs ->
            prefs[kTaskMap] = taskObj.toString()
            prefs[kHashMap] = hashObj.toString()
        }
    }

    private suspend fun readMap(key: androidx.datastore.preferences.core.Preferences.Key<String>): JSONObject {
        val str = context.syncDataStore.data.map { it[key] }.first()
        return if (str.isNullOrBlank()) JSONObject() else runCatching { JSONObject(str) }.getOrDefault(JSONObject())
    }

    private suspend fun editMap(
        key: androidx.datastore.preferences.core.Preferences.Key<String>,
        block: (JSONObject) -> Unit,
    ) {
        context.syncDataStore.edit { prefs ->
            val current = if (prefs[key].isNullOrBlank()) JSONObject()
            else runCatching { JSONObject(prefs[key]!!) }.getOrDefault(JSONObject())
            block(current)
            prefs[key] = current.toString()
        }
    }
}
