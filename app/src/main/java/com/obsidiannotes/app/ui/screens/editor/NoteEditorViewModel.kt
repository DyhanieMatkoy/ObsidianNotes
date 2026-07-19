package com.obsidiannotes.app.ui.screens.editor

import android.app.Application
import androidx.lifecycle.AndroidViewModel
import androidx.lifecycle.viewModelScope
import com.obsidiannotes.app.NoteApp
import com.obsidiannotes.app.data.markdown.FrontMatter
import com.obsidiannotes.app.data.markdown.MarkdownProcessor
import com.obsidiannotes.app.data.markdown.SecretProcessor
import com.obsidiannotes.app.data.model.FileNode
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

data class EditorUiState(
    val title: String = "Note",
    val content: String = "",
    val originalContent: String = "",
    val tags: List<String> = emptyList(),
    val links: List<String> = emptyList(),
    val backlinks: List<FileNode> = emptyList(),
    val loading: Boolean = true,
    val dirty: Boolean = false,
    val saved: Boolean = false,
    // encryption
    val encrypted: Boolean = false,
    val locked: Boolean = false,
    val masterPasswordSet: Boolean = false,
    val unlocked: Boolean = false,
    val secrets: List<SecretProcessor.Secret> = emptyList(),
    val message: String? = null,
)

class NoteEditorViewModel(app: Application) : AndroidViewModel(app) {

    private val repo = NoteApp.from(app).repository
    private val security = NoteApp.from(app).security

    private val _state = MutableStateFlow(EditorUiState())
    val state: StateFlow<EditorUiState> = _state.asStateFlow()

    fun load(node: FileNode) {
        viewModelScope.launch {
            val raw = repo.readNote(node.uri)
            val hasEnc = SecretProcessor.hasEncryptedSecret(raw)
            val encryptedFlag = FrontMatter.readBoolean(raw, "encrypted") || hasEnc
            val key = security.sessionKey
            val masterSet = security.isInitialized.first()

            val working = when {
                encryptedFlag && key != null ->
                    SecretProcessor.decryptSecrets(raw, key)
                encryptedFlag -> raw // locked: keep ENC tags
                else -> raw
            }
            val parsed = withContext(Dispatchers.Default) {
                MarkdownProcessor.parse(node.noteName, working)
            }
            val backlinks = findBacklinks(node.noteName)

            _state.value = EditorUiState(
                title = parsed.title.ifBlank { node.noteName },
                content = working,
                originalContent = working,
                tags = parsed.tags,
                links = parsed.links,
                backlinks = backlinks,
                loading = false,
                encrypted = encryptedFlag,
                locked = encryptedFlag && key == null,
                masterPasswordSet = masterSet,
                unlocked = key != null,
                secrets = SecretProcessor.extract(working),
            )
        }
    }

    fun onContentChange(newContent: String) {
        _state.update { s ->
            // Auto-enable encryption the moment a plaintext pass: secret appears.
            val autoEncrypted = s.encrypted || SecretProcessor.hasPlaintextSecret(newContent)
            s.copy(
                content = newContent,
                dirty = newContent != s.originalContent,
                saved = false,
                encrypted = autoEncrypted,
                secrets = SecretProcessor.extract(newContent),
                message = if (autoEncrypted && !s.encrypted) "Encryption auto-enabled — set a master password before saving." else s.message,
            )
        }
    }

    /** Toggle the per-note encryption flag (UI enforces master password first). */
    fun toggleEncryption() {
        _state.update { s ->
            val nowOn = !s.encrypted
            s.copy(
                encrypted = nowOn,
                message = if (nowOn && !s.masterPasswordSet) {
                    "Set a master password to encrypt secrets."
                } else if (nowOn) {
                    "Encryption on — secrets will be encrypted on save."
                } else {
                    "Encryption off — secrets will be stored as plain text."
                },
            )
        }
    }

    fun setMasterPassword(password: String) {
        viewModelScope.launch {
            security.setPassword(password.toCharArray())
            // Re-decrypt the current on-disk content now that we have a key.
            val key = security.sessionKey ?: return@launch
            _state.update { s ->
                val working = if (s.encrypted) SecretProcessor.decryptSecrets(s.content, key) else s.content
                s.copy(
                    masterPasswordSet = true,
                    unlocked = true,
                    locked = false,
                    content = working,
                    originalContent = working,
                    secrets = SecretProcessor.extract(working),
                    message = "Master password set.",
                )
            }
        }
    }

    fun unlock(password: String) {
        viewModelScope.launch {
            val ok = security.unlock(password.toCharArray())
            if (!ok) {
                _state.update { it.copy(message = "Wrong master password.") }
                return@launch
            }
            val key = security.sessionKey ?: return@launch
            _state.update { s ->
                val working = if (s.encrypted) SecretProcessor.decryptSecrets(s.content, key) else s.content
                s.copy(
                    unlocked = true,
                    locked = false,
                    content = working,
                    originalContent = working,
                    secrets = SecretProcessor.extract(working),
                    message = "Unlocked.",
                )
            }
        }
    }

    fun save(node: FileNode) {
        val s = _state.value
        val key = security.sessionKey

        if (s.encrypted && key == null) {
            _state.update { it.copy(message = "Set or unlock a master password before saving an encrypted note.") }
            return
        }
        viewModelScope.launch {
            val toWrite = if (s.encrypted && key != null) {
                val enc = SecretProcessor.encryptSecrets(s.content, key)
                FrontMatter.write(enc, "encrypted", "true")
            } else {
                FrontMatter.remove(s.content, "encrypted")
            }
            repo.writeNote(node.uri, toWrite)
            val parsed = MarkdownProcessor.parse(node.noteName, s.content)
            _state.update {
                it.copy(
                    originalContent = s.content,
                    dirty = false,
                    saved = true,
                    tags = parsed.tags,
                    links = parsed.links,
                    title = parsed.title.ifBlank { node.noteName },
                    message = "Saved.",
                )
            }
        }
    }

    fun resolveLinkAndOpen(name: String, onOpenNote: (String) -> Unit) {
        viewModelScope.launch {
            val target = repo.findNoteByName(name) ?: return@launch
            onOpenNote(target.uri)
        }
    }

    fun clearMessage() = _state.update { it.copy(message = null) }

    private suspend fun findBacklinks(noteName: String): List<FileNode> {
        val tree = repo.buildTree() ?: return emptyList()
        val target = "[[${noteName}]]"
        val results = mutableListOf<FileNode>()
        walk(tree) { node ->
            if (!node.isDirectory && node.name.endsWith(".md", true)) {
                val text = repo.readNote(node.uri)
                if (text.contains(target, ignoreCase = true) &&
                    !node.noteName.equals(noteName, ignoreCase = true)
                ) {
                    results.add(node)
                }
            }
        }
        return results
    }

    private suspend fun walk(node: FileNode, visit: suspend (FileNode) -> Unit) {
        visit(node)
        node.children.forEach { walk(it, visit) }
    }
}
