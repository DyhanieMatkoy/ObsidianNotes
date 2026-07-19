package com.obsidiannotes.app.data.model

/**
 * Represents a single entry (file or folder) inside the vault tree.
 *
 * The app reads the vault directly from a folder of markdown files using the
 * Android Storage Access Framework, so every entry keeps its content [uri]
 * so it can be re-opened later.
 */
data class FileNode(
    val name: String,          // display name, e.g. "Ideas.md" or "Daily"
    val isDirectory: Boolean,
    val uri: String,           // content:// uri of the document
    val depth: Int,            // nesting depth (0 at vault root)
    val parentUri: String?,
    val children: List<FileNode> = emptyList(),
) {
    /** File name without the trailing ".md" extension. */
    val noteName: String
        get() = if (!isDirectory && name.endsWith(".md", ignoreCase = true)) {
            name.removeSuffix(".md").removeSuffix(".MD")
        } else {
            name
        }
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
