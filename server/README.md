# Obsidian Notes — self-hosted sync service

A **zero-dependency** Node.js service that stores the sync dataset for the
app's **SSH server sync** feature. All platforms (browser, Windows Electron,
Android) sync their vault notes two-way against it:

- Notes are stored in **one JSON file** on disk (`data/sync.json`) — no
  database, trivial to back up, trivial to inspect.
- Deletes are **soft** (tombstones) so they propagate between devices;
  tombstones are pruned after 90 days.
- Auth is a **static bearer token** (generate one per device if you like —
  `SYNC_TOKENS` accepts a comma-separated list).
- The Electron desktop build can also sync over **plain SFTP** by reading and
  writing the same data file — the HTTP API and the SFTP path are two views
  of one dataset and can be mixed freely.

Note content is stored **as-is** (plaintext). `pass:` secrets remain
AES-GCM-encrypted end-to-end — the server never sees those in the clear.

## API

| Method   | Path              | Description                                  |
|----------|-------------------|----------------------------------------------|
| `GET`    | `/api/health`     | Liveness probe (no auth)                     |
| `GET`    | `/api/notes`      | All notes, tombstones included (auth)        |
| `PUT`    | `/api/notes/:id`  | Upsert a note; clears any tombstone (auth)   |
| `DELETE` | `/api/notes/:id`  | Soft-delete / tombstone a note (auth)        |

Every authed request carries `Authorization: Bearer <token>`. Responses are
JSON; errors come back as `{ "error": "message" }`.

## Data file format

```json
{
  "version": 1,
  "notes": {
    "note_123_abc": {
      "id": "note_123_abc",
      "name": "Shopping list",
      "content": "- milk",
      "format": "md",
      "folder": "Home",
      "created": 1700000000000,
      "modified": 1700000000000,
      "deleted": false,
      "updatedAt": 1700000000000
    }
  }
}
```

## Configuration (environment variables)

| Variable        | Default            | Meaning                              |
|-----------------|--------------------|--------------------------------------|
| `PORT`          | `8787`             | Listen port                          |
| `HOST`          | `127.0.0.1`        | Bind address — keep loopback + proxy |
| `DATA_FILE`     | `./data/sync.json` | Path to the JSON data file           |
| `SYNC_TOKENS`   | — (required)       | Comma-separated bearer tokens        |
| `MAX_BODY_MB`   | `20`               | Request body cap                     |
| `TOMBSTONE_DAYS`| `90`               | Tombstone retention                  |

## Running locally

```bash
cd server
SYNC_TOKENS=$(node -e "console.log(require('crypto').randomBytes(24).toString('base64url'))") node server.js
```

## Deploying to a server (e.g. abitek.su)

One-liner from the project root (needs SSH key access + root or
passwordless sudo on the server):

```bash
cd server && ./deploy.sh root@abitek.su
```

The script rsyncs the service, creates a dedicated `obsidian-sync` system
user, installs the systemd unit (`obsidian-sync.service`), generates the
sync token into `/etc/obsidian-sync.env` on first deploy, and starts the
service on `127.0.0.1:8787`.

### Putting it behind nginx with TLS (required for browser sync)

The browser build can only reach `https://` endpoints, so expose the service
through a reverse proxy with a certificate (e.g. Let's Encrypt):

```nginx
# /etc/nginx/sites-available/abitek.su
location /api/ {
    proxy_pass http://127.0.0.1:8787;
    proxy_set_header Host $host;
    client_max_body_size 25m;
}
```

```bash
certbot --nginx -d abitek.su   # obtains + installs a Let's Encrypt cert
```

Then point the app's sync dialog at `https://abitek.su` with the token from
`/etc/obsidian-sync.env`.

### SFTP transport (Electron only)

The desktop build can skip HTTP entirely and read/write the data file over
SFTP. Give your SSH user write access to the file, e.g.:

```bash
# on the server — let group obsidian-sync write the data dir
sudo usermod -aG obsidian-sync yoursshuser
sudo chown -R obsidian-sync:obsidian-sync /srv/obsidian-sync/data
sudo chmod -R g+rwX /srv/obsidian-sync/data
```

Then in the app choose the SFTP transport with the remote path
`/srv/obsidian-sync/data/sync.json`. Key-based auth only.
