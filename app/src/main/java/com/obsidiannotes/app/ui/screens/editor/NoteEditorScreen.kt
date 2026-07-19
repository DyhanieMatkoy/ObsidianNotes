package com.obsidiannotes.app.ui.screens.editor

import android.net.Uri
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.platform.LocalClipboardManager
import androidx.compose.ui.text.TextRange
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.input.PasswordVisualTransformation
import androidx.compose.ui.text.input.TextFieldValue
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.lifecycle.viewmodel.compose.viewModel
import com.obsidiannotes.app.data.markdown.SecretProcessor
import com.obsidiannotes.app.data.model.FileNode
import com.obsidiannotes.app.ui.components.MarkdownPreview
import com.obsidiannotes.app.ui.theme.EditorTextStyle
import java.net.URLDecoder

private enum class PasswordDialogMode { SET, UNLOCK }

@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun NoteEditorScreen(
    targetUri: String,
    isFolder: Boolean,
    onBack: () -> Unit,
    onOpenNote: (String) -> Unit,
    viewModel: NoteEditorViewModel = viewModel(),
) {
    val node = remember(targetUri) { nodeFromUri(targetUri, isFolder) }

    var preview by remember { mutableStateOf(false) }
    val state by viewModel.state.collectAsState()
    var fieldValue by remember { mutableStateOf<TextFieldValue?>(null) }
    val snackbar = remember { SnackbarHostState() }

    var passwordDialog by remember { mutableStateOf<PasswordDialogMode?>(null) }

    LaunchedEffect(targetUri) { viewModel.load(node) }
    LaunchedEffect(state.content) {
        if (fieldValue == null || fieldValue?.text != state.content) {
            fieldValue = TextFieldValue(state.content, selection = TextRange(state.content.length))
        }
    }
    // Surface messages as a snackbar.
    LaunchedEffect(state.message) {
        state.message?.let { snackbar.showSnackbar(it); viewModel.clearMessage() }
    }

    fun handleEncryptionTap() {
        val s = state
        if (!s.encrypted) {
            // turning ON
            if (!s.masterPasswordSet) passwordDialog = PasswordDialogMode.SET
            else if (!s.unlocked) passwordDialog = PasswordDialogMode.UNLOCK
            else viewModel.toggleEncryption()
        } else {
            viewModel.toggleEncryption()
        }
    }

    Scaffold(
        snackbarHost = { SnackbarHost(snackbar) },
        topBar = {
            TopAppBar(
                title = {
                    Column {
                        Text(state.title, maxLines = 1, overflow = TextOverflow.Ellipsis)
                        if (state.encrypted) {
                            Text(
                                if (state.locked) "encrypted · locked" else "encrypted · unlocked",
                                style = MaterialTheme.typography.labelSmall,
                                color = if (state.locked) MaterialTheme.colorScheme.error
                                else MaterialTheme.colorScheme.primary,
                            )
                        }
                    }
                },
                navigationIcon = {
                    IconButton(onClick = { if (state.dirty) viewModel.save(node); onBack() }) {
                        Icon(Icons.Filled.ArrowBack, contentDescription = "Back")
                    }
                },
                actions = {
                    // Encryption toggle.
                    IconButton(onClick = ::handleEncryptionTap) {
                        Icon(
                            if (state.encrypted) Icons.Filled.Lock else Icons.Filled.LockOpen,
                            contentDescription = "Toggle encryption",
                            tint = if (state.encrypted) MaterialTheme.colorScheme.primary
                            else MaterialTheme.colorScheme.onSurfaceVariant,
                        )
                    }
                    IconButton(onClick = { viewModel.save(node) }, enabled = state.dirty || state.encrypted) {
                        Icon(Icons.Filled.Save, contentDescription = "Save")
                    }
                    IconButton(onClick = { preview = !preview }) {
                        Icon(
                            if (preview) Icons.Filled.Edit else Icons.Filled.Preview,
                            contentDescription = "Toggle preview",
                        )
                    }
                },
            )
        },
        bottomBar = {
            if (!preview) {
                FormattingToolbar { action -> applyFormat(action, fieldValue, state) { newValue ->
                    fieldValue = newValue
                    viewModel.onContentChange(newValue.text)
                } }
            }
        },
    ) { padding ->
        if (state.loading) {
            Box(Modifier.fillMaxSize().padding(padding), contentAlignment = Alignment.Center) {
                CircularProgressIndicator()
            }
            return@Scaffold
        }

        Column(Modifier.fillMaxSize().padding(padding)) {
            if (state.locked) {
                LockedBanner(
                    onUnlock = { passwordDialog = PasswordDialogMode.UNLOCK },
                    onSetPassword = { passwordDialog = PasswordDialogMode.SET },
                )
            }
            if (preview) {
                MarkdownPreview(
                    markdown = SecretProcessor.maskForDisplay(state.content),
                    modifier = Modifier.weight(1f),
                )
                MetaSection(
                    state = state,
                    onResolveLink = { name -> viewModel.resolveLinkAndOpen(name, onOpenNote) },
                )
            } else {
                BasicTextField(
                    value = fieldValue ?: TextFieldValue(state.content),
                    onValueChange = { newValue ->
                        fieldValue = newValue
                        viewModel.onContentChange(newValue.text)
                    },
                    modifier = Modifier
                        .weight(1f)
                        .fillMaxWidth()
                        .verticalScroll(rememberScrollState())
                        .padding(16.dp),
                    textStyle = EditorTextStyle.copy(color = MaterialTheme.colorScheme.onSurface),
                    cursorBrush = SolidColor(MaterialTheme.colorScheme.primary),
                )
            }
        }
    }

    passwordDialog?.let { mode ->
        PasswordDialog(
            mode = mode,
            onDismiss = { passwordDialog = null },
            onConfirm = { pw ->
                passwordDialog = null
                if (mode == PasswordDialogMode.SET) {
                    viewModel.setMasterPassword(pw)
                    if (!state.encrypted) viewModel.toggleEncryption()
                } else {
                    viewModel.unlock(pw)
                }
            },
        )
    }
}

@Composable
private fun LockedBanner(onUnlock: () -> Unit, onSetPassword: () -> Unit) {
    Surface(color = MaterialTheme.colorScheme.errorContainer, tonalElevation = 1.dp) {
        Row(
            modifier = Modifier.fillMaxWidth().padding(12.dp),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            Icon(Icons.Filled.Lock, contentDescription = null)
            Spacer(Modifier.width(8.dp))
            Text(
                "This note is encrypted and locked.",
                style = MaterialTheme.typography.bodyMedium,
                modifier = Modifier.weight(1f),
            )
            TextButton(onClick = onSetPassword) { Text("Set password") }
            Spacer(Modifier.width(4.dp))
            Button(onClick = onUnlock) { Text("Unlock") }
        }
    }
}

@Composable
private fun MetaSection(
    state: EditorUiState,
    onResolveLink: (String) -> Unit,
) {
    Surface(color = MaterialTheme.colorScheme.surfaceVariant) {
        Column(Modifier.fillMaxWidth().padding(16.dp)) {
            if (state.secrets.isNotEmpty()) {
                Text("Secrets", style = MaterialTheme.typography.labelLarge)
                Spacer(Modifier.height(6.dp))
                state.secrets.forEachIndexed { index, secret -> SecretRow(index, secret, state, onResolveLink) }
                Spacer(Modifier.height(12.dp))
            }
            if (state.tags.isNotEmpty()) {
                Text("Tags", style = MaterialTheme.typography.labelLarge)
                Spacer(Modifier.height(4.dp))
                state.tags.forEach { tag ->
                    Text("#$tag", style = MaterialTheme.typography.bodyMedium, color = MaterialTheme.colorScheme.primary)
                }
                Spacer(Modifier.height(12.dp))
            }
            if (state.links.isNotEmpty()) {
                Text("Links", style = MaterialTheme.typography.labelLarge)
                Spacer(Modifier.height(4.dp))
                state.links.forEach { link ->
                    Text(
                        "[[$link]]",
                        style = MaterialTheme.typography.bodyMedium,
                        color = MaterialTheme.colorScheme.primary,
                        modifier = Modifier.clickable { onResolveLink(link) }.padding(vertical = 2.dp),
                    )
                }
                Spacer(Modifier.height(12.dp))
            }
            if (state.backlinks.isNotEmpty()) {
                Text("Backlinks", style = MaterialTheme.typography.labelLarge)
                Spacer(Modifier.height(4.dp))
                state.backlinks.forEach { back ->
                    Text(
                        back.noteName,
                        style = MaterialTheme.typography.bodyMedium,
                        modifier = Modifier.clickable { onResolveLink(back.noteName) }.padding(vertical = 2.dp),
                    )
                }
            }
            if (state.secrets.isEmpty() && state.tags.isEmpty() &&
                state.links.isEmpty() && state.backlinks.isEmpty()
            ) {
                Text(
                    "No secrets, tags, links or backlinks yet. Type pass: to add a secret.",
                    style = MaterialTheme.typography.bodySmall,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                )
            }
        }
    }
}

@Composable
private fun SecretRow(
    index: Int,
    secret: SecretProcessor.Secret,
    state: EditorUiState,
    onResolveLink: (String) -> Unit,
) {
    val clipboard = LocalClipboardManager.current
    var revealed by remember(index) { mutableStateOf(false) }

    Row(verticalAlignment = Alignment.CenterVertically, modifier = Modifier.fillMaxWidth()) {
        Column(modifier = Modifier.weight(1f)) {
            Text(
                text = "pass:",
                style = MaterialTheme.typography.labelSmall,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
            )
            when {
                state.locked || secret.value == null ->
                    Text("•••••••• (locked)", style = MaterialTheme.typography.bodyMedium)
                revealed ->
                    Text(secret.value, style = MaterialTheme.typography.bodyMedium)
                else ->
                    Text("••••••••", style = MaterialTheme.typography.bodyMedium)
            }
        }
        if (!state.locked && secret.value != null) {
            IconButton(onClick = { revealed = !revealed }) {
                Icon(
                    if (revealed) Icons.Filled.VisibilityOff else Icons.Filled.Visibility,
                    contentDescription = "Reveal",
                )
            }
            IconButton(onClick = {
                clipboard.setText(androidx.compose.ui.text.AnnotatedString(secret.value))
            }) {
                Icon(Icons.Filled.ContentCopy, contentDescription = "Copy")
            }
        }
    }
}

@Composable
private fun PasswordDialog(
    mode: PasswordDialogMode,
    onDismiss: () -> Unit,
    onConfirm: (String) -> Unit,
) {
    var password by remember { mutableStateOf("") }
    var confirm by remember { mutableStateOf("") }
    val mismatch = mode == PasswordDialogMode.SET && confirm.isNotEmpty() && password != confirm

    AlertDialog(
        onDismissRequest = onDismiss,
        title = { Text(if (mode == PasswordDialogMode.SET) "Set master password" else "Unlock vault") },
        text = {
            Column {
                if (mode == PasswordDialogMode.SET) {
                    Text(
                        "This password protects every encrypted `pass:` secret. It cannot be recovered if forgotten.",
                        style = MaterialTheme.typography.bodySmall,
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                    )
                    Spacer(Modifier.height(12.dp))
                }
                OutlinedTextField(
                    value = password,
                    onValueChange = { password = it },
                    label = { Text("Master password") },
                    singleLine = true,
                    visualTransformation = PasswordVisualTransformation(),
                    keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Password),
                )
                if (mode == PasswordDialogMode.SET) {
                    Spacer(Modifier.height(8.dp))
                    OutlinedTextField(
                        value = confirm,
                        onValueChange = { confirm = it },
                        label = { Text("Confirm") },
                        singleLine = true,
                        isError = mismatch,
                        visualTransformation = PasswordVisualTransformation(),
                        keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Password),
                    )
                    if (mismatch) Text("Passwords don't match", color = MaterialTheme.colorScheme.error, style = MaterialTheme.typography.bodySmall)
                }
            }
        },
        confirmButton = {
            TextButton(
                onClick = { onConfirm(password) },
                enabled = password.isNotBlank() && (mode == PasswordDialogMode.UNLOCK || (!mismatch && confirm.isNotBlank())),
            ) { Text(if (mode == PasswordDialogMode.SET) "Set" else "Unlock") }
        },
        dismissButton = { TextButton(onClick = onDismiss) { Text("Cancel") } },
    )
}

private enum class Fmt { H1, H2, BOLD, ITALIC, LIST, TASK, LINK, CODE }

@Composable
private fun FormattingToolbar(onAction: (Fmt) -> Unit) {
    Surface(tonalElevation = 2.dp, color = MaterialTheme.colorScheme.surface) {
        Row(
            modifier = Modifier.fillMaxWidth().padding(horizontal = 8.dp, vertical = 6.dp),
            horizontalArrangement = Arrangement.SpaceEvenly,
            verticalAlignment = Alignment.CenterVertically,
        ) {
            FmtItem("H1") { onAction(Fmt.H1) }
            FmtItem("H2") { onAction(Fmt.H2) }
            FmtItem("B") { onAction(Fmt.BOLD) }
            FmtItem("I") { onAction(Fmt.ITALIC) }
            FmtItem("•") { onAction(Fmt.LIST) }
            FmtItem("☐") { onAction(Fmt.TASK) }
            FmtItem("[[ ]]") { onAction(Fmt.LINK) }
            FmtItem("</>") { onAction(Fmt.CODE) }
        }
    }
}

@Composable
private fun RowScope.FmtItem(label: String, onClick: () -> Unit) {
    TextButton(onClick = onClick, contentPadding = PaddingValues(6.dp)) {
        Text(label, style = MaterialTheme.typography.titleMedium)
    }
}

private fun applyFormat(
    action: Fmt,
    fieldValue: TextFieldValue?,
    state: EditorUiState,
    onChange: (TextFieldValue) -> Unit,
) {
    val current = fieldValue ?: TextFieldValue(state.content)
    val text = current.text
    val cursor = current.selection

    when (action) {
        Fmt.BOLD, Fmt.ITALIC, Fmt.CODE -> {
            val (pre, post) = when (action) {
                Fmt.BOLD -> "**" to "**"
                Fmt.ITALIC -> "*" to "*"
                else -> "`" to "`"
            }
            val selText = if (cursor.start != cursor.end) text.substring(cursor.start, cursor.end) else ""
            val newText = text.substring(0, cursor.start) + pre + selText + post + text.substring(cursor.end)
            val newCursor = TextRange(cursor.start + pre.length + selText.length + post.length)
            onChange(TextFieldValue(newText, newCursor))
        }
        Fmt.H1, Fmt.H2, Fmt.LIST, Fmt.TASK -> {
            val lineStart = text.lastIndexOf('\n', cursor.start.coerceAtLeast(1) - 1) + 1
            val prefix = when (action) {
                Fmt.H1 -> "# "
                Fmt.H2 -> "## "
                Fmt.LIST -> "- "
                else -> "- [ ] "
            }
            val newText = text.substring(0, lineStart) + prefix + text.substring(lineStart)
            val newCursor = TextRange(cursor.start + prefix.length, cursor.end + prefix.length)
            onChange(TextFieldValue(newText, newCursor))
        }
        Fmt.LINK -> {
            val insert = "[[]]"
            val pos = cursor.start
            val newText = text.substring(0, pos) + insert + text.substring(pos)
            onChange(TextFieldValue(newText, TextRange(pos + 2)))
        }
    }
}

private fun nodeFromUri(uri: String, isFolder: Boolean): FileNode {
    val last = runCatching { URLDecoder.decode(Uri.parse(uri).lastPathSegment, "UTF-8") }
        .getOrDefault(uri)
    val name = last.substringAfterLast('/').ifBlank { "Note.md" }
    return FileNode(
        name = name,
        isDirectory = isFolder,
        uri = uri,
        depth = 0,
        parentUri = null,
    )
}
