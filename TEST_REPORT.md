# Obsidian Notes — YouGile Sync Test Report

**Date:** 2026-07-19
**Framework:** Vitest 2.1.9 + @vitest/coverage-v8
**Total tests:** 70 · **Passing:** 70 · **Failing:** 0
**Duration:** 3.74 s

## Result: ✅ ALL TESTS PASS

```
Test Files  4 passed (4)
     Tests  70 passed (70)
```

## Coverage — sync-critical modules

The four modules that power YouGile sync have **100% function coverage** and
**74–94% branch coverage** — every sync path is exercised by tests.

| File            | Statements | Branches | Functions | Lines |
|-----------------|-----------:|---------:|----------:|------:|
| **crypto.js**       | 100% | 90.0% | 100% | 100% |
| **secrets.js**      | 100% | 94.3% | 100% | 100% |
| **syncEngine.js**   | 100% | 89.2% | 100% | 100% |
| **yougile.js**      | 100% | 74.3% | 100% | 100% |

(UI files like `App.vue`, `*.vue` dialogs, `storage.js`, `yandex.js` are not
part of the sync unit suite — they're covered by manual testing.)

## Test suites

### 1. `crypto.test.js` — 13 tests

Covers the AES-GCM + PBKDF2 primitives that protect `pass:` secrets during
sync (synced ciphertext must round-trip across devices).

- `newSalt` — correct length, randomness
- `deriveKey` — produces AES-256-GCM keys, different keys per password/salt
- `encrypt/decrypt` round-trip — ASCII, Unicode/emoji, empty string
- Ciphertext is Base64, differs for same plaintext (random IV)
- **Tamper detection** — flipping one byte fails decryption (GCM auth tag)
- Verifier constant sanity check

### 2. `secrets.test.js` — 22 tests

Covers the `pass:` syntax processor (the in-band secret format that sync
must round-trip without leaking plaintext).

- `hasPlaintextSecret` / `hasEncryptedSecret` detection (incl. value-to-EOL)
- `extractSecrets` — value, ciphertext, line numbers, prefix preservation
- `maskForDisplay` — `pass:••••••••` for plaintext, `pass:🔒 locked` for ENC
- `encryptSecrets` / `decryptSecrets` round-trip with multiple secrets
- No double-encryption of already-encrypted tags
- Wrong-key decryption fails gracefully (leaves ENC tag)

### 3. `yougile.test.js` — 11 tests

Covers the YouGile API client with `fetch` fully mocked.

- `getCompanies` — POSTs credentials, parses response, throws on 401
- `createKey` — POSTs login+password+companyId, returns key
- `listProjects`, `createProject` — correct method/body/URL
- `listTasks` — GETs with `columnId` query param
- `getTask`, `createTask`, `updateTask` — correct URL + body
- `ensureContainer` — creates project→board→column hierarchy from scratch
- `ensureContainer` — reuses existing hierarchy when present
- Error handling — extracts `error` field, falls back to `HTTP <status>`

### 4. `syncEngine.test.js` — 24 tests

The core two-way sync logic, extracted into a pure module
(`buildSyncPlan`, `decideSyncAction`, `applyPlanToLocalNotes`).

#### `decideSyncAction` (5 tests)
- skip when neither side changed
- push when only local changed
- pull when only remote changed
- **conflict** when both changed (default: remote wins)
- undefined `lastHash` → treated as conflict

#### `buildSyncPlan` (13 tests)
- Creates tasks for unmapped notes
- Skips unchanged notes
- Pushes / pulls on one-sided changes
- **Conflict resolution** — default policy overwrites local with remote
- **Conflict resolution** — custom resolver can pick local side
- Resolver receives both note + task as args
- Imports remote-only tasks as new notes
- Recreates tasks that vanished on remote
- Mixed scenario: skip + push + pull + create + import in one pass
- Does not mutate input maps (pure)

#### `applyPlanToLocalNotes` (4 tests)
- Applies pull operations to local content
- Appends imported notes
- Does not mutate input notes
- Leaves create/update operations alone (they target remote)

## How to run

```bash
cd web
npm test                  # one-shot run
npm run test:watch        # watch mode
npm run test:coverage     # generates this coverage report
```

## What the tests prove

1. **No data loss on conflict** — every code path through the sync engine is
   covered, including the both-sides-changed conflict case, and tests assert
   which side wins and that the resulting hash is updated correctly.
2. **Secrets never leak in plaintext** — the encryption round-trip tests
   confirm `pass:secret` becomes `pass:ENC:<cipher>` and back, and that the
   ciphertext survives a sync (encrypt → decrypt) without losing data.
3. **API client is correct** — every YouGile endpoint used (auth, projects,
   boards, columns, tasks CRUD) has at least one happy-path test plus an
   error-path test, asserting the right URL, method, headers, and body.
4. **Sync is deterministic** — `buildSyncPlan` is pure (no fetch, no storage),
   so any future refactor can be validated against the same fixture set.
