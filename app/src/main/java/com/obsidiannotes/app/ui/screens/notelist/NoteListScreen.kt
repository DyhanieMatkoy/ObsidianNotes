package com.obsidiannotes.app.ui.screens.notelist

import androidx.compose.foundation.ExperimentalFoundationApi
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.combinedClickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.*
import androidx.compose.material.icons.outlined.Description
import androidx.compose.material.icons.outlined.Folder
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalLifecycleOwner
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.LifecycleEventObserver
import androidx.lifecycle.viewmodel.compose.viewModel
import com.obsidiannotes.app.data.model.FileNode

@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun NoteListScreen(
    onNoteClick: (FileNode) -> Unit,
    onChangeVault: () -> Unit,
    onOpenSync: () -> Unit,
    onOpenBackup: () -> Unit,
    viewModel: NoteListViewModel = viewModel(),
) {
    val state by viewModel.state.collectAsState()
    val items = remember(state) { viewModel.flattenedForUi() }
    val activeCaps = remember(state.root, state.activeFolderUri, state.capabilities) {
        viewModel.activeFolderCapabilities()
    }
    val snackbar = remember { SnackbarHostState() }

    // Re-check persisted SAF permission whenever the screen resumes so a
    // permission revoked in system settings is detected without restart.
    val lifecycleOwner = LocalLifecycleOwner.current
    DisposableEffect(lifecycleOwner) {
        val observer = LifecycleEventObserver { _, event ->
            if (event == Lifecycle.Event.ON_RESUME) viewModel.refresh()
        }
        lifecycleOwner.lifecycle.addObserver(observer)
        onDispose { lifecycleOwner.lifecycle.removeObserver(observer) }
    }

    LaunchedEffect(state.message) {
        state.message?.let {
            snackbar.showSnackbar(it)
            viewModel.clearMessage()
        }
    }

    var showNewNote by remember { mutableStateOf(false) }
    var showNewFolder by remember { mutableStateOf(false) }
    var searchOpen by remember { mutableStateOf(false) }
    var actionNode by remember { mutableStateOf<FileNode?>(null) }
    var renameNode by remember { mutableStateOf<FileNode?>(null) }
    var moveNode by remember { mutableStateOf<FileNode?>(null) }
    var deleteNode by remember { mutableStateOf<FileNode?>(null) }

    Scaffold(
        snackbarHost = { SnackbarHost(snackbar) },
        topBar = {
            TopAppBar(
                title = {
                    Text(
                        if (searchOpen) "Search" else state.vaultName,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis,
                    )
                },
                navigationIcon = {
                    IconButton(onClick = { viewModel.changeVault(onChangeVault) }) {
                        Icon(Icons.Filled.Spa, contentDescription = "Change vault")
                    }
                },
                actions = {
                    IconButton(onClick = onOpenSync) {
                        Icon(Icons.Filled.CloudSync, contentDescription = "YouGile sync")
                    }
                    IconButton(onClick = onOpenBackup) {
                        Icon(Icons.Filled.CloudUpload, contentDescription = "Yandex Disk backup")
                    }
                    if (searchOpen) {
                        OutlinedTextField(
                            value = state.query,
                            onValueChange = viewModel::setQuery,
                            placeholder = { Text("Search notes…") },
                            singleLine = true,
                            modifier = Modifier.fillMaxWidth(0.8f),
                        )
                    }
                    IconButton(onClick = { searchOpen = !searchOpen; if (!searchOpen) viewModel.setQuery("") }) {
                        Icon(if (searchOpen) Icons.Filled.Close else Icons.Filled.Search, contentDescription = "Search")
                    }
                    IconButton(
                        onClick = { showNewFolder = true },
                        enabled = activeCaps.canCreate && !state.busy && state.root != null,
                    ) {
                        Icon(Icons.Filled.CreateNewFolder, contentDescription = "New folder")
                    }
                },
            )
        },
        floatingActionButton = {
            if (state.root != null && activeCaps.canCreate) {
                ExtendedFloatingActionButton(
                    onClick = { if (!state.busy) showNewNote = true },
                    icon = { Icon(Icons.Filled.Add, null) },
                    text = { Text("New note") },
                    containerColor = MaterialTheme.colorScheme.primary,
                    contentColor = MaterialTheme.colorScheme.onPrimary,
                )
            }
        },
    ) { padding ->
        when {
            state.loading -> Box(Modifier.fillMaxSize().padding(padding), contentAlignment = Alignment.Center) {
                CircularProgressIndicator()
            }
            state.root == null -> AccessProblem(
                modifier = Modifier.fillMaxSize().padding(padding),
                problem = state.accessProblem ?: "Нет доступа к хранилищу.",
                onRetry = viewModel::refresh,
                onChangeVault = { viewModel.changeVault(onChangeVault) },
            )
            else -> Column(Modifier.fillMaxSize().padding(padding)) {
                if (state.busy) LinearProgressIndicator(Modifier.fillMaxWidth())
                val restriction = state.capabilities.reasons.firstOrNull()
                if (restriction != null) {
                    CapabilityBanner(restriction)
                }
                val root = state.root
                if (items.isEmpty() && state.query.isBlank()) {
                    EmptyState(Modifier.weight(1f))
                } else if (items.isEmpty()) {
                    Box(Modifier.weight(1f).fillMaxWidth(), contentAlignment = Alignment.Center) {
                        Text("No matching notes", color = MaterialTheme.colorScheme.onSurfaceVariant)
                    }
                } else {
                    LazyColumn(
                        modifier = Modifier.weight(1f).fillMaxWidth(),
                        contentPadding = PaddingValues(vertical = 8.dp),
                    ) {
                        if (state.query.isBlank() && root != null) {
                            item(key = "__root__") {
                                RootRow(
                                    name = state.vaultName,
                                    active = state.activeFolderUri == root.uri,
                                    onClick = { viewModel.setActiveFolder(root.uri) },
                                )
                            }
                        }
                        items(items, key = { it.uri }) { node ->
                            FileRow(
                                node = node,
                                expanded = node.uri in state.expanded,
                                searching = state.query.isNotBlank(),
                                activeFolder = node.isDirectory && state.activeFolderUri == node.uri,
                                onClick = {
                                    if (node.isDirectory) {
                                        viewModel.toggleFolder(node.uri)
                                        viewModel.setActiveFolder(node.uri)
                                    } else {
                                        onNoteClick(node)
                                    }
                                },
                                onLongClick = { actionNode = node },
                            )
                        }
                    }
                }
            }
        }
    }

    if (showNewNote && activeCaps.canCreate) {
        NameDialog(
            title = "New note",
            confirmText = "Create",
            onDismiss = { showNewNote = false },
            onConfirm = { name ->
                showNewNote = false
                viewModel.createNote(name) { uri ->
                    val node = FileNode(
                        name = if (name.isBlank()) "Untitled.md" else name,
                        isDirectory = false,
                        uri = uri,
                        depth = 0,
                        parentUri = null,
                    )
                    onNoteClick(node)
                }
            },
        )
    }

    if (showNewFolder && activeCaps.canCreate) {
        NameDialog(
            title = "New folder",
            confirmText = "Create",
            onDismiss = { showNewFolder = false },
            onConfirm = { name -> showNewFolder = false; viewModel.createFolder(name) },
        )
    }

    actionNode?.let { node ->
        ActionDialog(node = node, onDismiss = { actionNode = null }) { action ->
            actionNode = null
            when (action) {
                RowAction.RENAME -> renameNode = node
                RowAction.MOVE -> moveNode = node
                RowAction.DELETE -> deleteNode = node
            }
        }
    }

    renameNode?.let { node ->
        RenameDialog(node = node, onDismiss = { renameNode = null }) { newName ->
            renameNode = null
            viewModel.rename(node, newName)
        }
    }

    moveNode?.let { node ->
        val targets = remember(node.uri, state.root) { viewModel.moveTargets(node.uri) }
        MoveDialog(
            node = node,
            targets = targets,
            onDismiss = { moveNode = null },
            onMove = { target ->
                moveNode = null
                viewModel.move(node, target.uri)
            },
        )
    }

    deleteNode?.let { node ->
        val counts = remember(node.uri, state.root) { viewModel.countContents(node) }
        DeleteDialog(
            node = node,
            files = counts.files,
            folders = counts.folders,
            onDismiss = { deleteNode = null },
            onConfirm = {
                deleteNode = null
                // Empty directories use non-recursive delete so a stale tree
                // (contents added externally) returns needsConfirmation instead
                // of silently deleting unseen items.
                val recursive = node.isDirectory && counts.total > 0
                viewModel.delete(node, recursive)
            },
        )
    }
}

private enum class RowAction { RENAME, MOVE, DELETE }

@Composable
private fun CapabilityBanner(text: String) {
    Surface(
        color = MaterialTheme.colorScheme.secondaryContainer,
        modifier = Modifier.fillMaxWidth(),
    ) {
        Text(
            text = "Ограничения провайдера: $text",
            style = MaterialTheme.typography.bodySmall,
            color = MaterialTheme.colorScheme.onSecondaryContainer,
            modifier = Modifier.padding(horizontal = 16.dp, vertical = 8.dp),
        )
    }
}

@Composable
private fun AccessProblem(modifier: Modifier, problem: String, onRetry: () -> Unit, onChangeVault: () -> Unit) {
    Column(
        modifier = modifier.padding(24.dp),
        horizontalAlignment = Alignment.CenterHorizontally,
        verticalArrangement = Arrangement.Center,
    ) {
        Icon(
            Icons.Filled.FolderOff,
            contentDescription = null,
            tint = MaterialTheme.colorScheme.error,
            modifier = Modifier.size(56.dp),
        )
        Spacer(Modifier.height(16.dp))
        Text("Нет доступа к хранилищу", style = MaterialTheme.typography.titleLarge)
        Spacer(Modifier.height(8.dp))
        Text(
            problem,
            style = MaterialTheme.typography.bodyMedium,
            color = MaterialTheme.colorScheme.onSurfaceVariant,
        )
        Spacer(Modifier.height(20.dp))
        Button(onClick = onChangeVault, modifier = Modifier.fillMaxWidth()) {
            Text("Выбрать папку заново")
        }
        Spacer(Modifier.height(8.dp))
        OutlinedButton(onClick = onRetry, modifier = Modifier.fillMaxWidth()) {
            Text("Проверить доступ ещё раз")
        }
    }
}

@Composable
private fun RootRow(name: String, active: Boolean, onClick: () -> Unit) {
    Row(
        modifier = Modifier
            .fillMaxWidth()
            .background(if (active) MaterialTheme.colorScheme.secondaryContainer.copy(alpha = 0.5f) else MaterialTheme.colorScheme.surface)
            .clickable { onClick() }
            .padding(horizontal = 16.dp, vertical = 10.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Icon(Icons.Outlined.Folder, contentDescription = null, tint = MaterialTheme.colorScheme.primary)
        Spacer(Modifier.width(12.dp))
        Text("/ $name (корень)", style = MaterialTheme.typography.bodyLarge, maxLines = 1, overflow = TextOverflow.Ellipsis)
    }
    HorizontalDivider(color = MaterialTheme.colorScheme.surfaceVariant.copy(alpha = 0.4f), thickness = 0.5.dp)
}

@OptIn(ExperimentalFoundationApi::class)
@Composable
private fun FileRow(
    node: FileNode,
    expanded: Boolean,
    searching: Boolean,
    activeFolder: Boolean,
    onClick: () -> Unit,
    onLongClick: () -> Unit,
) {
    Column(
        Modifier
            .fillMaxWidth()
            .background(if (activeFolder) MaterialTheme.colorScheme.secondaryContainer.copy(alpha = 0.5f) else MaterialTheme.colorScheme.surface)
            .combinedClickable(onClick = onClick, onLongClick = onLongClick),
    ) {
        Row(
            modifier = Modifier
                .fillMaxWidth()
                .padding(start = (16 + node.depth * 20).dp, end = 16.dp, top = 10.dp, bottom = 10.dp),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            Icon(
                imageVector = if (node.isDirectory) Icons.Outlined.Folder else Icons.Outlined.Description,
                contentDescription = null,
                tint = if (node.isDirectory) MaterialTheme.colorScheme.primary else MaterialTheme.colorScheme.onSurfaceVariant,
            )
            Spacer(Modifier.width(12.dp))
            Text(
                text = node.noteName,
                style = MaterialTheme.typography.bodyLarge,
                color = MaterialTheme.colorScheme.onSurface,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
                modifier = Modifier.weight(1f),
                fontFamily = if (!node.isDirectory) FontFamily.SansSerif else FontFamily.Default,
            )
            if (node.isDirectory && !searching) {
                Icon(
                    imageVector = if (expanded) Icons.Filled.ExpandMore else Icons.Filled.ChevronRight,
                    contentDescription = if (expanded) "Свернуть" else "Развернуть",
                    tint = MaterialTheme.colorScheme.onSurfaceVariant,
                )
            }
        }
        if (searching && node.path.isNotBlank()) {
            Text(
                text = node.path,
                style = MaterialTheme.typography.bodySmall,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
                modifier = Modifier.padding(start = (16 + node.depth * 20 + 36).dp, end = 16.dp, bottom = 8.dp),
            )
        }
    }
    HorizontalDivider(color = MaterialTheme.colorScheme.surfaceVariant.copy(alpha = 0.4f), thickness = 0.5.dp)
}

@Composable
private fun EmptyState(modifier: Modifier) {
    Column(
        modifier = modifier.fillMaxWidth().padding(32.dp),
        horizontalAlignment = Alignment.CenterHorizontally,
        verticalArrangement = Arrangement.Center,
    ) {
        Icon(
            Icons.Outlined.Description,
            contentDescription = null,
            tint = MaterialTheme.colorScheme.onSurfaceVariant,
            modifier = Modifier.size(56.dp),
        )
        Spacer(Modifier.height(16.dp))
        Text("This vault is empty", style = MaterialTheme.typography.titleMedium)
        Spacer(Modifier.height(8.dp))
        Text(
            "Tap \"New note\" to create your first markdown note.",
            style = MaterialTheme.typography.bodyMedium,
            color = MaterialTheme.colorScheme.onSurfaceVariant,
        )
    }
}

@Composable
private fun NameDialog(
    title: String,
    confirmText: String,
    onDismiss: () -> Unit,
    onConfirm: (String) -> Unit,
) {
    var text by remember { mutableStateOf("") }
    AlertDialog(
        onDismissRequest = onDismiss,
        title = { Text(title) },
        text = {
            OutlinedTextField(
                value = text,
                onValueChange = { text = it },
                singleLine = true,
                placeholder = { Text("Name") },
            )
        },
        confirmButton = { TextButton(onClick = { onConfirm(text.trim()) }) { Text(confirmText) } },
        dismissButton = { TextButton(onClick = onDismiss) { Text("Cancel") } },
    )
}

@Composable
private fun ActionDialog(node: FileNode, onDismiss: () -> Unit, onAction: (RowAction) -> Unit) {
    AlertDialog(
        onDismissRequest = onDismiss,
        title = { Text(node.name, maxLines = 2, overflow = TextOverflow.Ellipsis) },
        text = {
            Column(verticalArrangement = Arrangement.spacedBy(6.dp)) {
                if (node.path.isNotBlank()) {
                    Text(node.path, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
                }
                ActionButton(
                    label = "Переименовать",
                    enabled = node.capabilities.canRename,
                    reason = node.capabilities.reasonFor("rename"),
                ) { onAction(RowAction.RENAME) }
                ActionButton(
                    label = if (node.capabilities.moveViaCopy) {
                        "Переместить (копирование + удаление, не атомарно)"
                    } else {
                        "Переместить"
                    },
                    enabled = node.capabilities.canMove,
                    reason = node.capabilities.reasonFor("move"),
                ) { onAction(RowAction.MOVE) }
                ActionButton(
                    label = "Удалить",
                    enabled = node.capabilities.canDelete,
                    reason = node.capabilities.reasonFor("delete"),
                    danger = true,
                ) { onAction(RowAction.DELETE) }
            }
        },
        confirmButton = { TextButton(onClick = onDismiss) { Text("Закрыть") } },
    )
}

@Composable
private fun ActionButton(
    label: String,
    enabled: Boolean,
    reason: String?,
    danger: Boolean = false,
    onClick: () -> Unit,
) {
    Column(Modifier.fillMaxWidth()) {
        TextButton(
            onClick = onClick,
            enabled = enabled,
            modifier = Modifier.fillMaxWidth(),
        ) {
            Text(
                label,
                color = if (!enabled) MaterialTheme.colorScheme.onSurface.copy(alpha = 0.38f)
                else if (danger) MaterialTheme.colorScheme.error else MaterialTheme.colorScheme.primary,
                modifier = Modifier.fillMaxWidth(),
            )
        }
        if (!enabled && reason != null) {
            Text(
                reason,
                style = MaterialTheme.typography.bodySmall,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
                modifier = Modifier.padding(horizontal = 12.dp),
            )
        }
    }
}

@Composable
private fun RenameDialog(node: FileNode, onDismiss: () -> Unit, onRename: (String) -> Unit) {
    var text by remember(node.uri) { mutableStateOf(node.name) }
    AlertDialog(
        onDismissRequest = onDismiss,
        title = { Text("Переименовать") },
        text = {
            OutlinedTextField(
                value = text,
                onValueChange = { text = it },
                singleLine = true,
                label = { Text("Новое имя") },
            )
        },
        confirmButton = {
            TextButton(onClick = { onRename(text) }, enabled = text.isNotBlank() && text != node.name) {
                Text("Переименовать")
            }
        },
        dismissButton = { TextButton(onClick = onDismiss) { Text("Отмена") } },
    )
}

@Composable
private fun MoveDialog(
    node: FileNode,
    targets: List<FileNode>,
    onDismiss: () -> Unit,
    onMove: (FileNode) -> Unit,
) {
    AlertDialog(
        onDismissRequest = onDismiss,
        title = { Text("Переместить «${node.name}»", maxLines = 2, overflow = TextOverflow.Ellipsis) },
        text = {
            Column {
                if (node.capabilities.moveViaCopy) {
                    Text(
                        "Провайдер не поддерживает нативное перемещение: будет выполнено копирование с проверкой и только затем удаление исходника. Операция не атомарна.",
                        style = MaterialTheme.typography.bodySmall,
                        color = MaterialTheme.colorScheme.error,
                        modifier = Modifier.padding(bottom = 8.dp),
                    )
                }
                if (targets.isEmpty()) {
                    Text("Нет доступных папок назначения.", color = MaterialTheme.colorScheme.onSurfaceVariant)
                } else {
                    Column(Modifier.heightIn(max = 320.dp).verticalScroll(rememberScrollState())) {
                        targets.forEach { target ->
                            val label = if (target.path.isBlank()) "/ ${target.name} (корень)" else target.path
                            TextButton(
                                onClick = { onMove(target) },
                                modifier = Modifier.fillMaxWidth(),
                            ) {
                                Text(label, maxLines = 1, overflow = TextOverflow.Ellipsis, modifier = Modifier.fillMaxWidth())
                            }
                        }
                    }
                }
            }
        },
        confirmButton = { TextButton(onClick = onDismiss) { Text("Отмена") } },
    )
}

@Composable
private fun DeleteDialog(
    node: FileNode,
    files: Int,
    folders: Int,
    onDismiss: () -> Unit,
    onConfirm: () -> Unit,
) {
    val total = files + folders
    AlertDialog(
        onDismissRequest = onDismiss,
        title = { Text(if (node.isDirectory) "Удалить папку?" else "Удалить файл?") },
        text = {
            Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                if (node.isDirectory && total > 0) {
                    Text("Папка «${node.name}» не пуста: файлов — $files, вложенных папок — $folders.")
                    Text(
                        "Всё содержимое будет удалено. Рекурсивное удаление не атомарно: при сбое провайдера часть элементов может остаться, а результат будет проверен.",
                        color = MaterialTheme.colorScheme.error,
                    )
                } else if (node.isDirectory) {
                    Text("Папка «${node.name}» пуста.")
                } else {
                    Text("Файл «${node.name}» будет удалён без возможности восстановления.")
                }
            }
        },
        confirmButton = {
            TextButton(onClick = onConfirm) { Text("Удалить", color = MaterialTheme.colorScheme.error) }
        },
        dismissButton = { TextButton(onClick = onDismiss) { Text("Отмена") } },
    )
}
