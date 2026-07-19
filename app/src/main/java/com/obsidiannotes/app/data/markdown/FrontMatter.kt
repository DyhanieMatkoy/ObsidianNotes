package com.obsidiannotes.app.data.markdown

/**
 * Tiny YAML-front-matter helper limited to the flat `key: value` pairs the app
 * needs (currently just the per-note `encrypted` flag). Kept deliberately small
 * rather than pulling in a full YAML parser.
 *
 * A front-matter block is optional and, if present, sits at the very top of the
 * file delimited by `---` lines:
 *
 * ```
 * ---
 * encrypted: true
 * title: My Note
 * ---
 * # Body
 * ```
 */
object FrontMatter {

    private val FRONT_MATTER_REGEX = Regex("(?s)^---\\s*\\n(.*?)\\n---\\s*\\n?(.*)$")

    /** Parse a note into its front-matter map and body. */
    fun parse(content: String): Pair<Map<String, String>, String> {
        val match = FRONT_MATTER_REGEX.find(content) ?: return emptyMap<String, String>() to content
        val fm = mutableMapOf<String, String>()
        match.groupValues[1].lineSequence().forEach { line ->
            val idx = line.indexOf(':')
            if (idx > 0) {
                val key = line.substring(0, idx).trim()
                val value = line.substring(idx + 1).trim()
                if (key.isNotEmpty()) fm[key] = value
            }
        }
        return fm to match.groupValues[2]
    }

    fun read(content: String, key: String): String? = parse(content).first[key]

    fun readBoolean(content: String, key: String): Boolean =
        parse(content).first[key]?.trim()?.equals("true", ignoreCase = true) == true

    /** Returns [content] with [key] set to [value], creating front-matter if needed. */
    fun write(content: String, key: String, value: String): String {
        val (fm, body) = parse(content)
        val updated = fm.toMutableMap().apply { this[key] = value }
        return render(updated, body)
    }

    /** Remove a key from front-matter (and drop the block entirely if now empty). */
    fun remove(content: String, key: String): String {
        val (fm, body) = parse(content)
        if (key !in fm) return content
        val updated = fm.toMutableMap().apply { remove(key) }
        return if (updated.isEmpty()) body else render(updated, body)
    }

    private fun render(fm: Map<String, String>, body: String): String {
        if (fm.isEmpty()) return body
        val block = buildString {
            append("---\n")
            fm.forEach { (k, v) -> append(k).append(": ").append(v).append('\n') }
            append("---\n")
        }
        return block + body
    }
}
