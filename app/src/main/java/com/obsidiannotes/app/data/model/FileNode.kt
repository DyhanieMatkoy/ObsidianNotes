package com.obsidiannotes.app.data.model

import com.obsidiannotes.app.data.saf.EntryCapabilities
import com.obsidiannotes.app.data.saf.SafNames

/**
 * Represents a single entry (file or folder) inside the vault tree.
 *
 * The app reads the vault directly from a folder of markdown files using the
 * Android Storage Access Framework, so every entry keeps its content [uri]
 * so it can be re-opened later. [path] is the relative path from the vault
 * root (`/`-separated, used for search results and messages) and
 * [capabilities] carries what the provider allows for this particular entry.
 */
data class FileNode(
    val name: String,          // display name, e.g. "Ideas.md" or "Daily"
    val isDirectory: Boolean,
    val uri: String,           // content:// tree document uri of the document
    val depth: Int,            // nesting depth (0 at vault root)
    val parentUri: String?,    // parent directory document uri (null at root)
    val children: List<FileNode> = emptyList(),
    val path: String = "",
    val modified: Long = 0L,
    val capabilities: EntryCapabilities = EntryCapabilities.ALL,
) {
    /** File name without a trailing ".md"/".markdown" extension. */
    val noteName: String
        get() = if (!isDirectory) SafNames.noteName(name) else name

    val isNote: Boolean
        get() = !isDirectory && SafNames.isMarkdown(name)
}

/**
 * Flattened representation of the vault used by the list UI and search.
 * Folders are emitted first, followed by their notes, mirroring Obsidian's
 * default file explorer.
 */
data class FlatEntry(
    val node: FileNode,
    val isExpandedDefault: Boolean = false,
)

/**
 * A parsed note: raw markdown plus the metadata extracted from it
 * (tags, outgoing wiki-links and the title).
 */
data class ParsedNote(
    val title: String,
    val content: String,
    val tags: List<String>,
    val links: List<String>,
)
