package com.obsidiannotes.app.data.saf

data class NameValidation(val valid: Boolean, val normalized: String = "", val error: String? = null)

/** Path/name rules shared by SAF operations and backup archive validation. */
object SafNames {
    private val INVALID_CHARS = charArrayOf('/', '\\', ':', '*', '?', '"', '<', '>', '|')

    fun isMarkdown(name: String): Boolean =
        name.endsWith(".md", ignoreCase = true) || name.endsWith(".markdown", ignoreCase = true)

    fun noteName(name: String): String = when {
        name.endsWith(".markdown", ignoreCase = true) -> name.dropLast(".markdown".length)
        name.endsWith(".md", ignoreCase = true) -> name.dropLast(".md".length)
        else -> name
    }

    /**
     * Validate a new user-entered name. Never silently strips characters:
     * returns an explanatory error instead. For notes without a markdown
     * extension `.md` is appended (existing UX).
     */
    fun validateNewName(raw: String, note: Boolean): NameValidation {
        val trimmed = raw.trim()
        if (trimmed.isEmpty()) return NameValidation(false, error = "Имя не может быть пустым.")
        if (trimmed == "." || trimmed == "..") {
            return NameValidation(false, error = "Недопустимое имя «$trimmed».")
        }
        if (trimmed.length > 255) {
            return NameValidation(false, error = "Имя слишком длинное (максимум 255 символов).")
        }
        if (trimmed.any { it.code < 0x20 || it.code == 0x7f }) {
            return NameValidation(false, error = "Имя содержит управляющие символы.")
        }
        val bad = trimmed.firstOrNull { it in INVALID_CHARS }
        if (bad != null) {
            return NameValidation(false, error = "Имя содержит недопустимый символ «$bad».")
        }
        if (trimmed.endsWith(".")) {
            return NameValidation(false, error = "Имя не может заканчиваться точкой.")
        }
        val normalized = if (note && !isMarkdown(trimmed)) "$trimmed.md" else trimmed
        return NameValidation(true, normalized, null)
    }

    fun containsCollision(existing: Collection<String>, candidate: String, ignoreCase: Boolean = true): String? =
        existing.firstOrNull { it.equals(candidate, ignoreCase = ignoreCase) }

    /**
     * Validate a zip/backup entry path. Returns path segments, or null for
     * absolute paths, traversal (`.` / `..`), backslashes, empty segments,
     * control characters or names that could conflict on another platform.
     */
    fun validateArchivePath(entryName: String): List<String>? {
        if (entryName.isBlank() || entryName.startsWith("/")) return null
        if (entryName.contains('\\')) return null
        val trimmed = entryName.removeSuffix("/")
        if (trimmed.isEmpty()) return null
        val parts = trimmed.split('/')
        if (parts.any { part ->
                part.isEmpty() || part == "." || part == ".." || part.isBlank() ||
                    part != part.trim() ||
                    part.any { it.code < 0x20 || it.code == 0x7f || it in INVALID_CHARS } ||
                    part.endsWith(".")
            }
        ) return null
        return parts
    }
}
