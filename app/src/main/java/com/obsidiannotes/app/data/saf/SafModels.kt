package com.obsidiannotes.app.data.saf

/**
 * Per-document capability model for Android Storage Access Framework.
 *
 * SAF providers do not guarantee create/rename/move/delete support; flags from
 * the provider document row are mapped by [SafCapabilityRules] so the UI can
 * disable unsupported actions with an explanation.
 */
data class EntryCapabilities(
    val canCreate: Boolean = true,
    val canRename: Boolean = true,
    val canDelete: Boolean = true,
    val canMove: Boolean = true,
    val canCopy: Boolean = true,
    /** True when move must be done as verified copy + delete (non-atomic). */
    val moveViaCopy: Boolean = false,
    /** operation ("create", "rename", "delete", "move", "copy", "access") -> reason */
    val reasons: Map<String, String> = emptyMap(),
) {
    fun reasonFor(operation: String): String? = reasons[operation]

    companion object {
        val ALL = EntryCapabilities()
        val UNKNOWN = EntryCapabilities(
            canCreate = false,
            canRename = false,
            canDelete = false,
            canMove = false,
            canCopy = false,
            reasons = mapOf(
                "create" to "Возможности провайдера не проверены.",
                "rename" to "Возможности провайдера не проверены.",
                "delete" to "Возможности провайдера не проверены.",
                "move" to "Возможности провайдера не проверены.",
                "copy" to "Возможности провайдера не проверены.",
            ),
        )
    }
}

/** Root-level capability summary and limitations shown by the vault screen. */
data class VaultCapabilities(
    val canCreate: Boolean = false,
    val canRename: Boolean = false,
    val canDelete: Boolean = false,
    val canMove: Boolean = false,
    val canCopy: Boolean = false,
    val moveViaCopy: Boolean = false,
    val readOnly: Boolean = false,
    val reasons: List<String> = emptyList(),
) {
    companion object {
        val UNKNOWN = VaultCapabilities(reasons = listOf("Возможности провайдера не проверены."))
    }
}

/** Result of a SAF write operation. Partial/rollback details are never hidden. */
data class SafOperationResult(
    val ok: Boolean,
    val message: String,
    val newUri: String? = null,
    val partial: Boolean = false,
    val nonAtomic: Boolean = false,
    val needsConfirmation: Boolean = false,
    val failedUris: List<String> = emptyList(),
    val rollbackErrors: List<String> = emptyList(),
)

data class VaultAccess(
    val granted: Boolean,
    val problem: String? = null,
    val treeUri: String? = null,
    val readOnly: Boolean = false,
) {
    companion object {
        fun granted(treeUri: String, readOnly: Boolean = false) =
            VaultAccess(true, null, treeUri, readOnly)
        fun denied(message: String) = VaultAccess(false, message)
        val NO_VAULT = VaultAccess(false, "Папка хранилища не выбрана.")
    }
}

data class SetVaultResult(val ok: Boolean, val message: String? = null)

data class TreeLoadResult(
    val root: com.obsidiannotes.app.data.model.FileNode?,
    val access: VaultAccess,
    val capabilities: VaultCapabilities,
)
