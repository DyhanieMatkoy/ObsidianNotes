/**
 * Pure sync engine for the self-hosted sync service (abitek.su).
 *
 * Unlike the YouGile engine (syncEngine.js), which maps notes to foreign
 * task objects, this engine syncs the FULL note shape both ways between the
 * local vault and the sync service. The transport is either the service's
 * HTTP API or a direct SFTP read/write of the service's on-disk data file —
 * both expose the exact same dataset, so the plan is transport-agnostic.
 *
 * Identity mapping: the local note id IS the remote id. The server is keyed
 * by the same id the vault uses, so no idMap is needed — only a hashMap of
 * last-synced content hashes (settings.sshHashMap).
 *
 * Deletions: the server keeps tombstones ({ deleted: true }) so a delete on
 * one device propagates to the others. The vault has no local tombstones;
 * "present in hashMap but absent from the vault" means deleted locally.
 *
 * Every function here is deterministic given its inputs — no fetch, no
 * localStorage, no side effects. Hashes are computed by the caller (they
 * come from the async Web Crypto sha256) and passed in as plain maps.
 */

/**
 * Canonical string of the fields that participate in sync + conflict
 * detection: name, content, format, folder. Everything else (created,
 * modified, ids) is metadata carried along but not conflict-checked.
 */
export function syncKeyOf(note) {
  return JSON.stringify([
    note.name || '',
    note.content || '',
    note.format || 'md',
    note.folder || '',
  ])
}

/**
 * Build a full two-way sync plan.
 *
 * @param {object}   args
 * @param {Note[]}   args.localNotes    vault notes (storage.js shape)
 * @param {object[]} args.remoteNotes   service notes: { id, name, content,
 *                                       format, folder, created, modified,
 *                                       deleted? } — tombstones included
 * @param {Object}   args.localHashes   { id -> hash(local syncKey) }
 * @param {Object}   args.remoteHashes  { id -> hash(remote syncKey) }
 * @param {Object}   args.hashMap       { id -> hash at last successful sync }
 * @returns {object} { operations, conflicts, summary, newHashMap }
 *
 * operations: { type, id, note?, remote? }
 *   push          — upload the local version (update remote)
 *   pull          — overwrite the local note with the remote version
 *   createRemote  — upload a note the server has never seen
 *   importRemote  — create a local note from a server-only note
 *   deleteRemote  — tombstone on the server (was deleted locally)
 *   deleteLocal   — delete the local note (was tombstoned remotely)
 *   forget        — drop the hashMap entry (deleted on both sides)
 *
 * conflicts (deferred to the ConflictResolver UI):
 *   { id, kind: 'edit-edit' | 'edit-delete-remote' | 'edit-delete-local',
 *     noteName, noteFolder, localContent, remoteContent, localNote?, remoteNote? }
 *
 * newHashMap: hashes AFTER applying the non-conflict operations. Conflict
 * entries keep their old hash; the caller updates them once resolved.
 */
/** Union of local and remote explicit folder lists. */
export function mergeSshFolders(localFolders = [], remoteFolders = []) {
  const set = new Set()
  for (const list of [localFolders, remoteFolders]) {
    if (!Array.isArray(list)) continue
    for (const folder of list) {
      if (typeof folder === 'string' && folder) set.add(folder)
    }
  }
  return [...set].sort((a, b) => a.localeCompare(b))
}

export function sameFolderList(a = [], b = []) {
  const left = mergeSshFolders(a, [])
  const right = mergeSshFolders(b, [])
  return left.length === right.length && left.every((folder, i) => folder === right[i])
}

export function buildSshSyncPlan({
  localNotes,
  remoteNotes,
  localHashes,
  remoteHashes,
  hashMap,
}) {
  const localById = new Map(localNotes.map(n => [n.id, n]))
  // A tombstone is "absent" for content purposes but carries a delete signal.
  const remoteById = new Map(remoteNotes.map(n => [n.id, n]))

  const operations = []
  const conflicts = []
  const summary = { skip: 0, push: 0, pull: 0, create: 0, import: 0, deleteRemote: 0, deleteLocal: 0, forget: 0, conflicts: 0 }
  const newHashMap = { ...hashMap }

  const seen = new Set()

  // ---- 1. Local notes: push / pull / create / resolve --------------------
  for (const note of localNotes) {
    seen.add(note.id)
    const remote = remoteById.get(note.id)
    const lastHash = hashMap[note.id]
    const localHash = localHashes[note.id]

    if (remote && !remote.deleted) {
      const remoteHash = remoteHashes[note.id]
      if (lastHash === undefined) {
        // No sync history for this pair.
        if (localHash === remoteHash) {
          // Same content (e.g. hashMap was lost in a settings reset) —
          // just re-learn the mapping.
          newHashMap[note.id] = localHash
          summary.skip++
        } else {
          conflicts.push(makeConflict('edit-edit', note, remote))
          summary.conflicts++
        }
      } else {
        const localChanged = localHash !== lastHash
        const remoteChanged = remoteHash !== lastHash
        if (!localChanged && !remoteChanged) {
          summary.skip++
        } else if (localChanged && !remoteChanged) {
          operations.push({ type: 'push', id: note.id, note })
          newHashMap[note.id] = localHash
          summary.push++
        } else if (!localChanged && remoteChanged) {
          operations.push({ type: 'pull', id: note.id, remote })
          newHashMap[note.id] = remoteHash
          summary.pull++
        } else {
          conflicts.push(makeConflict('edit-edit', note, remote))
          summary.conflicts++
        }
      }
    } else if (remote && remote.deleted) {
      // Tombstoned on the server.
      if (lastHash === undefined || localHash !== lastHash) {
        // Local edited (or history lost) vs remote deleted — user decides.
        conflicts.push(makeConflict('edit-delete-remote', note, remote))
        summary.conflicts++
      } else {
        operations.push({ type: 'deleteLocal', id: note.id })
        delete newHashMap[note.id]
        summary.deleteLocal++
      }
    } else {
      // No live remote counterpart — upload it.
      operations.push({ type: 'createRemote', id: note.id, note })
      newHashMap[note.id] = localHash
      summary.create++
    }
  }

  // ---- 2. Server-only ids: import / propagate local deletes --------------
  for (const remote of remoteNotes) {
    if (seen.has(remote.id)) continue
    const lastHash = hashMap[remote.id]

    if (remote.deleted) {
      // Deleted remotely and absent locally (already deleted here, or never
      // seen). Nothing to delete — just stop tracking it.
      if (lastHash !== undefined) {
        operations.push({ type: 'forget', id: remote.id })
        delete newHashMap[remote.id]
        summary.forget++
      }
      continue
    }

    if (lastHash === undefined) {
      // Never seen locally and not deleted — brand new on the server.
      operations.push({ type: 'importRemote', id: remote.id, remote })
      newHashMap[remote.id] = remoteHashes[remote.id]
      summary.import++
    } else {
      // Known locally (in hashMap) but absent from the vault → deleted
      // locally. Push the delete, unless the server changed it meanwhile.
      const remoteChanged = remoteHashes[remote.id] !== lastHash
      if (remoteChanged) {
        conflicts.push(makeConflict('edit-delete-local', null, remote))
        summary.conflicts++
      } else {
        operations.push({ type: 'deleteRemote', id: remote.id })
        delete newHashMap[remote.id]
        summary.deleteRemote++
      }
    }
  }

  // ---- 3. hashMap entries whose remote vanished entirely -----------------
  // (server data reset / tombstone pruned). The note is gone remotely and
  // locally — forget it. If it still exists locally the loop above already
  // queued a createRemote for it.
  for (const id of Object.keys(hashMap)) {
    if (seen.has(id)) continue
    if (!remoteById.has(id)) {
      operations.push({ type: 'forget', id })
      delete newHashMap[id]
      summary.forget++
    }
  }

  return { operations, conflicts, summary, newHashMap }
}

function makeConflict(kind, localNote, remote) {
  return {
    id: (localNote || remote).id,
    kind,
    noteName: (localNote && localNote.name) || remote.name || 'Untitled',
    noteFolder: (localNote && localNote.folder) || remote.folder || '',
    localContent: localNote ? (localNote.content || '') : null, // null = deleted locally
    remoteContent: remote.deleted ? null : (remote.content || ''), // null = deleted remotely
    localNote: localNote || null,
    remoteNote: remote || null,
  }
}
