package com.obsidiannotes.app.data.backup

import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.ByteArrayOutputStream
import java.util.zip.CRC32

class VaultZipTest {
    @Test
    fun roundTripPreservesFilesAndEmptyFolders() {
        val items = listOf(
            VaultZipItem("Projects", isDirectory = true),
            VaultZipItem("Projects/Empty", isDirectory = true),
            VaultZipItem("Projects/Plan.md", bytes = "# План\n".toByteArray()),
            VaultZipItem("assets/photo.bin", bytes = byteArrayOf(1, 2, 3, 0, 4)),
        )
        val parsed = VaultZip.read(VaultZip.write(items))
        assertTrue(parsed.invalidEntries.isEmpty())
        assertTrue(parsed.errors.isEmpty())
        assertEquals(listOf("Projects", "Projects/Empty", "Projects/Plan.md", "assets/photo.bin"), parsed.items.map { it.path })
        assertTrue(parsed.items.first { it.path == "Projects/Empty" }.isDirectory)
        assertFalse(parsed.items.first { it.path == "Projects/Plan.md" }.isDirectory)
        assertArrayEquals("# План\n".toByteArray(), parsed.items.first { it.path == "Projects/Plan.md" }.bytes)
        assertArrayEquals(byteArrayOf(1, 2, 3, 0, 4), parsed.items.first { it.path == "assets/photo.bin" }.bytes)
    }

    @Test
    fun folderOnlyBackupRoundTrips() {
        val items = listOf(
            VaultZipItem("Empty", isDirectory = true),
            VaultZipItem("Nested", isDirectory = true),
            VaultZipItem("Nested/Empty", isDirectory = true),
        )
        val parsed = VaultZip.read(VaultZip.write(items))
        assertEquals(3, parsed.items.size)
        assertTrue(parsed.items.all { it.isDirectory })
        assertEquals(listOf("Empty", "Nested", "Nested/Empty"), parsed.items.map { it.path })
    }

    @Test
    fun writerRejectsInvalidPathsAndDeduplicatesEqualEntries() {
        val errors = listOf("../evil.md", "a/../b.md", "/abs.md", "a\\b.md", "a//b.md")
        for (path in errors) {
            val failed = runCatching { VaultZip.write(listOf(VaultZipItem(path, bytes = byteArrayOf(1)))) }
            assertTrue("expected failure for $path", failed.isFailure)
        }
        val deduped = VaultZip.read(
            VaultZip.write(
                listOf(
                    VaultZipItem("a.md", bytes = "first".toByteArray()),
                    VaultZipItem("a.md", bytes = "second".toByteArray()),
                ),
            ),
        )
        assertEquals(1, deduped.items.size)
        assertEquals("first", String(deduped.items.single().bytes))
    }

    @Test
    fun readerRejectsTraversalAndReportsDuplicatesWithoutExtractingThem() {
        val raw = storedZip(
            listOf(
                "../evil.md" to "evil",
                "/absolute.md" to "absolute",
                "safe/ok.md" to "ok",
                "safe/ok.md" to "duplicate",
                "safe/../escape.md" to "escape",
            ),
        )
        val parsed = VaultZip.read(raw)
        assertEquals(setOf("../evil.md", "/absolute.md", "safe/../escape.md"), parsed.invalidEntries.toSet())
        assertEquals(listOf("safe/ok.md"), parsed.items.map { it.path })
        assertEquals("ok", String(parsed.items.single().bytes))
        assertTrue(parsed.errors.any { it.contains("safe/ok.md") })
    }

    /**
     * Minimal STORED zip writer that allows duplicate and unsafe entry names
     * (ZipOutputStream refuses duplicates, which real third-party archives
     * can still contain).
     */
    private fun storedZip(entries: List<Pair<String, String>>): ByteArray {
        val out = ByteArrayOutputStream()
        val central = ByteArrayOutputStream()
        val localOffsets = mutableListOf<Int>()
        val payloads = mutableListOf<ByteArray>()
        for ((name, body) in entries) {
            val nameBytes = name.toByteArray(Charsets.UTF_8)
            val data = body.toByteArray(Charsets.UTF_8)
            val crc = CRC32().apply { update(data) }.value.toInt()
            localOffsets.add(out.size())
            payloads.add(nameBytes)
            writeInt(out, 0x04034b50)
            writeShort(out, 20)
            writeShort(out, 0x0800)
            writeShort(out, 0)
            writeShort(out, 0)
            writeShort(out, 0)
            writeInt(out, crc)
            writeInt(out, data.size)
            writeInt(out, data.size)
            writeShort(out, nameBytes.size)
            writeShort(out, 0)
            out.write(nameBytes)
            out.write(data)
        }
        entries.forEachIndexed { index, (_, body) ->
            val nameBytes = payloads[index]
            val data = body.toByteArray(Charsets.UTF_8)
            val crc = CRC32().apply { update(data) }.value.toInt()
            writeInt(central, 0x02014b50)
            writeShort(central, 20)
            writeShort(central, 20)
            writeShort(central, 0x0800)
            writeShort(central, 0)
            writeShort(central, 0)
            writeShort(central, 0)
            writeInt(central, crc)
            writeInt(central, data.size)
            writeInt(central, data.size)
            writeShort(central, nameBytes.size)
            writeShort(central, 0)
            writeShort(central, 0)
            writeShort(central, 0)
            writeShort(central, 0)
            writeInt(central, 0)
            writeInt(central, localOffsets[index])
            central.write(nameBytes)
        }
        val cdOffset = out.size()
        val cdBytes = central.toByteArray()
        out.write(cdBytes)
        writeInt(out, 0x06054b50)
        writeShort(out, 0)
        writeShort(out, 0)
        writeShort(out, entries.size)
        writeShort(out, entries.size)
        writeInt(out, cdBytes.size)
        writeInt(out, cdOffset)
        writeShort(out, 0)
        return out.toByteArray()
    }

    private fun writeShort(out: ByteArrayOutputStream, value: Int) {
        out.write(value and 0xff)
        out.write((value ushr 8) and 0xff)
    }

    private fun writeInt(out: ByteArrayOutputStream, value: Int) {
        out.write(value and 0xff)
        out.write((value ushr 8) and 0xff)
        out.write((value ushr 16) and 0xff)
        out.write((value ushr 24) and 0xff)
    }
}
