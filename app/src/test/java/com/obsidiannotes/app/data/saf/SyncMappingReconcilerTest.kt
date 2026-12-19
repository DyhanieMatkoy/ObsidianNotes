package com.obsidiannotes.app.data.saf

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class SyncMappingReconcilerTest {
    private val oldUri = "content://tree/old.md"
    private val newUri = "content://tree/moved.md"
    private val otherUri = "content://tree/other.md"

    @Test
    fun movedNoteIsRelinkedByUniqueContentHash() {
        val result = SyncMappingReconciler.reconcile(
            taskMap = mapOf(oldUri to "task-1"),
            hashMap = mapOf(oldUri to "hash-1"),
            localNotes = listOf(newUri to "hash-1", otherUri to "hash-2"),
        )
        assertEquals(mapOf(newUri to "task-1"), result.taskMap)
        assertEquals(mapOf(newUri to "hash-1"), result.hashMap)
        assertEquals(listOf(oldUri to newUri), result.relinked)
        assertTrue(result.ambiguous.isEmpty())
        assertTrue(result.pruned.isEmpty())
    }

    @Test
    fun ambiguousMovesAreNotGuessedAndMappingsDropped() {
        val secondCopy = "content://tree/copy.md"
        val result = SyncMappingReconciler.reconcile(
            taskMap = mapOf(oldUri to "task-1", otherUri to "task-2"),
            hashMap = mapOf(oldUri to "same", otherUri to "other-hash"),
            localNotes = listOf(newUri to "same", secondCopy to "same", otherUri to "other-hash"),
        )
        assertEquals(listOf(oldUri), result.ambiguous)
        assertTrue(result.relinked.isEmpty())
        assertFalse(result.taskMap.containsKey(oldUri))
        assertFalse(result.taskMap.containsKey(newUri))
        assertFalse(result.taskMap.containsKey(secondCopy))
        assertFalse(result.hashMap.containsKey(oldUri))
        // An existing note at its mapped URI keeps its mapping.
        assertEquals("task-2", result.taskMap[otherUri])
        assertEquals("other-hash", result.hashMap[otherUri])
    }

    @Test
    fun modifiedOrMissingMovesArePrunedNotRelinked() {
        val result = SyncMappingReconciler.reconcile(
            taskMap = mapOf(oldUri to "task-1", otherUri to "task-2"),
            hashMap = mapOf(oldUri to "hash-old", otherUri to "hash-other"),
            localNotes = listOf(newUri to "hash-edited-after-move"),
        )
        assertTrue(result.relinked.isEmpty())
        assertTrue(result.pruned.containsAll(listOf(oldUri, otherUri)))
        assertTrue(result.taskMap.isEmpty())
        assertTrue(result.hashMap.isEmpty())
    }

    @Test
    fun twoStaleMappingsCompeteForOneCandidateBecomesAmbiguous() {
        val oldA = "content://tree/a.md"
        val oldB = "content://tree/b.md"
        val result = SyncMappingReconciler.reconcile(
            taskMap = mapOf(oldA to "task-a", oldB to "task-b"),
            hashMap = mapOf(oldA to "same", oldB to "same"),
            localNotes = listOf(newUri to "same"),
        )
        assertTrue(result.relinked.isEmpty())
        assertEquals(setOf(oldA, oldB), result.ambiguous.toSet())
        assertTrue(result.taskMap.isEmpty())
    }

    @Test
    fun noteThatDidNotMoveKeepsMappingAndCannotBeClaimed() {
        val result = SyncMappingReconciler.reconcile(
            taskMap = mapOf(otherUri to "task-2", oldUri to "task-1"),
            hashMap = mapOf(otherUri to "same", oldUri to "same"),
            localNotes = listOf(otherUri to "same"),
        )
        assertEquals("task-2", result.taskMap[otherUri])
        assertEquals("same", result.hashMap[otherUri])
        assertEquals(listOf(oldUri), result.pruned)
        assertTrue(result.relinked.isEmpty())
        assertTrue(result.ambiguous.isEmpty())
    }
}
