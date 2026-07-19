package com.obsidiannotes.app.data.network.yandex

import okhttp3.MediaType.Companion.toMediaType
import okhttp3.MultipartBody
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody
import okhttp3.RequestBody.Companion.toRequestBody
import org.json.JSONObject

/**
 * Thin client for the subset of the Yandex Disk REST API needed for backup /
 * restore.
 *
 * Docs: https://yandex.ru/dev/disk/api/reference.html
 *
 * Auth: a long-lived OAuth token sent as `Authorization: OAuth <token>`. Tokens
 * are created at https://oauth.yandex.ru/ (or, more conveniently, from the
 * Yandex Disk app). All endpoints are under https://cloud-api.yandex.net/v1/disk.
 *
 * Upload/download model: Yandex Disk uses a two-step pattern — first ask for a
 * short-lived pre-signed URL, then PUT/GET the bytes against that URL.
 */
class YandexDiskApi(private val client: OkHttpClient) {

    /** Check the token is valid; returns account info JSON or throws. */
    fun verifyToken(token: String): JSONObject {
        return call("/disk", token = token)
    }

    /** Make sure a folder exists at [path] (creates it if missing). */
    fun ensureFolder(token: String, path: String) {
        val exists = runCatching {
            call("/disk/resources?path=${urlEncode(path)}", token = token)
        }.isSuccess
        if (exists) return
        // Create the folder (and parents).
        val parts = path.trim('/').split('/').filter { it.isNotBlank() }
        var acc = ""
        for (p in parts) {
            acc = if (acc.isBlank()) p else "$acc/$p"
            runCatching { call("/disk/resources?path=${urlEncode(acc)}", token = token) }
                .onFailure {
                    call(
                        "/disk/resources?path=${urlEncode(acc)}",
                        token = token,
                        method = "PUT",
                    )
                }
        }
    }

    /** Upload a single file's bytes to [remotePath]. */
    fun uploadFile(token: String, remotePath: String, bytes: ByteArray, overwrite: Boolean = true) {
        ensureFolder(token, remotePath.substringBeforeLast('/').ifBlank { "/" })
        val uploadUrl = call(
            "/disk/resources/upload?path=${urlEncode(remotePath)}&overwrite=$overwrite",
            token = token,
        ).getString("href")
        rawPut(uploadUrl, bytes)
    }

    /** Download a single file's bytes from [remotePath]. */
    fun downloadFile(token: String, remotePath: String): ByteArray {
        val downloadUrl = call(
            "/disk/resources/download?path=${urlEncode(remotePath)}",
            token = token,
        ).getString("href")
        return rawGet(downloadUrl)
    }

    /** List the immediate children of [remotePath]. */
    fun listFolder(token: String, remotePath: String): List<RemoteFile> {
        val resp = call("/disk/resources?path=${urlEncode(remotePath)}&limit=1000", token = token)
        val items = resp.optJSONObject("_embedded")?.optJSONArray("items") ?: return emptyList()
        return (0 until items.length()).map { i ->
            val o = items.getJSONObject(i)
            RemoteFile(
                name = o.optString("name"),
                path = o.optString("path"),
                type = o.optString("type"),
                size = o.optLong("size"),
                modified = o.optString("modified"),
            )
        }
    }

    /** Delete a file or folder. */
    fun delete(token: String, remotePath: String) {
        call("/disk/resources?path=${urlEncode(remotePath)}", token = token, method = "DELETE")
    }

    // ---- HTTP plumbing ---------------------------------------------------

    data class RemoteFile(
        val name: String,
        val path: String,
        val type: String, // "file" or "dir"
        val size: Long,
        val modified: String,
    )

    private fun call(
        path: String,
        token: String,
        method: String = "GET",
        body: String? = null,
    ): JSONObject {
        val builder = Request.Builder()
            .url("$BASE$path")
            .header("Accept", "application/json")
            .header("Authorization", "OAuth $token")
        when (method) {
            "GET" -> builder.get()
            "DELETE" -> builder.delete()
            "PUT" -> builder.method("PUT", (body ?: "").toRequestBody(JSON))
            "POST" -> builder.method("POST", (body ?: "").toRequestBody(JSON))
            "PATCH" -> builder.method(
                "PATCH",
                (body ?: "").toRequestBody("application/json".toMediaType()),
            )
        }
        client.newCall(builder.build()).execute().use { response ->
            val raw = response.body?.string().orEmpty()
            if (!response.isSuccessful) {
                val msg = runCatching { JSONObject(raw).optString("message") }.getOrDefault("")
                throw YandexDiskException(response.code, msg.ifBlank { "HTTP ${response.code}" })
            }
            return if (raw.isBlank()) JSONObject() else runCatching { JSONObject(raw) }.getOrDefault(JSONObject())
        }
    }

    private fun rawPut(url: String, bytes: ByteArray) {
        val body: RequestBody = bytes.toRequestBody(OCTET)
        val req = Request.Builder().url(url).put(body).build()
        client.newCall(req).execute().use { response ->
            if (!response.isSuccessful) {
                throw YandexDiskException(response.code, "upload failed")
            }
        }
    }

    private fun rawGet(url: String): ByteArray {
        val req = Request.Builder().url(url).get().build()
        client.newCall(req).execute().use { response ->
            if (!response.isSuccessful) {
                throw YandexDiskException(response.code, "download failed")
            }
            return response.body?.bytes() ?: ByteArray(0)
        }
    }

    private fun urlEncode(s: String): String =
        java.net.URLEncoder.encode(s, "UTF-8")

    companion object {
        const val BASE = "https://cloud-api.yandex.net/v1"
        private val JSON = "application/json; charset=utf-8".toMediaType()
        private val OCTET = "application/octet-stream".toMediaType()
    }
}

class YandexDiskException(val code: Int, message: String) : RuntimeException(message)
