package com.obsidiannotes.app.data.network.yougile

import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import org.json.JSONArray
import org.json.JSONObject

/**
 * Thin client for the subset of the YouGile REST API v2 that the app needs to
 * sync notes as tasks.
 *
 * Docs: https://yougile.com/api-v2
 *
 * Auth model: most endpoints take an `Authorization: Bearer <key>` header. The
 * key is long-lived and created from the user's login + password + companyId.
 * Request/response bodies are JSON.
 */
class YouGileApi(private val client: OkHttpClient) {

    data class Company(val id: String, val name: String)
    data class Task(
        val id: String,
        val title: String,
        val description: String,
        val updatedAt: Long,
    )

    // ---- auth ------------------------------------------------------------

    /** List the companies the given YouGile account belongs to. */
    fun getCompanies(login: String, password: String): List<Company> {
        val body = JSONObject().put("login", login).put("password", password).toString()
        val resp = call("/auth/companies", method = "POST", body = body)
        val arr = resp.optJSONArray("content") ?: resp.optJSONArray("companies") ?: JSONArray()
        return (0 until arr.length()).map { i ->
            val o = arr.getJSONObject(i)
            Company(o.optString("id"), o.optString("name").ifBlank { o.optString("title") })
        }
    }

    /** Create a long-lived API key for [companyId]. */
    fun createKey(login: String, password: String, companyId: String): String {
        val body = JSONObject()
            .put("login", login)
            .put("password", password)
            .put("companyId", companyId)
            .toString()
        val resp = call("/auth/keys", method = "POST", body = body)
        return resp.optString("key")
    }

    // ---- projects --------------------------------------------------------

    fun listProjects(token: String): List<Pair<String, String>> {
        val resp = call("/projects?limit=1000", token)
        val arr = resp.optJSONArray("content") ?: JSONArray()
        return (0 until arr.length()).map { i ->
            val o = arr.getJSONObject(i)
            o.optString("id") to o.optString("title")
        }
    }

    fun createProject(token: String, title: String): String =
        call("/projects", token, "POST", JSONObject().put("title", title).toString())
            .optString("id")

    // ---- boards / columns (needed because tasks live in a column) --------

    fun listBoards(token: String, projectId: String): List<Pair<String, String>> {
        val resp = call("/boards?project=$projectId&limit=1000", token)
        val arr = resp.optJSONArray("content") ?: JSONArray()
        return (0 until arr.length()).map { i ->
            val o = arr.getJSONObject(i)
            o.optString("id") to o.optString("title")
        }
    }

    fun createBoard(token: String, projectId: String, title: String): String =
        call("/boards", token, "POST", JSONObject()
            .put("title", title)
            .put("project", projectId)
            .toString())
            .optString("id")

    fun listColumns(token: String, boardId: String): List<Pair<String, String>> {
        val resp = call("/columns?board=$boardId&limit=1000", token)
        val arr = resp.optJSONArray("content") ?: JSONArray()
        return (0 until arr.length()).map { i ->
            val o = arr.getJSONObject(i)
            o.optString("id") to o.optString("title")
        }
    }

    fun createColumn(token: String, boardId: String, title: String): String =
        call("/columns", token, "POST", JSONObject()
            .put("title", title)
            .put("board", boardId)
            .toString())
            .optString("id")

    // ---- tasks -----------------------------------------------------------

    fun listTasks(token: String, columnId: String): List<Task> {
        val resp = call("/tasks?columnId=$columnId&limit=1000", token)
        val arr = resp.optJSONArray("content") ?: JSONArray()
        return (0 until arr.length()).map { i ->
            val o = arr.getJSONObject(i)
            Task(
                id = o.optString("id"),
                title = o.optString("title"),
                description = o.optString("description"),
                updatedAt = o.optLong("updatedAt"),
            )
        }
    }

    fun getTask(token: String, id: String): Task {
        val o = call("/tasks/$id", token)
        return Task(o.optString("id"), o.optString("title"), o.optString("description"), o.optLong("updatedAt"))
    }

    fun createTask(token: String, columnId: String, title: String, description: String): String =
        call("/tasks", token, "POST", JSONObject()
            .put("title", title)
            .put("columnId", columnId)
            .put("description", description)
            .toString())
            .optString("id")

    fun updateTask(token: String, id: String, title: String, description: String) {
        call("/tasks/$id", token, "PUT", JSONObject()
            .put("title", title)
            .put("description", description)
            .toString())
    }

    fun deleteTask(token: String, id: String) {
        call("/tasks/$id", token, "DELETE")
    }

    // ---- HTTP plumbing ---------------------------------------------------

    private fun call(
        path: String,
        token: String? = null,
        method: String = "GET",
        body: String? = null,
    ): JSONObject {
        val builder = Request.Builder()
            .url("$BASE$path")
            .header("Content-Type", "application/json")
            .header("Accept", "application/json")
        if (token != null) builder.header("Authorization", "Bearer $token")
        when (method) {
            "GET" -> builder.get()
            "DELETE" -> builder.delete()
            else -> builder.method(method, (body ?: "").toRequestBody(JSON))
        }
        client.newCall(builder.build()).execute().use { response ->
            val raw = response.body?.string().orEmpty()
            if (!response.isSuccessful) {
                val msg = runCatching { JSONObject(raw).optString("error") }.getOrDefault("")
                throw YouGileException(response.code, msg.ifBlank { "HTTP ${response.code}" })
            }
            return if (raw.isBlank()) JSONObject() else runCatching { JSONObject(raw) }.getOrDefault(JSONObject())
        }
    }

    companion object {
        const val BASE = "https://yougile.com/api-v2"
        private val JSON = "application/json; charset=utf-8".toMediaType()
    }
}

class YouGileException(val code: Int, message: String) : RuntimeException(message)
