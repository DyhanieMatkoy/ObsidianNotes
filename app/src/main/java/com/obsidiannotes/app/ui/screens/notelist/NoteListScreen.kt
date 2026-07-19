package com.obsidiannotes.app.ui.screens.notelist

import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.*
import androidx.compose.material.icons.outlined.Folder
import androidx.compose.material.icons.outlined.Description
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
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

    var showNewNote by remember { mutableStateOf(false) }
    var showNewFolder by remember { mutableStateOf(false) }
    var searchOpen by remember { mutableStateOf(false) }
    var pendingDelete by remember { mutableStateOf<FileNode?>(null) }

    Scaffold(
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
                    IconButton(onClick = onChangeVault) {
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
                        Icon(
                            if (searchOpen) Icons.Filled.Close else Icons.Filled.Search,
                            contentDescription = "Search",
                        )
                    }
                    IconButton(onClick = { showNewFolder = true }) {
                        Icon(Icons.Filled.CreateNewFolder, contentDescription = "New folder")
                    }
                },
            )
        },
        floatingActionButton = {
            ExtendedFloatingActionButton(
                onClick = { showNewNote = true },
                icon = { Icon(Icons.Filled.Add, null) },
                text = { Text("New note") },
                containerColor = MaterialTheme.colorScheme.primary,
                contentColor = MaterialTheme.colorScheme.onPrimary,
            )
        },
    ) { padding ->
        if (state.loading) {
            Box(Modifier.fillMaxSize().padding(padding), contentAlignment = Alignment.Center) {
                CircularProgressIndicator()
            }
        } else if (items.isEmpty() && state.query.isBlank()) {
            EmptyState(padding)
        } else if (items.isEmpty()) {
            Box(Modifier.fillMaxSize().padding(padding), contentAlignment = Alignment.Center) {
                Text("No matching notes", color = MaterialTheme.colorScheme.onSurfaceVariant)
            }
        } else {
            LazyColumn(
                modifier = Modifier.fillMaxSize().padding(padding),
                contentPadding = PaddingValues(vertical = 8.dp),
            ) {
                items(items, key = { it.uri }) { node ->
                    FileRow(
                        node = node,
                        expanded = node.uri in state.expanded,
                        searching = state.query.isNotBlank(),
                        onClick = {
                            if (node.isDirectory) {
                                viewModel.toggleFolder(node.uri)
                                viewModel.setActiveFolder(node.uri)
                            } else {
                                onNoteClick(node)
                            }
                        },
                        onLongClick = { pendingDelete = node },
                    )
                }
            }
        }
    }

    if (showNewNote) {
        NameDialog(
            title = "New note",
            confirmText = "Create",
            onDismiss = { showNewNote = false },
            onConfirm = { name ->
                showNewNote = false
                viewModel.createNote(name) { uri ->
                    val node = FileNode(
                        name = if (name.isBlank()) "Untitled" else name,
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

    if (showNewFolder) {
        NameDialog(
            title = "New folder",
            confirmText = "Create",
            onDismiss = { showNewFolder = false },
            onConfirm = { name -> showNewFolder = false; viewModel.createFolder(name) },
        )
    }

    pendingDelete?.let { node ->
        AlertDialog(
            onDismissRequest = { pendingDelete = null },
            title = { Text("Delete ${if (node.isDirectory) "folder" else "note"}?") },
            text = { Text("This will permanently delete \"${node.name}\".") },
            confirmButton = {
                TextButton(onClick = {
                    viewModel.delete(node.uri); pendingDelete = null
                }) { Text("Delete", color = MaterialTheme.colorScheme.error) }
            },
            dismissButton = {
                TextButton(onClick = { pendingDelete = null }) { Text("Cancel") }
            },
        )
    }
}

@Composable
private fun FileRow(
    node: FileNode,
    expanded: Boolean,
    searching: Boolean,
    onClick: () -> Unit,
    onLongClick: () -> Unit,
) {
    Row(
        modifier = Modifier
            .fillMaxWidth()
            .clickable { onClick() }
            .padding(start = (16 + node.depth * 20).dp, end = 16.dp, top = 10.dp, bottom = 10.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        val icon = when {
            node.isDirectory -> Icons.Outlined.Folder
            else -> Icons.Outlined.Description
        }
        Icon(
            imageVector = icon,
            contentDescription = null,
            tint = if (node.isDirectory) MaterialTheme.colorScheme.primary
            else MaterialTheme.colorScheme.onSurfaceVariant,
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
                contentDescription = null,
                tint = MaterialTheme.colorScheme.onSurfaceVariant,
            )
        }
    }
    HorizontalDivider(
        color = MaterialTheme.colorScheme.surfaceVariant.copy(alpha = 0.4f),
        thickness = 0.5.dp,
    )
}

@Composable
private fun EmptyState(padding: PaddingValues) {
    Column(
        modifier = Modifier.fillMaxSize().padding(padding).padding(32.dp),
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
        confirmButton = {
            TextButton(onClick = { onConfirm(text.trim()) }) { Text(confirmText) }
        },
        dismissButton = {
            TextButton(onClick = onDismiss) { Text("Cancel") }
        },
    )
}
