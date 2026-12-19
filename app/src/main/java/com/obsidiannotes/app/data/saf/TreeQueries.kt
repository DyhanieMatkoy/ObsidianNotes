package com.obsidiannotes.app.data.saf

import com.obsidiannotes.app.data.model.FileNode

data class ContentCounts(val files: Int, val folders: Int) {
    val total: Int get() = files + folders
}

/** Pure tree helpers for preserving UI state across refreshes and moves. */
object TreeQueries {
    fun findNode(root: FileNode?, uri: String): FileNode? {
        if (root == null) return null
        if (root.uri == uri) return root
        for (child in root.children) {
            findNode(child, uri)?.let { return it }
        }
        return null
    }

    fun findParent(root: FileNode?, uri: String): FileNode? {
        if (root == null) return null
        for (child in root.children) {
            if (child.uri == uri) return root
            findParent(child, uri)?.let { return it }
        }
        return null
    }

    /** Return activeFolderUri only if it still exists as a directory, else null. */
    fun resolveActiveFolder(root: FileNode?, activeUri: String?): String? {
        if (root == null || activeUri.isNullOrBlank()) return null
        val node = findNode(root, activeUri) ?: return null
        return if (node.isDirectory) node.uri else null
    }

    fun existingFolderUris(root: FileNode?): Set<String> {
        val out = mutableSetOf<String>()
        fun walk(node: FileNode) {
            if (node.isDirectory) out.add(node.uri)
            node.children.forEach(::walk)
        }
        if (root != null) walk(root)
        return out
    }

    /** Drop expanded URIs that no longer exist (e.g. after delete/reload). */
    fun pruneExpanded(root: FileNode?, expanded: Set<String>): Set<String> {
        val existing = existingFolderUris(root)
        return expanded.filterTo(mutableSetOf()) { it in existing }
    }

    /** Folder URIs from the root down to (and including) the node with [uri]. */
    fun pathFolderUris(root: FileNode?, uri: String): List<String> {
        if (root == null) return emptyList()
        val path = mutableListOf<String>()
        fun walk(node: FileNode): Boolean {
            if (node.isDirectory) path.add(node.uri)
            if (node.uri == uri) return true
            for (child in node.children) {
                if (walk(child)) return true
            }
            if (node.isDirectory) path.removeAt(path.lastIndex)
            return false
        }
        return if (walk(root)) path else emptyList()
    }

    fun expandAncestors(root: FileNode?, expanded: Set<String>, uri: String): Set<String> {
        val next = expanded.toMutableSet()
        next.addAll(pathFolderUris(root, uri))
        return next
    }

    /** All directories that are valid move destinations for [sourceUri]. */
    fun moveTargets(root: FileNode?, sourceUri: String): List<FileNode> {
        if (root == null) return emptyList()
        val source = findNode(root, sourceUri) ?: return emptyList()
        val sourceParent = findParent(root, sourceUri)
        val insideSource = mutableSetOf<String>()
        fun collect(node: FileNode) {
            insideSource.add(node.uri)
            node.children.forEach(::collect)
        }
        if (source.isDirectory) collect(source) else insideSource.add(source.uri)
        val result = mutableListOf<FileNode>()
        fun walk(node: FileNode) {
            if (!node.isDirectory) return
            if (node.uri !in insideSource && node.uri != sourceParent?.uri) result.add(node)
            node.children.forEach(::walk)
        }
        walk(root)
        return result
    }

    fun countContents(node: FileNode): ContentCounts {
        var files = 0
        var folders = 0
        fun walk(current: FileNode) {
            for (child in current.children) {
                if (child.isDirectory) {
                    folders++
                    walk(child)
                } else {
                    files++
                }
            }
        }
        if (node.isDirectory) walk(node)
        return ContentCounts(files, folders)
    }
}
