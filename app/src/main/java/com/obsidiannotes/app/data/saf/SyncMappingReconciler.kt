package com.obsidiannotes.app.data.saf

data class ReconcileResult(
    val taskMap: Map<String, String>,
    val hashMap: Map<String, String>,
    /** old URI -> new URI for uniquely re-linked moved/renamed notes. */
    val relinked: List<Pair<String, String>>,
    /** stale URIs with more than one hash-matching candidate (not guessed). */
    val ambiguous: List<String>,
    val pruned: List<String>,
)

/**
 * Android YouGile sync maps notes by SAF document URI. Renaming/moving a file
 * can change its URI (especially copy+delete move fallback), so before a sync
 * missing mapped URIs are re-linked to a single unclaimed local file with the
 * same last-synced content hash. Ambiguous or modified moves are never guessed.
 */
object SyncMappingReconciler {
    fun reconcile(
        taskMap: Map<String, String>,
        hashMap: Map<String, String>,
        localNotes: List<Pair<String, String>>,
    ): ReconcileResult {
        val localUris = localNotes.map { it.first }.toSet()
        val hashByUri = localNotes.toMap()
        val newTask = taskMap.toMutableMap()
        val newHash = hashMap.toMutableMap()
        val relinked = mutableListOf<Pair<String, String>>()
        val ambiguous = mutableListOf<String>()
        val pruned = mutableListOf<String>()

        // Notes that still exist at their mapped URI keep their task mapping and
        // cannot be claimed by a moved note.
        val liveClaimed = taskMap.keys.filter { it in localUris }.toSet()
        val stale = taskMap.keys.filter { it !in localUris }.sorted()

        val candidatesByOld = stale.associateWith { oldUri ->
            val expected = hashMap[oldUri]
            if (expected == null) emptyList()
            else localNotes
                .filter { (uri, hash) -> uri !in liveClaimed && hash == expected }
                .map { it.first }
                .sorted()
        }
        // Count how many stale mappings point at each candidate. If the same
        // candidate is the only match for several stale mappings we cannot know
        // which one it belongs to and must not guess.
        val candidateFrequency = mutableMapOf<String, Int>()
        candidatesByOld.values.forEach { list ->
            if (list.size == 1) {
                candidateFrequency[list[0]] = (candidateFrequency[list[0]] ?: 0) + 1
            }
        }
        val usedCandidates = mutableSetOf<String>()

        for (oldUri in stale) {
            val expected = hashMap[oldUri]
            val candidates = candidatesByOld.getValue(oldUri)
                .filter { it !in usedCandidates }
            val unique = candidates.singleOrNull()
            if (expected != null && unique != null && candidateFrequency[unique] == 1) {
                newTask[unique] = taskMap.getValue(oldUri)
                newHash[unique] = expected
                newTask.remove(oldUri)
                newHash.remove(oldUri)
                usedCandidates.add(unique)
                relinked.add(oldUri to unique)
            } else {
                if (candidates.size > 1 || (unique != null && (candidateFrequency[unique] ?: 0) > 1)) {
                    ambiguous.add(oldUri)
                }
                newTask.remove(oldUri)
                newHash.remove(oldUri)
                pruned.add(oldUri)
            }
        }

        // Drop orphan hashes (no live task mapping) and keep hashes only for
        // mapped local notes.
        val keep = newTask.keys.filter { it in localUris }.toSet()
        newHash.keys.retainAll(keep)
        newTask.keys.retainAll(keep)

        return ReconcileResult(
            taskMap = newTask,
            hashMap = newHash,
            relinked = relinked,
            ambiguous = ambiguous,
            pruned = pruned,
        )
    }
}
