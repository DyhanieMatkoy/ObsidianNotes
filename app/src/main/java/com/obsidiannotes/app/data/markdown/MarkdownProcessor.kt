package com.obsidiannotes.app.data.markdown

import com.obsidiannotes.app.data.model.ParsedNote

/**
 * Lightweight markdown text processor.
 *
 * It does not convert markdown to HTML (that is done at render time by
 * Markwon). Instead it extracts the Obsidian-style metadata we need for
 * navigation: the first heading / filename as a title, inline `#tags`
 * and `[[wiki-links]]`.
 *
 * Notes may optionally start with a YAML front-matter block delimited by
 * `---`; we parse the `tags:` / `title:` keys from it when present.
 */
object MarkdownProcessor {

    private val TAG_REGEX = Regex("(?<![\\w#])#([\\w/-]+)")
    private val LINK_REGEX = Regex("\\[\\[([^\\]]+)]]")
    private val FRONT_MATTER_REGEX = Regex("(?s)^---\\s*\\n(.*?)\\n---\\s*\\n?(.*)$")

    fun parse(rawName: String, content: String): ParsedNote {
        val (frontMatter, body) = stripFrontMatter(content)

        val tags = LinkedHashSet<String>()
        // 1. tags declared in front-matter
        frontMatter["tags"]?.split(Regex("[\\s,]+"))
            ?.filter { it.isNotBlank() }
            ?.forEach { tags.add(it.trim().removePrefix("#")) }
        // 2. inline tags inside the body
        TAG_REGEX.findAll(body).forEach { tags.add(it.groupValues[1]) }

        val links = LINK_REGEX.findAll(content).map { it.groupValues[1].trim() }.distinct().toList()

        val title = frontMatter["title"]?.trim()?.takeIf { it.isNotBlank() }
            ?: firstHeading(body)
            ?: rawName

        return ParsedNote(
            title = title,
            content = content,
            tags = tags.toList(),
            links = links,
        )
    }

    /** Returns (frontMatter map, body). Empty map when there is no front-matter. */
    private fun stripFrontMatter(content: String): Pair<Map<String, String>, String> {
        val match = FRONT_MATTER_REGEX.find(content) ?: return emptyMap<String, String>() to content
        val fm = mutableMapOf<String, String>()
        match.groupValues[1].lineSequence().forEach { line ->
            val idx = line.indexOf(':')
            if (idx > 0) {
                val key = line.substring(0, idx).trim()
                val value = line.substring(idx + 1).trim().trim('[').trim(']')
                if (key.isNotEmpty()) fm[key] = value
            }
        }
        return fm to match.groupValues[2]
    }

    private fun firstHeading(body: String): String? {
        return body.lineSequence()
            .firstOrNull { it.startsWith("#") && it.length > 1 }
            ?.trimStart('#')
            ?.trim()
            ?.takeIf { it.isNotBlank() }
    }

    /** Converts a target note name into a `[[name]]` wiki-link to embed in text. */
    fun toWikiLink(name: String): String = "[[${name}]]"
}
