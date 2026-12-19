package com.obsidiannotes.app.data.saf

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class SafCapabilityRulesTest {
    private val dirCreate = SafCapabilityRules.FLAG_DIR_SUPPORTS_CREATE
    private val rename = SafCapabilityRules.FLAG_SUPPORTS_RENAME
    private val delete = SafCapabilityRules.FLAG_SUPPORTS_DELETE
    private val move = SafCapabilityRules.FLAG_SUPPORTS_MOVE

    @Test
    fun readOnlyPermissionDisablesEveryMutationWithReason() {
        val caps = SafCapabilityRules.evaluate(
            flags = dirCreate or rename or delete or move,
            isDirectory = true,
            isRoot = false,
            treeCanCreate = true,
            writePermission = false,
        )
        assertFalse(caps.canCreate)
        assertFalse(caps.canRename)
        assertFalse(caps.canDelete)
        assertFalse(caps.canMove)
        assertFalse(caps.canCopy)
        assertNotNull(caps.reasonFor("access"))
        assertNotNull(caps.reasonFor("create"))
    }

    @Test
    fun missingFlagsAreConservative() {
        val caps = SafCapabilityRules.evaluate(
            flags = null,
            isDirectory = true,
            isRoot = false,
            treeCanCreate = true,
        )
        assertFalse(caps.canCreate)
        assertFalse(caps.canRename)
        assertFalse(caps.canDelete)
        assertFalse(caps.canMove)
        assertFalse(caps.canCopy)
        assertTrue(caps.reasons.isNotEmpty())
    }

    @Test
    fun rootSupportsCreateFromEitherDocumentOrRootFlag() {
        val fromRootFlag = SafCapabilityRules.evaluate(
            flags = 0,
            isDirectory = true,
            isRoot = true,
            rootSupportsCreate = true,
        )
        assertTrue(fromRootFlag.canCreate)
        assertFalse(fromRootFlag.canRename)
        assertFalse(fromRootFlag.canDelete)
        assertFalse(fromRootFlag.canMove)

        val fromDocumentFlag = SafCapabilityRules.evaluate(
            flags = dirCreate,
            isDirectory = true,
            isRoot = true,
            rootSupportsCreate = false,
        )
        assertTrue(fromDocumentFlag.canCreate)

        val neither = SafCapabilityRules.evaluate(
            flags = 0,
            isDirectory = true,
            isRoot = true,
            rootSupportsCreate = false,
        )
        assertFalse(neither.canCreate)
        assertNotNull(neither.reasonFor("create"))
    }

    @Test
    fun filePermissionsFollowProviderFlags() {
        val writable = SafCapabilityRules.evaluate(
            flags = rename or delete or move,
            isDirectory = false,
            isRoot = false,
            treeCanCreate = true,
        )
        assertTrue(writable.canRename)
        assertTrue(writable.canDelete)
        assertTrue(writable.canMove)
        assertTrue(writable.canCopy)
        assertFalse("native move should not be flagged as copy-move", writable.moveViaCopy)

        val readOnlyFile = SafCapabilityRules.evaluate(
            flags = 0,
            isDirectory = false,
            isRoot = false,
            treeCanCreate = true,
        )
        assertFalse(readOnlyFile.canRename)
        assertFalse(readOnlyFile.canDelete)
        assertFalse(readOnlyFile.canMove)
        assertTrue(readOnlyFile.canCopy)
        assertNotNull(readOnlyFile.reasonFor("rename"))
        assertNotNull(readOnlyFile.reasonFor("delete"))
        assertNotNull(readOnlyFile.reasonFor("move"))
    }

    @Test
    fun moveFallsBackToVerifiedCopyAndDeleteOnlyWithBothCapabilities() {
        val copyMove = SafCapabilityRules.evaluate(
            flags = delete,
            isDirectory = true,
            isRoot = false,
            treeCanCreate = true,
        )
        assertTrue(copyMove.canCopy)
        assertTrue(copyMove.canDelete)
        assertTrue(copyMove.canMove)
        assertTrue(copyMove.moveViaCopy)

        val noDelete = SafCapabilityRules.evaluate(
            flags = rename,
            isDirectory = true,
            isRoot = false,
            treeCanCreate = true,
        )
        assertTrue(noDelete.canCopy)
        assertFalse(noDelete.canDelete)
        assertFalse(noDelete.canMove)
        assertNotNull(noDelete.reasonFor("move"))

        val noTreeCreate = SafCapabilityRules.evaluate(
            flags = delete or dirCreate,
            isDirectory = true,
            isRoot = false,
            treeCanCreate = false,
        )
        assertFalse(noTreeCreate.canCopy)
        assertTrue(noTreeCreate.canDelete)
        assertFalse(noTreeCreate.canMove)
    }

    @Test
    fun unreportedRenameOrDeleteAreExplained() {
        val caps = SafCapabilityRules.evaluate(
            flags = dirCreate,
            isDirectory = true,
            isRoot = false,
            treeCanCreate = false,
        )
        assertTrue(caps.canCreate)
        assertFalse(caps.canRename)
        assertFalse(caps.canDelete)
        assertNotNull(caps.reasonFor("rename"))
        assertNotNull(caps.reasonFor("delete"))
        assertNull(caps.reasonFor("create"))
    }

    @Test
    fun rootSummaryCollectsDistinctReasons() {
        val caps = SafCapabilityRules.evaluate(
            flags = 0,
            isDirectory = true,
            isRoot = true,
        )
        val summary = SafCapabilityRules.rootSummary(caps, readOnly = false)
        assertFalse(summary.canCreate)
        assertFalse(summary.readOnly)
        assertTrue(summary.reasons.isNotEmpty())
        assertEquals(caps.reasons.values.distinct(), summary.reasons)
    }
}
