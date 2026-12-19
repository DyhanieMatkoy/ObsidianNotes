package com.obsidiannotes.app.data.saf

import com.obsidiannotes.app.data.model.FileNode
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class TreeQueriesTest {
    private fun file(name: String, uri: String, isDir: Boolean = false, children: List<FileNode> = emptyList()) =
        FileNode(
            name = name,
            isDirectory = isDir,
            uri = uri,
            depth = 0,
            parentUri = null,
            children = children,
            path = name,
        )

    private val aNote = file("a.md", "uri://root/A/a.md")
    private val a1 = file("A1", "uri://root/A/A1", isDir = true)
    private val folderA = file("A", "uri://root/A", isDir = true, children = listOf(a1, aNote))
    private val folderB = file("B", "uri://root/B", isDir = true)
    private val rootNote = file("root.md", "uri://root/root.md")
    private val root = file("Vault", "uri://root", isDir = true, children = listOf(folderA, folderB, rootNote))

    @Test
    fun activeFolderMustStillBeAnExistingDirectory() {
        assertEquals("uri://root/A", TreeQueries.resolveActiveFolder(root, "uri://root/A"))
        assertEquals("uri://root", TreeQueries.resolveActiveFolder(root, "uri://root"))
        assertNull("notes are not folders", TreeQueries.resolveActiveFolder(root, "uri://root/A/a.md"))
        assertNull("deleted folders fall back to null", TreeQueries.resolveActiveFolder(root, "uri://root/gone"))
        assertNull(TreeQueries.resolveActiveFolder(null, "uri://root/A"))
    }

    @Test
    fun expandedStateDropsDeletedFoldersAndKeepsValidOnes() {
        val expanded = setOf("uri://root", "uri://root/A", "uri://root/A/A1", "uri://root/deleted")
        val pruned = TreeQueries.pruneExpanded(root, expanded)
        assertEquals(setOf("uri://root", "uri://root/A", "uri://root/A/A1"), pruned)
    }

    @Test
    fun openingDeepNoteExpandsItsAncestors() {
        val expanded = TreeQueries.expandAncestors(root, emptySet(), aNote.uri)
        assertEquals(listOf("uri://root", "uri://root/A"), TreeQueries.pathFolderUris(root, aNote.uri))
        assertEquals(setOf("uri://root", "uri://root/A"), expanded)
        // Existing expanded folders are preserved.
        val kept = TreeQueries.expandAncestors(root, setOf("uri://root/B"), "uri://root/A/A1")
        assertEquals(setOf("uri://root/B", "uri://root", "uri://root/A", "uri://root/A/A1"), kept)
    }

    @Test
    fun moveTargetsExcludeSourceItsDescendantsAndCurrentParent() {
        val folderTargets = TreeQueries.moveTargets(root, "uri://root/A")
        assertEquals(listOf("uri://root/B"), folderTargets.map { it.uri })

        val noteTargets = TreeQueries.moveTargets(root, aNote.uri)
        val uris = noteTargets.map { it.uri }
        assertTrue(noteTargets.first().uri == "uri://root")
        assertTrue("uri://root/A/A1" in uris)
        assertTrue("uri://root/B" in uris)
        assertFalse("current parent is not a destination", "uri://root/A" in uris)
        assertFalse(aNote.uri in uris)
    }

    @Test
    fun contentCountsIncludeEmptyFoldersAndNonMarkdownFiles() {
        val attachment = file("photo.png", "uri://root/A/photo.png")
        val nested = file("Deep", "uri://root/A/Deep", isDir = true)
        val folder = file("A", "uri://root/A", isDir = true, children = listOf(aNote, attachment, nested))
        val counts = TreeQueries.countContents(folder)
        assertEquals(2, counts.files)
        assertEquals(1, counts.folders)
        assertEquals(3, counts.total)
        assertEquals(ContentCounts(0, 0), TreeQueries.countContents(aNote))
    }

    @Test
    fun findNodeAndParentWalkTheWholeTree() {
        assertEquals("uri://root/A/A1", TreeQueries.findNode(root, "uri://root/A/A1")?.uri)
        assertNull(TreeQueries.findNode(root, "uri://root/missing"))
        assertEquals("uri://root/A", TreeQueries.findParent(root, "uri://root/A/a.md")?.uri)
        assertEquals("uri://root", TreeQueries.findParent(root, "uri://root/B")?.uri)
        assertNull(TreeQueries.findParent(root, "uri://root"))
    }
}
