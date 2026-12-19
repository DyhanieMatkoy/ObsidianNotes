package com.obsidiannotes.app.data.saf

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class SafNamesTest {
    @Test
    fun validatesNoteNamesAndAppendsMarkdownExtension() {
        val title = SafNames.validateNewName("  План  ", note = true)
        assertTrue(title.valid)
        assertEquals("План.md", title.normalized)

        val markdown = SafNames.validateNewName("Заметка.markdown", note = true)
        assertTrue(markdown.valid)
        assertEquals("Заметка.markdown", markdown.normalized)

        val folder = SafNames.validateNewName("Проекты", note = false)
        assertTrue(folder.valid)
        assertEquals("Проекты", folder.normalized)
    }

    @Test
    fun rejectsInvalidNamesWithExplanatoryErrors() {
        val invalid = listOf("", "   ", ".", "..", "a/b", "a\\b", "a:b", "a*b", "a?b", "a\"b", "a<b", "a>b", "a|b", "name.", "line\nbreak")
        for (raw in invalid) {
            val result = SafNames.validateNewName(raw, note = true)
            assertFalse("expected rejection for '$raw'", result.valid)
            assertNotNull("expected error for '$raw'", result.error)
        }
        val tooLong = SafNames.validateNewName("a".repeat(256), note = false)
        assertFalse(tooLong.valid)
    }

    @Test
    fun markdownExtensionsAreCaseInsensitiveAndConsistent() {
        assertTrue(SafNames.isMarkdown("Note.md"))
        assertTrue(SafNames.isMarkdown("Note.MD"))
        assertTrue(SafNames.isMarkdown("Note.markdown"))
        assertFalse(SafNames.isMarkdown("Note.txt"))
        assertEquals("Note", SafNames.noteName("Note.md"))
        assertEquals("Note", SafNames.noteName("Note.MARKDOWN"))
    }

    @Test
    fun collisionDetectionRespectsCaseRule() {
        val existing = listOf("План.md", "README.md")
        assertEquals("План.md", SafNames.containsCollision(existing, "план.md"))
        assertEquals("README.md", SafNames.containsCollision(existing, "readme.md"))
        assertNull(SafNames.containsCollision(existing, "План2.md"))
    }

    @Test
    fun archivePathsRejectTraversalAndAbsolutePaths() {
        assertEquals(listOf("Projects", "Empty"), SafNames.validateArchivePath("Projects/Empty/"))
        assertEquals(listOf("Projects", "Plan.md"), SafNames.validateArchivePath("Projects/Plan.md"))

        val bad = listOf(
            "", "/etc/passwd", "a/../b", "../evil.md", "a\\b.md",
            "a//b.md", "./a.md", "a/./b.md", "a /b.md", "a/b.", "a/b:c", "a/\u0000b", "a//",
        )
        for (entry in bad) {
            assertNull("expected rejection for '$entry'", SafNames.validateArchivePath(entry))
        }
    }
}
