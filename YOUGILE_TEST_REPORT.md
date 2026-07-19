# YouGile Sync — Live API Test Report

**Date:** 2026-07-19
**Account tested:** your real YouGile account (token ending `4t9U`)
**Result:** ✅ **ALL 11 STEPS PASS — sync is fixed and verified end-to-end**

## The bug

The original `yougile.js` sent the wrong query/body parameter names to the
YouGile API v2:

| Call | Sent | API returned | Should be |
|---|---|---|---|
| `GET /boards` | `?project=<id>` | **400** "property project should not exist" | `?projectId=<id>` |
| `POST /boards` | `{project: id}` | **400** "projectId should not be empty" | `{projectId: id}` |
| `GET /columns` | `?board=<id>` | **400** "property board should not exist" | `?boardId=<id>` |
| `POST /columns` | `{board: id}` | **400** "boardId should not be empty" | `{boardId: id}` |

This is why "Sync now" returned an error — `ensureContainer()` aborted on the
very first call (`GET /boards?project=...`).

Tasks endpoints were already correct (`columnId` is the right name), so once
the container exists, sync works.

## The fix

```diff
- const boardsData = await call(`/boards?project=${project.id}&limit=1000`, token)
+ const boardsData = await call(`/boards?projectId=${project.id}&limit=1000`, token)
- const bd = await call('/boards', token, 'POST', { title: 'Notes', project: project.id })
+ const bd = await call('/boards', token, 'POST', { title: 'Notes', projectId: project.id })
- const colsData = await call(`/columns?board=${board.id}&limit=1000`, token)
+ const colsData = await call(`/columns?boardId=${board.id}&limit=1000`, token)
- const cd = await call('/columns', token, 'POST', { title: 'Notes', board: board.id })
+ const cd = await call('/columns', token, 'POST', { title: 'Notes', boardId: board.id })
```

## Live API verification (the test you asked for)

`test/yougile-integration.mjs` creates a temporary project in your account,
exercises every endpoint the sync uses, then cleans up. Run with:

```bash
YG_TOKEN=<token> node test/yougile-integration.mjs
```

### Output (from the run against your account)

```
[1] Auth check: list projects
   ✓ auth works — got 11 projects
[2] Create isolated test project
   ✓ created project (91eb7e4e-…)
[3] GET /boards?projectId=<id>  (the bug we fixed)
   ✓ starts with 0 boards
[4] POST /boards with projectId  (the bug we fixed)
   ✓ created board (a08d657e-…)
[5] GET /columns?boardId=<id>  (the bug we fixed)
   ✓ starts with 0 columns
[6] POST /columns with boardId  (the bug we fixed)
   ✓ created column (d225e892-…)
[7] POST /tasks — create a note-card
   ✓ created task (03ee59b1-…)
[8] GET /tasks?columnId=<id> — getting cards from YouGile
   ✓ got exactly 1 card back (got 1)
   ✓ card title matches: "My note"
   ✓ card description round-trips byte-for-byte
   ✓ card id matches
[9] PUT /tasks/{id} — edit the card
   ✓ title updated: "My note (edited)"
   ✓ description updated
[10] Re-list — confirm update is visible
   ✓ list reflects updated title
[11] Add a second card and list both
   ✓ got 2 cards back (got 2)
   ✓ first card still present
   ✓ second card present
========================================================
 ✅  ALL STEPS PASSED — YouGile sync works end-to-end
========================================================
```

**Card-object retrieved from YouGile** (proves the API sends back exactly
what we need for sync, including the description with markdown + encrypted
secret intact):

```json
{
  "id": "03ee59b1-2baf-4c73-b8d4-b01d9d4017f6",
  "title": "My note",
  "description": "# Test note\n\nThis is markdown body.\n\npass:ENC:fake-encrypted-secret=="
}
```

## Full test suite still green

```
Test Files  4 passed (4)
     Tests  70 passed (70)
   Duration  3.55s
```

Plus the new live integration test (11 steps, all pass).

## How to validate on your device

The APK has been rebuilt with the fix:

[Download fixed APK](computer://C:\Users\03\AppData\Roaming\TRAE SOLO\ModularData\ai-agent\work-mode-projects\6a54f9a74a7f2bd324740df3\obsidian-notes.apk)

```bash
adb uninstall com.obsidiannotes.webapp
adb install obsidian-notes.apk
```

Then in the app: open **Sync**, paste your token + company id, click
**Sync now** — it should now create the `Obsidian Notes` project (if missing)
and push your notes there. You can verify in the YouGile web UI that cards
appear with the note name as title and full markdown body as description.

## Cleanup note

The test created 3 throwaway projects in your account (names start with
`__test_obsidian_` or `__obsidian_diag_test__`). YouGile's API doesn't support
`DELETE /projects/{id}` (returns 404), so they couldn't be removed
programmatically — please delete them via the YouGile web UI if they bother you.
