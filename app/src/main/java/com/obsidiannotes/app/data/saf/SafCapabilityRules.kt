package com.obsidiannotes.app.data.saf

/**
 * Pure mapping from provider document flags to capabilities. Flag values
 * mirror android.provider.DocumentsContract.Document / Root constants so this
 * policy can be unit-tested on the JVM without framework stubs.
 */
object SafCapabilityRules {
    const val FLAG_SUPPORTS_WRITE = 2
    const val FLAG_SUPPORTS_DELETE = 4
    const val FLAG_DIR_SUPPORTS_CREATE = 8
    const val FLAG_SUPPORTS_RENAME = 64
    const val FLAG_SUPPORTS_COPY = 128
    const val FLAG_SUPPORTS_MOVE = 256
    const val FLAG_SUPPORTS_REMOVE = 1024
    const val ROOT_FLAG_SUPPORTS_CREATE = 1

    /**
     * @param flags provider flags for the document row, or null when the
     *   provider did not report capabilities (conservative: all disabled).
     * @param isRoot true for the vault root document.
     * @param rootSupportsCreate result of Root.FLAG_SUPPORTS_CREATE query.
     * @param treeCanCreate whether creation anywhere in this tree works
     *   (needed for copy/move fallback capability).
     * @param writePermission whether persisted read+write access exists.
     */
    fun evaluate(
        flags: Int?,
        isDirectory: Boolean,
        isRoot: Boolean,
        rootSupportsCreate: Boolean = false,
        treeCanCreate: Boolean = false,
        writePermission: Boolean = true,
    ): EntryCapabilities {
        if (!writePermission) {
            val msg = "Доступ к папке только для чтения или отозван: изменение файлов недоступно."
            return EntryCapabilities(
                canCreate = false, canRename = false, canDelete = false,
                canMove = false, canCopy = false,
                reasons = mapOf("access" to msg, "create" to msg, "rename" to msg, "delete" to msg, "move" to msg, "copy" to msg),
            )
        }
        if (flags == null) return EntryCapabilities.UNKNOWN

        val canCreate = isDirectory && !isRoot && ((flags and FLAG_DIR_SUPPORTS_CREATE) != 0)
        val rootCanCreate = isDirectory && isRoot &&
            (((flags and FLAG_DIR_SUPPORTS_CREATE) != 0) || rootSupportsCreate)
        val effectiveCreate = if (isRoot) rootCanCreate else canCreate
        val canRename = !isRoot && (flags and FLAG_SUPPORTS_RENAME) != 0
        val canDelete = !isRoot && ((flags and FLAG_SUPPORTS_DELETE) != 0 || (flags and FLAG_SUPPORTS_REMOVE) != 0)
        val nativeMove = !isRoot && (flags and FLAG_SUPPORTS_MOVE) != 0
        // Copy is implemented by creating new documents in a creatable tree,
        // so the root create capability is the reliable precondition.
        val canCopy = !isRoot && treeCanCreate
        val fallbackMove = !isRoot && canCopy && canDelete
        val canMove = nativeMove || fallbackMove
        val moveViaCopy = canMove && !nativeMove

        val reasons = mutableMapOf<String, String>()
        if (isDirectory && !effectiveCreate) {
            reasons["create"] = if (isRoot) {
                "Провайдер не поддерживает создание файлов и папок в этой папке."
            } else {
                "Провайдер не поддерживает создание файлов и папок в папке."
            }
        }
        if (!isRoot && !canRename) reasons["rename"] = "Провайдер не поддерживает переименование."
        if (!isRoot && !canDelete) reasons["delete"] = "Провайдер не поддерживает удаление."
        if (!isRoot && !canMove) reasons["move"] = "Провайдер не поддерживает перемещение (и копирование с удалением недоступно)."
        if (!isRoot && !canCopy) reasons["copy"] = "Провайдер не поддерживает создание копий в этом хранилище."

        return EntryCapabilities(
            canCreate = effectiveCreate,
            canRename = canRename,
            canDelete = canDelete,
            canMove = canMove,
            canCopy = canCopy,
            moveViaCopy = moveViaCopy,
            reasons = reasons,
        )
    }

    fun rootSummary(root: EntryCapabilities, readOnly: Boolean): VaultCapabilities = VaultCapabilities(
        canCreate = root.canCreate,
        canRename = root.canRename,
        canDelete = root.canDelete,
        canMove = root.canMove,
        canCopy = root.canCopy,
        moveViaCopy = root.moveViaCopy,
        readOnly = readOnly,
        reasons = root.reasons.values.distinct(),
    )
}
